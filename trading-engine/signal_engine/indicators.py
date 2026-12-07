"""Shared technical indicator calculations for EMA Trend & Momentum, RSI, ATR, and Volume filters."""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from domain.models import OHLCVBar, SignalType

_Q4 = Decimal("0.0001")
_Q2 = Decimal("0.01")


def _to_float_list(values: Sequence[Decimal | float | int]) -> list[float]:
    return [float(v) for v in values]


def _q2(val: float | Decimal | None) -> Decimal | None:
    if val is None:
        return None
    return Decimal(str(val)).quantize(_Q2, rounding=ROUND_HALF_UP)


def _q4(val: float | Decimal | None) -> Decimal | None:
    if val is None:
        return None
    return Decimal(str(val)).quantize(_Q4, rounding=ROUND_HALF_UP)


def compute_sma(values: Sequence[Decimal | float | int], period: int) -> Decimal | None:
    """Compute Simple Moving Average over the trailing `period` values."""
    if period <= 0 or len(values) < period:
        return None
    window = _to_float_list(values[-period:])
    return _q4(sum(window) / float(period))


def compute_ema_series(
    values: Sequence[Decimal | float | int], period: int
) -> list[Decimal | None]:
    """Compute standard SMA-seeded Exponential Moving Average series across `values`."""
    n = len(values)
    out: list[Decimal | None] = [None] * n
    if period <= 0 or n < period:
        return out

    nums = _to_float_list(values)
    sma_seed = sum(nums[:period]) / float(period)
    k = 2.0 / float(period + 1)
    ema = sma_seed
    out[period - 1] = _q4(ema)
    for idx in range(period, n):
        ema = (nums[idx] * k) + (ema * (1.0 - k))
        out[idx] = _q4(ema)
    return out


def compute_rsi_series(
    closes: Sequence[Decimal | float | int], period: int = 14
) -> list[Decimal | None]:
    """Compute Wilder's smoothed RSI series over closing prices."""
    n = len(closes)
    out: list[Decimal | None] = [None] * n
    if period <= 0 or n <= period:
        return out

    nums = _to_float_list(closes)
    gains = 0.0
    losses = 0.0
    for idx in range(1, period + 1):
        delta = nums[idx] - nums[idx - 1]
        if delta >= 0.0:
            gains += delta
        else:
            losses += -delta

    avg_gain = gains / float(period)
    avg_loss = losses / float(period)

    def _calc_rsi(ag: float, al: float) -> Decimal:
        if al <= 1e-12:
            return Decimal("100.00")
        rs = ag / al
        val = 100.0 - (100.0 / (1.0 + rs))
        return _q2(val) or Decimal("50.00")

    out[period] = _calc_rsi(avg_gain, avg_loss)
    for idx in range(period + 1, n):
        delta = nums[idx] - nums[idx - 1]
        g = max(delta, 0.0)
        l = max(-delta, 0.0)
        avg_gain = ((avg_gain * float(period - 1)) + g) / float(period)
        avg_loss = ((avg_loss * float(period - 1)) + l) / float(period)
        out[idx] = _calc_rsi(avg_gain, avg_loss)
    return out


def compute_rsi_with_ma(
    closes: Sequence[Decimal | float | int],
    *,
    rsi_period: int = 14,
    ma_period: int = 14,
) -> dict[str, Decimal | None]:
    """Return latest and prior-bar Wilder RSI (14) along with its SMA smoothing line."""
    rsi_series = compute_rsi_series(closes, period=rsi_period)
    latest_rsi = rsi_series[-1] if rsi_series else None
    prev_rsi = rsi_series[-2] if len(rsi_series) >= 2 else None

    valid_pairs = [float(r) for r in rsi_series if r is not None]
    rsi_ma: Decimal | None = None
    prev_rsi_ma: Decimal | None = None
    if len(valid_pairs) >= ma_period:
        rsi_ma = _q2(sum(valid_pairs[-ma_period:]) / float(ma_period))
    elif valid_pairs:
        rsi_ma = _q2(sum(valid_pairs) / float(len(valid_pairs)))

    if len(valid_pairs) >= ma_period + 1:
        prev_rsi_ma = _q2(sum(valid_pairs[-(ma_period + 1) : -1]) / float(ma_period))
    elif len(valid_pairs) >= 2:
        prev_slice = valid_pairs[:-1]
        prev_rsi_ma = _q2(sum(prev_slice) / float(len(prev_slice)))

    return {
        "rsi_14": latest_rsi,
        "rsi_ma_14": rsi_ma,
        "prev_rsi_14": prev_rsi,
        "prev_rsi_ma_14": prev_rsi_ma,
    }


