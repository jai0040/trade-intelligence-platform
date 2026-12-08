"""Idempotent initial database seed script.

Seeds:
- RBAC roles: super_admin, admin, subscriber
- Markets: IN (INR, Asia/Kolkata), US (USD, America/New_York)
- Exchanges: NSE, BSE, NASDAQ, NYSE
- Global system_settings (kill_switch_enabled=false, trading_mode=SIGNALS_ONLY)
- Default Super Admin-editable subscription plans (INR & USD)

Usage:
    python -m database.seeds.seed_initial
"""

from __future__ import annotations

from datetime import time
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from database.models import Exchange, Market, Role, SubscriptionPlan, SystemSetting
from database.session import build_engine, build_session_factory


ROLES_SEED = [
    {
        "code": "super_admin",
        "name": "Super Administrator",
        "permissions": {"admin": True, "kill_switch": True, "manage_plans": True, "revoke_sessions": True},
    },
    {
        "code": "admin",
        "name": "Platform Administrator",
        "permissions": {"admin": True, "kill_switch": False, "manage_plans": False, "revoke_sessions": True},
    },
    {
        "code": "subscriber",
        "name": "Subscriber",
        "permissions": {"admin": False, "read_signals": True, "workspace": True},
    },
]

MARKETS_SEED = [
    {"code": "IN", "name": "Indian Equity Market", "currency": "INR", "timezone": "Asia/Kolkata"},
    {"code": "US", "name": "US Equity Market", "currency": "USD", "timezone": "America/New_York"},
]

EXCHANGES_SEED = [
    {
        "market_code": "IN",
        "code": "NSE",
        "mic_code": "XNSE",
        "name": "National Stock Exchange of India",
        "regular_open_local": time(9, 15),
        "regular_close_local": time(15, 30),
        "session_5m_bars": 75,
    },
    {
        "market_code": "IN",
        "code": "BSE",
        "mic_code": "XBOM",
        "name": "BSE Limited (Bombay Stock Exchange)",
        "regular_open_local": time(9, 15),
        "regular_close_local": time(15, 30),
        "session_5m_bars": 75,
    },
    {
        "market_code": "US",
        "code": "NASDAQ",
        "mic_code": "XNAS",
        "name": "Nasdaq Stock Market",
        "regular_open_local": time(9, 30),
        "regular_close_local": time(16, 0),
        "session_5m_bars": 78,
    },
    {
        "market_code": "US",
        "code": "NYSE",
        "mic_code": "XNYS",
        "name": "New York Stock Exchange",
        "regular_open_local": time(9, 30),
        "regular_close_local": time(16, 0),
        "session_5m_bars": 78,
    },
]

SYSTEM_SETTINGS_SEED = {
    "kill_switch_enabled": {"enabled": False, "reason": "Initial default state"},
    "trading_mode": {"mode": "SIGNALS_ONLY", "live_execution_allowed": False},
    "freshness_thresholds": {
        "quote_stale_threshold_seconds": 900,
        "signal_stale_threshold_seconds": 300,
    },
}

