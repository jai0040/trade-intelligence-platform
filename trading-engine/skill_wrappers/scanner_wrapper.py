"""Stateless wrapper for trader-scanner supporting Daily Swing, EMA Trend & Momentum, and Intraday ORB setups."""

from __future__ import annotations

from datetime import timedelta
from decimal import Decimal
from typing import Any

from data_providers.freshness import evaluate_quote_freshness, filter_completed_bars
from domain.models import AssetType, SignalType
from signal_engine.indicators import (
    compute_atr,
    compute_rsi_series,
    compute_sma,
    evaluate_ema_trend_momentum,
)
from skill_wrappers.base import BaseSkill, SkillContext, SkillResult


class ScannerSkillWrapper(BaseSkill):
    """Scans India & US equities and ETFs for daily, EMA Trend & Momentum, and intraday setups."""

    skill_name = "trader-scanner"

    def _execute(self, ctx: SkillContext, payload: dict[str, Any]) -> SkillResult:
        mode = str(payload.get("mode", "daily")).lower()
        max_stale_seconds = int(ctx.config.get("quote_stale_threshold_seconds", 900))
        universe = [
            inst
            for inst in ctx.data_provider.get_universe(ctx.market_adapter.market_code)
            if inst.asset_type in {AssetType.EQUITY.value, AssetType.ETF.value}
        ]
        scan_limit = payload.get("max_instruments") or ctx.config.get("max_scan_instruments")
        if scan_limit is not None and int(scan_limit) > 0:
            universe = universe[: int(scan_limit)]
        quotes = ctx.data_provider.get_quotes(universe, as_of_utc=ctx.as_of_utc)

        hits: list[dict[str, Any]] = []
        warnings: list[str] = []
        usable_count = 0

        for inst in universe:
            quote = quotes.get(inst.instrument_id)
            freshness = evaluate_quote_freshness(
                quote,
                provider_code=ctx.data_provider.provider_code,
                now_utc=ctx.as_of_utc,
                max_age_seconds=max_stale_seconds,
            )
            if freshness.is_stale or quote is None:
                warnings.append(f"{inst.canonical_code}: skipped due to stale/missing quote")
                continue

            daily_start = ctx.as_of_utc - timedelta(days=365)
            raw_daily = ctx.data_provider.get_bars(inst, "1d", daily_start, ctx.as_of_utc)
            daily_bars = filter_completed_bars(raw_daily)
            if len(daily_bars) < 22:
                continue
            usable_count += 1

            closes = [b.close for b in daily_bars]
            last_bar = daily_bars[-1]
            prev_20_high = max(b.close for b in daily_bars[-21:-1])
            prev_20_low = min(b.close for b in daily_bars[-21:-1])
            sma_20 = compute_sma(closes, 20) or last_bar.close
            atr_14 = compute_atr(daily_bars, 14)
            rsi_series = compute_rsi_series(closes, 14)
            rsi_14 = rsi_series[-1] or Decimal("50.00")
            avg_vol_20 = sum(b.volume for b in daily_bars[-21:-1]) / max(1, len(daily_bars[-21:-1]))
            vol_ratio = Decimal(str(round(last_bar.volume / max(1.0, avg_vol_20), 2)))

            daily_ema_eval = evaluate_ema_trend_momentum(daily_bars, timeframe="1d")
            active_eval = daily_ema_eval
            setup_type: str | None = None
            signal_bias: str = SignalType.WATCH.value
            level_price: Decimal = last_bar.close
            setup_timeframe: str = "1d"

            if mode == "orb":
                intraday_start = ctx.as_of_utc - timedelta(days=5)
                raw_5m = ctx.data_provider.get_bars(inst, "5m", intraday_start, ctx.as_of_utc)
                bars_5m = filter_completed_bars(raw_5m, as_of_utc=ctx.as_of_utc)
                if len(bars_5m) >= 4:
                    tz = ctx.market_adapter.local_timezone()
                    latest_5m_date = bars_5m[-1].bar_start_utc.astimezone(tz).date()
                    session_5m = [b for b in bars_5m if b.bar_start_utc.astimezone(tz).date() == latest_5m_date]
                    if len(session_5m) < 4:
                        session_5m = bars_5m
                    # First 3 five-minute bars of the active session define the 15-minute opening range
                    or_bars = session_5m[:3]
                    or_high = max(b.high for b in or_bars)
                    or_low = min(b.low for b in or_bars)
                    latest_5m = session_5m[-1]
                    intraday_eval = evaluate_ema_trend_momentum(
                        bars_5m,
                        timeframe="5m",
                        high_52w=daily_ema_eval.get("fifty_two_week_high"),
                        low_52w=daily_ema_eval.get("fifty_two_week_low"),
                    )
                    if intraday_eval.get("ready"):
                        active_eval = intraday_eval

                    # Compare against both latest completed 5m candle and live LTP so breakouts mirror real-time price
                    live_px = quote.last_price if quote.last_price > Decimal("0") else latest_5m.close
                    if latest_5m.close > or_high or live_px > or_high:
                        setup_type = "orb_15m_breakout"
                        signal_bias = SignalType.BUY.value
                        level_price = or_high
                        setup_timeframe = "5m"
                    elif latest_5m.close < or_low or live_px < or_low:
                        setup_type = "orb_15m_breakdown"
                        signal_bias = SignalType.SELL.value
                        level_price = or_low
                        setup_timeframe = "5m"
                    elif intraday_eval.get("matched_setup") == "ema_trend_momentum":
                        setup_type = "ema_trend_momentum"
                        signal_bias = str(intraday_eval["signal_bias"])
                        level_price = Decimal(str(intraday_eval["level_price"]))
                        setup_timeframe = "5m"
                    elif latest_5m.close >= or_high * Decimal("0.996"):
                        setup_type = "orb_15m_approaching"
                        signal_bias = SignalType.WATCH.value
                        level_price = or_high
                        setup_timeframe = "5m"
                    elif intraday_eval.get("matched_setup") == "ema_trend_watch":
                        setup_type = "ema_trend_watch"
                        signal_bias = SignalType.WATCH.value
                        level_price = Decimal(str(intraday_eval["level_price"]))
                        setup_timeframe = "5m"
                    elif intraday_eval.get("rsi_signal") == "RSI_OVERSOLD":
                        setup_type = "rsi_oversold"
                        signal_bias = SignalType.BUY.value
                        level_price = latest_5m.low
                        setup_timeframe = "5m"
                    elif intraday_eval.get("rsi_signal") == "RSI_BULLISH_CROSS":
                        setup_type = "rsi_momentum_cross"
                        signal_bias = SignalType.BUY.value
                        level_price = latest_5m.close
                        setup_timeframe = "5m"
                    elif intraday_eval.get("rsi_signal") == "RSI_MOMENTUM":
                        setup_type = "rsi_momentum"
                        signal_bias = SignalType.WATCH.value
                        level_price = latest_5m.high
                        setup_timeframe = "5m"

            # Daily setups (mode == 'daily', or fallback when intraday had no signal)
            if setup_type is None:
                active_eval = daily_ema_eval
                setup_timeframe = "1d"
                daily_rsi_signal = str(daily_ema_eval.get("rsi_signal") or "")
                if daily_ema_eval.get("matched_setup") == "ema_trend_momentum":
                    setup_type = "ema_trend_momentum"
                    signal_bias = str(daily_ema_eval["signal_bias"])
                    level_price = Decimal(str(daily_ema_eval["level_price"]))
                elif last_bar.close > prev_20_high:
                    setup_type = "20d_breakout"
                    signal_bias = SignalType.BUY.value
                    level_price = prev_20_high
                elif last_bar.close < prev_20_low:
                    setup_type = "20d_breakdown"
                    signal_bias = SignalType.SELL.value
                    level_price = prev_20_low
                elif last_bar.close > sma_20 and daily_bars[-2].close <= sma_20:
                    setup_type = "reclaim_20sma"
                    signal_bias = SignalType.BUY.value
                    level_price = sma_20
                elif rsi_14 < Decimal("38") and last_bar.close > last_bar.open:
                    setup_type = "oversold_bounce"
                    signal_bias = SignalType.BUY.value
                    level_price = last_bar.low
                elif daily_rsi_signal == "RSI_BULLISH_CROSS":
                    setup_type = "rsi_momentum_cross"
                    signal_bias = SignalType.BUY.value
                    level_price = last_bar.close
                elif daily_rsi_signal == "RSI_OVERSOLD":
                    setup_type = "rsi_oversold"
                    signal_bias = SignalType.WATCH.value
                    level_price = last_bar.high
                elif daily_ema_eval.get("matched_setup") == "ema_trend_watch":
                    setup_type = "ema_trend_watch"
                    signal_bias = SignalType.WATCH.value
                    level_price = Decimal(str(daily_ema_eval["level_price"]))
                elif last_bar.close > sma_20 and vol_ratio >= Decimal("1.10"):
                    setup_type = "bull_flag"
                    signal_bias = SignalType.WATCH.value
                    level_price = max(b.high for b in daily_bars[-5:])

            if setup_type is not None:
                hits.append(
                    {
                        "instrument": inst,
                        "instrument_id": inst.instrument_id,
                        "market_code": inst.market_code.value,
                        "exchange_code": inst.exchange_code.value,
                        "symbol": inst.symbol,
                        "canonical_code": inst.canonical_code,
                        "company_name": inst.company_name,
                        "currency": inst.currency,
                        "mode": mode,
                        "timeframe": setup_timeframe,
                        "setup_type": setup_type,
                        "signal_bias": signal_bias,
                        "level_price": ctx.market_adapter.round_to_tick(level_price, inst, "nearest"),
                        "last_price": quote.last_price,
                        "atr_14": atr_14.quantize(Decimal("0.0001")),
                        "sma_20": sma_20.quantize(Decimal("0.0001")),
                        "rsi_14": (active_eval.get("rsi_14") or rsi_14).quantize(Decimal("0.01")),
                        "rsi_ma_14": active_eval.get("rsi_ma_14"),
                        "ema_10": active_eval.get("ema_10"),
                        "ema_20": active_eval.get("ema_20"),
                        "ema_50": active_eval.get("ema_50"),
                        "ema_200": active_eval.get("ema_200"),
                        "pct_from_ema200": active_eval.get("pct_from_ema200"),
                        "ema_alignment": active_eval.get("ema_alignment"),
                        "ema_cross": active_eval.get("ema_cross"),
                        "pct_from_52w_high": active_eval.get("pct_from_52w_high"),
                        "volume_ratio": active_eval.get("volume_ratio") or vol_ratio,
                        "quote_timestamp_utc": quote.quote_timestamp_utc,
                        "source_provider": quote.source_provider,
                    }
                )

        return SkillResult(
            skill_name=self.skill_name,
            status="SUCCEEDED",
            data={"mode": mode, "hits": hits},
            warnings=warnings,
            metrics={
                "scanned_symbols": len(universe),
                "usable_charts": usable_count,
                "matched_count": len(hits),
            },
        )
