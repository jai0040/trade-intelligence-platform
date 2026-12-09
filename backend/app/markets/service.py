"""Market status, indices, instrument lookup, and bar retrieval service."""

from __future__ import annotations

import json
import threading
import time
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession

from adapters.base import CalendarOverride
from adapters.registry import get_market_adapter
from app.core.config import Settings
from app.core.errors import APIError
from data_providers.base import MarketDataProvider
from data_providers.freshness import (
    ProviderHealthMonitor,
    evaluate_quote_freshness,
    filter_completed_bars,
)
from domain.errors import ProviderUnavailableError
from domain.models import (
    AssetType,
    DataFreshnessReport,
    ExchangeCode,
    Instrument,
    MarketCode,
    ProviderHealthStatus,
)
from database.models.markets import (
    Exchange as DbExchange,
    Instrument as DbInstrument,
    Market as DbMarket,
    MarketCalendarOverride,
)
from database.models.signals import SystemSetting

INDEX_SYMBOLS_BY_MARKET: dict[MarketCode, set[str]] = {
    MarketCode.IN: {"NIFTY50", "SENSEX", "BANKNIFTY"},
    MarketCode.US: {"SPY", "QQQ", "DIA"},
}

_SHARED_CACHE_LOCK = threading.Lock()
_STATUS_RESPONSE_CACHE: dict[Any, tuple[float, Any]] = {}
_INDICES_RESPONSE_CACHE: dict[Any, tuple[float, Any]] = {}
_BARS_RESPONSE_CACHE: dict[Any, tuple[float, Any]] = {}
_PRO_ANALYTICS_CACHE: dict[Any, tuple[float, Any]] = {}
_CALENDAR_OVERRIDES_CACHE: dict[Any, tuple[float, list[CalendarOverride]]] = {}
_INFLIGHT_EVENTS: dict[Any, tuple[threading.Event, list[Any]]] = {}
_SHARED_WORK_EXECUTOR = ThreadPoolExecutor(max_workers=8, thread_name_prefix="mkt-svc")
_PRIORITY_CHART_LOCK = threading.Lock()
_PRIORITY_CHART_INFLIGHT = 0


def _enter_priority_chart() -> None:
    global _PRIORITY_CHART_INFLIGHT
    with _PRIORITY_CHART_LOCK:
        _PRIORITY_CHART_INFLIGHT += 1


def _exit_priority_chart() -> None:
    global _PRIORITY_CHART_INFLIGHT
    with _PRIORITY_CHART_LOCK:
        _PRIORITY_CHART_INFLIGHT = max(0, _PRIORITY_CHART_INFLIGHT - 1)


def _yield_if_chart_active(max_wait_sec: float = 8.0) -> None:
    waited = 0.0
    while waited < max_wait_sec:
        with _PRIORITY_CHART_LOCK:
            active = _PRIORITY_CHART_INFLIGHT > 0
        if not active:
            return
        time.sleep(0.25)
        waited += 0.25


def _single_flight_cached(
    cache: dict[Any, tuple[float, Any]],
    key: Any,
    *,
    ttl_sec: float,
    compute_fn: Any,
    stale_ttl_sec: float = 0.0,
    background_refresh: bool = False,
) -> Any:
    """Coalesce concurrent cache misses onto one compute call and optionally serve stale while refreshing."""
    now_ts = time.time()
    inflight: tuple[threading.Event, list[Any]] | None = None
    is_leader = False

    with _SHARED_CACHE_LOCK:
        cached = cache.get(key)
        if cached is not None:
            age = now_ts - cached[0]
            if age < ttl_sec:
                return cached[1]
            if background_refresh and age < stale_ttl_sec:
                if key not in _INFLIGHT_EVENTS:
                    ev_bg = threading.Event()
                    box_bg: list[Any] = []
                    _INFLIGHT_EVENTS[key] = (ev_bg, box_bg)

                    def _bg_worker() -> None:
                        try:
                            fresh = compute_fn()
                            with _SHARED_CACHE_LOCK:
                                cache[key] = (time.time(), fresh)
                                box_bg.append(("ok", fresh))
                                _INFLIGHT_EVENTS.pop(key, None)
                                ev_bg.set()
                        except Exception as exc_bg:
                            with _SHARED_CACHE_LOCK:
                                box_bg.append(("err", exc_bg))
                                _INFLIGHT_EVENTS.pop(key, None)
                                ev_bg.set()

                    _SHARED_WORK_EXECUTOR.submit(_bg_worker)
                return cached[1]

        existing = _INFLIGHT_EVENTS.get(key)
        if existing is not None:
            inflight = existing
        else:
            ev = threading.Event()
            box: list[Any] = []
            inflight = (ev, box)
            _INFLIGHT_EVENTS[key] = inflight
            is_leader = True

    if not is_leader:
        inflight[0].wait(timeout=25.0)
        if inflight[1]:
            status, payload = inflight[1][0]
            if status == "ok":
                return payload
            raise payload
        with _SHARED_CACHE_LOCK:
            cached_fallback = cache.get(key)
            if cached_fallback is not None:
                return cached_fallback[1]

    ev_leader, box_leader = inflight
    try:
        result = compute_fn()
    except Exception as exc:
        with _SHARED_CACHE_LOCK:
            box_leader.append(("err", exc))
            _INFLIGHT_EVENTS.pop(key, None)
            ev_leader.set()
        raise

    with _SHARED_CACHE_LOCK:
        cache[key] = (time.time(), result)
        box_leader.append(("ok", result))
        _INFLIGHT_EVENTS.pop(key, None)
        ev_leader.set()
    return result


def load_calendar_overrides(db: DbSession | None) -> list[CalendarOverride]:
    """Load DB market_calendar_overrides rows into domain CalendarOverride objects (60s cached)."""
    if db is None:
        return []
    bind_key = id(db.get_bind())
    now_ts = time.time()
    with _SHARED_CACHE_LOCK:
        cached = _CALENDAR_OVERRIDES_CACHE.get(bind_key)
        if cached and (now_ts - cached[0]) < 60.0:
            return cached[1]
    try:
        rows = db.execute(
            select(MarketCalendarOverride, DbExchange.code).join(
                DbExchange, MarketCalendarOverride.exchange_id == DbExchange.id
            )
        ).all()
    except Exception:
        return []

    overrides: list[CalendarOverride] = []
    for ov, exchange_code in rows:
        try:
            ex = ExchangeCode(exchange_code.upper())
        except ValueError:
            continue
        overrides.append(
            CalendarOverride(
                exchange_code=ex,
                session_date=ov.session_date,
                override_type=ov.override_type,
                reason=ov.reason,
                open_local=ov.open_local,
                close_local=ov.close_local,
            )
        )
    with _SHARED_CACHE_LOCK:
        _CALENDAR_OVERRIDES_CACHE[bind_key] = (now_ts, overrides)
    return overrides


def _probe_market_freshness(
    provider: MarketDataProvider,
    market_code: MarketCode,
    *,
    monitor: ProviderHealthMonitor,
    settings: Settings,
    now_utc: datetime,
) -> DataFreshnessReport:
    t0 = time.perf_counter()
    try:
        universe = provider.get_universe(market_code)
        probe_list = universe[:1]
        quotes = provider.get_quotes(probe_list, as_of_utc=now_utc) if probe_list else {}
        latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
        monitor.record_success(
            provider.provider_code, market_code.value, latency_ms=latency_ms, now_utc=now_utc
        )
        sample_quote = next(iter(quotes.values()), None)
        return evaluate_quote_freshness(
            sample_quote,
            provider_code=provider.provider_code,
            now_utc=now_utc,
            max_age_seconds=settings.quote_stale_threshold_seconds,
            provider_status=ProviderHealthStatus.HEALTHY,
        )
    except ProviderUnavailableError as exc:
        rec = monitor.record_failure(
            provider.provider_code,
            market_code.value,
            error_message=exc.reason,
            now_utc=now_utc,
        )
        return DataFreshnessReport(
            provider=provider.provider_code,
            status=rec.status,
            last_quote_utc=None,
            delay_seconds=settings.quote_stale_threshold_seconds + 1,
            is_stale=True,
            stale_reason=exc.reason,
        )


def build_all_market_statuses(
    *,
    providers: dict[MarketCode, MarketDataProvider],
    monitor: ProviderHealthMonitor,
    settings: Settings,
    db: DbSession | None = None,
    now_utc: datetime | None = None,
) -> list[dict[str, Any]]:
    def _compute(target_now: datetime) -> list[dict[str, Any]]:
        overrides = load_calendar_overrides(db)
        results: list[dict[str, Any]] = []

        for market_code in (MarketCode.IN, MarketCode.US):
            adapter = get_market_adapter(market_code)
            provider = providers[market_code]
            freshness = _probe_market_freshness(
                provider, market_code, monitor=monitor, settings=settings, now_utc=target_now
            )
            local_dt = target_now.astimezone(adapter.local_timezone())
            for exchange in adapter.supported_exchanges:
                is_open, phase, session, next_open = adapter.get_live_session_phase(
                    exchange, target_now, overrides=overrides
                )
                results.append(
                    {
                        "market_code": market_code.value,
                        "exchange_code": exchange.value,
                        "is_open": is_open,
                        "session_phase": phase.value,
                        "timezone": adapter.timezone_name,
                        "local_time": local_dt.isoformat(),
                        "next_open_utc": next_open,
                        "session_reason": session.reason,
                        "session_5m_bars": session.session_5m_bars,
                        "data_freshness": {
                            "provider": freshness.provider,
                            "status": freshness.status.value,
                            "last_quote_utc": freshness.last_quote_utc,
                            "delay_seconds": freshness.delay_seconds,
                            "is_stale": freshness.is_stale,
                            "stale_reason": freshness.stale_reason,
                        },
                    }
                )
        return results

    if now_utc is not None:
        return _compute(now_utc)

    cache_key = (
        "status",
        tuple(sorted((m.value, p.provider_code, id(p)) for m, p in providers.items())),
    )
    return _single_flight_cached(
        _STATUS_RESPONSE_CACHE,
        cache_key,
        ttl_sec=10.0,
        stale_ttl_sec=60.0,
        background_refresh=True,
        compute_fn=lambda: _compute(datetime.now(timezone.utc)),
    )


