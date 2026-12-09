"""RBAC-protected Super Admin & Admin session control and audit log endpoints."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from decimal import Decimal
from fastapi import APIRouter, Body, Depends, Query, Request
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session as DbSession, joinedload

from app.admin.schemas import (
    ActiveSessionItemResponse,
    AdminActiveSessionsResponse,
    AdminAssignSubscriptionRequest,
    AdminOverviewResponse,
    AdminPlanCreateRequest,
    AdminPlanResponse,
    AdminRevokeSessionRequest,
    AdminRevokeSessionResponse,
    AdminUserCreateRequest,
    AdminUserDeleteResponse,
    AdminUserListItemResponse,
    AdminUserListResponse,
    AdminUserPasswordResponse,
    AdminUserStatusResponse,
    AdminUserStatusUpdateRequest,
    AdminUserUpdateRequest,
    AuditLogResponse,
)
from app.authentication.dependencies import (
    AuthContext,
    get_app_settings,
    get_db,
    get_redis,
    get_ws_manager,
    require_csrf,
    require_roles,
)
from app.authentication.service import (
    create_user_with_workspace,
    pw_vault_setting_key,
    read_user_recovery_password,
    revoke_user_sessions,
    store_user_recovery_password,
)
from app.core.audit import record_audit_event
from app.core.config import Settings, get_settings
from app.core.errors import APIError
from app.core.rate_limit import extract_client_ip
from app.core.security import hash_password
from app.notifications.service import notify_all_active_users_of_signals
from app.realtime.ws_manager import WebSocketManager
from app.signals.schemas import (
    KillSwitchResponse,
    KillSwitchUpdateRequest,
    ManualWorkflowTriggerRequest,
)
from app.signals.service import SignalsEngineHub, read_kill_switch, update_kill_switch
from app.subscriptions.service import _ensure_utc
from database.models.billing import Payment, Subscription, SubscriptionPlan
from database.models.identity import AuditLog, PasswordResetToken, Role, Session, User
from database.models.signals import SystemSetting
from database.models.workspace import (
    Alert,
    Notification,
    NotificationPreference,
    UserPreference,
    UserTradingJournal,
    Watchlist,
    WatchlistItem,
)
from domain.models import MarketCode

router = APIRouter(prefix="/admin", tags=["admin"])

ADMIN_ONLY = require_roles("super_admin", "admin")
SUPER_ADMIN_ONLY = require_roles("super_admin")


def _enforce_admin_target_permission(auth: AuthContext, target: User) -> None:
    """Super Admins can manage any account; Admins can only manage Subscriber accounts or themselves."""
    if auth.role_code == "super_admin":
        return
    if auth.role_code == "admin":
        target_role = target.role.code if target.role else ""
        if target_role == "subscriber" or target.id == auth.user.id:
            return
    raise APIError(
        status_code=403,
        code="FORBIDDEN",
        message="Admins can only perform actions on Subscriber accounts or their own account.",
    )


@router.get("/overview", response_model=AdminOverviewResponse)
def admin_get_overview(
    request: Request,
    _auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
    redis_client: Any | None = Depends(get_redis),
) -> AdminOverviewResponse:
    """Platform KPIs: users, active/expired subs, MRR, active workers, kill-switch status."""
    settings = getattr(request.app.state, "settings", None) or get_settings()
    now_utc = datetime.now(timezone.utc)

    total_users = int(db.execute(select(func.count(User.id))).scalar_one())
    active_users = int(db.execute(select(func.count(User.id)).where(User.is_active.is_(True))).scalar_one())
    inactive_users = total_users - active_users

    active_sessions_count = int(
        db.execute(
            select(func.count(Session.id)).where(
                Session.status == "ACTIVE", Session.expires_at > now_utc
            )
        ).scalar_one()
    )
    active_session_users_count = int(
        db.execute(
            select(func.count(func.distinct(Session.user_id))).where(
                Session.status == "ACTIVE", Session.expires_at > now_utc
            )
        ).scalar_one()
    )

    # Subscriptions & MRR calculation:
    # - Deduplicate to each user's single latest subscription (avoid summing historical plan upgrades)
    # - Include only subscriber accounts (Admin / Super Admin roles do not generate subscription MRR)
    # - Verify account is active, not cancelled/expired, and normalize annual plans to monthly MRR
    all_users = list(db.execute(select(User).options(joinedload(User.role))).scalars().all())
    user_by_id = {u.id: u for u in all_users}

    all_subs = list(
        db.execute(
            select(Subscription)
            .options(joinedload(Subscription.plan))
            .order_by(Subscription.updated_at.asc(), Subscription.created_at.asc())
        ).scalars().all()
    )
    latest_sub_by_user: dict[uuid.UUID, Subscription] = {}
    for s in all_subs:
        latest_sub_by_user[s.user_id] = s

    subs_by_status: dict[str, int] = {}
    mrr_inr = Decimal("0.00")
    mrr_usd = Decimal("0.00")

    for uid, s in latest_sub_by_user.items():
        u = user_by_id.get(uid)
        if u is None:
            continue
        role_code = u.role.code if u.role else "subscriber"
        if role_code != "subscriber":
            continue

        raw_status = (s.status or "none").lower()
        period_end = _ensure_utc(s.current_period_end)
        grace_until = _ensure_utc(s.grace_until)

        if raw_status in {"active", "trialing"} and period_end is not None and period_end <= now_utc:
            if grace_until is not None and grace_until > now_utc:
                eff_status = "past_due"
            else:
                eff_status = "expired"
        elif raw_status == "past_due" and (grace_until is None or grace_until <= now_utc):
            eff_status = "expired"
        else:
            eff_status = raw_status

        subs_by_status[eff_status] = subs_by_status.get(eff_status, 0) + 1

        if (
            u.is_active
            and eff_status in {"active", "trialing"}
            and not s.cancel_at_period_end
            and s.plan is not None
        ):
            interval = (s.plan.billing_interval or "monthly").lower()
            monthly_amount = (
                s.plan.price_amount / Decimal("12")
                if interval in {"annual", "yearly"}
                else s.plan.price_amount
            )
            if (s.plan.currency or "INR").upper() == "INR":
                mrr_inr += monthly_amount
            else:
                mrr_usd += monthly_amount

    kill_switch_active = read_kill_switch(db, redis_client)

    return AdminOverviewResponse(
        total_users=total_users,
        active_users=active_users,
        inactive_users=inactive_users,
        subscriptions_by_status=subs_by_status,
        mrr_inr=mrr_inr.quantize(Decimal("0.01")),
        mrr_usd=mrr_usd.quantize(Decimal("0.01")),
        active_sessions_count=active_sessions_count,
        active_session_users_count=active_session_users_count,
        kill_switch={"enabled": kill_switch_active, "source": "redis_db"},
        trading_mode=settings.trading_mode,
    )


@router.get("/sessions/active", response_model=AdminActiveSessionsResponse)
def admin_list_active_sessions(
    _auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
) -> AdminActiveSessionsResponse:
    """List all currently active non-expired user sessions and total unique active session users."""
    now_utc = datetime.now(timezone.utc)
    rows = list(
        db.execute(
            select(Session)
            .options(joinedload(Session.user).joinedload(User.role))
            .where(Session.status == "ACTIVE", Session.expires_at > now_utc)
            .order_by(Session.last_seen_at.desc())
        ).scalars().all()
    )
    unique_user_ids = {s.user_id for s in rows}
    items = [
        ActiveSessionItemResponse(
            session_id=s.id,
            user_id=s.user_id,
            email=s.user.email if s.user else "",
            full_name=s.user.full_name if s.user else "",
            role=s.user.role.code if (s.user and s.user.role) else "subscriber",
            ip_address=str(s.ip_address) if s.ip_address else None,
            user_agent=s.user_agent,
            created_at=s.created_at,
            last_seen_at=s.last_seen_at,
            expires_at=s.expires_at,
        )
        for s in rows
    ]
    return AdminActiveSessionsResponse(
        total_active_session_users=len(unique_user_ids),
        total_active_sessions=len(items),
        items=items,
    )


@router.get("/users", response_model=AdminUserListResponse)
def admin_list_users(
    search: str | None = Query(default=None),
    role: str | None = Query(default=None),
    is_active: bool | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    _auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
) -> AdminUserListResponse:
    """Paginated user & subscription directory (no password hashes or secrets)."""
    stmt = select(User).options(joinedload(User.role)).order_by(User.created_at.desc())

    if search:
        needle = f"%{search.strip().lower()}%"
        stmt = stmt.where((func.lower(User.email).like(needle)) | (func.lower(User.full_name).like(needle)))
    if is_active is not None:
        stmt = stmt.where(User.is_active == is_active)

    all_matching = list(db.execute(stmt).scalars().all())
    if role:
        all_matching = [u for u in all_matching if u.role.code == role.lower()]

    total = len(all_matching)
    paged = all_matching[offset : offset + limit]

    user_ids = [u.id for u in paged]
    now_utc = datetime.now(timezone.utc)
    active_sessions = list(
        db.execute(
            select(Session)
            .where(
                Session.user_id.in_(user_ids),
                Session.status == "ACTIVE",
                Session.expires_at > now_utc,
            )
            .order_by(Session.last_seen_at.desc())
        ).scalars().all()
    ) if user_ids else []
    sess_by_user: dict[uuid.UUID, Session] = {}
    sess_counts: dict[uuid.UUID, int] = {}
    for s in active_sessions:
        sess_counts[s.user_id] = sess_counts.get(s.user_id, 0) + 1
        if s.user_id not in sess_by_user:
            sess_by_user[s.user_id] = s

    subs = list(
        db.execute(
            select(Subscription)
            .options(joinedload(Subscription.plan))
            .where(Subscription.user_id.in_(user_ids))
            .order_by(Subscription.updated_at.asc(), Subscription.created_at.asc())
        ).scalars().all()
    ) if user_ids else []
    sub_by_user = {s.user_id: s for s in subs}

    items = [
        _serialize_admin_user_item(
            u,
            sess_by_user.get(u.id),
            sub_by_user.get(u.id),
            active_sessions_count=sess_counts.get(u.id, 0),
        )
        for u in paged
    ]

    return AdminUserListResponse(total=total, items=items)


def _serialize_admin_user_item(
    u: User,
    sess: Session | None,
    sub: Subscription | None,
    *,
    active_sessions_count: int = 0,
) -> AdminUserListItemResponse:
    sess_dict = (
        {
            "id": str(sess.id),
            "ip_address": str(sess.ip_address) if sess.ip_address else None,
            "user_agent": sess.user_agent,
            "created_at": sess.created_at.isoformat(),
            "last_seen_at": sess.last_seen_at.isoformat(),
        }
        if sess
        else None
    )
    sub_dict = (
        {
            "id": str(sub.id),
            "plan_code": sub.plan.code if sub.plan else "unknown",
            "plan_name": sub.plan.name if sub.plan else "Unknown",
            "status": sub.status,
            "currency": sub.plan.currency if sub.plan else "INR",
            "current_period_end": sub.current_period_end.isoformat() if sub.current_period_end else None,
        }
        if sub
        else None
    )
    return AdminUserListItemResponse(
        id=u.id,
        email=u.email,
        full_name=u.full_name,
        role=u.role.code,
        country_code=u.country_code,
        is_active=u.is_active,
        is_email_verified=u.is_email_verified,
        created_at=u.created_at,
        last_login_at=u.last_login_at,
        active_sessions_count=active_sessions_count or (1 if sess else 0),
        active_session=sess_dict,
        subscription=sub_dict,
    )


def _grant_subscription_plan(
    db: DbSession,
    *,
    user: User,
    plan_code: str,
    duration_days: int,
    status: str = "active",
) -> Subscription:
    plan = db.execute(
        select(SubscriptionPlan).where(
            SubscriptionPlan.code == plan_code.strip().lower(),
            SubscriptionPlan.is_active.is_(True),
        )
    ).scalar_one_or_none()
    if plan is None:
        raise APIError(
            status_code=404,
            code="PLAN_NOT_FOUND",
            message=f"Active subscription plan '{plan_code}' was not found.",
        )

    now = datetime.now(timezone.utc)
    period_end = now + timedelta(days=duration_days)
    grace_until = period_end + timedelta(days=plan.grace_period_days)

    # Mark any earlier non-terminal subscriptions for this user as superseded/expired
    db.execute(
        update(Subscription)
        .where(
            Subscription.user_id == user.id,
            Subscription.status.in_(["active", "trialing", "past_due", "pending"]),
        )
        .values(status="expired", current_period_end=now, updated_at=now)
    )

    sub = Subscription(
        user_id=user.id,
        plan_id=plan.id,
        provider="admin_grant",
        provider_subscription_id=f"admin_{uuid.uuid4().hex[:16]}",
        status=status,
        current_period_start=now,
        current_period_end=period_end,
        grace_until=grace_until,
        cancel_at_period_end=False,
    )
    db.add(sub)
    db.flush()
    sub.plan = plan
    return sub


@router.post(
    "/users",
    response_model=AdminUserListItemResponse,
    status_code=201,
    dependencies=[Depends(require_csrf)],
)
def admin_create_user(
    payload: AdminUserCreateRequest,
    request: Request,
    auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> AdminUserListItemResponse:
    """Create a user account directly from the Admin control plane (optionally with an active plan)."""
    if payload.role in {"admin", "super_admin"} and auth.role_code != "super_admin":
        raise APIError(
            status_code=403,
            code="FORBIDDEN",
            message="Only Super Admins can create Admin or Super Admin accounts.",
        )

    user = create_user_with_workspace(
        db,
        email=payload.email,
        password=payload.password,
        full_name=payload.full_name,
        country_code=payload.country_code,
        role_code=payload.role,
        is_email_verified=True,
        actor_user_id=auth.user.id,
        audit_action="ADMIN_USER_CREATED",
        ip_address=extract_client_ip(request),
        commit=False,
        settings=settings,
    )

    sub: Subscription | None = None
    if payload.plan_code and payload.plan_code.strip():
        sub = _grant_subscription_plan(
            db,
            user=user,
            plan_code=payload.plan_code,
            duration_days=payload.subscription_days,
            status="active",
        )
        record_audit_event(
            db,
            actor_user_id=auth.user.id,
            action="ADMIN_SUBSCRIPTION_GRANTED",
            resource_type="subscription",
            resource_id=str(sub.id),
            metadata={
                "target_user_id": str(user.id),
                "plan_code": payload.plan_code.strip().lower(),
                "duration_days": payload.subscription_days,
            },
            ip_address=extract_client_ip(request),
        )

    db.commit()
    loaded_user = db.execute(
        select(User).options(joinedload(User.role)).where(User.id == user.id)
    ).scalar_one()
    return _serialize_admin_user_item(loaded_user, None, sub)


@router.patch(
    "/users/{user_id}",
    response_model=AdminUserListItemResponse,
    dependencies=[Depends(require_csrf)],
)
def admin_update_user(
    user_id: uuid.UUID,
    payload: AdminUserUpdateRequest,
    request: Request,
    auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
    redis_client: Any | None = Depends(get_redis),
    ws_manager: WebSocketManager | None = Depends(get_ws_manager),
    settings: Settings = Depends(get_app_settings),
) -> AdminUserListItemResponse:
    """Update a user's full name, email address, password, role, or country code (audited)."""
    target = db.execute(
        select(User).options(joinedload(User.role)).where(User.id == user_id)
    ).scalar_one_or_none()
    if target is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="User not found.")

    _enforce_admin_target_permission(auth, target)
    if payload.role is not None and payload.role != target.role.code and auth.role_code != "super_admin":
        raise APIError(
            status_code=403,
            code="FORBIDDEN",
            message="Only Super Admins can change user roles.",
        )

    changed_fields: list[str] = []
    if payload.full_name is not None and payload.full_name != target.full_name:
        target.full_name = payload.full_name
        changed_fields.append("full_name")

    if payload.email is not None and payload.email != target.email.lower():
        conflict = db.execute(
            select(User).where(func.lower(User.email) == payload.email, User.id != target.id)
        ).scalar_one_or_none()
        if conflict is not None:
            raise APIError(
                status_code=409,
                code="CONFLICT",
                message="An account with this email address already exists.",
            )
        target.email = payload.email
        changed_fields.append("email")

    if payload.country_code is not None and payload.country_code != target.country_code:
        target.country_code = payload.country_code
        changed_fields.append("country_code")

    if payload.role is not None and payload.role != target.role.code:
        role_row = db.execute(select(Role).where(Role.code == payload.role)).scalar_one_or_none()
        if role_row is None:
            raise APIError(status_code=404, code="NOT_FOUND", message=f"Role '{payload.role}' not found.")
        target.role_id = role_row.id
        target.role = role_row
        changed_fields.append("role")

    password_updated = False
    if payload.new_password:
        target.password_hash = hash_password(payload.new_password)
        store_user_recovery_password(
            db,
            user_id=target.id,
            plain_password=payload.new_password,
            settings=settings,
        )
        changed_fields.append("password")
        password_updated = True

    updated_sub: Subscription | None = None
    if payload.plan_code and payload.plan_code.strip():
        updated_sub = _grant_subscription_plan(
            db,
            user=target,
            plan_code=payload.plan_code,
            duration_days=payload.subscription_days,
            status="active",
        )
        changed_fields.append(f"plan:{payload.plan_code.strip().lower()}")

    if changed_fields:
        record_audit_event(
            db,
            actor_user_id=auth.user.id,
            action="ADMIN_USER_UPDATED",
            resource_type="user",
            resource_id=str(target.id),
            metadata={"fields": changed_fields, "target_email": target.email},
            ip_address=extract_client_ip(request),
        )
        db.commit()
        if password_updated and target.id != auth.user.id:
            revoke_user_sessions(
                db,
                redis_client=redis_client,
                ws_manager=ws_manager,
                target_user_id=target.id,
                actor_user_id=auth.user.id,
                action="ADMIN_PASSWORD_RESET_REVOKE",
                reason="Your password was updated by an administrator. Please sign in with your new password.",
                revoked_by="admin",
                ip_address=extract_client_ip(request),
            )

    loaded_user = db.execute(
        select(User).options(joinedload(User.role)).where(User.id == target.id)
    ).scalar_one()
    active_sess = db.execute(
        select(Session).where(Session.user_id == target.id, Session.status == "ACTIVE").limit(1)
    ).scalar_one_or_none()
    sub = updated_sub or db.execute(
        select(Subscription)
        .options(joinedload(Subscription.plan))
        .where(Subscription.user_id == target.id)
        .order_by(Subscription.updated_at.desc(), Subscription.created_at.desc())
        .limit(1)
    ).scalar_one_or_none()
    return _serialize_admin_user_item(loaded_user, active_sess, sub)


