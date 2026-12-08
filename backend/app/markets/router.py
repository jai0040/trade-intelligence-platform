"""Market status, benchmark indices, instrument search, and OHLCV bars REST router."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session as DbSession

from app.authentication.dependencies import AuthContext, get_app_settings, get_current_auth, get_db, require_csrf
from app.core.config import Settings
from app.core.errors import APIError
from app.markets.schemas import (
    IndexSnapshotResponse,
    InstrumentBarsResponse,
    InstrumentDossierResponse,
    InstrumentQuoteResponse,
    InstrumentSummaryResponse,
    MarketStatusResponse,
)
from app.markets.service import (
    build_all_market_statuses,
    fetch_instrument_bars,
    fetch_instrument_dossier,
    fetch_instrument_pro_analytics,
    fetch_instrument_quote,
    fetch_market_indices,
    fetch_market_order_blocks,
    fetch_market_order_blocks_history,
    inspect_instrument_order_block,
    list_instruments_by_segment,
    run_instrument_backtest,
    search_instruments,
)
from data_providers.base import MarketDataProvider
from data_providers.freshness import ProviderHealthMonitor
from domain.models import MarketCode

router = APIRouter(tags=["markets"])


def _get_providers(request: Request) -> dict[MarketCode, MarketDataProvider]:
    return request.app.state.market_providers


def _get_health_monitor(request: Request) -> ProviderHealthMonitor:
    return request.app.state.provider_health_monitor


@router.get("/markets/status", response_model=list[MarketStatusResponse])
def get_markets_status(
    request: Request,
    _auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> list[MarketStatusResponse]:
    """Live open/closed status, session phases, and data freshness for India & US exchanges."""
    rows = build_all_market_statuses(
        providers=_get_providers(request),
        monitor=_get_health_monitor(request),
        settings=settings,
        db=db,
    )
    return [MarketStatusResponse(**row) for row in rows]


@router.get("/markets/{market_code}/indices", response_model=list[IndexSnapshotResponse])
def get_market_indices(
    market_code: Literal["IN", "US"],
    request: Request,
    _auth: AuthContext = Depends(get_current_auth),
    settings: Settings = Depends(get_app_settings),
) -> list[IndexSnapshotResponse]:
    """Benchmark indices for India (NIFTY 50, SENSEX, BANKNIFTY) or US (SPY, QQQ, DIA)."""
    rows = fetch_market_indices(
        MarketCode(market_code),
        providers=_get_providers(request),
        monitor=_get_health_monitor(request),
        settings=settings,
    )
    return [IndexSnapshotResponse(**row) for row in rows]


@router.get("/instruments/search", response_model=list[InstrumentSummaryResponse])
def search_instruments_endpoint(
    request: Request,
    q: str = Query(..., min_length=1, max_length=40),
    market: Literal["ALL", "IN", "US"] = Query(default="ALL"),
    _auth: AuthContext = Depends(get_current_auth),
) -> list[InstrumentSummaryResponse]:
    """Search active equities, ETFs, and indices across India and US markets."""
    matches = search_instruments(q, market_filter=market, providers=_get_providers(request))
    return [
        InstrumentSummaryResponse(
            instrument_id=inst.instrument_id,
            market_code=inst.market_code.value,
            exchange_code=inst.exchange_code.value,
            symbol=inst.symbol,
            canonical_code=inst.canonical_code,
            company_name=inst.company_name,
            asset_type=inst.asset_type,
            currency=inst.currency,
            tick_size=inst.tick_size,
            lot_size=inst.lot_size,
            sector=inst.sector,
        )
        for inst in matches
    ]


@router.get("/instruments/catalog", response_model=list[InstrumentSummaryResponse])
def list_instruments_catalog_endpoint(
    request: Request,
    segment: Literal[
        "ALL", "NIFTY50", "NIFTY100", "FUTURE_STOCKS", "INDEX_FUTURES", "MCX", "GLOBAL_SPOT"
    ] = Query(default="ALL"),
    market: Literal["ALL", "IN", "US"] = Query(default="IN"),
    limit: int = Query(default=250, ge=1, le=500),
    _auth: AuthContext = Depends(get_current_auth),
) -> list[InstrumentSummaryResponse]:
    """List instruments by market segment (Nifty 50, Nifty 100, NFO Future Stocks, Index Futures, MCX, Global Spot)."""
    items = list_instruments_by_segment(
        segment,
        market_filter=market,
        limit=limit,
        providers=_get_providers(request),
    )
    return [
        InstrumentSummaryResponse(
            instrument_id=inst.instrument_id,
            market_code=inst.market_code.value,
            exchange_code=inst.exchange_code.value,
            symbol=inst.symbol,
            canonical_code=inst.canonical_code,
            company_name=inst.company_name,
            asset_type=inst.asset_type,
            currency=inst.currency,
            tick_size=inst.tick_size,
            lot_size=inst.lot_size,
            sector=inst.sector,
        )
        for inst in items
    ]


@router.get("/instruments/{instrument_id}/bars", response_model=InstrumentBarsResponse)
def get_instrument_bars_endpoint(
    instrument_id: str,
    request: Request,
    timeframe: Literal["1m", "5m", "10m", "15m", "30m", "1h", "1d"] = Query(default="5m"),
    limit: int = Query(default=200, ge=10, le=1000),
    _auth: AuthContext = Depends(get_current_auth),
    settings: Settings = Depends(get_app_settings),
) -> InstrumentBarsResponse:
    """Return ordered OHLCV bars (including active live forming candle) with freshness metadata."""
    payload = fetch_instrument_bars(
        instrument_id,
        timeframe=timeframe,
        limit=limit,
        providers=_get_providers(request),
        monitor=_get_health_monitor(request),
        settings=settings,
    )
    return InstrumentBarsResponse(**payload)


@router.get("/instruments/{instrument_id}/quote", response_model=InstrumentQuoteResponse)
def get_instrument_quote_endpoint(
    instrument_id: str,
    request: Request,
    _auth: AuthContext = Depends(get_current_auth),
    settings: Settings = Depends(get_app_settings),
) -> InstrumentQuoteResponse:
    """Return real-time quote snapshot & freshness for a single resolved instrument."""
    payload = fetch_instrument_quote(
        instrument_id,
        providers=_get_providers(request),
        monitor=_get_health_monitor(request),
        settings=settings,
    )
    return InstrumentQuoteResponse(**payload)


@router.get("/instruments/{instrument_id}/dossier", response_model=InstrumentDossierResponse)
def get_instrument_dossier_endpoint(
    instrument_id: str,
    request: Request,
    _auth: AuthContext = Depends(get_current_auth),
    settings: Settings = Depends(get_app_settings),
) -> InstrumentDossierResponse:
    """Return full stock profile, 52W/multi-period performance, technicals, active signals & live news."""
    payload = fetch_instrument_dossier(
        instrument_id,
        providers=_get_providers(request),
        monitor=_get_health_monitor(request),
        settings=settings,
        signals_hub=getattr(request.app.state, "signals_hub", None),
    )
    return InstrumentDossierResponse(**payload)


def _require_subscriber_feature(auth: AuthContext, feature_key: str, feature_label: str) -> None:
    """Enforce subscription tier access for subscriber accounts only."""
    if auth.role_code != "subscriber":
        return
    if not auth.feature_access.get(feature_key, False):
        raise APIError(
            status_code=403,
            code="PLAN_UPGRADE_REQUIRED",
            message=f"{feature_label} requires an upgraded Subscription Plan (PRO Premium ₹699/month).",
            details={"required_feature": feature_key, "plan_tier": auth.plan_tier},
        )


@router.get("/markets/{market_code}/order-blocks")
def get_market_order_blocks_endpoint(
    market_code: Literal["IN", "US"],
    request: Request,
    timeframe: Literal["5m", "15m", "1d"] = Query(default="5m"),
    db: DbSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_auth),
) -> dict[str, object]:
    """Return live Buyer/Seller Order Book depth, Futures OI Build-Up, and Order Block zones."""
    _require_subscriber_feature(auth, "order_flow_zones", "Order Flow & Zones")
    return fetch_market_order_blocks(
        MarketCode(market_code),
        timeframe=timeframe,
        providers=_get_providers(request),
        monitor=_get_health_monitor(request),
        db=db,
    )


@router.get("/markets/{market_code}/order-blocks/history")
def get_market_order_blocks_history_endpoint(
    market_code: Literal["IN", "US"],
    request: Request,
    timeframe: Literal["5m", "15m", "1d"] = Query(default="5m"),
    days: int = Query(default=7, ge=1, le=30),
    db: DbSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_auth),
) -> dict[str, Any]:
    """Return Previous Days' Top High-Conviction Bullish & Bearish Order Flow lists."""
    _require_subscriber_feature(auth, "order_flow_zones", "Order Flow & Zones")
    return fetch_market_order_blocks_history(
        MarketCode(market_code),
        timeframe=timeframe,
        days=days,
        providers=_get_providers(request),
        monitor=_get_health_monitor(request),
        db=db,
    )


