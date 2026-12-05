"""Strictly user_id-isolated Notifications, Price Alerts, & Preferences REST API router."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session as DbSession

from app.authentication.dependencies import (
    AuthContext,
    get_current_auth,
    get_db,
    get_ws_manager,
    require_csrf,
)
from app.core.errors import APIError
from app.notifications.schemas import (
    AlertEvaluateResponse,
    NotificationListResponse,
    NotificationPreferencesResponse,
    NotificationPreferencesUpdateRequest,
    NotificationResponse,
    PriceAlertCreateRequest,
    PriceAlertResponse,
)
from app.notifications.service import (
    create_user_alert,
    delete_user_alert,
    dispatch_user_notification,
    evaluate_user_alerts,
    get_or_create_preferences,
    list_user_alerts,
    sync_signal_notifications_for_user,
)
from app.realtime.ws_manager import WebSocketManager
from database.models.workspace import Notification, NotificationPreference

router = APIRouter(prefix="/notifications", tags=["notifications"])


def _serialize_notification(row: Notification) -> NotificationResponse:
    return NotificationResponse(
        id=row.id,
        category=row.category,
        title=row.title,
        body=row.body,
        payload=dict(row.payload or {}),
        is_read=row.is_read,
        read_at_utc=row.read_at_utc,
        created_at_utc=row.created_at_utc,
    )


def _serialize_pref(pref: NotificationPreference) -> NotificationPreferencesResponse:
    return NotificationPreferencesResponse(
        in_app_enabled=pref.in_app_enabled,
        browser_push_enabled=pref.browser_push_enabled,
        email_enabled=pref.email_enabled,
        notify_new_signals=pref.notify_new_signals,
        notify_entry_hit=pref.notify_entry_hit,
        notify_target_hit=pref.notify_target_hit,
        notify_stop_hit=pref.notify_stop_hit,
        notify_signal_expiry=pref.notify_signal_expiry,
        notify_market_news=pref.notify_market_news,
        notify_market_reports=pref.notify_market_reports,
        market_filter=pref.market_filter,
        quiet_hours_json=dict(pref.quiet_hours_json or {}),
        updated_at=pref.updated_at,
    )


@router.get("", response_model=NotificationListResponse)
def list_my_notifications(
    request: Request,
    unread_only: bool = Query(default=False),
    category: str | None = Query(default=None),
    limit: int = Query(default=40, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
    ws_manager: WebSocketManager | None = Depends(get_ws_manager),
) -> NotificationListResponse:
    """List current user's notifications after syncing latest signals and active price alerts."""
    hub = getattr(request.app.state, "signals_hub", None)
    providers = getattr(request.app.state, "market_providers", None)
    if hub is not None:
        try:
            sync_signal_notifications_for_user(
                db,
                user_id=auth.user.id,
                role_code=auth.role_code,
                entitled_markets=auth.entitled_markets,
                signals=hub.list_published_signals(market="ALL"),
                ws_manager=ws_manager,
            )
        except Exception:
            pass
    if providers is not None:
        try:
            evaluate_user_alerts(db, user_id=auth.user.id, providers=providers, ws_manager=ws_manager)
        except Exception:
            pass

    base_filter = [Notification.user_id == auth.user.id]
    unread_count = int(
        db.execute(
            select(func.count(Notification.id)).where(
                Notification.user_id == auth.user.id,
                Notification.is_read.is_(False),
            )
        ).scalar_one()
    )
    if unread_only:
        base_filter.append(Notification.is_read.is_(False))
    if category and category.upper() != "ALL":
        base_filter.append(Notification.category == category.upper())

    total = int(
        db.execute(select(func.count(Notification.id)).where(*base_filter)).scalar_one()
    )
    rows = list(
        db.execute(
            select(Notification)
            .where(*base_filter)
            .order_by(Notification.created_at_utc.desc())
            .limit(limit)
            .offset(offset)
        )
        .scalars()
        .all()
    )
    return NotificationListResponse(
        unread_count=unread_count,
        total=total,
        items=[_serialize_notification(r) for r in rows],
    )


@router.post(
    "/{notification_id}/read",
    response_model=NotificationResponse,
    dependencies=[Depends(require_csrf)],
)
def mark_notification_read(
    notification_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> NotificationResponse:
    """Mark a single notification owned by the current user as read."""
    row = db.execute(
        select(Notification).where(
            Notification.id == notification_id,
            Notification.user_id == auth.user.id,
        )
    ).scalar_one_or_none()
    if row is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="Notification not found.")

    if not row.is_read:
        row.is_read = True
        row.read_at_utc = datetime.now(timezone.utc)
        db.commit()
        db.refresh(row)
    return _serialize_notification(row)