@router.post(
    "/users/{user_id}/subscription",
    response_model=AdminUserListItemResponse,
    dependencies=[Depends(require_csrf)],
)
def admin_assign_user_subscription(
    user_id: uuid.UUID,
    payload: AdminAssignSubscriptionRequest,
    request: Request,
    auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
) -> AdminUserListItemResponse:
    """Assign or activate a subscription plan for an existing user account."""
    target = db.execute(
        select(User).options(joinedload(User.role)).where(User.id == user_id)
    ).scalar_one_or_none()
    if target is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="User not found.")
    _enforce_admin_target_permission(auth, target)

    sub = _grant_subscription_plan(
        db,
        user=target,
        plan_code=payload.plan_code,
        duration_days=payload.duration_days,
        status=payload.status,
    )
    record_audit_event(
        db,
        actor_user_id=auth.user.id,
        action="ADMIN_SUBSCRIPTION_GRANTED",
        resource_type="subscription",
        resource_id=str(sub.id),
        metadata={
            "target_user_id": str(target.id),
            "plan_code": payload.plan_code.strip().lower(),
            "duration_days": payload.duration_days,
            "status": payload.status,
        },
        ip_address=extract_client_ip(request),
    )
    db.commit()

    active_sess = db.execute(
        select(Session).where(Session.user_id == target.id, Session.status == "ACTIVE").limit(1)
    ).scalar_one_or_none()
    return _serialize_admin_user_item(target, active_sess, sub)


