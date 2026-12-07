"""Unit tests for MCX/NFO futures support, Pro Desk chart analytics, AI Regime/Ensemble, and Backtester."""

from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for p in (str(ROOT), str(ROOT / "backend"), str(ROOT / "trading-engine")):
    if p not in sys.path:
        sys.path.insert(0, p)

from adapters.india.adapter import IndiaMarketAdapter
from app.core.config import Settings
from app.markets.schemas import InstrumentSummaryResponse, MarketStatusResponse
from app.markets.service import (
    build_all_market_statuses,
    fetch_instrument_pro_analytics,
    run_instrument_backtest,
    search_instruments,
)
from data_providers.freshness import ProviderHealthMonitor
from data_providers.mock_provider import MockMarketDataProvider
from domain.models import ExchangeCode, MarketCode
from signal_engine.ai_quant_engine import compute_pro_desk_analytics, run_strategy_backtest


def test_mcx_and_nfo_session_hours_and_resolution() -> None:
    adapter = IndiaMarketAdapter()
    sess_date = datetime(2026, 12, 7, 10, 0, tzinfo=timezone.utc).date()
    mcx_sess = adapter.get_session_window(ExchangeCode.MCX, sess_date)
    assert mcx_sess.is_trading_day is True
    assert mcx_sess.session_5m_bars == 174

    mock = MockMarketDataProvider()
    gold = mock.resolve_instrument("GOLD")
    nifty_fut = mock.resolve_instrument("NIFTYFUT")
    assert gold is not None and gold.exchange_code == ExchangeCode.MCX
    assert nifty_fut is not None and nifty_fut.exchange_code == ExchangeCode.NFO


def test_pro_desk_analytics_and_backtester_on_mcx_gold() -> None:
    mock = MockMarketDataProvider()
    monitor = ProviderHealthMonitor()
    settings = Settings()

    gold = mock.resolve_instrument("in_mcx_gold")
    assert gold is not None
    now = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)
    bars = mock.get_bars(gold, "5m", now - timedelta(days=5), now)
    quotes = mock.get_quotes([gold], as_of_utc=now)
    analytics = compute_pro_desk_analytics(bars=bars, quote=quotes.get(gold.instrument_id))

    assert "regime" in analytics
    assert analytics["regime"]["volatility_level"] in {"LOW", "MEDIUM", "HIGH"}
    assert len(analytics["ensemble"]["voters"]) == 6
    assert analytics["previous_day"] is not None
    assert analytics["previous_day"]["pdh"] >= analytics["previous_day"]["pdl"]
    assert len(analytics["vwap_series"]) == len(bars)
    assert len(analytics["delta_tape"]) > 0

    bt = run_strategy_backtest(bars, strategy="ensemble", initial_capital=100_000.0, risk_per_trade_pct=1.0)
    assert bt["bars_tested"] == len(bars)
    assert len(bt["equity_curve"]) > 0

    # End-to-end backend service calls
    pro_res = fetch_instrument_pro_analytics(
        "in_mcx_gold",
        timeframe="5m",
        providers={MarketCode.IN: mock},
        monitor=monitor,
        settings=settings,
    )
    assert pro_res["instrument"]["canonical_code"] == "MCX:GOLD"
    assert pro_res["pro_analytics"]["ensemble"]["direction"] in {"BULLISH", "BEARISH", "NEUTRAL"}

    bt_res = run_instrument_backtest(
        "in_mcx_gold",
        strategy="rsi_momentum",
        timeframe="15m",
        initial_capital=100_000.0,
        risk_per_trade_pct=1.0,
        providers={MarketCode.IN: mock},
        monitor=monitor,
        settings=settings,
    )
    assert bt_res["backtest"]["strategy"] == "rsi_momentum"


def test_market_status_and_instrument_search_schemas_accept_nfo_mcx() -> None:
    mock_in = MockMarketDataProvider()
    mock_us = MockMarketDataProvider()
    monitor = ProviderHealthMonitor()
    settings = Settings()

    statuses = build_all_market_statuses(
        providers={MarketCode.IN: mock_in, MarketCode.US: mock_us},
        monitor=monitor,
        settings=settings,
    )
    validated_statuses = [MarketStatusResponse(**row) for row in statuses]
    in_exchanges = {row.exchange_code for row in validated_statuses if row.market_code == "IN"}
    assert {"NSE", "BSE", "NFO", "MCX"}.issubset(in_exchanges)

    gold_hits = search_instruments("GOLD", market_filter="IN", providers={MarketCode.IN: mock_in, MarketCode.US: mock_us})
    validated_hits = [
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
        for inst in gold_hits
    ]
    assert any(hit.exchange_code == "MCX" and hit.symbol == "GOLD" for hit in validated_hits)
