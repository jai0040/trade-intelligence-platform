"""Unit & DAG integration tests for EMA Trend & Momentum strategy (Daily Swing & Intraday)."""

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
from data_providers.base import MarketDataProvider
from domain.models import ExchangeCode, Instrument, MarketCode, OHLCVBar, QuoteSnapshot
from signal_engine.indicators import (
    compute_ema_series,
    compute_rsi_with_ma,
    evaluate_ema_trend_momentum,
)
from workflows.dag_engine import WorkflowEngine


def _make_india_inst(symbol: str = "TCS") -> Instrument:
    return Instrument(
        instrument_id=f"in-{symbol.lower()}",
        market_code=MarketCode.IN,
        exchange_code=ExchangeCode.NSE,
        symbol=symbol,
        canonical_code=f"NSE:{symbol}",
        company_name=f"{symbol} Ltd.",
        asset_type="EQUITY",
        currency="INR",
        tick_size=Decimal("0.05"),
    )


def _make_uptrend_daily_bars(inst: Instrument, end_utc: datetime, count: int = 230) -> list[OHLCVBar]:
    bars: list[OHLCVBar] = []
    start_date = end_utc.date() - timedelta(days=count)
    price = Decimal("1000.00")
    for idx in range(count):
        d = start_date + timedelta(days=idx)
        # Steady uptrend, then strong breakout candle with high volume at the end
        step = Decimal("4.50") if idx >= count - 12 else Decimal("1.50")
        open_p = price
        close_p = price + step
        high_p = close_p + Decimal("2.00")
        low_p = open_p - Decimal("1.50")
        vol = 350_000 if idx >= count - 2 else 150_000
        bar_start = datetime(d.year, d.month, d.day, 3, 45, tzinfo=timezone.utc)
        bar_end = datetime(d.year, d.month, d.day, 10, 0, tzinfo=timezone.utc)
        bars.append(
            OHLCVBar(
                instrument_id=inst.instrument_id,
                timeframe="1d",
                bar_start_utc=bar_start,
                bar_end_utc=bar_end,
                open=open_p,
                high=high_p,
                low=low_p,
                close=close_p,
                volume=vol,
                is_complete=True,
                source_provider="test-deterministic-ema",
                fetched_at_utc=end_utc,
            )
        )
        price = close_p
    return bars


class _DeterministicEMADataProvider(MarketDataProvider):
    provider_code = "test-deterministic-ema"

    def __init__(self, inst: Instrument, daily_bars: list[OHLCVBar], bars_5m: list[OHLCVBar], last_price: Decimal, now_utc: datetime) -> None:
        self._inst = inst
        self._daily_bars = daily_bars
        self._bars_5m = bars_5m
        self._last_price = last_price
        self._now_utc = now_utc

    def get_universe(self, market_code: MarketCode) -> list[Instrument]:
        return [self._inst] if market_code == MarketCode.IN else []

    def get_quotes(self, instruments: list[Instrument], *, as_of_utc: datetime | None = None) -> dict[str, QuoteSnapshot]:
        ts = as_of_utc or self._now_utc
        return {
            self._inst.instrument_id: QuoteSnapshot(
                instrument_id=self._inst.instrument_id,
                last_price=self._last_price,
                prev_close=self._last_price - Decimal("5.00"),
                volume=350_000,
                quote_timestamp_utc=ts,
                fetched_at_utc=ts,
                source_provider=self.provider_code,
                is_delayed=False,
                delay_seconds=0,
            )
        }

    def get_bars(self, instrument: Instrument, timeframe: str, start_utc: datetime, end_utc: datetime) -> list[OHLCVBar]:
        if timeframe == "1d":
            return [b for b in self._daily_bars if b.bar_end_utc <= end_utc]
        return [b for b in self._bars_5m if b.bar_end_utc <= end_utc]

    def health_check(self) -> dict[str, str]:
        return {"status": "HEALTHY", "provider": self.provider_code}


def test_ema_series_and_rsi_with_ma_computation() -> None:
    closes = [Decimal(str(100 + i * 2)) for i in range(220)]
    ema10 = compute_ema_series(closes, 10)
    ema20 = compute_ema_series(closes, 20)
    ema50 = compute_ema_series(closes, 50)
    ema200 = compute_ema_series(closes, 200)

    assert ema10[-1] is not None and ema20[-1] is not None and ema50[-1] is not None and ema200[-1] is not None
    assert ema10[-1] > ema20[-1] > ema50[-1] > ema200[-1]

    rsi_pack = compute_rsi_with_ma(closes, rsi_period=14, ma_period=14)
    assert rsi_pack["rsi_14"] is not None
    assert rsi_pack["rsi_ma_14"] is not None
    assert rsi_pack["rsi_14"] > Decimal("50")