@router.post(
    "/plans",
    response_model=AdminPlanResponse,
    status_code=201,
    dependencies=[Depends(require_csrf)],
)
def admin_create_plan(
    payload: AdminPlanCreateRequest,
    request: Request,
    auth: AuthContext = Depends(SUPER_ADMIN_ONLY),
    db: DbSession = Depends(get_db),
) -> AdminPlanResponse:
    """Create or configure subscription plan pricing (Super Admin only, audited)."""
    existing = db.execute(
        select(SubscriptionPlan).where(SubscriptionPlan.code == payload.code.strip().lower())
    ).scalar_one_or_none()
    if existing is not None:
        raise APIError(status_code=409, code="CONFLICT", message=f"Plan code '{payload.code}' already exists.")

    plan = SubscriptionPlan(
        code=payload.code.strip().lower(),
        name=payload.name.strip(),
        description=payload.description.strip(),
        currency=payload.currency,
        price_amount=payload.price_amount,
        billing_interval=payload.billing_interval,
        grace_period_days=payload.grace_period_days,
        entitled_markets=[m for m in payload.entitled_markets],
        features=dict(payload.features or {}),
        is_active=True,
    )
    db.add(plan)
    record_audit_event(
        db,
        actor_user_id=auth.user.id,
        action="ADMIN_PLAN_CREATED",
        resource_type="subscription_plan",
        resource_id=plan.code,
        metadata={"name": plan.name, "currency": plan.currency, "price": str(plan.price_amount)},
        ip_address=extract_client_ip(request),
    )
    db.commit()
    db.refresh(plan)

    return AdminPlanResponse(
        id=plan.id,
        code=plan.code,
        name=plan.name,
        description=plan.description,
        currency=plan.currency,
        price_amount=plan.price_amount,
        billing_interval=plan.billing_interval,
        grace_period_days=plan.grace_period_days,
        entitled_markets=list(plan.entitled_markets),
        features=dict(plan.features),
        is_active=plan.is_active,
        created_at=plan.created_at,
    )


