"""User-isolated notifications dispatch, signal alert sync, and live price alert engine."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as DbSession

from app.core.errors import APIError
from app.markets.service import (
    fetch_live_quotes_for_sql_instruments,
    resolve_or_provision_sql_instrument,
)
from app.realtime.ws_manager import WebSocketManager
from app.subscriptions.service import get_user_entitlement
from database.models.identity import User
from database.models.markets import Instrument
from database.models.workspace import Alert, Notification, NotificationPreference
from domain.models import MarketCode

_PREF_FLAG_BY_CATEGORY = {
    "NEW_SIGNAL": "notify_new_signals",
    "ENTRY_HIT": "notify_entry_hit",
    "TARGET_HIT": "notify_target_hit",
    "STOP_HIT": "notify_stop_hit",
    "SIGNAL_EXPIRY": "notify_signal_expiry",
    "MARKET_NEWS": "notify_market_news",
    "MARKET_REPORT": "notify_market_reports",
}


def get_or_create_preferences(db: DbSession, user_id: uuid.UUID) -> NotificationPreference:
    pref = db.execute(
        select(NotificationPreference).where(NotificationPreference.user_id == user_id)
    ).scalar_one_or_none()
    if pref is None:
        pref = NotificationPreference(user_id=user_id)
        db.add(pref)
        db.flush()
    return pref


def _should_deliver_category(
    pref: NotificationPreference, category: str, market_code: str | None = None
) -> bool:
    if not pref.in_app_enabled:
        return False
    flag_name = _PREF_FLAG_BY_CATEGORY.get(category)
    if flag_name is not None and not bool(getattr(pref, flag_name, True)):
        return False
    if (
        market_code
        and pref.market_filter in {"IN", "US"}
        and market_code.upper() != pref.market_filter
    ):
        return False
    return True


def _push_ws_notification(
    ws_manager: WebSocketManager | None, row: Notification
) -> None:
    if ws_manager is None:
        return
    try:
        ws_manager.push_user_event(
            row.user_id,
            {
                "event_id": str(row.id),
                "type": "notification.created",
                "timestamp_utc": row.created_at_utc.isoformat(),
                "payload": {
                    "id": str(row.id),
                    "category": row.category,
                    "title": row.title,
                    "body": row.body,
                    "payload": dict(row.payload or {}),
                },
            },
        )
    except Exception:
        pass


def dispatch_user_notification(
    db: DbSession,
    *,
    user_id: uuid.UUID,
    category: str,
    title: str,
    body: str,
    dedupe_key: str,
    payload: dict[str, Any] | None = None,
    market_code: str | None = None,
    respect_preferences: bool = True,
    ws_manager: WebSocketManager | None = None,
    commit: bool = True,
) -> Notification | None:
    """Persist an idempotent in-app notification and push it via WebSocket."""
    if respect_preferences:
        pref = get_or_create_preferences(db, user_id)
        if not _should_deliver_category(pref, category, market_code):
            return None

    existing = db.execute(
        select(Notification).where(
            Notification.user_id == user_id,
            Notification.dedupe_key == dedupe_key,
        )
    ).scalar_one_or_none()
    if existing is not None:
        return None

    row = Notification(
        user_id=user_id,
        category=category,
        title=title[:160],
        body=body,
        payload=dict(payload or {}),
        dedupe_key=dedupe_key[:128],
        channel_status={"in_app": "delivered"},
        is_read=False,
    )
    db.add(row)
    try:
        if commit:
            db.commit()
            db.refresh(row)
        else:
            db.flush()
    except IntegrityError:
        db.rollback()
        return None

    _push_ws_notification(ws_manager, row)
    return row


def sync_signal_notifications_for_user(
    db: DbSession,
    *,
    user_id: uuid.UUID,
    role_code: str,
    entitled_markets: list[str],
    signals: list[dict[str, Any]],
    ws_manager: WebSocketManager | None = None,
) -> int:
    """Backfill/deliver notifications for risk-PASSED signals matching the user's market access."""
    if not signals:
        return 0
    pref = get_or_create_preferences(db, user_id)
    if not pref.in_app_enabled or not pref.notify_new_signals:
        return 0

    allowed = set(entitled_markets) if role_code not in {"super_admin", "admin"} else {"IN", "US"}
    created_count = 0
    # Notify on up to the 10 most recent published signals
    for sig in signals[:10]:
        mkt = str(sig.get("market_code") or "IN").upper()
        if mkt not in allowed:
            continue
        if pref.market_filter in {"IN", "US"} and mkt != pref.market_filter:
            continue

        sig_id = str(sig.get("id") or "")
        canon = sig.get("canonical_code") or sig.get("symbol") or "SIGNAL"
        sig_type = sig.get("signal_type") or "BUY"
        strategy = sig.get("strategy") or "setup"
        sym = "₹" if sig.get("currency") == "INR" else "$"
        entry = sig.get("entry_price")
        sl = sig.get("stop_loss")
        target = sig.get("target_price")
        score = sig.get("confidence_score")

        row = dispatch_user_notification(
            db,
            user_id=user_id,
            category="NEW_SIGNAL",
            title=f"{sig_type} Signal: {canon} ({strategy})",
            body=(
                f"Entry {sym}{entry} | Stop-Loss {sym}{sl} | Target {sym}{target} "
                f"| Quality Score: {score}/100 (Signals-Only)"
            ),
            dedupe_key=f"sig:{sig_id}:published",
            payload={
                "signal_id": sig_id,
                "canonical_code": canon,
                "symbol": sig.get("symbol"),
                "signal_type": sig_type,
                "market_code": mkt,
            },
            market_code=mkt,
            respect_preferences=False,
            ws_manager=ws_manager,
            commit=False,
        )
        if row is not None:
            created_count += 1

    if created_count > 0:
        db.commit()
    return created_count