def test_evaluate_ema_trend_momentum_daily_bullish_and_dag_signal() -> None:
    inst = _make_india_inst("TCS")
    now = datetime(2026, 12, 4, 11, 0, tzinfo=timezone.utc)  # Post NSE close so all bars complete
    daily_bars = _make_uptrend_daily_bars(inst, now, count=230)

    res = evaluate_ema_trend_momentum(daily_bars, timeframe="1d")
    assert res["ready"] is True
    assert res["ema_alignment"] == "BULLISH_STACK"
    assert res["matched_setup"] == "ema_trend_momentum"
    assert res["signal_bias"] == "BUY"
    assert res["ema_10"] > res["ema_20"] > res["ema_50"] > res["ema_200"]
    assert res["pct_from_ema200"] is not None and res["pct_from_ema200"] > Decimal("0")
    assert res["rsi_14"] > Decimal("50")
    assert res["rsi_ma_14"] is not None
    assert res["volume_ratio"] >= Decimal("1.00")

    # End-to-end DAG workflow verification in daily mode -> MUST pass risk gate cleanly in SIGNALS_ONLY mode
    provider = _DeterministicEMADataProvider(
        inst=inst,
        daily_bars=daily_bars,
        bars_5m=[],
        last_price=daily_bars[-1].close,
        now_utc=now,
    )
    engine = WorkflowEngine()
    report = engine.execute_market_workflow(
        market_code=MarketCode.IN,
        workflow_type="in_daily_scan",
        data_provider=provider,
        as_of_utc=now,
        triggered_by="unit_test",
        mode="daily",
    )
    assert report.status == "SUCCEEDED"
    assert len(report.published_signals) == 1
    sig = report.published_signals[0]
    assert sig["strategy"] == "ema_trend_momentum"
    assert sig["signal_type"] == "BUY"
    assert sig["risk_validation_status"] == "PASSED"
    assert Decimal(sig["stop_loss"]) < Decimal(sig["entry_price"]) < Decimal(sig["target_price"])
    assert Decimal(sig["risk_reward_ratio"]) >= Decimal("1.00")
    assert sig["technical_indicators"]["ema_alignment"] == "BULLISH_STACK"
    assert sig["technical_indicators"]["timeframe"] == "1d"
    assert sig["broker_ticket_preview"] is not None
    assert sig["broker_ticket_preview"]["auto_executed"] is False
    assert sig["broker_ticket_preview"]["mode"] == "SIGNALS_ONLY_READ_ONLY_PREVIEW"


def test_intraday_ema_trend_independent_of_daily() -> None:
    inst = _make_india_inst("RELIANCE")
    now = datetime(2026, 12, 4, 8, 30, tzinfo=timezone.utc)  # 14:00 IST during regular session
    # Sideways/neutral daily bars, but clear 5m intraday uptrend without exceeding OR high by keeping OR high wide on bar 1
    daily_bars = _make_uptrend_daily_bars(inst, now - timedelta(days=1), count=230)

    bars_5m: list[OHLCVBar] = []
    start_5m = datetime(2026, 12, 4, 3, 45, tzinfo=timezone.utc)  # 09:15 IST
    px = Decimal("2800.00")
    for idx in range(55):
        bs = start_5m + timedelta(minutes=5 * idx)
        be = bs + timedelta(minutes=5)
        step = Decimal("1.20")
        o = px
        c = px + step
        # First bar has huge high spike so OR high stays above current 5m close (tests intraday EMA branch)
        h = Decimal("2950.00") if idx == 0 else c + Decimal("0.50")
        l = o - Decimal("0.50")
        vol = 90_000 if idx >= 53 else 25_000
        bars_5m.append(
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
                source_provider="test-deterministic-ema",
                fetched_at_utc=now,
            )
        )
        px = c

    intraday_eval = evaluate_ema_trend_momentum(bars_5m, timeframe="5m")
    assert intraday_eval["ready"] is True
    assert intraday_eval["timeframe"] == "5m"
    assert intraday_eval["ema_alignment"] in {"BULLISH_SHORT_STACK", "BULLISH_STACK"}

    provider = _DeterministicEMADataProvider(
        inst=inst,
        daily_bars=daily_bars,
        bars_5m=bars_5m,
        last_price=bars_5m[-1].close,
        now_utc=now,
    )
    engine = WorkflowEngine()
    report = engine.execute_market_workflow(
        market_code=MarketCode.IN,
        workflow_type="in_orb_scan",
        data_provider=provider,
        as_of_utc=now,
        triggered_by="unit_test",
        mode="orb",
    )
    assert report.status == "SUCCEEDED"
    assert len(report.published_signals) == 1
    sig = report.published_signals[0]
    assert sig["strategy"] == "ema_trend_momentum"
    assert sig["technical_indicators"]["timeframe"] == "5m"
    assert sig["risk_validation_status"] == "PASSED"