@router.post(
    "/users/{user_id}/revoke-session",
    response_model=AdminRevokeSessionResponse,
    dependencies=[Depends(require_csrf)],
)
def admin_revoke_user_session(
    user_id: uuid.UUID,
    request: Request,
    payload: AdminRevokeSessionRequest | None = Body(default=None),
    auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
    redis_client: Any | None = Depends(get_redis),
    ws_manager: WebSocketManager | None = Depends(get_ws_manager),
) -> AdminRevokeSessionResponse:
    """Immediately revoke a user's active session via DB + Redis + WebSocket (audited)."""
    target = db.execute(
        select(User).options(joinedload(User.role)).where(User.id == user_id)
    ).scalar_one_or_none()
    if target is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="User not found.")
    _enforce_admin_target_permission(auth, target)

    reason = payload.reason if payload else "Session revoked by administrator"
    count = revoke_user_sessions(
        db,
        redis_client=redis_client,
        ws_manager=ws_manager,
        target_user_id=user_id,
        actor_user_id=auth.user.id,
        action="ADMIN_SESSION_REVOKED",
        code="SESSION_REVOKED",
        reason=reason,
        revoked_by="admin",
        ip_address=extract_client_ip(request),
    )
    return AdminRevokeSessionResponse(
        user_id=user_id,
        revoked_sessions_count=count,
        message="User active sessions revoked.",
    )