def fetch_market_indices(
    market_code: MarketCode,
    *,
    providers: dict[MarketCode, MarketDataProvider],
    monitor: ProviderHealthMonitor,
    settings: Settings,
    now_utc: datetime | None = None,
) -> list[dict[str, Any]]:
    provider = providers[market_code]

    def _compute(target_now: datetime) -> list[dict[str, Any]]:
        t0 = time.perf_counter()
        try:
            universe = provider.get_universe(market_code)
            target_symbols = INDEX_SYMBOLS_BY_MARKET[market_code]
            benchmarks = [
                inst
                for inst in universe
                if inst.symbol in target_symbols or inst.asset_type == AssetType.INDEX.value
            ]
            quotes = provider.get_quotes(benchmarks, as_of_utc=target_now)
            latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
            monitor.record_success(
                provider.provider_code, market_code.value, latency_ms=latency_ms, now_utc=target_now
            )
        except ProviderUnavailableError as exc:
            monitor.record_failure(
                provider.provider_code, market_code.value, error_message=exc.reason, now_utc=target_now
            )
            raise APIError(
                status_code=503,
                code="PROVIDER_UNAVAILABLE",
                message="Market data provider is currently unavailable. Data Unavailable.",
                details={"provider": provider.provider_code, "market_code": market_code.value},
            ) from exc

        snapshots: list[dict[str, Any]] = []
        for inst in benchmarks:
            quote = quotes.get(inst.instrument_id)
            if quote is None:
                continue
            freshness = evaluate_quote_freshness(
                quote,
                provider_code=provider.provider_code,
                now_utc=target_now,
                max_age_seconds=settings.quote_stale_threshold_seconds,
            )
            snapshots.append(
                {
                    "instrument_id": inst.instrument_id,
                    "market_code": inst.market_code.value,
                    "exchange_code": inst.exchange_code.value,
                    "symbol": inst.symbol,
                    "canonical_code": inst.canonical_code,
                    "company_name": inst.company_name,
                    "currency": inst.currency,
                    "last_price": quote.last_price,
                    "prev_close": quote.prev_close,
                    "change": quote.change,
                    "change_pct": quote.change_pct.quantize(Decimal("0.01")),
                    "quote_timestamp_utc": quote.quote_timestamp_utc,
                    "source_provider": quote.source_provider,
                    "is_delayed": quote.is_delayed,
                    "delay_seconds": freshness.delay_seconds,
                    "is_stale": freshness.is_stale,
                }
            )
        return snapshots

    if now_utc is not None:
        return _compute(now_utc)

    adapter = get_market_adapter(market_code)
    live_now = datetime.now(timezone.utc)
    is_open = bool(adapter.get_live_session_phase(adapter.supported_exchanges[0], live_now)[0])
    cache_key = ("indices", market_code.value, provider.provider_code, id(provider))
    return _single_flight_cached(
        _INDICES_RESPONSE_CACHE,
        cache_key,
        ttl_sec=5.0 if is_open else 25.0,
        stale_ttl_sec=120.0,
        background_refresh=True,
        compute_fn=lambda: _compute(datetime.now(timezone.utc)),
    )


def search_instruments(
    query: str,
    *,
    market_filter: str,
    providers: dict[MarketCode, MarketDataProvider],
) -> list[Instrument]:
    needle = query.strip().upper()
    markets = (
        [MarketCode.IN, MarketCode.US]
        if market_filter.upper() == "ALL"
        else [MarketCode(market_filter.upper())]
    )
    matches: list[Instrument] = []
    seen_ids: set[str] = set()
    for mkt in markets:
        provider = providers[mkt]
        catalog_fn = getattr(provider, "search_catalog", None)
        if callable(catalog_fn):
            try:
                for inst in catalog_fn(query, limit=30):
                    if inst.instrument_id not in seen_ids:
                        matches.append(inst)
                        seen_ids.add(inst.instrument_id)
                continue
            except ProviderUnavailableError:
                continue

        try:
            universe = provider.get_universe(mkt)
        except ProviderUnavailableError:
            continue
        for inst in universe:
            if (
                needle in inst.symbol.upper()
                or needle in inst.canonical_code.upper()
                or needle in inst.company_name.upper()
            ) and inst.instrument_id not in seen_ids:
                matches.append(inst)
                seen_ids.add(inst.instrument_id)
    return matches[:50]


def list_instruments_by_segment(
    segment: str,
    *,
    market_filter: str = "IN",
    limit: int = 250,
    providers: dict[MarketCode, MarketDataProvider],
) -> list[Instrument]:
    """List structured market instruments for segment dropdowns (Nifty 50, Nifty 100, Future Stocks, MCX, Global Spot)."""
    markets = (
        [MarketCode.IN, MarketCode.US]
        if market_filter.upper() == "ALL"
        else [MarketCode(market_filter.upper())]
    )
    out: list[Instrument] = []
    seen_ids: set[str] = set()
    for mkt in markets:
        prov = providers.get(mkt)
        if prov is None:
            continue
        seg_fn = getattr(prov, "list_catalog_segment", None)
        if callable(seg_fn) and mkt == MarketCode.IN:
            for inst in seg_fn(segment, limit=limit):
                if inst.instrument_id not in seen_ids:
                    out.append(inst)
                    seen_ids.add(inst.instrument_id)
            continue
        for inst in prov.get_universe(mkt):
            if inst.instrument_id not in seen_ids:
                out.append(inst)
                seen_ids.add(inst.instrument_id)
    return out[:limit]


def _resolve_target_instrument(
    instrument_id: str,
    providers: dict[MarketCode, MarketDataProvider],
) -> tuple[Instrument, MarketDataProvider]:
    for mkt in (MarketCode.IN, MarketCode.US):
        cand_provider = providers[mkt]
        try:
            for inst in cand_provider.get_universe(mkt):
                if inst.instrument_id == instrument_id or inst.canonical_code.upper() == instrument_id.upper():
                    return inst, cand_provider
        except ProviderUnavailableError:
            continue
        resolve_fn = getattr(cand_provider, "resolve_instrument", None)
        if callable(resolve_fn):
            resolved = resolve_fn(instrument_id)
            if resolved is not None:
                return resolved, cand_provider
    raise APIError(status_code=404, code="NOT_FOUND", message="Instrument not found.")


def resolve_or_provision_sql_instrument(
    db: DbSession,
    *,
    raw_identifier: str,
    providers: dict[MarketCode, MarketDataProvider] | None,
) -> DbInstrument:
    """Resolve an SQL Instrument by UUID, canonical code, or market catalog (provisioning if needed)."""
    cleaned = raw_identifier.strip()
    try:
        parsed_uuid = uuid.UUID(cleaned)
    except ValueError:
        parsed_uuid = None

    if parsed_uuid is not None:
        existing = db.execute(select(DbInstrument).where(DbInstrument.id == parsed_uuid)).scalar_one_or_none()
        if existing is not None:
            return existing

    upper = cleaned.upper()
    sym_guess = (
        cleaned[3:].upper()
        if cleaned.lower().startswith(("in_", "us_"))
        else (upper.split(":", 1)[1] if ":" in upper else upper)
    )
    existing_by_sym = db.execute(
        select(DbInstrument).where(
            (DbInstrument.canonical_code == upper) | (DbInstrument.symbol == sym_guess)
        )
    ).scalar_one_or_none()
    if existing_by_sym is not None:
        return existing_by_sym

    if not providers:
        raise APIError(status_code=404, code="NOT_FOUND", message="Instrument not found.")

    domain_inst, _prov = _resolve_target_instrument(cleaned, providers)
    existing_canonical = db.execute(
        select(DbInstrument).where(DbInstrument.canonical_code == domain_inst.canonical_code)
    ).scalar_one_or_none()
    if existing_canonical is not None:
        return existing_canonical

    mkt_row = db.execute(
        select(DbMarket).where(DbMarket.code == domain_inst.market_code.value)
    ).scalar_one_or_none()
    ex_row = db.execute(
        select(DbExchange).where(DbExchange.code == domain_inst.exchange_code.value)
    ).scalar_one_or_none()
    if mkt_row is not None and ex_row is None and domain_inst.exchange_code.value in {"MCX", "NFO", "GLOBAL"}:
        from datetime import time as dt_time

        ex_val = domain_inst.exchange_code.value
        is_mcx = ex_val == "MCX"
        is_global = ex_val == "GLOBAL"
        ex_row = DbExchange(
            market_id=mkt_row.id,
            code=ex_val,
            mic_code="XGLB" if is_global else ("XMCX" if is_mcx else "XNSE"),
            name="Global Commodities & FX" if is_global else ("Multi Commodity Exchange" if is_mcx else "NSE Futures & Options"),
            regular_open_local=dt_time(0, 0) if is_global else (dt_time(9, 0) if is_mcx else dt_time(9, 15)),
            regular_close_local=dt_time(23, 55) if is_global else (dt_time(23, 30) if is_mcx else dt_time(15, 30)),
            session_5m_bars=288 if is_global else (174 if is_mcx else 75),
        )
        db.add(ex_row)
        db.flush()
    if mkt_row is None or ex_row is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="Market or exchange is not seeded.")

    sql_inst = DbInstrument(
        market_id=mkt_row.id,
        exchange_id=ex_row.id,
        symbol=domain_inst.symbol,
        canonical_code=domain_inst.canonical_code,
        company_name=domain_inst.company_name,
        asset_type=domain_inst.asset_type,
        sector=domain_inst.sector,
        currency=domain_inst.currency,
        tick_size=domain_inst.tick_size,
        lot_size=domain_inst.lot_size,
        provider_symbols=dict(domain_inst.provider_symbols or {}),
        is_active=True,
    )
    db.add(sql_inst)
    db.flush()
    return sql_inst


def fetch_live_quotes_for_sql_instruments(
    providers: dict[MarketCode, MarketDataProvider] | None,
    sql_instruments: dict[uuid.UUID, DbInstrument],
) -> dict[uuid.UUID, tuple[Decimal, Decimal]]:
    """Fetch live (last_price, change_pct) keyed by SQL Instrument.id using provider universe or catalog."""
    if not providers or not sql_instruments:
        return {}

    universe_by_canonical: dict[MarketCode, dict[str, Instrument]] = {}
    by_mkt: dict[MarketCode, list[tuple[uuid.UUID, Instrument]]] = {}
    for sql_id, row in sql_instruments.items():
        mkt = MarketCode.IN if row.currency == "INR" else MarketCode.US
        prov = providers.get(mkt)
        if prov is None:
            continue

        if mkt not in universe_by_canonical:
            try:
                universe_by_canonical[mkt] = {
                    inst.canonical_code.upper(): inst for inst in prov.get_universe(mkt)
                }
            except ProviderUnavailableError:
                universe_by_canonical[mkt] = {}

        domain_inst = universe_by_canonical[mkt].get(row.canonical_code.upper())
        if domain_inst is None:
            resolve_fn = getattr(prov, "resolve_instrument", None)
            if callable(resolve_fn):
                domain_inst = resolve_fn(row.canonical_code)
        if domain_inst is not None:
            by_mkt.setdefault(mkt, []).append((sql_id, domain_inst))

    out: dict[uuid.UUID, tuple[Decimal, Decimal]] = {}
    for mkt, pairs in by_mkt.items():
        prov = providers.get(mkt)
        if prov is None:
            continue
        try:
            snaps = prov.get_quotes([d for _, d in pairs])
            for sql_id, d in pairs:
                snap = snaps.get(d.instrument_id)
                if snap is not None and snap.last_price > Decimal("0"):
                    out[sql_id] = (
                        snap.last_price,
                        snap.change_pct.quantize(Decimal("0.01")),
                    )
        except (ProviderUnavailableError, Exception):
            continue
    return out