def notify_all_active_users_of_signals(
    db: DbSession,
    *,
    signals: list[dict[str, Any]],
    ws_manager: WebSocketManager | None = None,
) -> int:
    """Broadcast newly published signals to all active entitled users respecting preferences."""
    if not signals:
        return 0
    users = list(
        db.execute(select(User).where(User.is_active.is_(True))).scalars().all()
    )
    total_sent = 0
    for u in users:
        role_code = u.role.code if getattr(u, "role", None) else "subscriber"
        ent = get_user_entitlement(db, user_id=u.id, role_code=role_code)
        if not ent.is_entitled:
            continue
        total_sent += sync_signal_notifications_for_user(
            db,
            user_id=u.id,
            role_code=role_code,
            entitled_markets=ent.entitled_markets,
            signals=signals,
            ws_manager=ws_manager,
        )
    return total_sent


def _fetch_live_prices(
    providers: dict[MarketCode, Any] | None,
    sql_instruments: dict[uuid.UUID, Instrument],
) -> dict[uuid.UUID, Decimal]:
    raw = fetch_live_quotes_for_sql_instruments(providers, sql_instruments)
    return {sql_id: vals[0] for sql_id, vals in raw.items()}


def serialize_alert(
    alert: Alert,
    inst_map: dict[uuid.UUID, Instrument],
    prices: dict[uuid.UUID, Decimal],
) -> dict[str, Any]:
    inst = inst_map.get(alert.instrument_id) if alert.instrument_id else None
    return {
        "id": alert.id,
        "instrument_id": alert.instrument_id,
        "symbol": inst.symbol if inst else None,
        "canonical_code": inst.canonical_code if inst else None,
        "company_name": inst.company_name if inst else None,
        "currency": inst.currency if inst else "INR",
        "rule_type": alert.rule_type,
        "threshold_value": alert.threshold_value,
        "last_price": prices.get(alert.instrument_id) if alert.instrument_id else None,
        "rearm": alert.rearm,
        "is_active": alert.is_active,
        "last_triggered_at_utc": alert.last_triggered_at_utc,
        "created_at": alert.created_at,
    }


def list_user_alerts(
    db: DbSession,
    *,
    user_id: uuid.UUID,
    providers: dict[MarketCode, Any] | None,
) -> list[dict[str, Any]]:
    alerts = list(
        db.execute(
            select(Alert)
            .where(Alert.user_id == user_id)
            .order_by(Alert.is_active.desc(), Alert.created_at.desc())
        )
        .scalars()
        .all()
    )
    inst_ids = list({a.instrument_id for a in alerts if a.instrument_id is not None})
    inst_map = {
        row.id: row
        for row in (
            db.execute(select(Instrument).where(Instrument.id.in_(inst_ids))).scalars().all()
            if inst_ids
            else []
        )
    }
    prices = _fetch_live_prices(providers, inst_map)
    return [serialize_alert(a, inst_map, prices) for a in alerts]