@router.patch(
    "/users/{user_id}/status",
    response_model=AdminUserStatusResponse,
    dependencies=[Depends(require_csrf)],
)
def admin_update_user_status(
    user_id: uuid.UUID,
    payload: AdminUserStatusUpdateRequest,
    request: Request,
    auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
    redis_client: Any | None = Depends(get_redis),
    ws_manager: WebSocketManager | None = Depends(get_ws_manager),
) -> AdminUserStatusResponse:
    """Activate or deactivate a user account; deactivation immediately revokes active sessions."""
    if user_id == auth.user.id and not payload.is_active:
        raise APIError(
            status_code=400,
            code="SELF_DEACTIVATION_FORBIDDEN",
            message="Administrators cannot deactivate their own account.",
        )

    target = db.execute(
        select(User).options(joinedload(User.role)).where(User.id == user_id)
    ).scalar_one_or_none()
    if target is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="User not found.")
    _enforce_admin_target_permission(auth, target)

    target.is_active = payload.is_active
    record_audit_event(
        db,
        actor_user_id=auth.user.id,
        action="ADMIN_USER_ACTIVATED" if payload.is_active else "ADMIN_USER_DEACTIVATED",
        resource_type="user",
        resource_id=target.id,
        metadata={"is_active": payload.is_active, "reason": payload.reason},
        ip_address=extract_client_ip(request),
    )
    db.commit()

    revoked_count = 0
    if not payload.is_active:
        revoked_count = revoke_user_sessions(
            db,
            redis_client=redis_client,
            ws_manager=ws_manager,
            target_user_id=target.id,
            actor_user_id=auth.user.id,
            action="ADMIN_DEACTIVATION_SESSION_REVOKED",
            code="SESSION_REVOKED",
            reason="Your account has been deactivated by an administrator.",
            revoked_by="admin",
            ip_address=extract_client_ip(request),
        )

    return AdminUserStatusResponse(
        user_id=target.id,
        is_active=target.is_active,
        revoked_sessions_count=revoked_count,
    )


