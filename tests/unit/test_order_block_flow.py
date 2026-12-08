"""Unit tests for Order Block, Buyer/Seller Pressure, Futures OI Build-Up, and API Service."""

from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for p in (str(ROOT), str(ROOT / "backend"), str(ROOT / "trading-engine")):
    if p not in sys.path:
        sys.path.insert(0, p)

from data_providers.freshness import ProviderHealthMonitor
from data_providers.mock_provider import MockMarketDataProvider
from domain.models import ExchangeCode, Instrument, MarketCode, OHLCVBar, QuoteSnapshot
from app.markets.service import fetch_market_order_blocks, fetch_market_order_blocks_history
from signal_engine.order_block import evaluate_instrument_order_flow


def _make_inst(sym: str = "RELIANCE") -> Instrument:
    return Instrument(
        instrument_id=f"in_{sym.lower()}",
        market_code=MarketCode.IN,
        exchange_code=ExchangeCode.NSE,
        symbol=sym,
        canonical_code=f"NSE:{sym}",
        company_name=f"{sym} Industries Ltd.",
        asset_type="EQUITY",
        currency="INR",
        tick_size=Decimal("0.05"),
        sector="Energy",
    )


def _make_bars(inst: Instrument, now: datetime) -> list[OHLCVBar]:
    bars: list[OHLCVBar] = []
    px = Decimal("1300.00")
    start = now - timedelta(minutes=5 * 35)
    for idx in range(35):
        bs = start + timedelta(minutes=5 * idx)
        be = bs + timedelta(minutes=5)
        # Put a bearish candle at idx 25 followed by strong bullish displacement
        if idx == 25:
            o, h, l, c = px, px + Decimal("1.00"), px - Decimal("4.00"), px - Decimal("3.00")
            vol = 180_000
        elif idx in (26, 27):
            o = px - Decimal("2.00")
            c = px + Decimal("14.00")
            h = c + Decimal("1.50")
            l = o - Decimal("0.50")
            vol = 420_000
        else:
            o = px
            c = px + Decimal("1.50")
            h = c + Decimal("1.00")
            l = o - Decimal("0.80")
            vol = 120_000
        bars.append(
            OHLCVBar(
                instrument_id=inst.instrument_id,
                timeframe="5m",
                bar_start_utc=bs,
                bar_end_utc=be,
                open=o,
                high=h,
                low=l,
                close=c,
                volume=vol,
                is_complete=True,
                source_provider="test",
                fetched_at_utc=now,
            )
        )
        px = c
    return bars


def test_order_flow_live_book_and_nfo_oi() -> None:
    inst = _make_inst("RELIANCE")
    now = datetime(2026, 12, 4, 9, 0, tzinfo=timezone.utc)
    bars = _make_bars(inst, now)
    quote = QuoteSnapshot(
        instrument_id=inst.instrument_id,
        last_price=bars[-1].close,
        prev_close=Decimal("1305.00"),
        volume=2_500_000,
        quote_timestamp_utc=now,
        fetched_at_utc=now,
        source_provider="angelone",
        is_delayed=False,
        delay_seconds=0,
    )
    flow_meta = {
        "total_buy_qty": 845_000,
        "total_sell_qty": 320_000,
        "vwap": bars[-1].close - Decimal("6.00"),
        "futures_oi": 4_120_000,
        "futures_symbol": "RELIANCE30DEC26FUT",
        "futures_pct_change": Decimal("1.92"),
        "oi_source": "NFO_FUTURES",
        "depth_buy": [{"price": "1340.00", "quantity": 5000, "orders": 12}],
        "depth_sell": [{"price": "1340.50", "quantity": 2100, "orders": 6}],
    }
    res = evaluate_instrument_order_flow(inst=inst, quote=quote, flow_meta=flow_meta, bars=bars)
    assert res is not None
    assert res["bias"] == "BULL"
    assert res["buildup_type"] == "LONG BUILD-UP"
    assert res["pressure_source"] == "LIVE_ORDER_BOOK"
    assert res["buy_pct"] > 70.0
    assert res["oi_source"] == "NFO_FUTURES"
    assert res["futures_oi"] == 4_120_000
    assert Decimal(res["ob_zone_high"]) > Decimal(res["ob_zone_low"])
    assert Decimal(res["s1"]) < Decimal(res["last_price"]) < Decimal(res["r1"])