PLANS_SEED = [
    {
        "code": "regular_beginner_inr",
        "name": "REGULAR (Beginner)",
        "description": "Essential market suite: Dashboard, India Market, Market Overview, Stock Scanner, Charts, Portfolio, Journal, Performance, News & Notifications.",
        "currency": "INR",
        "price_amount": Decimal("199.00"),
        "billing_interval": "monthly",
        "grace_period_days": 3,
        "entitled_markets": ["IN"],
        "features": {
            "tier": "regular",
            "badge": "Beginner",
            "trading_opportunities": False,
            "order_flow_zones": False,
            "pro_zone_desk": False,
            "restricted_nav": ["opportunities", "order-block", "pro-desk"],
            "max_watchlists": 5,
        },
    },
    {
        "code": "plus_popular_inr",
        "name": "PLUS (Most Popular)",
        "description": "Everything in REGULAR plus live Trading Opportunities and high-conviction signal setups.",
        "currency": "INR",
        "price_amount": Decimal("499.00"),
        "billing_interval": "monthly",
        "grace_period_days": 3,
        "entitled_markets": ["IN"],
        "features": {
            "tier": "plus",
            "badge": "Most Popular",
            "trading_opportunities": True,
            "order_flow_zones": False,
            "pro_zone_desk": False,
            "restricted_nav": ["order-block", "pro-desk"],
            "max_watchlists": 15,
        },
    },
    {
        "code": "pro_premium_inr",
        "name": "PRO (Premium)",
        "description": "Full institutional intelligence: Trading Opportunities, Live Order Flow & Zones, Pro Zone & AI Desk + Backtest Lab.",
        "currency": "INR",
        "price_amount": Decimal("699.00"),
        "billing_interval": "monthly",
        "grace_period_days": 3,
        "entitled_markets": ["IN"],
        "features": {
            "tier": "pro",
            "badge": "Premium",
            "trading_opportunities": True,
            "order_flow_zones": True,
            "pro_zone_desk": True,
            "restricted_nav": [],
            "max_watchlists": 30,
        },
    },
]

LEGACY_DEACTIVATED_PLAN_CODES = (
    "india_pro_monthly_inr",
    "us_pro_monthly_usd",
    "global_all_markets_monthly_inr",
    "global_all_markets_monthly_usd",
)


def seed_all(db: Session) -> dict[str, int]:
    inserted = {"roles": 0, "markets": 0, "exchanges": 0, "settings": 0, "plans": 0}

    for item in ROLES_SEED:
        if db.scalar(select(Role).where(Role.code == item["code"])) is None:
            db.add(Role(**item))
            inserted["roles"] += 1

    market_map: dict[str, Market] = {}
    for item in MARKETS_SEED:
        existing = db.scalar(select(Market).where(Market.code == item["code"]))
        if existing is None:
            existing = Market(**item)
            db.add(existing)
            db.flush()
            inserted["markets"] += 1
        market_map[item["code"]] = existing

    for item in EXCHANGES_SEED:
        if db.scalar(select(Exchange).where(Exchange.code == item["code"])) is None:
            data = {k: v for k, v in item.items() if k != "market_code"}
            db.add(Exchange(market_id=market_map[item["market_code"]].id, **data))
            inserted["exchanges"] += 1

    for key, value in SYSTEM_SETTINGS_SEED.items():
        if db.get(SystemSetting, key) is None:
            db.add(SystemSetting(key=key, value=value))
            inserted["settings"] += 1

    for item in PLANS_SEED:
        existing_plan = db.scalar(select(SubscriptionPlan).where(SubscriptionPlan.code == item["code"]))
        if existing_plan is None:
            db.add(SubscriptionPlan(**item, is_active=True))
            inserted["plans"] += 1
        else:
            existing_plan.name = item["name"]
            existing_plan.description = item["description"]
            existing_plan.currency = item["currency"]
            existing_plan.price_amount = item["price_amount"]
            existing_plan.billing_interval = item["billing_interval"]
            existing_plan.grace_period_days = item["grace_period_days"]
            existing_plan.entitled_markets = list(item["entitled_markets"])
            existing_plan.features = dict(item["features"])
            existing_plan.is_active = True

    for legacy_code in LEGACY_DEACTIVATED_PLAN_CODES:
        legacy_plan = db.scalar(select(SubscriptionPlan).where(SubscriptionPlan.code == legacy_code))
        if legacy_plan is not None:
            legacy_plan.is_active = False

    db.commit()
    return inserted


def main() -> None:
    engine = build_engine()
    session_factory = build_session_factory(engine)
    with session_factory() as db:
        result = seed_all(db)
    print(f"Seed complete (idempotent): {result}")


if __name__ == "__main__":
    main()