@router.get("/users/{user_id}/password", response_model=AdminUserPasswordResponse)
def admin_get_user_recovery_password(
    user_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> AdminUserPasswordResponse:
    """Decrypt stored Fernet recovery password for an admin/super_admin (audited)."""
    target = db.execute(
        select(User).options(joinedload(User.role)).where(User.id == user_id)
    ).scalar_one_or_none()
    if target is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="User not found.")

    _enforce_admin_target_permission(auth, target)

    recovered = read_user_recovery_password(db, user_id=target.id, settings=settings)
    record_audit_event(
        db,
        actor_user_id=auth.user.id,
        action="ADMIN_VIEWED_USER_PASSWORD",
        resource_type="user",
        resource_id=str(target.id),
        metadata={"target_email": target.email, "has_password": recovered is not None},
        ip_address=extract_client_ip(request),
    )
    db.commit()
    return AdminUserPasswordResponse(
        user_id=target.id,
        email=target.email,
        password=recovered,
        has_password=recovered is not None,
    )


@router.delete(
    "/users/{user_id}",
    response_model=AdminUserDeleteResponse,
    dependencies=[Depends(require_csrf)],
)
def admin_delete_user(
    user_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
    redis_client: Any | None = Depends(get_redis),
    ws_manager: WebSocketManager | None = Depends(get_ws_manager),
) -> AdminUserDeleteResponse:
    """Permanently delete a non-self user account and clean up all dependent tenant data."""
    if user_id == auth.user.id:
        raise APIError(
            status_code=400,
            code="CANNOT_DELETE_SELF",
            message="Administrators cannot delete their own signed-in account.",
        )

    target = db.execute(
        select(User).options(joinedload(User.role)).where(User.id == user_id)
    ).scalar_one_or_none()
    if target is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="User not found.")

    if target.role.code in {"admin", "super_admin"} and auth.role_code != "super_admin":
        raise APIError(
            status_code=403,
            code="FORBIDDEN",
            message="Only Super Admins can delete Admin or Super Admin accounts.",
        )

    deleted_email = target.email
    deleted_role = target.role.code
    revoke_user_sessions(
        db,
        redis_client=redis_client,
        ws_manager=ws_manager,
        target_user_id=target.id,
        actor_user_id=auth.user.id,
        action="ADMIN_DELETE_SESSION_REVOKED",
        reason="Your account has been removed by an administrator.",
        revoked_by="admin",
        ip_address=extract_client_ip(request),
    )

    # Clear dependent records in FK dependency order
    db.execute(delete(Payment).where(Payment.user_id == target.id))
    db.execute(delete(Subscription).where(Subscription.user_id == target.id))
    watchlist_ids = list(
        db.execute(select(Watchlist.id).where(Watchlist.user_id == target.id)).scalars().all()
    )
    if watchlist_ids:
        db.execute(delete(WatchlistItem).where(WatchlistItem.watchlist_id.in_(watchlist_ids)))
    db.execute(delete(Watchlist).where(Watchlist.user_id == target.id))
    db.execute(delete(UserPreference).where(UserPreference.user_id == target.id))
    db.execute(delete(NotificationPreference).where(NotificationPreference.user_id == target.id))
    db.execute(delete(UserTradingJournal).where(UserTradingJournal.user_id == target.id))
    db.execute(delete(Alert).where(Alert.user_id == target.id))
    db.execute(delete(Notification).where(Notification.user_id == target.id))
    db.execute(delete(PasswordResetToken).where(PasswordResetToken.user_id == target.id))
    db.execute(delete(Session).where(Session.user_id == target.id))
    db.execute(delete(SystemSetting).where(SystemSetting.key == pw_vault_setting_key(target.id)))

    db.execute(update(AuditLog).where(AuditLog.actor_user_id == target.id).values(actor_user_id=None))
    db.execute(
        update(Session).where(Session.revoked_by_user_id == target.id).values(revoked_by_user_id=None)
    )
    db.execute(
        update(SystemSetting).where(SystemSetting.updated_by_user_id == target.id).values(updated_by_user_id=None)
    )

    db.delete(target)
    record_audit_event(
        db,
        actor_user_id=auth.user.id,
        action="ADMIN_USER_DELETED",
        resource_type="user",
        resource_id=str(user_id),
        metadata={"deleted_email": deleted_email, "deleted_role": deleted_role},
        ip_address=extract_client_ip(request),
    )
    db.commit()

    return AdminUserDeleteResponse(
        user_id=user_id,
        deleted_email=deleted_email,
        message=f"User {deleted_email} permanently deleted.",
    )