def fetch_instrument_quote(
    instrument_id: str,
    *,
    providers: dict[MarketCode, MarketDataProvider],
    monitor: ProviderHealthMonitor,
    settings: Settings,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    now = now_utc or datetime.now(timezone.utc)
    target, provider = _resolve_target_instrument(instrument_id, providers)
    t0 = time.perf_counter()
    try:
        quotes = provider.get_quotes([target], as_of_utc=now)
        latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
        monitor.record_success(
            provider.provider_code, target.market_code.value, latency_ms=latency_ms, now_utc=now
        )
    except ProviderUnavailableError as exc:
        monitor.record_failure(
            provider.provider_code, target.market_code.value, error_message=exc.reason, now_utc=now
        )
        raise APIError(
            status_code=503,
            code="PROVIDER_UNAVAILABLE",
            message="Market data provider is currently unavailable.",
        ) from exc

    q = quotes.get(target.instrument_id)
    freshness = evaluate_quote_freshness(
        q,
        provider_code=provider.provider_code,
        now_utc=now,
        max_age_seconds=settings.quote_stale_threshold_seconds,
    )
    live_quote_payload: dict[str, Any] | None = None
    if q is not None:
        chg = q.last_price - q.prev_close
        chg_pct = ((chg / q.prev_close) * Decimal("100")) if q.prev_close > Decimal("0") else Decimal("0")
        live_quote_payload = {
            "last_price": q.last_price,
            "prev_close": q.prev_close,
            "change": chg,
            "change_pct": chg_pct.quantize(Decimal("0.01")),
            "volume": q.volume,
            "quote_timestamp_utc": q.quote_timestamp_utc,
        }
    return {
        "instrument": {
            "instrument_id": target.instrument_id,
            "market_code": target.market_code.value,
            "exchange_code": target.exchange_code.value,
            "symbol": target.symbol,
            "canonical_code": target.canonical_code,
            "company_name": target.company_name,
            "asset_type": target.asset_type,
            "currency": target.currency,
            "tick_size": target.tick_size,
            "lot_size": target.lot_size,
            "sector": target.sector,
        },
        "source_provider": provider.provider_code,
        "data_freshness": {
            "provider": freshness.provider,
            "status": freshness.status.value,
            "last_quote_utc": freshness.last_quote_utc,
            "delay_seconds": freshness.delay_seconds,
            "is_stale": freshness.is_stale,
            "stale_reason": freshness.stale_reason,
        },
        "live_quote": live_quote_payload,
    }


def _is_target_market_open(adapter: Any, exchange_code: ExchangeCode, now: datetime) -> bool:
    if exchange_code == ExchangeCode.GLOBAL:
        return now.weekday() < 5
    return bool(adapter.get_live_session_phase(exchange_code, now)[0])


def _apply_live_quote_overlay(
    *,
    chart_bars: list[dict[str, Any]],
    q: Any | None,
    target: Any,
    provider: MarketDataProvider,
    timeframe: str,
    limit: int,
    now: datetime,
    settings: Settings,
) -> tuple[list[dict[str, Any]], dict[str, Any] | None, dict[str, Any]]:
    """Overlay latest QuoteSnapshot onto the active/forming bar and build live_quote + freshness dicts."""
    bars_out = [dict(b) for b in chart_bars]
    if q is not None and q.last_price > Decimal("0"):
        adapter = get_market_adapter(target.market_code)
        tz = adapter.local_timezone()
        is_market_open = _is_target_market_open(adapter, target.exchange_code, now)
        if timeframe == "1d":
            today_local = now.astimezone(tz).date()
            quote_today = q.quote_timestamp_utc.astimezone(tz).date() == today_local
            if bars_out and bars_out[-1]["bar_start_utc"].astimezone(tz).date() == today_local:
                last_bar = bars_out[-1]
                last_bar["close"] = q.last_price
                last_bar["high"] = max(last_bar["high"], q.last_price)
                last_bar["low"] = min(last_bar["low"], q.last_price)
                last_bar["is_complete"] = not is_market_open
            elif is_market_open or quote_today:
                day_start_local = now.astimezone(tz).replace(
                    hour=9, minute=15 if target.market_code == MarketCode.IN else 30, second=0, microsecond=0
                )
                day_start_utc = day_start_local.astimezone(timezone.utc)
                prev_close_bar = (
                    q.prev_close
                    if q.prev_close > Decimal("0")
                    else (bars_out[-1]["close"] if bars_out else q.last_price)
                )
                bars_out.append(
                    {
                        "bar_start_utc": day_start_utc,
                        "bar_end_utc": day_start_utc + timedelta(days=1),
                        "open": prev_close_bar,
                        "high": max(prev_close_bar, q.last_price),
                        "low": min(prev_close_bar, q.last_price),
                        "close": q.last_price,
                        "volume": q.volume,
                        "is_complete": not is_market_open,
                    }
                )
                bars_out = bars_out[-limit:]
        else:
            step_min = {"1m": 1, "5m": 5, "10m": 10, "15m": 15, "30m": 30, "1h": 60}[timeframe]
            if bars_out and bars_out[-1]["bar_start_utc"] <= now < bars_out[-1]["bar_end_utc"]:
                last_bar = bars_out[-1]
                last_bar["close"] = q.last_price
                last_bar["high"] = max(last_bar["high"], q.last_price)
                last_bar["low"] = min(last_bar["low"], q.last_price)
                last_bar["is_complete"] = False
            elif is_market_open:
                now_local = now.astimezone(tz)
                sess_open_min = 9 * 60 + (15 if target.market_code == MarketCode.IN else 30)
                now_min = now_local.hour * 60 + now_local.minute
                if now_min >= sess_open_min:
                    bucket_offset = ((now_min - sess_open_min) // step_min) * step_min
                    bucket_start_local = now_local.replace(
                        hour=(sess_open_min + bucket_offset) // 60,
                        minute=(sess_open_min + bucket_offset) % 60,
                        second=0,
                        microsecond=0,
                    )
                    bucket_start_utc = bucket_start_local.astimezone(timezone.utc)
                    bucket_end_utc = bucket_start_utc + timedelta(minutes=step_min)
                    if not bars_out or bucket_start_utc >= bars_out[-1]["bar_end_utc"]:
                        prev_close_bar = bars_out[-1]["close"] if bars_out else q.last_price
                        bars_out.append(
                            {
                                "bar_start_utc": bucket_start_utc,
                                "bar_end_utc": bucket_end_utc,
                                "open": prev_close_bar,
                                "high": max(prev_close_bar, q.last_price),
                                "low": min(prev_close_bar, q.last_price),
                                "close": q.last_price,
                                "volume": 0,
                                "is_complete": False,
                            }
                        )
                        bars_out = bars_out[-limit:]

    live_quote_payload: dict[str, Any] | None = None
    if q is not None:
        chg = q.last_price - q.prev_close
        chg_pct = ((chg / q.prev_close) * Decimal("100")) if q.prev_close > Decimal("0") else Decimal("0")
        live_quote_payload = {
            "last_price": q.last_price,
            "prev_close": q.prev_close,
            "change": chg,
            "change_pct": chg_pct.quantize(Decimal("0.01")),
            "volume": q.volume,
            "quote_timestamp_utc": q.quote_timestamp_utc,
        }

    freshness = evaluate_quote_freshness(
        q,
        provider_code=provider.provider_code,
        now_utc=now,
        max_age_seconds=settings.quote_stale_threshold_seconds,
    )
    freshness_dict = {
        "provider": freshness.provider,
        "status": freshness.status.value,
        "last_quote_utc": freshness.last_quote_utc,
        "delay_seconds": freshness.delay_seconds,
        "is_stale": freshness.is_stale,
        "stale_reason": freshness.stale_reason,
    }
    return bars_out, live_quote_payload, freshness_dict


def fetch_instrument_bars(
    instrument_id: str,
    *,
    timeframe: str,
    limit: int,
    providers: dict[MarketCode, MarketDataProvider],
    monitor: ProviderHealthMonitor,
    settings: Settings,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    target, provider = _resolve_target_instrument(instrument_id, providers)

    def _compute(now: datetime) -> dict[str, Any]:
        lookback_days = (
            365 if timeframe == "1d" else (30 if timeframe in {"30m", "1h"} else (14 if timeframe in {"5m", "10m", "15m"} else 7))
        )
        start_utc = now - timedelta(days=lookback_days)
        t0 = time.perf_counter()
        _enter_priority_chart()
        try:
            raw_bars = provider.get_bars(target, timeframe, start_utc, now)
            quotes = provider.get_quotes([target], as_of_utc=now)
            latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
            monitor.record_success(
                provider.provider_code, target.market_code.value, latency_ms=latency_ms, now_utc=now
            )
        except ProviderUnavailableError as exc:
            monitor.record_failure(
                provider.provider_code, target.market_code.value, error_message=exc.reason, now_utc=now
            )
            raise APIError(
                status_code=503,
                code="PROVIDER_UNAVAILABLE",
                message="Market data provider is currently unavailable. Data Unavailable.",
                details={"provider": provider.provider_code},
            ) from exc
        finally:
            _exit_priority_chart()

        ordered_bars = sorted(raw_bars, key=lambda b: b.bar_start_utc)
        chart_bars = [
            {
                "bar_start_utc": b.bar_start_utc,
                "bar_end_utc": b.bar_end_utc,
                "open": b.open,
                "high": b.high,
                "low": b.low,
                "close": b.close,
                "volume": b.volume,
                "is_complete": b.bar_end_utc <= now,
            }
            for b in ordered_bars
            if b.bar_start_utc <= now
        ][-limit:]

        bars_out, live_quote_payload, freshness_dict = _apply_live_quote_overlay(
            chart_bars=chart_bars,
            q=quotes.get(target.instrument_id),
            target=target,
            provider=provider,
            timeframe=timeframe,
            limit=limit,
            now=now,
            settings=settings,
        )
        return {
            "instrument": {
                "instrument_id": target.instrument_id,
                "market_code": target.market_code.value,
                "exchange_code": target.exchange_code.value,
                "symbol": target.symbol,
                "canonical_code": target.canonical_code,
                "company_name": target.company_name,
                "asset_type": target.asset_type,
                "currency": target.currency,
                "tick_size": target.tick_size,
                "lot_size": target.lot_size,
                "sector": target.sector,
            },
            "timeframe": timeframe,
            "source_provider": provider.provider_code,
            "bar_count": len(bars_out),
            "data_freshness": freshness_dict,
            "live_quote": live_quote_payload,
            "bars": bars_out,
        }

    if now_utc is not None:
        return _compute(now_utc)

    adapter = get_market_adapter(target.market_code)
    live_now = datetime.now(timezone.utc)
    is_open = _is_target_market_open(adapter, target.exchange_code, live_now)
    ttl = 120.0 if timeframe == "1d" else (5.0 if (is_open and timeframe == "1m") else (15.0 if is_open else 60.0))
    cache_key = ("bars", provider.provider_code, id(provider), target.instrument_id, timeframe, limit)
    cached_payload = _single_flight_cached(
        _BARS_RESPONSE_CACHE,
        cache_key,
        ttl_sec=ttl,
        stale_ttl_sec=max(ttl * 4.0, 180.0),
        background_refresh=True,
        compute_fn=lambda: _compute(datetime.now(timezone.utc)),
    )

    # Always refresh live_quote + forming candle tick on cached payloads during market hours
    # so Live Market LTP ticks every ~2s even on 5m / 15m / 1d timeframes.
    if is_open or not cached_payload.get("live_quote"):
        try:
            fresh_quotes = provider.get_quotes([target], as_of_utc=live_now)
            q_live = fresh_quotes.get(target.instrument_id)
            if q_live is not None and q_live.last_price > Decimal("0"):
                bars_out, live_quote_payload, freshness_dict = _apply_live_quote_overlay(
                    chart_bars=cached_payload["bars"],
                    q=q_live,
                    target=target,
                    provider=provider,
                    timeframe=timeframe,
                    limit=limit,
                    now=live_now,
                    settings=settings,
                )
                return {
                    **cached_payload,
                    "bar_count": len(bars_out),
                    "data_freshness": freshness_dict,
                    "live_quote": live_quote_payload,
                    "bars": bars_out,
                }
        except ProviderUnavailableError:
            pass
    return cached_payload


_DOSSIER_LOCK = threading.Lock()
_YF_CHART_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_RSS_NEWS_CACHE: dict[str, tuple[float, list[dict[str, str]]]] = {}
_DOSSIER_RESULT_CACHE: dict[tuple[str, str], tuple[float, dict[str, Any]]] = {}


def _quantize_2(val: float | Decimal | None) -> Decimal | None:
    if val is None:
        return None
    return Decimal(str(val)).quantize(Decimal("0.01"))


def _compute_rsi_14(closes: list[float]) -> Decimal | None:
    if len(closes) < 15:
        return None
    from signal_engine.indicators import compute_rsi_series

    series = compute_rsi_series(closes, period=14)
    return series[-1] if series else None


def _fetch_yahoo_1y_chart(symbol: str, exchange_code: ExchangeCode) -> dict[str, Any] | None:
    """Fetch 1Y daily OHLCV + 52W metadata from Yahoo Finance (60s TTL)."""
    suffix = ".NS" if exchange_code == ExchangeCode.NSE else (".BO" if exchange_code == ExchangeCode.BSE else "")
    yf_sym = f"{symbol}{suffix}"
    if exchange_code == ExchangeCode.NSE and symbol == "NIFTY50":
        yf_sym = "^NSEI"
    elif exchange_code == ExchangeCode.NSE and symbol == "BANKNIFTY":
        yf_sym = "^NSEBANK"
    elif exchange_code == ExchangeCode.BSE and symbol == "SENSEX":
        yf_sym = "^BSESN"

    now_ts = time.time()
    with _DOSSIER_LOCK:
        cached = _YF_CHART_CACHE.get(yf_sym)
        if cached and (now_ts - cached[0]) < 300.0:
            return cached[1]

    try:
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(yf_sym)}?range=1y&interval=1d"
        req = urllib.request.Request(
            url,
            headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
        )
        with urllib.request.urlopen(req, timeout=3.5) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        result_list = (payload.get("chart") or {}).get("result") or []
        if not result_list:
            return None
        parsed = result_list[0]
        with _DOSSIER_LOCK:
            _YF_CHART_CACHE[yf_sym] = (now_ts, parsed)
        return parsed
    except Exception:
        return None


def _fetch_stock_news_rss(company_or_symbol: str, market_code: MarketCode) -> list[dict[str, str]]:
    """Fetch live company news headlines from Google News RSS (120s TTL)."""
    clean_q = f"{company_or_symbol} NSE stock" if market_code == MarketCode.IN else f"{company_or_symbol} stock"
    now_ts = time.time()
    with _DOSSIER_LOCK:
        cached = _RSS_NEWS_CACHE.get(clean_q)
        if cached and (now_ts - cached[0]) < 300.0:
            return cached[1]

    items_out: list[dict[str, str]] = []
    try:
        geo = "hl=en-IN&gl=IN&ceid=IN:en" if market_code == MarketCode.IN else "hl=en-US&gl=US&ceid=US:en"
        url = f"https://news.google.com/rss/search?q={urllib.parse.quote(clean_q)}&{geo}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=3.5) as resp:
            xml_bytes = resp.read()
        root = ET.fromstring(xml_bytes)
        for item in root.findall(".//item")[:8]:
            title = (item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            pub_date = (item.findtext("pubDate") or "").strip()
            source_el = item.find("source")
            source_name = (source_el.text.strip() if source_el is not None and source_el.text else "Market News")
            if title and link:
                items_out.append(
                    {
                        "title": title,
                        "source": source_name,
                        "published_at": pub_date,
                        "url": link,
                    }
                )
        with _DOSSIER_LOCK:
            _RSS_NEWS_CACHE[clean_q] = (now_ts, items_out)
    except Exception:
        pass
    return items_out


def fetch_instrument_dossier(
    instrument_id: str,
    *,
    providers: dict[MarketCode, MarketDataProvider],
    monitor: ProviderHealthMonitor,
    settings: Settings,
    signals_hub: Any | None = None,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Return full stock profile, 52W/multi-period performance, technicals, active signals & live news."""
    target, provider = _resolve_target_instrument(instrument_id, providers)
    if now_utc is not None:
        return _build_instrument_dossier(
            target=target,
            provider=provider,
            monitor=monitor,
            settings=settings,
            signals_hub=signals_hub,
            now=now_utc,
        )

    dossier_key = ("dossier", provider.provider_code, id(provider), target.instrument_id)
    return _single_flight_cached(
        _DOSSIER_RESULT_CACHE,
        dossier_key,
        ttl_sec=25.0,
        stale_ttl_sec=180.0,
        background_refresh=True,
        compute_fn=lambda: _build_instrument_dossier(
            target=target,
            provider=provider,
            monitor=monitor,
            settings=settings,
            signals_hub=signals_hub,
            now=datetime.now(timezone.utc),
        ),
    )


def _build_instrument_dossier(
    *,
    target: Instrument,
    provider: MarketDataProvider,
    monitor: ProviderHealthMonitor,
    settings: Settings,
    signals_hub: Any | None,
    now: datetime,
) -> dict[str, Any]:
    initial_news_q = target.company_name if "(NSE Equity)" not in target.company_name else target.symbol

    def _get_quote_safe() -> Any:
        try:
            return provider.get_quotes([target], as_of_utc=now).get(target.instrument_id)
        except ProviderUnavailableError:
            return None

    q_fut = _SHARED_WORK_EXECUTOR.submit(_get_quote_safe)
    yf_fut = _SHARED_WORK_EXECUTOR.submit(_fetch_yahoo_1y_chart, target.symbol, target.exchange_code)
    news_fut = _SHARED_WORK_EXECUTOR.submit(_fetch_stock_news_rss, initial_news_q, target.market_code)
    q = q_fut.result()
    yf_data = yf_fut.result()
    news_items = news_fut.result()
    data_sources: list[str] = [provider.provider_code]
    closes: list[float] = []
    last_close_date: Any = None
    high_52w: float | None = None
    low_52w: float | None = None
    day_high: float | None = None
    day_low: float | None = None
    company_name = target.company_name
    adapter = get_market_adapter(target.market_code)
    tz = adapter.local_timezone()

    if yf_data:
        data_sources.append("yahoo_finance")
        meta = yf_data.get("meta") or {}
        if meta.get("longName"):
            company_name = str(meta["longName"])
        elif meta.get("shortName") and "(NSE Equity)" in company_name:
            company_name = str(meta["shortName"])

        if meta.get("fiftyTwoWeekHigh"):
            high_52w = float(meta["fiftyTwoWeekHigh"])
        if meta.get("fiftyTwoWeekLow"):
            low_52w = float(meta["fiftyTwoWeekLow"])
        if meta.get("regularMarketDayHigh"):
            day_high = float(meta["regularMarketDayHigh"])
        if meta.get("regularMarketDayLow"):
            day_low = float(meta["regularMarketDayLow"])

        raw_timestamps = yf_data.get("timestamp") or []
        raw_closes = (
            ((yf_data.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
        )
        for idx_bar, c in enumerate(raw_closes):
            if c is not None and float(c) > 0:
                closes.append(float(c))
                if idx_bar < len(raw_timestamps) and raw_timestamps[idx_bar]:
                    last_close_date = datetime.fromtimestamp(
                        float(raw_timestamps[idx_bar]), tz=timezone.utc
                    ).astimezone(tz).date()

    # Fallback to provider 1d bars if Yahoo daily closes unavailable
    if len(closes) < 15:
        try:
            daily_bars = provider.get_bars(target, "1d", now - timedelta(days=365), now)
            closes = [float(b.close) for b in daily_bars if b.close > Decimal("0")]
            if daily_bars:
                last_close_date = daily_bars[-1].bar_start_utc.astimezone(tz).date()
                if day_high is None:
                    day_high = float(daily_bars[-1].high)
                    day_low = float(daily_bars[-1].low)
                if high_52w is None:
                    high_52w = max(float(b.high) for b in daily_bars)
                    low_52w = min(float(b.low) for b in daily_bars)
        except ProviderUnavailableError:
            pass

    live_price = float(q.last_price) if q is not None else (closes[-1] if closes else 0.0)
    # Sync today's live market price into daily closes so RSI/EMA indicators reflect live LTP
    if live_price > 0 and closes:
        today_local = now.astimezone(tz).date()
        is_open_now = bool(adapter.get_live_session_phase(target.exchange_code, now)[0])
        quote_is_today = q is not None and q.quote_timestamp_utc.astimezone(tz).date() == today_local
        if last_close_date == today_local:
            closes[-1] = live_price
        elif is_open_now or quote_is_today:
            closes.append(live_price)
    if high_52w is None and closes:
        high_52w = max(closes + ([live_price] if live_price > 0 else []))
    if low_52w is None and closes:
        low_52w = min(closes + ([live_price] if live_price > 0 else []))

    def _return_pct(lookback_sessions: int) -> Decimal | None:
        if live_price <= 0 or len(closes) <= lookback_sessions:
            return None
        ref = closes[-(lookback_sessions + 1)]
        if ref <= 0:
            return None
        return _quantize_2(((live_price - ref) / ref) * 100.0)

    from signal_engine.indicators import compute_ema_series, compute_rsi_with_ma

    sma_20 = _quantize_2(sum(closes[-20:]) / 20.0) if len(closes) >= 20 else None
    sma_50 = _quantize_2(sum(closes[-50:]) / 50.0) if len(closes) >= 50 else None
    sma_200 = _quantize_2(sum(closes[-200:]) / 200.0) if len(closes) >= 200 else None

    ema_10_s = compute_ema_series(closes, 10)
    ema_20_s = compute_ema_series(closes, 20)
    ema_50_s = compute_ema_series(closes, 50)
    ema_200_s = compute_ema_series(closes, 200)
    ema_10 = _quantize_2(ema_10_s[-1]) if ema_10_s and ema_10_s[-1] is not None else None
    ema_20 = _quantize_2(ema_20_s[-1]) if ema_20_s and ema_20_s[-1] is not None else None
    ema_50 = _quantize_2(ema_50_s[-1]) if ema_50_s and ema_50_s[-1] is not None else None
    ema_200 = _quantize_2(ema_200_s[-1]) if ema_200_s and ema_200_s[-1] is not None else None
    pct_from_ema200 = (
        _quantize_2(((live_price - float(ema_200)) / float(ema_200)) * 100.0)
        if ema_200 is not None and float(ema_200) > 0 and live_price > 0
        else None
    )

    rsi_pack = compute_rsi_with_ma(closes, rsi_period=14, ma_period=14)
    rsi_14 = rsi_pack["rsi_14"] or _compute_rsi_14(closes)
    rsi_ma_14 = rsi_pack["rsi_ma_14"]

    ema_alignment = "NEUTRAL"
    if ema_10 is not None and ema_20 is not None and ema_50 is not None and live_price > 0:
        above_200 = ema_200 is None or (live_price > float(ema_200) and float(ema_50) > float(ema_200))
        below_200 = ema_200 is None or (live_price < float(ema_200) and float(ema_50) < float(ema_200))
        if live_price > float(ema_10) > float(ema_20) > float(ema_50) and above_200:
            ema_alignment = "BULLISH_STACK" if ema_200 is not None else "BULLISH_SHORT_STACK"
        elif float(ema_10) > float(ema_20) > float(ema_50) and (ema_200 is None or live_price > float(ema_200)):
            ema_alignment = "BULLISH_TREND"
        elif live_price < float(ema_10) < float(ema_20) < float(ema_50) and below_200:
            ema_alignment = "BEARISH_STACK" if ema_200 is not None else "BEARISH_SHORT_STACK"
        elif float(ema_10) < float(ema_20) < float(ema_50) and (ema_200 is None or live_price < float(ema_200)):
            ema_alignment = "BEARISH_TREND"

    trend_label = "Neutral / Sideways"
    if live_price > 0 and ema_20 is not None:
        e10 = float(ema_10) if ema_10 is not None else live_price
        e20 = float(ema_20)
        e50 = float(ema_50) if ema_50 is not None else e20
        if e10 > e20 > e50 and (ema_200 is None or live_price > float(ema_200)):
            trend_label = "Strong Bullish Uptrend (EMA Aligned)"
        elif live_price > e20:
            trend_label = "Short-Term Bullish (Above EMA-20)"
        elif e10 < e20 < e50 and (ema_200 is None or live_price < float(ema_200)):
            trend_label = "Bearish Downtrend (EMA Aligned)"
        else:
            trend_label = "Weak / Pulling Back"
    elif live_price > 0 and sma_20 is not None:
        s20 = float(sma_20)
        s50 = float(sma_50) if sma_50 is not None else s20
        if live_price > s20 and s20 >= s50:
            trend_label = "Strong Bullish Uptrend"
        elif live_price > s20:
            trend_label = "Short-Term Bullish (Above SMA-20)"
        elif live_price < s20 and s20 <= s50:
            trend_label = "Bearish Downtrend"
        else:
            trend_label = "Weak / Pulling Back"

    pct_from_high = (
        _quantize_2(((live_price - high_52w) / high_52w) * 100.0)
        if high_52w and high_52w > 0 and live_price > 0
        else None
    )
    pct_from_low = (
        _quantize_2(((live_price - low_52w) / low_52w) * 100.0)
        if low_52w and low_52w > 0 and live_price > 0
        else None
    )

    if news_items:
        data_sources.append("google_news_rss")

    live_quote_payload: dict[str, Any] | None = None
    if q is not None:
        chg = q.last_price - q.prev_close
        chg_pct = ((chg / q.prev_close) * Decimal("100")) if q.prev_close > Decimal("0") else Decimal("0")
        live_quote_payload = {
            "last_price": q.last_price,
            "prev_close": q.prev_close,
            "change": chg,
            "change_pct": chg_pct.quantize(Decimal("0.01")),
            "volume": q.volume,
            "quote_timestamp_utc": q.quote_timestamp_utc,
        }
    elif yf_data and live_price > 0:
        prev_c = Decimal(str((yf_data.get("meta") or {}).get("chartPreviousClose") or live_price))
        lp_dec = Decimal(str(live_price))
        chg = lp_dec - prev_c
        chg_pct = ((chg / prev_c) * Decimal("100")) if prev_c > Decimal("0") else Decimal("0")
        live_quote_payload = {
            "last_price": lp_dec.quantize(Decimal("0.05")),
            "prev_close": prev_c.quantize(Decimal("0.05")),
            "change": chg.quantize(Decimal("0.05")),
            "change_pct": chg_pct.quantize(Decimal("0.01")),
            "volume": int((yf_data.get("meta") or {}).get("regularMarketVolume") or 0),
            "quote_timestamp_utc": now,
        }

    matching_signals = []
    if signals_hub is not None:
        matching_signals = [
            s
            for s in getattr(signals_hub, "signals", [])
            if s.get("instrument_id") == target.instrument_id
            or s.get("canonical_code") == target.canonical_code
        ]

    latest_sig = matching_signals[0] if matching_signals else None
    latest_sig_summary = (
        {
            "id": latest_sig["id"],
            "signal_type": latest_sig["signal_type"],
            "strategy": latest_sig["strategy"],
            "entry_price": latest_sig["entry_price"],
            "stop_loss": latest_sig["stop_loss"],
            "target_price": latest_sig["target_price"],
            "confidence_score": latest_sig["confidence_score"],
        }
        if latest_sig
        else None
    )

    overview_summary = (
        f"{company_name} ({target.canonical_code}) — Listed {target.exchange_code.value} equity "
        f"(Lot size: {target.lot_size}, Tick: ₹{target.tick_size}). Trend: {trend_label}."
    )

    result_doc = {
        "instrument": {
            "instrument_id": target.instrument_id,
            "market_code": target.market_code.value,
            "exchange_code": target.exchange_code.value,
            "symbol": target.symbol,
            "canonical_code": target.canonical_code,
            "company_name": company_name,
            "asset_type": target.asset_type,
            "currency": target.currency,
            "tick_size": target.tick_size,
            "lot_size": target.lot_size,
            "sector": target.sector,
        },
        "overview_summary": overview_summary,
        "source_provider": provider.provider_code,
        "data_sources": data_sources,
        "live_quote": live_quote_payload,
        "performance": {
            "perf_1w_pct": _return_pct(5),
            "perf_1m_pct": _return_pct(21),
            "perf_3m_pct": _return_pct(63),
            "perf_6m_pct": _return_pct(126),
            "perf_1y_pct": _return_pct(min(245, len(closes) - 1)) if len(closes) > 126 else None,
            "day_high": _quantize_2(day_high),
            "day_low": _quantize_2(day_low),
            "fifty_two_week_high": _quantize_2(high_52w),
            "fifty_two_week_low": _quantize_2(low_52w),
            "pct_from_52w_high": pct_from_high,
            "pct_from_52w_low": pct_from_low,
            "sma_20": sma_20,
            "sma_50": sma_50,
            "sma_200": sma_200,
            "ema_10": ema_10,
            "ema_20": ema_20,
            "ema_50": ema_50,
            "ema_200": ema_200,
            "pct_from_ema200": pct_from_ema200,
            "ema_alignment": ema_alignment,
            "rsi_14": rsi_14,
            "rsi_ma_14": rsi_ma_14,
            "trend_label": trend_label,
        },
        "news": news_items,
        "active_signal_count": len(matching_signals),
        "latest_signal_summary": latest_sig_summary,
    }
    return result_doc


_ORDER_BLOCK_CACHE: dict[Any, tuple[float, dict[str, Any]]] = {}
_ORDER_BLOCK_BARS_CACHE: dict[tuple[str, str, str], tuple[float, list[Any]]] = {}
_ORDER_BLOCK_WARMING_KEYS: set[tuple[str, str]] = set()
_ORDER_BLOCK_HISTORY_SAVED_AT: dict[tuple[str, str, str], float] = {}
_ORDER_BLOCK_LOCK = threading.Lock()


def _market_local_tz(market_code: MarketCode) -> ZoneInfo:
    return ZoneInfo("Asia/Kolkata" if market_code == MarketCode.IN else "America/New_York")


def _compact_history_day_payload(
    *,
    market_code: MarketCode,
    timeframe: str,
    session_date: str,
    snapshot_mode: str,
    board_payload: dict[str, Any],
) -> dict[str, Any]:
    return {
        "session_date": session_date,
        "market_code": market_code.value,
        "timeframe": timeframe,
        "source_provider": str(board_payload.get("source_provider") or ""),
        "snapshot_mode": snapshot_mode,
        "generated_at_utc": str(board_payload.get("generated_at_utc") or ""),
        "summary": board_payload.get("summary") or {},
        "sectors": (board_payload.get("sectors") or [])[:12],
        "top_bull": (board_payload.get("top_bull") or [])[:4],
        "top_bear": (board_payload.get("top_bear") or [])[:4],
        "top_stocks": (board_payload.get("items") or [])[:15],
    }


def _persist_ob_history_snapshot(
    db: DbSession | None,
    *,
    market_code: MarketCode,
    timeframe: str,
    session_date: str,
    snapshot_mode: str,
    board_payload: dict[str, Any],
    min_interval_sec: float = 0.0,
) -> None:
    if db is None or not board_payload.get("items"):
        return
    throttle_key = (market_code.value, timeframe, session_date)
    now_ts = time.time()
    if min_interval_sec > 0.0:
        with _ORDER_BLOCK_LOCK:
            last_ts = _ORDER_BLOCK_HISTORY_SAVED_AT.get(throttle_key, 0.0)
            if (now_ts - last_ts) < min_interval_sec:
                return
            _ORDER_BLOCK_HISTORY_SAVED_AT[throttle_key] = now_ts

    setting_key = f"ob_history:{market_code.value}:{timeframe}:{session_date}"
    compact = _compact_history_day_payload(
        market_code=market_code,
        timeframe=timeframe,
        session_date=session_date,
        snapshot_mode=snapshot_mode,
        board_payload=board_payload,
    )
    try:
        existing = db.get(SystemSetting, setting_key)
        if existing is not None:
            prev_mode = str((existing.value or {}).get("snapshot_mode") or "")
            prev_count = int(((existing.value or {}).get("summary") or {}).get("total_stocks") or 0)
            new_count = int((compact.get("summary") or {}).get("total_stocks") or 0)
            # Preserve true intraday/EOD live snapshots rather than replacing them with bar reconstructions
            if prev_mode == "LIVE_SNAPSHOT" and snapshot_mode != "LIVE_SNAPSHOT":
                return
            if snapshot_mode == "HISTORICAL_BARS" and prev_mode == "HISTORICAL_BARS" and new_count <= prev_count:
                return
            existing.value = compact
            existing.updated_at = datetime.now(timezone.utc)
        else:
            db.add(SystemSetting(key=setting_key, value=compact))
        db.commit()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass


def _schedule_ob_bars_warmup(
    *,
    market_code: MarketCode,
    timeframe: str,
    provider: MarketDataProvider,
    equities: list[Any],
    start_utc: datetime,
    now: datetime,
) -> None:
    """Warm uncached Order Block historical OHLCV bars quietly in background without blocking HTTP responses."""
    warm_key = (market_code.value, timeframe)
    with _ORDER_BLOCK_LOCK:
        if warm_key in _ORDER_BLOCK_WARMING_KEYS:
            return
        _ORDER_BLOCK_WARMING_KEYS.add(warm_key)

    def _run_warmup() -> None:
        try:
            for inst in equities:
                bars_cache_key = (provider.provider_code, inst.instrument_id, timeframe)
                ts_now = time.time()
                with _ORDER_BLOCK_LOCK:
                    existing = _ORDER_BLOCK_BARS_CACHE.get(bars_cache_key)
                if existing and (ts_now - existing[0]) < 300.0 and existing[1]:
                    continue
                _yield_if_chart_active()
                try:
                    bars = provider.get_bars(inst, timeframe, start_utc, now)
                except ProviderUnavailableError:
                    continue
                ordered = sorted(bars, key=lambda b: b.bar_start_utc)
                if ordered:
                    with _ORDER_BLOCK_LOCK:
                        _ORDER_BLOCK_BARS_CACHE[bars_cache_key] = (time.time(), ordered)
                time.sleep(0.15)
        finally:
            with _ORDER_BLOCK_LOCK:
                _ORDER_BLOCK_WARMING_KEYS.discard(warm_key)

    _SHARED_WORK_EXECUTOR.submit(_run_warmup)


def fetch_market_order_blocks(
    market_code: MarketCode,
    *,
    timeframe: str = "5m",
    providers: dict[MarketCode, MarketDataProvider],
    monitor: ProviderHealthMonitor,
    now_utc: datetime | None = None,
    db: DbSession | None = None,
) -> dict[str, Any]:
    """Compute live Buyer/Seller Order Flow, Order Block Zones, S/R Levels & Build-Up across the universe."""
    provider = providers.get(market_code)
    if provider is None:
        raise APIError(
            status_code=503,
            code="PROVIDER_UNAVAILABLE",
            message=f"No market data provider configured for {market_code.value}.",
        )

    if now_utc is not None:
        return _build_market_order_blocks(
            market_code,
            timeframe=timeframe,
            provider=provider,
            monitor=monitor,
            now=now_utc,
            sync_bars=True,
        )

    adapter = get_market_adapter(market_code)
    live_now = datetime.now(timezone.utc)
    is_open = bool(adapter.get_live_session_phase(adapter.supported_exchanges[0], live_now)[0])
    ttl = 15.0 if is_open else 60.0
    cache_key = ("ob", market_code.value, timeframe, provider.provider_code, id(provider))
    payload = _single_flight_cached(
        _ORDER_BLOCK_CACHE,
        cache_key,
        ttl_sec=ttl,
        stale_ttl_sec=360.0,
        background_refresh=True,
        compute_fn=lambda: _build_market_order_blocks(
            market_code,
            timeframe=timeframe,
            provider=provider,
            monitor=monitor,
            now=datetime.now(timezone.utc),
            sync_bars=(provider.provider_code == "mock"),
        ),
    )
    if db is not None and payload.get("items"):
        session_date_str = live_now.astimezone(_market_local_tz(market_code)).date().isoformat()
        _persist_ob_history_snapshot(
            db,
            market_code=market_code,
            timeframe=timeframe,
            session_date=session_date_str,
            snapshot_mode="LIVE_SNAPSHOT",
            board_payload=payload,
            min_interval_sec=180.0,
        )
    return payload


def _build_market_order_blocks(
    market_code: MarketCode,
    *,
    timeframe: str,
    provider: MarketDataProvider,
    monitor: ProviderHealthMonitor,
    now: datetime,
    sync_bars: bool = True,
) -> dict[str, Any]:
    from domain.models import AssetType
    from signal_engine.order_block import evaluate_instrument_order_flow

    now_ts = time.time()
    equities = [
        inst
        for inst in provider.get_universe(market_code)
        if inst.asset_type in {AssetType.EQUITY.value, AssetType.ETF.value}
    ]

    t0 = time.perf_counter()
    try:
        quotes = provider.get_quotes(equities, as_of_utc=now)
        flow_map = (
            provider.get_order_flow_snapshots(equities)
            if hasattr(provider, "get_order_flow_snapshots")
            else {}
        )
        latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
        monitor.record_success(provider.provider_code, market_code.value, latency_ms=latency_ms, now_utc=now)
    except ProviderUnavailableError as exc:
        monitor.record_failure(provider.provider_code, market_code.value, error_message=exc.reason, now_utc=now)
        raise APIError(
            status_code=503,
            code="PROVIDER_UNAVAILABLE",
            message="Order flow data provider temporarily unavailable.",
            details={"provider": provider.provider_code},
        ) from exc

    lookback_days = 60 if timeframe == "1d" else (14 if timeframe == "15m" else 7)
    start_utc = now - timedelta(days=lookback_days)
    adapter = get_market_adapter(market_code)
    is_market_open = bool(
        adapter.get_live_session_phase(adapter.supported_exchanges[0], now)[0]
    )

    evaluated: list[dict[str, Any]] = []
    missing_for_warmup: list[Any] = []
    for inst in equities:
        q = quotes.get(inst.instrument_id)
        if q is None:
            continue
        bars_cache_key = (provider.provider_code, inst.instrument_id, timeframe)
        with _ORDER_BLOCK_LOCK:
            cached_bars = _ORDER_BLOCK_BARS_CACHE.get(bars_cache_key)
        if cached_bars and (now_ts - cached_bars[0]) < 300.0 and cached_bars[1]:
            ordered = cached_bars[1]
        elif sync_bars:
            try:
                bars = provider.get_bars(inst, timeframe, start_utc, now)
            except ProviderUnavailableError:
                bars = []
            ordered = sorted(bars, key=lambda b: b.bar_start_utc)
            if ordered:
                with _ORDER_BLOCK_LOCK:
                    _ORDER_BLOCK_BARS_CACHE[bars_cache_key] = (now_ts, ordered)
        else:
            # Fast live path: reuse stale cached bars or provider's in-memory cache immediately and warm async
            ordered = cached_bars[1] if (cached_bars and cached_bars[1]) else []
            if not ordered and hasattr(provider, "_bars_cache"):
                prov_cached = getattr(provider, "_bars_cache", {}).get((inst.instrument_id, timeframe))
                if prov_cached and prov_cached[2]:
                    ordered = sorted(prov_cached[2], key=lambda b: b.bar_start_utc)
            missing_for_warmup.append(inst)

        row = evaluate_instrument_order_flow(
            inst=inst,
            quote=q,
            flow_meta=flow_map.get(inst.instrument_id, {}),
            bars=ordered,
            is_market_open=is_market_open,
        )
        if row is not None:
            evaluated.append(row)

    if missing_for_warmup and not sync_bars:
        _schedule_ob_bars_warmup(
            market_code=market_code,
            timeframe=timeframe,
            provider=provider,
            equities=missing_for_warmup,
            start_utc=start_utc,
            now=now,
        )

    evaluated.sort(key=lambda r: (r["conviction_score"], abs(r["buy_pct"] - 50.0)), reverse=True)
    for idx, item in enumerate(evaluated, start=1):
        item["rank"] = idx

    total_buy = sum(int(i["total_buy_qty"]) for i in evaluated)
    total_sell = sum(int(i["total_sell_qty"]) for i in evaluated)
    tot_all = total_buy + total_sell
    if tot_all > 0:
        mkt_buy_pct = round((total_buy / tot_all) * 100.0, 1)
        mkt_sell_pct = round(100.0 - mkt_buy_pct, 1)
        sentiment = (
            "STRONG BUYERS"
            if mkt_buy_pct >= 58.0
            else "BUYERS EDGE"
            if mkt_buy_pct >= 52.0
            else "STRONG SELLERS"
            if mkt_sell_pct >= 58.0
            else "SELLERS EDGE"
            if mkt_sell_pct >= 52.0
            else "BALANCED FLOW"
        )
    else:
        mkt_buy_pct = 0.0
        mkt_sell_pct = 0.0
        sentiment = "NO FLOW DATA"
    bull_items = [i for i in evaluated if i["bias"] == "BULL"]
    bear_items = [i for i in evaluated if i["bias"] == "BEAR"]

    sector_acc: dict[str, dict[str, Any]] = {}
    for i in evaluated:
        sec = i["sector"] or "Equity"
        rec = sector_acc.setdefault(
            sec,
            {"sector": sec, "bullish_count": 0, "bearish_count": 0, "buy_qty": 0, "sell_qty": 0},
        )
        if i["bias"] == "BULL":
            rec["bullish_count"] += 1
        else:
            rec["bearish_count"] += 1
        rec["buy_qty"] += int(i["total_buy_qty"])
        rec["sell_qty"] += int(i["total_sell_qty"])

    sectors: list[dict[str, Any]] = []
    for sec, rec in sector_acc.items():
        s_tot = max(1, rec["buy_qty"] + rec["sell_qty"])
        sectors.append(
            {
                "sector": sec,
                "bullish_count": rec["bullish_count"],
                "bearish_count": rec["bearish_count"],
                "buy_pct": round((rec["buy_qty"] / s_tot) * 100.0, 1),
                "net_imbalance_pct": round(((rec["buy_qty"] - rec["sell_qty"]) / s_tot) * 100.0, 1),
            }
        )
    sectors.sort(key=lambda s: s["net_imbalance_pct"], reverse=True)

    payload = {
        "market_code": market_code.value,
        "timeframe": timeframe,
        "source_provider": provider.provider_code,
        "generated_at_utc": now.isoformat(),
        "summary": {
            "total_stocks": len(evaluated),
            "bullish_count": len(bull_items),
            "bearish_count": len(bear_items),
            "total_buy_qty": total_buy,
            "total_sell_qty": total_sell,
            "market_buy_pct": mkt_buy_pct,
            "market_sell_pct": mkt_sell_pct,
            "sentiment_label": sentiment,
        },
        "sectors": sectors,
        "top_bull": bull_items[:4],
        "top_bear": bear_items[:4],
        "items": evaluated,
    }

    return payload


def _build_historical_day_from_bars(
    *,
    market_code: MarketCode,
    timeframe: str,
    provider: MarketDataProvider,
    equities: list[Any],
    bars_by_inst: dict[str, list[Any]],
    target_date: date,
    local_tz: ZoneInfo,
) -> dict[str, Any] | None:
    from domain.models import QuoteSnapshot
    from signal_engine.order_block import evaluate_instrument_order_flow

    evaluated: list[dict[str, Any]] = []
    for inst in equities:
        bars = bars_by_inst.get(inst.instrument_id) or []
        if not bars:
            continue
        bars_up_to_d = [b for b in bars if b.bar_start_utc.astimezone(local_tz).date() <= target_date]
        if not bars_up_to_d:
            continue
        day_bars = [b for b in bars_up_to_d if b.bar_start_utc.astimezone(local_tz).date() == target_date]
        if not day_bars:
            continue
        prior_bars = [b for b in bars_up_to_d if b.bar_start_utc.astimezone(local_tz).date() < target_date]
        prev_close = prior_bars[-1].close if prior_bars else day_bars[0].open
        day_vol = sum(int(b.volume or 0) for b in day_bars)
        last_bar = day_bars[-1]
        quote = QuoteSnapshot(
            instrument_id=inst.instrument_id,
            last_price=last_bar.close,
            prev_close=prev_close,
            volume=day_vol,
            quote_timestamp_utc=last_bar.bar_end_utc,
            fetched_at_utc=last_bar.bar_end_utc,
            source_provider=provider.provider_code,
            is_delayed=False,
            delay_seconds=0,
        )
        row = evaluate_instrument_order_flow(
            inst=inst,
            quote=quote,
            flow_meta={},
            bars=bars_up_to_d,
            is_market_open=False,
        )
        if row is not None:
            evaluated.append(row)

    if not evaluated:
        return None

    evaluated.sort(key=lambda r: (r["conviction_score"], abs(r["buy_pct"] - 50.0)), reverse=True)
    for idx, item in enumerate(evaluated, start=1):
        item["rank"] = idx

    total_buy = sum(int(i["total_buy_qty"]) for i in evaluated)
    total_sell = sum(int(i["total_sell_qty"]) for i in evaluated)
    tot_all = total_buy + total_sell
    mkt_buy_pct = round((total_buy / tot_all) * 100.0, 1) if tot_all > 0 else 50.0
    mkt_sell_pct = round(100.0 - mkt_buy_pct, 1)
    sentiment = (
        "STRONG BUYERS"
        if mkt_buy_pct >= 58.0
        else "BUYERS EDGE"
        if mkt_buy_pct >= 52.0
        else "STRONG SELLERS"
        if mkt_sell_pct >= 58.0
        else "SELLERS EDGE"
        if mkt_sell_pct >= 52.0
        else "BALANCED FLOW"
    )
    bull_items = [i for i in evaluated if i["bias"] == "BULL"]
    bear_items = [i for i in evaluated if i["bias"] == "BEAR"]

    sector_acc: dict[str, dict[str, Any]] = {}
    for i in evaluated:
        sec = i["sector"] or "Equity"
        rec = sector_acc.setdefault(
            sec,
            {"sector": sec, "bullish_count": 0, "bearish_count": 0, "buy_qty": 0, "sell_qty": 0},
        )
        if i["bias"] == "BULL":
            rec["bullish_count"] += 1
        else:
            rec["bearish_count"] += 1
        rec["buy_qty"] += int(i["total_buy_qty"])
        rec["sell_qty"] += int(i["total_sell_qty"])

    sectors: list[dict[str, Any]] = []
    for sec, rec in sector_acc.items():
        s_tot = max(1, rec["buy_qty"] + rec["sell_qty"])
        sectors.append(
            {
                "sector": sec,
                "bullish_count": rec["bullish_count"],
                "bearish_count": rec["bearish_count"],
                "buy_pct": round((rec["buy_qty"] / s_tot) * 100.0, 1),
                "net_imbalance_pct": round(((rec["buy_qty"] - rec["sell_qty"]) / s_tot) * 100.0, 1),
            }
        )
    sectors.sort(key=lambda s: s["net_imbalance_pct"], reverse=True)

    return {
        "market_code": market_code.value,
        "timeframe": timeframe,
        "source_provider": provider.provider_code,
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "summary": {
            "total_stocks": len(evaluated),
            "bullish_count": len(bull_items),
            "bearish_count": len(bear_items),
            "total_buy_qty": total_buy,
            "total_sell_qty": total_sell,
            "market_buy_pct": mkt_buy_pct,
            "market_sell_pct": mkt_sell_pct,
            "sentiment_label": sentiment,
        },
        "sectors": sectors,
        "top_bull": bull_items[:4],
        "top_bear": bear_items[:4],
        "items": evaluated,
    }


def fetch_market_order_blocks_history(
    market_code: MarketCode,
    *,
    timeframe: str = "5m",
    days: int = 7,
    providers: dict[MarketCode, MarketDataProvider],
    monitor: ProviderHealthMonitor,
    db: DbSession | None = None,
) -> dict[str, Any]:
    """Return Previous Days' Top High-Conviction Order Flow lists from persisted snapshots and historical bars."""
    provider = providers.get(market_code)
    if provider is None:
        raise APIError(
            status_code=503,
            code="PROVIDER_UNAVAILABLE",
            message=f"No market data provider configured for {market_code.value}.",
        )

    local_tz = _market_local_tz(market_code)
    now_utc = datetime.now(timezone.utc)
    today_local = now_utc.astimezone(local_tz).date()
    prefix = f"ob_history:{market_code.value}:{timeframe}:"

    saved_by_date: dict[str, dict[str, Any]] = {}
    if db is not None:
        rows = db.scalars(
            select(SystemSetting).where(SystemSetting.key.like(f"{prefix}%"))
        ).all()
        for row in rows:
            val = dict(row.value or {})
            sdate = str(val.get("session_date") or row.key.removeprefix(prefix))
            if sdate and (val.get("top_bull") or val.get("top_bear") or val.get("top_stocks")):
                saved_by_date[sdate] = val

    # Identify historical trading dates available from bars cache (or sync a fast batch if cold)
    from domain.models import AssetType

    equities = [
        inst
        for inst in provider.get_universe(market_code)
        if inst.asset_type in {AssetType.EQUITY.value, AssetType.ETF.value}
    ]
    bars_by_inst: dict[str, list[Any]] = {}
    missing_equities: list[Any] = []
    now_ts = time.time()
    for inst in equities:
        bkey = (provider.provider_code, inst.instrument_id, timeframe)
        with _ORDER_BLOCK_LOCK:
            cached = _ORDER_BLOCK_BARS_CACHE.get(bkey)
        ordered = list(cached[1]) if (cached and cached[1]) else []
        if not ordered and hasattr(provider, "_bars_cache"):
            prov_c = getattr(provider, "_bars_cache", {}).get((inst.instrument_id, timeframe))
            if prov_c and prov_c[2]:
                ordered = sorted(prov_c[2], key=lambda b: b.bar_start_utc)
        if ordered:
            bars_by_inst[inst.instrument_id] = ordered
        else:
            missing_equities.append(inst)

    lookback_days = 60 if timeframe == "1d" else (14 if timeframe == "15m" else 10)
    start_utc = now_utc - timedelta(days=lookback_days)
    warm_key = (market_code.value, timeframe)
    with _ORDER_BLOCK_LOCK:
        is_warming_now = warm_key in _ORDER_BLOCK_WARMING_KEYS

    if provider.provider_code == "mock" and missing_equities:
        for inst in missing_equities:
            try:
                bars = provider.get_bars(inst, timeframe, start_utc, now_utc)
            except ProviderUnavailableError:
                continue
            ordered = sorted(bars, key=lambda b: b.bar_start_utc)
            if ordered:
                bars_by_inst[inst.instrument_id] = ordered
                with _ORDER_BLOCK_LOCK:
                    _ORDER_BLOCK_BARS_CACHE[(provider.provider_code, inst.instrument_id, timeframe)] = (
                        now_ts,
                        ordered,
                    )
    elif len(bars_by_inst) < 6 and missing_equities and not is_warming_now and not saved_by_date:
        sync_limit = 6
        for inst in missing_equities[:sync_limit]:
            try:
                bars = provider.get_bars(inst, timeframe, start_utc, now_utc)
            except ProviderUnavailableError:
                continue
            ordered = sorted(bars, key=lambda b: b.bar_start_utc)
            if ordered:
                bars_by_inst[inst.instrument_id] = ordered
                with _ORDER_BLOCK_LOCK:
                    _ORDER_BLOCK_BARS_CACHE[(provider.provider_code, inst.instrument_id, timeframe)] = (
                        now_ts,
                        ordered,
                    )
        if len(missing_equities) > sync_limit:
            _schedule_ob_bars_warmup(
                market_code=market_code,
                timeframe=timeframe,
                provider=provider,
                equities=missing_equities[sync_limit:],
                start_utc=start_utc,
                now=now_utc,
            )
    elif missing_equities and not is_warming_now:
        _schedule_ob_bars_warmup(
            market_code=market_code,
            timeframe=timeframe,
            provider=provider,
            equities=missing_equities,
            start_utc=start_utc,
            now=now_utc,
        )

    prev_dates_set: set[date] = set()
    for blist in bars_by_inst.values():
        for b in blist:
            d = b.bar_start_utc.astimezone(local_tz).date()
            if d < today_local:
                prev_dates_set.add(d)

    # Also ensure any previously persisted past days are included
    for sdate_str in saved_by_date:
        try:
            d_parsed = date.fromisoformat(sdate_str)
            if d_parsed < today_local:
                prev_dates_set.add(d_parsed)
        except ValueError:
            pass

    target_prev_dates = sorted(prev_dates_set, reverse=True)[:days]
    history_days: list[dict[str, Any]] = []
    cached_bar_stock_count = len(bars_by_inst)

    for d in target_prev_dates:
        sdate_str = d.isoformat()
        existing = saved_by_date.get(sdate_str)
        existing_mode = str((existing or {}).get("snapshot_mode") or "")
        existing_total = int(((existing or {}).get("summary") or {}).get("total_stocks") or 0)
        needs_upgrade = (
            existing is None
            or (existing_mode == "HISTORICAL_BARS" and cached_bar_stock_count > existing_total + 5)
        )
        if not needs_upgrade and existing is not None:
            history_days.append(existing)
            continue

        reconstructed = _build_historical_day_from_bars(
            market_code=market_code,
            timeframe=timeframe,
            provider=provider,
            equities=equities,
            bars_by_inst=bars_by_inst,
            target_date=d,
            local_tz=local_tz,
        )
        if reconstructed is not None:
            compact = _compact_history_day_payload(
                market_code=market_code,
                timeframe=timeframe,
                session_date=sdate_str,
                snapshot_mode="HISTORICAL_BARS",
                board_payload=reconstructed,
            )
            _persist_ob_history_snapshot(
                db,
                market_code=market_code,
                timeframe=timeframe,
                session_date=sdate_str,
                snapshot_mode="HISTORICAL_BARS",
                board_payload=reconstructed,
            )
            history_days.append(compact)
        elif existing is not None:
            history_days.append(existing)

    # Sort newest session first
    history_days.sort(key=lambda x: str(x.get("session_date") or ""), reverse=True)
    return {
        "market_code": market_code.value,
        "timeframe": timeframe,
        "source_provider": provider.provider_code,
        "days": history_days[:days],
    }


def inspect_instrument_order_block(
    instrument_id: str,
    *,
    timeframe: str = "5m",
    providers: dict[MarketCode, MarketDataProvider],
    monitor: ProviderHealthMonitor,
) -> dict[str, Any]:
    """Compute live Buyer/Seller Order Flow & Order Block zones on-demand for any NSE, NFO, or MCX instrument."""
    from signal_engine.order_block import evaluate_instrument_order_flow

    target, provider = _resolve_target_instrument(instrument_id, providers)
    now = datetime.now(timezone.utc)
    t0 = time.perf_counter()
    try:
        quotes = provider.get_quotes([target], as_of_utc=now)
        flow_map = (
            provider.get_order_flow_snapshots([target])
            if hasattr(provider, "get_order_flow_snapshots")
            else {}
        )
        lookback_days = 60 if timeframe == "1d" else (14 if timeframe == "15m" else 7)
        bars = provider.get_bars(target, timeframe, now - timedelta(days=lookback_days), now)
        latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
        monitor.record_success(provider.provider_code, target.market_code.value, latency_ms=latency_ms, now_utc=now)
    except ProviderUnavailableError as exc:
        monitor.record_failure(provider.provider_code, target.market_code.value, error_message=exc.reason, now_utc=now)
        raise APIError(
            status_code=503,
            code="PROVIDER_UNAVAILABLE",
            message="Order flow data provider temporarily unavailable.",
            details={"provider": provider.provider_code},
        ) from exc

    q = quotes.get(target.instrument_id)
    if q is None:
        raise APIError(
            status_code=404,
            code="QUOTE_UNAVAILABLE",
            message=f"Live quote unavailable for '{instrument_id}'.",
        )
    adapter = get_market_adapter(target.market_code)
    is_open = _is_target_market_open(adapter, target.exchange_code, now)
    ordered = sorted(bars, key=lambda b: b.bar_start_utc)
    row = evaluate_instrument_order_flow(
        inst=target,
        quote=q,
        flow_meta=flow_map.get(target.instrument_id, {}),
        bars=ordered,
        is_market_open=is_open,
    )
    if row is None:
        raise APIError(
            status_code=422,
            code="INSUFFICIENT_DATA",
            message=f"Could not compute order flow zones for '{target.canonical_code}'.",
        )
    row["rank"] = 0
    return {
        "market_code": target.market_code.value,
        "timeframe": timeframe,
        "source_provider": provider.provider_code,
        "item": row,
    }


def _bars_dicts_to_domain(instrument_id: str, timeframe: str, bar_dicts: list[dict[str, Any]], now: datetime) -> list[Any]:
    from domain.models import OHLCVBar

    out: list[OHLCVBar] = []
    for b in bar_dicts:
        out.append(
            OHLCVBar(
                instrument_id=instrument_id,
                timeframe=timeframe,
                bar_start_utc=b["bar_start_utc"],
                bar_end_utc=b["bar_end_utc"],
                open=Decimal(str(b["open"])),
                high=Decimal(str(b["high"])),
                low=Decimal(str(b["low"])),
                close=Decimal(str(b["close"])),
                volume=int(b.get("volume") or 0),
                is_complete=bool(b.get("is_complete", True)),
                source_provider="market_service",
                fetched_at_utc=now,
            )
        )
    return out


def fetch_instrument_pro_analytics(
    instrument_id: str,
    *,
    timeframe: str = "5m",
    providers: dict[MarketCode, MarketDataProvider],
    monitor: ProviderHealthMonitor,
    settings: Settings,
) -> dict[str, Any]:
    """Return Pro Desk OHLCV bars + PDH/PDL/PDO/PDC, Institutional Candles, Zones, Trendlines, Sweeps, Delta & AI Regime."""
    from domain.models import QuoteSnapshot
    from signal_engine.ai_quant_engine import compute_pro_desk_analytics

    target, provider = _resolve_target_instrument(instrument_id, providers)
    adapter = get_market_adapter(target.market_code)
    live_now = datetime.now(timezone.utc)
    is_open = _is_target_market_open(adapter, target.exchange_code, live_now)
    ttl = 120.0 if timeframe == "1d" else (8.0 if (is_open and timeframe == "1m") else (12.0 if is_open else 60.0))

    def _compute() -> dict[str, Any]:
        bar_limit = 260 if timeframe == "1d" else 320
        bars_payload = fetch_instrument_bars(
            target.instrument_id,
            timeframe=timeframe,
            limit=bar_limit,
            providers=providers,
            monitor=monitor,
            settings=settings,
        )
        now = datetime.now(timezone.utc)
        domain_bars = _bars_dicts_to_domain(target.instrument_id, timeframe, bars_payload["bars"], now)

        lq = bars_payload.get("live_quote")
        quote_obj: QuoteSnapshot | None = None
        if isinstance(lq, dict) and Decimal(str(lq.get("last_price") or 0)) > Decimal("0"):
            quote_obj = QuoteSnapshot(
                instrument_id=bars_payload["instrument"]["instrument_id"],
                last_price=Decimal(str(lq["last_price"])),
                prev_close=Decimal(str(lq.get("prev_close") or lq["last_price"])),
                volume=int(lq.get("volume") or 0),
                quote_timestamp_utc=lq.get("quote_timestamp_utc") or now,
                fetched_at_utc=now,
                source_provider=bars_payload["source_provider"],
                is_delayed=bool(bars_payload["data_freshness"].get("is_stale")),
                delay_seconds=int(bars_payload["data_freshness"].get("delay_seconds") or 0),
            )

        analytics = compute_pro_desk_analytics(bars=domain_bars, quote=quote_obj)
        return {
            **bars_payload,
            "pro_analytics": analytics,
        }

    cache_key = ("pro_analytics", provider.provider_code, id(provider), target.instrument_id, timeframe)
    return _single_flight_cached(
        _PRO_ANALYTICS_CACHE,
        cache_key,
        ttl_sec=ttl,
        stale_ttl_sec=240.0,
        background_refresh=True,
        compute_fn=_compute,
    )


def run_instrument_backtest(
    instrument_id: str,
    *,
    strategy: str = "ensemble",
    timeframe: str = "15m",
    initial_capital: float = 100_000.0,
    risk_per_trade_pct: float = 1.0,
    providers: dict[MarketCode, MarketDataProvider],
    monitor: ProviderHealthMonitor,
    settings: Settings,
) -> dict[str, Any]:
    """Execute Signals-Only historical strategy backtest on live/cached OHLCV candles."""
    from signal_engine.ai_quant_engine import run_strategy_backtest

    bar_limit = 360 if timeframe != "1d" else 260
    bars_payload = fetch_instrument_bars(
        instrument_id,
        timeframe=timeframe,
        limit=bar_limit,
        providers=providers,
        monitor=monitor,
        settings=settings,
    )
    now = datetime.now(timezone.utc)
    domain_bars = _bars_dicts_to_domain(instrument_id, timeframe, bars_payload["bars"], now)
    result = run_strategy_backtest(
        domain_bars,
        strategy=strategy,
        initial_capital=initial_capital,
        risk_per_trade_pct=risk_per_trade_pct,
    )
    return {
        "instrument": bars_payload["instrument"],
        "timeframe": timeframe,
        "source_provider": bars_payload["source_provider"],
        "backtest": result,
    }