@router.post("/read-all", dependencies=[Depends(require_csrf)])
def mark_all_notifications_read(
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> dict[str, int]:
    """Mark all unread notifications for the current user as read."""
    now = datetime.now(timezone.utc)
    result = db.execute(
        update(Notification)
        .where(Notification.user_id == auth.user.id, Notification.is_read.is_(False))
        .values(is_read=True, read_at_utc=now)
    )
    db.commit()
    return {"marked_read": int(result.rowcount or 0)}


@router.delete(
    "/{notification_id}",
    status_code=204,
    dependencies=[Depends(require_csrf)],
)
def delete_notification(
    notification_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> Response:
    """Delete a single notification owned by the current user."""
    row = db.execute(
        select(Notification).where(
            Notification.id == notification_id,
            Notification.user_id == auth.user.id,
        )
    ).scalar_one_or_none()
    if row is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="Notification not found.")
    db.delete(row)
    db.commit()
    return Response(status_code=204)


@router.delete("", dependencies=[Depends(require_csrf)])
def clear_notifications(
    read_only: bool = Query(default=True),
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> dict[str, int]:
    """Clear read (default) or all notifications for the current user."""
    stmt = delete(Notification).where(Notification.user_id == auth.user.id)
    if read_only:
        stmt = stmt.where(Notification.is_read.is_(True))
    res = db.execute(stmt)
    db.commit()
    return {"deleted": int(res.rowcount or 0)}


@router.post(
    "/test",
    response_model=NotificationResponse,
    status_code=201,
    dependencies=[Depends(require_csrf)],
)
def send_test_notification(
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
    ws_manager: WebSocketManager | None = Depends(get_ws_manager),
) -> NotificationResponse:
    """Trigger an immediate test notification across In-App WebSocket and Browser Push."""
    now = datetime.now(timezone.utc)
    row = dispatch_user_notification(
        db,
        user_id=auth.user.id,
        category="SYSTEM",
        title="Test Alert — Real-Time Pipeline Verified",
        body="Notifications & WebSocket alert stream are working properly in Signals-Only mode.",
        dedupe_key=f"test:{now.timestamp()}",
        payload={"test": True},
        respect_preferences=False,
        ws_manager=ws_manager,
        commit=True,
    )
    if row is None:
        raise APIError(status_code=500, code="INTERNAL_ERROR", message="Failed to create test alert.")
    return _serialize_notification(row)


@router.get("/alerts", response_model=list[PriceAlertResponse])
def get_my_price_alerts(
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> list[PriceAlertResponse]:
    """List current user's custom stock price alerts with live LTP comparison."""
    rows = list_user_alerts(
        db,
        user_id=auth.user.id,
        providers=getattr(request.app.state, "market_providers", None),
    )
    return [PriceAlertResponse(**r) for r in rows]


@router.post(
    "/alerts",
    response_model=PriceAlertResponse,
    status_code=201,
    dependencies=[Depends(require_csrf)],
)
def create_my_price_alert(
    payload: PriceAlertCreateRequest,
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> PriceAlertResponse:
    """Create a custom price above/below alert for any Indian NSE equity."""
    created = create_user_alert(
        db,
        user_id=auth.user.id,
        instrument_identifier=payload.instrument_id,
        rule_type=payload.rule_type,
        threshold_value=payload.threshold_value,
        rearm=payload.rearm,
        providers=getattr(request.app.state, "market_providers", None),
    )
    return PriceAlertResponse(**created)


@router.delete(
    "/alerts/{alert_id}",
    status_code=204,
    dependencies=[Depends(require_csrf)],
)
def delete_my_price_alert(
    alert_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> Response:
    """Delete a custom price alert owned by the current user."""
    delete_user_alert(db, user_id=auth.user.id, alert_id=alert_id)
    return Response(status_code=204)


@router.post(
    "/alerts/evaluate",
    response_model=AlertEvaluateResponse,
    dependencies=[Depends(require_csrf)],
)
def evaluate_my_price_alerts(
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
    ws_manager: WebSocketManager | None = Depends(get_ws_manager),
) -> AlertEvaluateResponse:
    """Manually evaluate active price alerts and sync recent signals into Notifications."""
    hub = getattr(request.app.state, "signals_hub", None)
    signals_synced = 0
    if hub is not None:
        signals_synced = sync_signal_notifications_for_user(
            db,
            user_id=auth.user.id,
            role_code=auth.role_code,
            entitled_markets=auth.entitled_markets,
            signals=hub.list_published_signals(market="ALL"),
            ws_manager=ws_manager,
        )
    triggered = evaluate_user_alerts(
        db,
        user_id=auth.user.id,
        providers=getattr(request.app.state, "market_providers", None),
        ws_manager=ws_manager,
    )
    return AlertEvaluateResponse(alerts_triggered=triggered, signals_synced=signals_synced)


@router.get("/preferences", response_model=NotificationPreferencesResponse)
def get_notification_preferences(
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> NotificationPreferencesResponse:
    """Return current user's notification channel and event preferences."""
    pref = get_or_create_preferences(db, auth.user.id)
    db.commit()
    db.refresh(pref)
    return _serialize_pref(pref)


@router.patch(
    "/preferences",
    response_model=NotificationPreferencesResponse,
    dependencies=[Depends(require_csrf)],
)
def update_notification_preferences(
    payload: NotificationPreferencesUpdateRequest,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> NotificationPreferencesResponse:
    """Update current user's notification preferences."""
    pref = get_or_create_preferences(db, auth.user.id)
    for key, val in payload.model_dump(exclude_unset=True).items():
        if val is not None:
            setattr(pref, key, val)

    db.commit()
    db.refresh(pref)
    return _serialize_pref(pref)