@router.get("/audit-logs", response_model=list[AuditLogResponse])
def admin_list_audit_logs(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    action: str | None = Query(default=None),
    _auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
) -> list[AuditLogResponse]:
    """Query immutable admin and security audit log entries."""
    stmt = select(AuditLog).order_by(AuditLog.created_at.desc()).limit(limit).offset(offset)
    if action:
        stmt = stmt.where(AuditLog.action == action)
    rows = list(db.execute(stmt).scalars().all())
    return [
        AuditLogResponse(
            id=row.id,
            actor_user_id=row.actor_user_id,
            action=row.action,
            resource_type=row.resource_type,
            resource_id=row.resource_id,
            metadata=dict(row.metadata_json or {}),
            ip_address=str(row.ip_address) if row.ip_address is not None else None,
            created_at=row.created_at,
        )
        for row in rows
    ]


@router.get("/providers/status")
def admin_provider_status(
    request: Request,
    _auth: AuthContext = Depends(ADMIN_ONLY),
) -> dict[str, Any]:
    """Inspect market data provider health, licensing status, latency, and daily API calls."""
    providers = getattr(request.app.state, "market_providers", {})
    monitor = getattr(request.app.state, "provider_health_monitor", None)
    return {
        "configured_providers": {
            mkt.value: prov.health_check() for mkt, prov in providers.items()
        },
        "telemetry": monitor.snapshot() if monitor is not None else [],
    }