def compute_atr(bars: Sequence[OHLCVBar], period: int = 14) -> Decimal:
    """Compute Average True Range over the trailing `period` completed bars."""
    if len(bars) < 2:
        return Decimal("0")
    trs: list[Decimal] = []
    for idx in range(1, len(bars)):
        curr = bars[idx]
        prev_close = bars[idx - 1].close
        tr = max(
            curr.high - curr.low,
            abs(curr.high - prev_close),
            abs(curr.low - prev_close),
        )
        trs.append(tr)
    window = trs[-period:]
    return (sum(window, Decimal("0")) / Decimal(len(window))).quantize(_Q4)


def evaluate_ema_trend_momentum(
    bars: Sequence[OHLCVBar],
    *,
    timeframe: str,
    high_52w: Decimal | None = None,
    low_52w: Decimal | None = None,
) -> dict[str, Any]:
    """Evaluate EMA 10/20/50/200, RSI(14)+RSI MA, Volume vs 20-avg, and 52W High on completed bars.

    Each timeframe (e.g. '1d' daily swing vs '5m'/'15m' intraday) is evaluated independently
    so daily EMAs and intraday EMAs are never mixed together.
    """
    if len(bars) < 22:
        return {"timeframe": timeframe, "ready": False}

    closes = [b.close for b in bars]
    last_bar = bars[-1]
    prev_bar = bars[-2]

    ema10_s = compute_ema_series(closes, 10)
    ema20_s = compute_ema_series(closes, 20)
    ema50_s = compute_ema_series(closes, 50)
    ema200_s = compute_ema_series(closes, 200)

    ema10 = ema10_s[-1]
    ema20 = ema20_s[-1]
    ema50 = ema50_s[-1]
    ema200 = ema200_s[-1]
    prev_ema10 = ema10_s[-2] if len(ema10_s) >= 2 else None
    prev_ema20 = ema20_s[-2] if len(ema20_s) >= 2 else None

    rsi_info = compute_rsi_with_ma(closes, rsi_period=14, ma_period=14)
    rsi_14 = rsi_info["rsi_14"]
    rsi_ma_14 = rsi_info["rsi_ma_14"]
    prev_rsi_14 = rsi_info["prev_rsi_14"]
    prev_rsi_ma_14 = rsi_info["prev_rsi_ma_14"]

    rsi_signal = "NEUTRAL"
    if rsi_14 is not None:
        if rsi_14 <= Decimal("35"):
            rsi_signal = "RSI_OVERSOLD"
        elif (
            prev_rsi_14 is not None
            and prev_rsi_ma_14 is not None
            and rsi_ma_14 is not None
            and prev_rsi_14 <= prev_rsi_ma_14
            and rsi_14 > rsi_ma_14
            and rsi_14 >= Decimal("50")
        ):
            rsi_signal = "RSI_BULLISH_CROSS"
        elif rsi_14 >= Decimal("72") and rsi_ma_14 is not None and rsi_14 < rsi_ma_14:
            rsi_signal = "RSI_OVERBOUGHT"
        elif rsi_14 >= Decimal("55") and (rsi_ma_14 is None or rsi_14 >= rsi_ma_14):
            rsi_signal = "RSI_MOMENTUM"

    vol_window = bars[-21:-1] if len(bars) >= 21 else bars[:-1]
    avg_vol_20 = sum(b.volume for b in vol_window) / max(1, len(vol_window))
    vol_ratio = Decimal(str(round(last_bar.volume / max(1.0, avg_vol_20), 2)))

    atr_14 = compute_atr(bars, 14)

    derived_high_52w = high_52w or max(b.high for b in bars)
    derived_low_52w = low_52w or min(b.low for b in bars)
    pct_from_52w_high = (
        _q2(((last_bar.close - derived_high_52w) / derived_high_52w) * Decimal("100"))
        if derived_high_52w > Decimal("0")
        else None
    )
    pct_from_ema200 = (
        _q2(((last_bar.close - ema200) / ema200) * Decimal("100"))
        if ema200 is not None and ema200 > Decimal("0")
        else None
    )

    ema_cross = "NONE"
    if (
        prev_ema10 is not None
        and prev_ema20 is not None
        and ema10 is not None
        and ema20 is not None
    ):
        if prev_ema10 <= prev_ema20 and ema10 > ema20:
            ema_cross = "BULLISH_10_20_CROSS"
        elif prev_ema10 >= prev_ema20 and ema10 < ema20:
            ema_cross = "BEARISH_10_20_CROSS"

    ema_alignment = "NEUTRAL"
    if ema10 is not None and ema20 is not None and ema50 is not None:
        above_200 = ema200 is None or (last_bar.close > ema200 and ema50 > ema200)
        below_200 = ema200 is None or (last_bar.close < ema200 and ema50 < ema200)
        if last_bar.close > ema10 > ema20 > ema50 and above_200:
            ema_alignment = "BULLISH_STACK" if ema200 is not None else "BULLISH_SHORT_STACK"
        elif ema10 > ema20 > ema50 and (ema200 is None or last_bar.close > ema200):
            ema_alignment = "BULLISH_TREND"
        elif last_bar.close < ema10 < ema20 < ema50 and below_200:
            ema_alignment = "BEARISH_STACK" if ema200 is not None else "BEARISH_SHORT_STACK"
        elif ema10 < ema20 < ema50 and (ema200 is None or last_bar.close < ema200):
            ema_alignment = "BEARISH_TREND"
    elif ema10 is not None and ema20 is not None:
        if last_bar.close > ema10 > ema20:
            ema_alignment = "BULLISH_SHORT_TERM"
        elif last_bar.close < ema10 < ema20:
            ema_alignment = "BEARISH_SHORT_TERM"

    matched_setup: str | None = None
    signal_bias: str | None = None
    level_price: Decimal = last_bar.close

    rsi_bullish = rsi_14 is not None and rsi_14 > Decimal("50")
    rsi_above_ma = rsi_14 is not None and (rsi_ma_14 is None or rsi_14 >= rsi_ma_14)
    rsi_bearish = rsi_14 is not None and rsi_14 < Decimal("50")
    rsi_below_ma = rsi_14 is not None and (rsi_ma_14 is None or rsi_14 <= rsi_ma_14)
    above_200_price = ema200 is None or last_bar.close > ema200
    below_200_price = ema200 is None or last_bar.close < ema200
    is_bull_stack = ema_alignment in {"BULLISH_STACK", "BULLISH_SHORT_STACK", "BULLISH_TREND"}
    is_bear_stack = ema_alignment in {"BEARISH_STACK", "BEARISH_SHORT_STACK", "BEARISH_TREND"}

    if (
        (ema_cross == "BULLISH_10_20_CROSS" or is_bull_stack)
        and above_200_price
        and rsi_bullish
        and rsi_above_ma
        and vol_ratio >= Decimal("1.00")
    ):
        matched_setup = "ema_trend_momentum"
        signal_bias = SignalType.BUY.value
        level_price = max(prev_bar.high, ema10 or last_bar.close) if ema_cross != "NONE" else (ema10 or last_bar.close)
    elif (
        (ema_cross == "BEARISH_10_20_CROSS" or is_bear_stack)
        and below_200_price
        and rsi_bearish
        and rsi_below_ma
        and vol_ratio >= Decimal("1.00")
    ):
        matched_setup = "ema_trend_momentum"
        signal_bias = SignalType.SELL.value
        level_price = min(prev_bar.low, ema10 or last_bar.close) if ema_cross != "NONE" else (ema10 or last_bar.close)
    elif is_bull_stack and above_200_price and rsi_bullish:
        matched_setup = "ema_trend_watch"
        signal_bias = SignalType.WATCH.value
        level_price = last_bar.high

    return {
        "timeframe": timeframe,
        "ready": True,
        "ema_10": ema10,
        "ema_20": ema20,
        "ema_50": ema50,
        "ema_200": ema200,
        "pct_from_ema200": pct_from_ema200,
        "ema_cross": ema_cross,
        "ema_alignment": ema_alignment,
        "rsi_14": rsi_14,
        "rsi_ma_14": rsi_ma_14,
        "prev_rsi_14": prev_rsi_14,
        "prev_rsi_ma_14": prev_rsi_ma_14,
        "rsi_signal": rsi_signal,
        "atr_14": atr_14,
        "volume_ratio": vol_ratio,
        "fifty_two_week_high": _q2(derived_high_52w),
        "fifty_two_week_low": _q2(derived_low_52w),
        "pct_from_52w_high": pct_from_52w_high,
        "matched_setup": matched_setup,
        "signal_bias": signal_bias,
        "level_price": level_price,
    }