def create_user_alert(
    db: DbSession,
    *,
    user_id: uuid.UUID,
    instrument_identifier: str,
    rule_type: str,
    threshold_value: Decimal,
    rearm: bool,
    providers: dict[MarketCode, Any] | None,
) -> dict[str, Any]:
    inst = resolve_or_provision_sql_instrument(
        db, raw_identifier=instrument_identifier, providers=providers
    )
    alert = Alert(
        user_id=user_id,
        instrument_id=inst.id,
        rule_type=rule_type,
        threshold_value=threshold_value,
        rearm=rearm,
        is_active=True,
    )
    db.add(alert)
    db.commit()
    db.refresh(alert)

    inst_map = {inst.id: inst}
    prices = _fetch_live_prices(providers, inst_map)
    return serialize_alert(alert, inst_map, prices)


def delete_user_alert(db: DbSession, *, user_id: uuid.UUID, alert_id: uuid.UUID) -> None:
    alert = db.execute(
        select(Alert).where(Alert.id == alert_id, Alert.user_id == user_id)
    ).scalar_one_or_none()
    if alert is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="Price alert not found.")
    db.delete(alert)
    db.commit()


def evaluate_user_alerts(
    db: DbSession,
    *,
    user_id: uuid.UUID,
    providers: dict[MarketCode, Any] | None,
    ws_manager: WebSocketManager | None = None,
) -> int:
    """Evaluate user's active price alerts against live market quotes and trigger notifications."""
    alerts = list(
        db.execute(
            select(Alert).where(Alert.user_id == user_id, Alert.is_active.is_(True))
        )
        .scalars()
        .all()
    )
    if not alerts:
        return 0

    inst_ids = list({a.instrument_id for a in alerts if a.instrument_id is not None})
    if not inst_ids:
        return 0
    inst_map = {
        row.id: row
        for row in db.execute(select(Instrument).where(Instrument.id.in_(inst_ids))).scalars().all()
    }
    prices = _fetch_live_prices(providers, inst_map)
    if not prices:
        return 0

    now = datetime.now(timezone.utc)
    triggered_count = 0
    for alert in alerts:
        if alert.instrument_id is None or alert.threshold_value is None:
            continue
        inst = inst_map.get(alert.instrument_id)
        ltp = prices.get(alert.instrument_id)
        if inst is None or ltp is None:
            continue

        # Enforce 5-minute cooldown for re-armed repeating alerts
        if alert.last_triggered_at_utc is not None:
            last_ts = (
                alert.last_triggered_at_utc.replace(tzinfo=timezone.utc)
                if alert.last_triggered_at_utc.tzinfo is None
                else alert.last_triggered_at_utc
            )
            if (now - last_ts).total_seconds() < 300:
                continue

        hit = (
            (alert.rule_type == "PRICE_ABOVE" and ltp >= alert.threshold_value)
            or (alert.rule_type == "PRICE_BELOW" and ltp <= alert.threshold_value)
        )
        if not hit:
            continue

        sym = "₹" if inst.currency == "INR" else "$"
        direction = "crossed above" if alert.rule_type == "PRICE_ABOVE" else "dropped below"
        row = dispatch_user_notification(
            db,
            user_id=user_id,
            category="PRICE_ALERT",
            title=f"Price Alert: {inst.canonical_code} {direction} {sym}{alert.threshold_value:.2f}",
            body=f"{inst.company_name} live LTP is now {sym}{ltp:.2f} (Trigger: {sym}{alert.threshold_value:.2f}).",
            dedupe_key=f"alert:{alert.id}:{now.strftime('%Y%m%d%H%M')}",
            payload={
                "alert_id": str(alert.id),
                "canonical_code": inst.canonical_code,
                "symbol": inst.symbol,
                "ltp": str(ltp),
                "threshold": str(alert.threshold_value),
                "rule_type": alert.rule_type,
            },
            respect_preferences=False,
            ws_manager=ws_manager,
            commit=False,
        )
        if row is not None:
            alert.last_triggered_at_utc = now
            if not alert.rearm:
                alert.is_active = False
            triggered_count += 1

    if triggered_count > 0:
        db.commit()
    return triggered_count