@router.post(
    "/kill-switch",
    response_model=KillSwitchResponse,
    dependencies=[Depends(require_csrf)],
)
def admin_toggle_kill_switch(
    payload: KillSwitchUpdateRequest,
    request: Request,
    auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
    redis_client: Any | None = Depends(get_redis),
) -> KillSwitchResponse:
    """Toggle Global Emergency Kill Switch (halts automated analysis without deleting any data; audited)."""
    enabled = update_kill_switch(
        db,
        redis_client=redis_client,
        enabled=payload.enabled,
        actor_user_id=auth.user.id,
        reason=payload.reason,
        ip_address=extract_client_ip(request),
    )
    msg = (
        "Global Emergency Kill Switch ENABLED: automated scans and signal publishing halted; historical data preserved."
        if enabled
        else "Global Emergency Kill Switch DISABLED: automated market workflows resumed."
    )
    return KillSwitchResponse(enabled=enabled, reason=payload.reason, message=msg)


@router.get("/workflows")
def admin_list_workflows(
    request: Request,
    _auth: AuthContext = Depends(ADMIN_ONLY),
) -> dict[str, Any]:
    """Inspect recent workflow_runs and per-skill execution telemetry."""
    hub: SignalsEngineHub = request.app.state.signals_hub
    return {
        "total": len(hub.workflow_reports),
        "workflows": [
            {
                **r.summary(),
                "idempotency_key": r.idempotency_key,
                "triggered_by": r.triggered_by,
                "started_at_utc": r.started_at_utc,
                "finished_at_utc": r.finished_at_utc,
                "error_message": r.error_message,
                "skill_runs": [
                    {
                        "id": sr.id,
                        "skill_name": sr.skill_name,
                        "status": sr.status,
                        "retry_count": sr.retry_count,
                        "duration_ms": sr.duration_ms,
                        "error_trace": sr.error_trace,
                    }
                    for sr in r.skill_runs
                ],
            }
            for r in hub.workflow_reports[:25]
        ],
    }


@router.post(
    "/workflows/trigger",
    dependencies=[Depends(require_csrf)],
)
def admin_trigger_workflow(
    payload: ManualWorkflowTriggerRequest,
    request: Request,
    _auth: AuthContext = Depends(ADMIN_ONLY),
    db: DbSession = Depends(get_db),
    redis_client: Any | None = Depends(get_redis),
    ws_manager: WebSocketManager | None = Depends(get_ws_manager),
) -> dict[str, Any]:
    """Manually trigger an India or US market DAG workflow (honors Kill Switch)."""
    hub: SignalsEngineHub = request.app.state.signals_hub
    mkt = MarketCode(payload.market_code)
    provider = request.app.state.market_providers[mkt]
    kill_active = read_kill_switch(db, redis_client)
    report = hub.run_market_workflow(
        market_code=mkt,
        provider=provider,
        mode=payload.mode,
        triggered_by="admin_manual",
        kill_switch_active=kill_active,
        force_duplicate=True,
    )
    if report.status == "SUCCEEDED" and report.published_signals:
        notify_all_active_users_of_signals(
            db,
            signals=report.published_signals,
            ws_manager=ws_manager,
        )
    return report.summary()