@router.get("/markets/{market_code}/order-blocks/inspect")
def inspect_market_order_block_endpoint(
    market_code: Literal["IN", "US"],
    request: Request,
    instrument_id: str = Query(..., min_length=1, max_length=64),
    timeframe: Literal["5m", "15m", "1d"] = Query(default="5m"),
    auth: AuthContext = Depends(get_current_auth),
) -> dict[str, object]:
    """Compute live Order Flow, Order Block Zones, VWAP & Pivots on-demand for any catalog symbol."""
    _require_subscriber_feature(auth, "order_flow_zones", "Order Flow & Zones")
    return inspect_instrument_order_block(
        instrument_id,
        timeframe=timeframe,
        providers=_get_providers(request),
        monitor=_get_health_monitor(request),
    )


class BacktestRunRequest(BaseModel):
    strategy: Literal["ensemble", "ema_trend", "rsi_momentum", "orb_breakout"] = "ensemble"
    timeframe: Literal["1m", "5m", "10m", "15m", "30m", "1h", "1d"] = "15m"
    initial_capital: float = Field(default=100_000.0, ge=1000.0, le=100_000_000.0)
    risk_per_trade_pct: float = Field(default=1.0, ge=0.25, le=5.0)


@router.get("/instruments/{instrument_id}/pro-analytics")
def get_instrument_pro_analytics_endpoint(
    instrument_id: str,
    request: Request,
    timeframe: Literal["1m", "5m", "10m", "15m", "30m", "1h", "1d"] = Query(default="5m"),
    auth: AuthContext = Depends(get_current_auth),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Return full Pro Zone Desk overlays, Institutional Candles, Session Delta Tape, AI Regime & Ensemble score."""
    _require_subscriber_feature(auth, "pro_zone_desk", "Pro Zone & AI Desk")
    return fetch_instrument_pro_analytics(
        instrument_id,
        timeframe=timeframe,
        providers=_get_providers(request),
        monitor=_get_health_monitor(request),
        settings=settings,
    )


@router.post(
    "/instruments/{instrument_id}/backtest",
    dependencies=[Depends(require_csrf)],
)
def run_instrument_backtest_endpoint(
    instrument_id: str,
    payload: BacktestRunRequest,
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    settings: Settings = Depends(get_app_settings),
) -> dict[str, Any]:
    """Run Signals-Only historical strategy backtest for any Equity, Index, NFO Futures, or MCX Commodity."""
    _require_subscriber_feature(auth, "pro_zone_desk", "Pro Zone & AI Desk")
    return run_instrument_backtest(
        instrument_id,
        strategy=payload.strategy,
        timeframe=payload.timeframe,
        initial_capital=payload.initial_capital,
        risk_per_trade_pct=payload.risk_per_trade_pct,
        providers=_get_providers(request),
        monitor=_get_health_monitor(request),
        settings=settings,
    )