def test_order_flow_closed_book_fallback_and_board_service() -> None:
    now = datetime(2026, 12, 4, 11, 0, tzinfo=timezone.utc)
    mock = MockMarketDataProvider()
    monitor = ProviderHealthMonitor()
    board = fetch_market_order_blocks(
        MarketCode.IN,
        timeframe="5m",
        providers={MarketCode.IN: mock},
        monitor=monitor,
        now_utc=now,
    )
    assert board["market_code"] == "IN"
    assert board["summary"]["total_stocks"] > 0
    assert len(board["items"]) == board["summary"]["total_stocks"]
    assert board["items"][0]["rank"] == 1
    assert board["items"][0]["pressure_source"] == "SESSION_VOLUME_FLOW"

    # Verify one-sided post-market AMO leftovers (e.g. 0 buyers / 99800 sellers) do NOT fake 0%/100% when closed
    inst = _make_inst("WIPRO")
    bars = _make_bars(inst, now)
    quote = QuoteSnapshot(
        instrument_id=inst.instrument_id,
        last_price=bars[-1].close,
        prev_close=Decimal("1305.00"),
        volume=1_500_000,
        quote_timestamp_utc=now,
        fetched_at_utc=now,
        source_provider="angelone",
        is_delayed=False,
        delay_seconds=0,
    )
    closed_res = evaluate_instrument_order_flow(
        inst=inst,
        quote=quote,
        flow_meta={"total_buy_qty": 0, "total_sell_qty": 99_800, "vwap": bars[-1].close - Decimal("4.00")},
        bars=bars,
        is_market_open=False,
    )
    assert closed_res is not None
    assert closed_res["pressure_source"] == "SESSION_VOLUME_FLOW"
    assert closed_res["buy_pct"] > 50.0


def test_flat_tick_with_bullish_candles_and_passive_ask_wall_does_not_flip_to_sell() -> None:
    inst = _make_inst("HDFCBANK")
    now = datetime(2026, 12, 4, 9, 0, tzinfo=timezone.utc)
    bars = _make_bars(inst, now)
    # Price barely -0.02% below prev_close, above VWAP, while passive sell depth wall sits above price
    last_px = bars[-1].close
    prev_px = (last_px * Decimal("1.0002")).quantize(Decimal("0.01"))
    quote = QuoteSnapshot(
        instrument_id=inst.instrument_id,
        last_price=last_px,
        prev_close=prev_px,
        volume=3_000_000,
        quote_timestamp_utc=now,
        fetched_at_utc=now,
        source_provider="angelone",
        is_delayed=False,
        delay_seconds=0,
    )
    res = evaluate_instrument_order_flow(
        inst=inst,
        quote=quote,
        flow_meta={
            "total_buy_qty": 320_000,
            "total_sell_qty": 680_000,
            "vwap": last_px - Decimal("3.00"),
            "day_open": prev_px,
            "day_high": last_px + Decimal("2.00"),
            "day_low": last_px - Decimal("10.00"),
        },
        bars=bars,
        is_market_open=True,
    )
    assert res is not None
    assert res["bias"] == "BULL"
    assert res["buildup_type"] != "SHORT BUILD-UP"
    # Dampened against diverging bullish executed candle volume (not extreme 32%)
    assert res["buy_pct"] > 45.0

    # Quote-only fallback when cold bars are still warming in background
    cold_res = evaluate_instrument_order_flow(
        inst=inst,
        quote=quote,
        flow_meta={
            "total_buy_qty": 600_000,
            "total_sell_qty": 400_000,
            "vwap": last_px - Decimal("2.00"),
            "day_open": prev_px - Decimal("5.00"),
            "day_high": last_px + Decimal("1.00"),
            "day_low": prev_px - Decimal("6.00"),
        },
        bars=[],
        is_market_open=True,
    )
    assert cold_res is not None
    assert cold_res["bias"] == "BULL"
    assert len(cold_res["sparkline"]) == 6


def test_order_flow_history_reconstructs_previous_days() -> None:
    mock = MockMarketDataProvider()
    monitor = ProviderHealthMonitor()
    # Warm board bars and fetch previous days' history using 1d bars
    hist = fetch_market_order_blocks_history(
        MarketCode.IN,
        timeframe="1d",
        days=5,
        providers={MarketCode.IN: mock},
        monitor=monitor,
        db=None,
    )
    assert hist["market_code"] == "IN"
    assert hist["timeframe"] == "1d"
    assert len(hist["days"]) > 0
    first_day = hist["days"][0]
    assert first_day["summary"]["total_stocks"] > 0
    assert len(first_day["top_bull"]) <= 4
    assert len(first_day["top_bear"]) <= 4
    assert len(first_day["top_stocks"]) > 0
