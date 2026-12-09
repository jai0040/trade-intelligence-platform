"""Subscription entitlement evaluation and plan listing service (Phase 9 payment-ready)."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession, joinedload

from database.models.billing import Subscription, SubscriptionPlan

ADMIN_ROLES = frozenset({"super_admin", "admin"})
VALID_MARKETS = ("IN", "US")


@dataclass(frozen=True)
class UserEntitlement:
    subscription_status: str
    entitled_markets: list[str]
    is_entitled: bool
    subscription: Subscription | None = None
    plan_code: str | None = None
    plan_name: str | None = None
    plan_tier: str = "regular"
    restricted_nav: tuple[str, ...] = ("opportunities", "order-block", "pro-desk")
    feature_access: dict[str, bool] = field(
        default_factory=lambda: {
            "trading_opportunities": False,
            "order_flow_zones": False,
            "pro_zone_desk": False,
        }
    )


def resolve_plan_access(
    plan: SubscriptionPlan | None,
    *,
    role_code: str,
    is_entitled: bool,
) -> tuple[str, tuple[str, ...], dict[str, bool]]:
    """Resolve feature access & restricted sidebar items for the authenticated role/plan.

    Subscription feature restrictions apply exclusively to subscriber accounts;
    Admin and Super Admin accounts retain full access regardless of plan assignment.
    """
    if role_code in ADMIN_ROLES:
        return (
            "admin",
            (),
            {
                "trading_opportunities": True,
                "order_flow_zones": True,
                "pro_zone_desk": True,
            },
        )

    if not is_entitled or plan is None:
        return (
            "regular",
            ("opportunities", "order-block", "pro-desk"),
            {
                "trading_opportunities": False,
                "order_flow_zones": False,
                "pro_zone_desk": False,
            },
        )

    features = dict(plan.features or {})
    code_lower = (plan.code or "").lower()

    if any(
        k in features for k in ("trading_opportunities", "order_flow_zones", "pro_zone_desk")
    ):
        can_opp = bool(features.get("trading_opportunities", False))
        can_ob = bool(features.get("order_flow_zones", False))
        can_pro = bool(features.get("pro_zone_desk", False))
        tier = str(features.get("tier") or ("pro" if (can_ob and can_pro) else "plus" if can_opp else "regular"))
    elif "regular" in code_lower:
        tier, can_opp, can_ob, can_pro = "regular", False, False, False
    elif "plus" in code_lower:
        tier, can_opp, can_ob, can_pro = "plus", True, False, False
    else:
        tier, can_opp, can_ob, can_pro = "pro", True, True, True

    restricted: list[str] = []
    if not can_opp:
        restricted.append("opportunities")
    if not can_ob:
        restricted.append("order-block")
    if not can_pro:
        restricted.append("pro-desk")

    return (
        tier,
        tuple(restricted),
        {
            "trading_opportunities": can_opp,
            "order_flow_zones": can_ob,
            "pro_zone_desk": can_pro,
        },
    )


def _ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def get_user_entitlement(
    db: DbSession,
    *,
    user_id: uuid.UUID,
    role_code: str,
    now: datetime | None = None,
) -> UserEntitlement:
    """Compute a user's authoritative subscription status and entitled markets.

    Privileged platform administrators receive read access to both markets while
    retaining any underlying subscription record if present.
    """
    current_time = now or datetime.now(timezone.utc)

    stmt = (
        select(Subscription)
        .options(joinedload(Subscription.plan))
        .where(Subscription.user_id == user_id)
        .order_by(Subscription.updated_at.desc(), Subscription.created_at.desc())
        .limit(1)
    )
    latest = db.execute(stmt).scalar_one_or_none()

    def _build(
        sub_status: str,
        markets: list[str],
        entitled_flag: bool,
        sub_obj: Subscription | None,
    ) -> UserEntitlement:
        plan_obj = sub_obj.plan if sub_obj is not None else None
        tier, restricted, f_access = resolve_plan_access(
            plan_obj, role_code=role_code, is_entitled=entitled_flag
        )
        return UserEntitlement(
            subscription_status=sub_status,
            entitled_markets=markets,
            is_entitled=entitled_flag,
            subscription=sub_obj,
            plan_code=plan_obj.code if plan_obj is not None else None,
            plan_name=plan_obj.name if plan_obj is not None else None,
            plan_tier=tier,
            restricted_nav=restricted,
            feature_access=f_access,
        )

    if role_code in ADMIN_ROLES:
        return _build("active", list(VALID_MARKETS), True, latest)

    if latest is None:
        return _build("none", [], False, None)

    raw_status = (latest.status or "none").lower()
    period_end = _ensure_utc(latest.current_period_end)
    grace_until = _ensure_utc(latest.grace_until)
    plan_markets = [
        str(m).upper()
        for m in (latest.plan.entitled_markets if latest.plan else [])
        if str(m).upper() in VALID_MARKETS
    ]

    if raw_status in {"active", "trialing"}:
        if period_end is None or period_end > current_time:
            return _build(raw_status, plan_markets, bool(plan_markets), latest)
        if grace_until is not None and grace_until > current_time:
            return _build("past_due", plan_markets, bool(plan_markets), latest)
        return _build("expired", [], False, latest)

    if raw_status == "past_due":
        if grace_until is not None and grace_until > current_time:
            return _build("past_due", plan_markets, bool(plan_markets), latest)
        return _build("expired", [], False, latest)

    if raw_status == "cancelled":
        if period_end is not None and period_end > current_time:
            return _build("cancelled", plan_markets, bool(plan_markets), latest)
        return _build("expired", [], False, latest)

    normalized = raw_status if raw_status in {"expired", "none"} else "none"
    return _build(normalized, [], False, latest)


def list_active_plans(db: DbSession) -> list[SubscriptionPlan]:
    """Return active public subscription plans ordered by currency and price."""
    stmt = (
        select(SubscriptionPlan)
        .where(SubscriptionPlan.is_active.is_(True))
        .order_by(SubscriptionPlan.currency.asc(), SubscriptionPlan.price_amount.asc())
    )
    return list(db.execute(stmt).scalars().all())


def sync_default_plans(db: DbSession) -> None:
    """Idempotently upsert REGULAR/PLUS/PRO plans and deactivate legacy seeded placeholders."""
    from database.seeds.seed_initial import LEGACY_DEACTIVATED_PLAN_CODES, PLANS_SEED

    for item in PLANS_SEED:
        existing = db.scalar(select(SubscriptionPlan).where(SubscriptionPlan.code == item["code"]))
        if existing is None:
            db.add(SubscriptionPlan(**item, is_active=True))
        else:
            existing.name = str(item["name"])
            existing.description = str(item["description"])
            existing.currency = str(item["currency"])
            existing.price_amount = item["price_amount"]
            existing.billing_interval = str(item["billing_interval"])
            existing.grace_period_days = int(item["grace_period_days"])
            existing.entitled_markets = list(item["entitled_markets"])
            existing.features = dict(item["features"])
            existing.is_active = True

    for legacy_code in LEGACY_DEACTIVATED_PLAN_CODES:
        legacy = db.scalar(select(SubscriptionPlan).where(SubscriptionPlan.code == legacy_code))
        if legacy is not None and legacy.is_active:
            legacy.is_active = False

    db.commit()
