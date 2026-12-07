"""Self-contained Quantitative Regime Detector, Multi-Strategy Ensemble, Pro Chart Overlays, and Backtester.

Implements deterministic, Signals-Only quantitative analytics adapted natively into MoneyWell
with zero runtime reliance on external repositories:
- Market Regime Detection (volatility percentile, linear regression R^2 trend, price-action regime)
- 6-Voter Ensemble Confluence Scorer (EMA Stack, RSI/MA, VWAP Gravity, Session Delta Flow, ATR Breakout, Zone Proximity)
- Pro Chart Analytics (PDH/PDL/PDO/PDC, Institutional Candles O=H/O=L/Marubozu, Shaded Supply/Demand Zones,
  Auto Trendlines with touch counts, Liquidity Sweeps, Reversal Levels, and Session Order-Flow Delta Tape)
- Event-driven Historical Strategy Backtester (Equity Curve, Sharpe, Max Drawdown, Profit Factor, Win Rate)
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any

from domain.models import OHLCVBar, QuoteSnapshot
from signal_engine.indicators import (
    compute_atr,
    compute_ema_series,
    compute_rsi_series,
)

IST_OFFSET = timedelta(hours=5, minutes=30)


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def detect_market_regime(bars: Sequence[OHLCVBar]) -> dict[str, Any]:
    """Classify current Volatility, Trend Direction, R^2 Strength, and Price-Action Regime."""
    if len(bars) < 20:
        return {
            "regime_name": "WARMING_UP",
            "volatility_level": "MEDIUM",
            "volatility_pct": 0.0,
            "trend_direction": "SIDEWAYS",
            "trend_strength": 0.0,
            "price_action": "RANGING",
            "optimal_strategies": ["ema_trend", "rsi_momentum"],
            "confidence_score": 50.0,
        }

    closes = [_safe_float(b.close) for b in bars]
    n = len(closes)

    # 1. Log/pct return volatility & rolling percentile
    rets = [
        ((closes[i] - closes[i - 1]) / closes[i - 1])
        for i in range(1, n)
        if closes[i - 1] > 0
    ]
    vol_win = 20
    rolling_vols: list[float] = []
    for idx in range(vol_win, len(rets) + 1):
        sl = rets[idx - vol_win : idx]
        mean_r = sum(sl) / len(sl)
        var_r = sum((x - mean_r) ** 2 for x in sl) / max(1, len(sl) - 1)
        rolling_vols.append(math.sqrt(max(0.0, var_r)))

    curr_vol = rolling_vols[-1] if rolling_vols else 0.0
    annual_vol_pct = round(curr_vol * math.sqrt(252) * 100.0, 2)
    if len(rolling_vols) >= 5:
        below_count = sum(1 for v in rolling_vols if v <= curr_vol)
        vol_percentile = round((below_count / len(rolling_vols)) * 100.0, 1)
    else:
        vol_percentile = 50.0

    if vol_percentile <= 33.0:
        volatility_level = "LOW"
    elif vol_percentile >= 67.0:
        volatility_level = "HIGH"
    else:
        volatility_level = "MEDIUM"

    # 2. Linear regression slope & R^2 over trailing trend window
    trend_win = min(50, n)
    y = closes[-trend_win:]
    k = len(y)
    mean_x = (k - 1) / 2.0
    mean_y = sum(y) / k
    sxx = sum((i - mean_x) ** 2 for i in range(k)) or 1.0
    sxy = sum((i - mean_x) * (y[i] - mean_y) for i in range(k))
    syy = sum((y[i] - mean_y) ** 2 for i in range(k))
    slope = sxy / sxx
    r_squared = ((sxy * sxy) / (sxx * syy)) if syy > 1e-12 else 0.0
    trend_strength = round(min(1.0, math.sqrt(max(0.0, r_squared))), 3)

    sma_20 = sum(closes[-20:]) / 20.0
    last_close = closes[-1]
    rel_slope_pct = (slope / max(1e-6, mean_y)) * 100.0

    if rel_slope_pct > 0.015 and last_close >= sma_20 and trend_strength >= 0.35:
        trend_direction = "BULLISH"
    elif rel_slope_pct < -0.015 and last_close <= sma_20 and trend_strength >= 0.35:
        trend_direction = "BEARISH"
    else:
        trend_direction = "SIDEWAYS"

    # 3. Price action regime + optimal strategies
    if volatility_level == "HIGH" and trend_strength >= 0.55:
        price_action = "BREAKOUT"
        optimal = ["orb_15m", "ema_trend", "20d_breakout"]
    elif trend_strength >= 0.50:
        price_action = "TRENDING"
        optimal = ["ema_trend", "rsi_momentum", "bull_flag"]
    elif volatility_level == "HIGH" and trend_strength < 0.35:
        price_action = "REVERSAL"
        optimal = ["oversold", "reclaim_20sma", "zone_reversal"]
    else:
        price_action = "RANGING"
        optimal = ["zone_reversal", "oversold", "reclaim_20sma"]

    regime_name = f"{trend_direction}_{price_action}_{volatility_level}_VOL"
    confidence = round(min(96.0, 48.0 + (trend_strength * 35.0) + (abs(vol_percentile - 50.0) * 0.28)), 1)

    return {
        "regime_name": regime_name,
        "volatility_level": volatility_level,
        "volatility_pct": annual_vol_pct,
        "volatility_percentile": vol_percentile,
        "trend_direction": trend_direction,
        "trend_strength": trend_strength,
        "price_action": price_action,
        "optimal_strategies": optimal,
        "confidence_score": confidence,
    }


def compute_session_delta_tape(bars: Sequence[OHLCVBar]) -> tuple[list[dict[str, Any]], float, float]:
    """Compute per-bar Volume Delta & Cumulative Delta curve from OHLCV candles."""
    tape: list[dict[str, Any]] = []
    cum_delta = 0.0
    last_delta = 0.0

    # Reset cumulative delta neatly at session start when intraday; for long series run trailing 120 bars
    tail = bars[-180:] if len(bars) > 180 else bars
    last_date = None
    for b in tail:
        bar_date = (b.bar_start_utc + IST_OFFSET).date()
        if b.timeframe != "1d" and last_date is not None and bar_date != last_date:
            # New intraday trading session: reset cumulative tape like real Order-Flow session delta
            cum_delta = 0.0
        last_date = bar_date

        hi = _safe_float(b.high)
        lo = _safe_float(b.low)
        op = _safe_float(b.open)
        cl = _safe_float(b.close)
        vol = max(0.0, float(b.volume))
        rng = hi - lo
        if rng > 1e-6:
            buy_ratio = max(0.0, min(1.0, (cl - lo) / rng))
        else:
            buy_ratio = 0.65 if cl >= op else 0.35

        # Signed delta scaled cleanly into readable units
        delta = (2.0 * buy_ratio - 1.0) * vol
        cum_delta += delta
        last_delta = delta
        ts = int(b.bar_start_utc.timestamp())
        tape.append(
            {
                "time": ts,
                "delta": round(delta, 2),
                "cum_delta": round(cum_delta, 2),
                "is_positive": delta >= 0.0,
            }
        )

    return tape, round(cum_delta, 2), round(last_delta, 2)


def compute_vwap_series(bars: Sequence[OHLCVBar]) -> list[dict[str, Any]]:
    """Compute session-anchored VWAP series across bars (resetting daily on intraday timeframes)."""
    out: list[dict[str, Any]] = []
    pv_sum = 0.0
    v_sum = 0.0
    last_date = None

    for b in bars:
        bar_date = (b.bar_start_utc + IST_OFFSET).date()
        if b.timeframe != "1d" and last_date is not None and bar_date != last_date:
            pv_sum = 0.0
            v_sum = 0.0
        last_date = bar_date

        tp = (_safe_float(b.high) + _safe_float(b.low) + _safe_float(b.close)) / 3.0
        vol = max(1.0, float(b.volume))
        pv_sum += tp * vol
        v_sum += vol
        out.append({"time": int(b.bar_start_utc.timestamp()), "value": round(pv_sum / max(1.0, v_sum), 2)})
    return out


def compute_previous_day_levels(bars: Sequence[OHLCVBar]) -> dict[str, Any] | None:
    """Extract PDH (High), PDL (Low), PDO (Open), and PDC (Close) from previous trading day."""
    if not bars:
        return None
    if bars[-1].timeframe == "1d":
        if len(bars) < 2:
            return None
        prev_bar = bars[-2]
        return {
            "session_date": (prev_bar.bar_start_utc + IST_OFFSET).date().isoformat(),
            "pdh": round(_safe_float(prev_bar.high), 2),
            "pdl": round(_safe_float(prev_bar.low), 2),
            "pdo": round(_safe_float(prev_bar.open), 2),
            "pdc": round(_safe_float(prev_bar.close), 2),
        }

    by_date: dict[Any, list[OHLCVBar]] = {}
    for b in bars:
        d = (b.bar_start_utc + IST_OFFSET).date()
        by_date.setdefault(d, []).append(b)
    dates = sorted(by_date.keys())
    if len(dates) < 2:
        return None
    prev_bars = by_date[dates[-2]]
    return {
        "session_date": dates[-2].isoformat(),
        "pdh": round(max(_safe_float(x.high) for x in prev_bars), 2),
        "pdl": round(min(_safe_float(x.low) for x in prev_bars), 2),
        "pdo": round(_safe_float(prev_bars[0].open), 2),
        "pdc": round(_safe_float(prev_bars[-1].close), 2),
    }


def detect_institutional_candles(bars: Sequence[OHLCVBar]) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Tag Open=High, Open=Low, Bull Marubozu, and Bear Marubozu institutional footprint bars."""
    tags: list[dict[str, Any]] = []
    counts = {
        "open_high": 0,
        "open_low": 0,
        "bear_marubozu": 0,
        "bull_marubozu": 0,
    }
    avg_vol = sum(max(1, b.volume) for b in bars[-50:]) / max(1, min(50, len(bars)))

    for b in bars:
        op = _safe_float(b.open)
        hi = _safe_float(b.high)
        lo = _safe_float(b.low)
        cl = _safe_float(b.close)
        rng = hi - lo
        if rng <= 1e-6 or op <= 0:
            continue
        body = abs(cl - op)
        body_ratio = body / rng
        upper_wick = hi - max(op, cl)
        lower_wick = min(op, cl) - lo
        tol = max(rng * 0.04, op * 0.0003)

        kind: str | None = None
        if cl < op and upper_wick <= tol and body_ratio >= 0.55:
            kind = "OPEN_HIGH"
            counts["open_high"] += 1
        elif cl > op and lower_wick <= tol and body_ratio >= 0.55:
            kind = "OPEN_LOW"
            counts["open_low"] += 1
        elif cl > op and body_ratio >= 0.78 and b.volume >= avg_vol * 0.85:
            kind = "BULL_MARUBOZU"
            counts["bull_marubozu"] += 1
        elif cl < op and body_ratio >= 0.78 and b.volume >= avg_vol * 0.85:
            kind = "BEAR_MARUBOZU"
            counts["bear_marubozu"] += 1

        if kind is not None:
            tags.append(
                {
                    "time": int(b.bar_start_utc.timestamp()),
                    "kind": kind,
                    "price": round(cl, 2),
                }
            )

    return tags, counts


def detect_supply_demand_zones(bars: Sequence[OHLCVBar]) -> list[dict[str, Any]]:
    """Identify institutional Supply & Demand zone rectangles (FRESH / IN_ZONE / BROKEN)."""
    if len(bars) < 12:
        return []
    atr = _safe_float(compute_atr(bars, 14), _safe_float(bars[-1].close) * 0.005)
    last_close = _safe_float(bars[-1].close)
    end_time = int(bars[-1].bar_start_utc.timestamp())
    zones: list[dict[str, Any]] = []

    window_start = max(1, len(bars) - 120)
    for i in range(len(bars) - 4, window_start, -1):
        c0 = bars[i]
        op0 = _safe_float(c0.open)
        cl0 = _safe_float(c0.close)
        hi0 = _safe_float(c0.high)
        lo0 = _safe_float(c0.low)
        nxt_close = max(_safe_float(bars[i + 1].close), _safe_float(bars[i + 2].close))
        nxt_low_close = min(_safe_float(bars[i + 1].close), _safe_float(bars[i + 2].close))

        # Demand zone: base/red candle before explosive rally
        if cl0 <= op0 and (nxt_close - hi0) >= atr * 0.85:
            z_low = round(min(op0, lo0), 2)
            z_high = round(max(op0, hi0 * 0.5 + max(op0, cl0) * 0.5), 2)
            if z_high <= z_low:
                z_high = round(z_low + atr * 0.4, 2)
            status = "IN_ZONE" if z_low <= last_close <= z_high else ("FRESH" if last_close > z_high else "BROKEN")
            if not any(abs(z["low"] - z_low) < atr * 0.9 and z["kind"] == "DEMAND" for z in zones):
                zones.append(
                    {
                        "kind": "DEMAND",
                        "label": f"DEMAND {status}",
                        "status": status,
                        "low": z_low,
                        "high": z_high,
                        "start_time": int(c0.bar_start_utc.timestamp()),
                        "end_time": end_time,
                    }
                )

        # Supply zone: base/green candle before explosive sell-off
        elif cl0 >= op0 and (lo0 - nxt_low_close) >= atr * 0.85:
            z_low = round(min(op0, lo0 * 0.5 + min(op0, cl0) * 0.5), 2)
            z_high = round(max(hi0, cl0), 2)
            if z_high <= z_low:
                z_high = round(z_low + atr * 0.4, 2)
            status = "IN_ZONE" if z_low <= last_close <= z_high else ("FRESH" if last_close < z_low else "BROKEN")
            if not any(abs(z["high"] - z_high) < atr * 0.9 and z["kind"] == "SUPPLY" for z in zones):
                zones.append(
                    {
                        "kind": "SUPPLY",
                        "label": f"SUPPLY {status}",
                        "status": status,
                        "low": z_low,
                        "high": z_high,
                        "start_time": int(c0.bar_start_utc.timestamp()),
                        "end_time": end_time,
                    }
                )

        if len([z for z in zones if z["kind"] == "DEMAND"]) >= 2 and len([z for z in zones if z["kind"] == "SUPPLY"]) >= 2:
            break

    return zones[:4]


def detect_auto_trendlines_and_sweeps(bars: Sequence[OHLCVBar]) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Detect support/resistance swing trendlines with touch counts, liquidity sweeps, and reversal levels."""
    if len(bars) < 20:
        return [], [], []

    tail = bars[-90:] if len(bars) > 90 else bars
    n = len(tail)
    highs = [_safe_float(b.high) for b in tail]
    lows = [_safe_float(b.low) for b in tail]
    closes = [_safe_float(b.close) for b in tail]
    times = [int(b.bar_start_utc.timestamp()) for b in tail]
    atr = _safe_float(compute_atr(tail, 14), closes[-1] * 0.004)

    swing_highs: list[tuple[int, float]] = []
    swing_lows: list[tuple[int, float]] = []
    for i in range(2, n - 2):
        if highs[i] >= highs[i - 1] and highs[i] >= highs[i - 2] and highs[i] > highs[i + 1] and highs[i] > highs[i + 2]:
            swing_highs.append((i, highs[i]))
        if lows[i] <= lows[i - 1] and lows[i] <= lows[i - 2] and lows[i] < lows[i + 1] and lows[i] < lows[i + 2]:
            swing_lows.append((i, lows[i]))

    trendlines: list[dict[str, Any]] = []
    if len(swing_lows) >= 2:
        p1, p2 = swing_lows[0], swing_lows[-1]
        if p2[0] > p1[0]:
            slope = (p2[1] - p1[1]) / (p2[0] - p1[0])
            end_val = p1[1] + slope * (n - 1 - p1[0])
            touches = sum(
                1 for idx, val in swing_lows if abs(val - (p1[1] + slope * (idx - p1[0]))) <= atr * 0.65
            )
            trendlines.append(
                {
                    "kind": "SUPPORT",
                    "label": f"SUPPORT {max(2, touches)} touches",
                    "t1": times[p1[0]],
                    "v1": round(p1[1], 2),
                    "t2": times[-1],
                    "v2": round(end_val, 2),
                    "touches": max(2, touches),
                }
            )

    if len(swing_highs) >= 2:
        p1, p2 = swing_highs[0], swing_highs[-1]
        if p2[0] > p1[0]:
            slope = (p2[1] - p1[1]) / (p2[0] - p1[0])
            end_val = p1[1] + slope * (n - 1 - p1[0])
            touches = sum(
                1 for idx, val in swing_highs if abs(val - (p1[1] + slope * (idx - p1[0]))) <= atr * 0.65
            )
            trendlines.append(
                {
                    "kind": "RESIST",
                    "label": f"RESIST {max(2, touches)} touches",
                    "t1": times[p1[0]],
                    "v1": round(p1[1], 2),
                    "t2": times[-1],
                    "v2": round(end_val, 2),
                    "touches": max(2, touches),
                }
            )

    # Liquidity Sweeps: candle wicks past prior swing high/low then closes back inside
    sweeps: list[dict[str, Any]] = []
    for i in range(10, n):
        prior_hi = max(highs[max(0, i - 15) : i])
        prior_lo = min(lows[max(0, i - 15) : i])
        if highs[i] > prior_hi and closes[i] < prior_hi:
            sweeps.append({"time": times[i], "kind": "BEAR_SWEEP", "price": round(highs[i], 2), "label": "LIQ SWEEP"})
        elif lows[i] < prior_lo and closes[i] > prior_lo:
            sweeps.append({"time": times[i], "kind": "BULL_SWEEP", "price": round(lows[i], 2), "label": "LIQ SWEEP"})

    # Reversal Levels (BUY REV below support / SELL REV above resistance)
    recent_hi = max(highs[-30:]) if highs else closes[-1]
    recent_lo = min(lows[-30:]) if lows else closes[-1]
    reversals = [
        {"kind": "SELL_REV", "label": "SELL REV 1", "price": round(recent_hi + atr * 0.35, 2)},
        {"kind": "SELL_REV", "label": "SELL REV 2", "price": round(recent_hi + atr * 0.9, 2)},
        {"kind": "BUY_REV", "label": "BUY REV 1", "price": round(max(0.05, recent_lo - atr * 0.35), 2)},
        {"kind": "BUY_REV", "label": "BUY REV 2", "price": round(max(0.05, recent_lo - atr * 0.9), 2)},
    ]

    return trendlines, sweeps[-6:], reversals


def evaluate_ensemble_confluence(
    bars: Sequence[OHLCVBar],
    *,
    regime: dict[str, Any],
    cum_delta: float,
    vwap_val: float | None,
    zones: list[dict[str, Any]],
) -> dict[str, Any]:
    """Run 6-voter quantitative ensemble inspired by ai-gold-scalper (strictly Signals-Only)."""
    if len(bars) < 22:
        return {
            "direction": "NEUTRAL",
            "confidence_pct": 50.0,
            "bull_votes": 0,
            "bear_votes": 0,
            "voters": [],
            "suggested_stop": None,
            "suggested_target": None,
        }

    closes = [b.close for b in bars]
    last_close = _safe_float(closes[-1])
    ema10 = compute_ema_series(closes, 10)[-1]
    ema20 = compute_ema_series(closes, 20)[-1]
    ema50 = compute_ema_series(closes, 50)[-1]
    rsi_s = compute_rsi_series(closes, 14)
    rsi = _safe_float(rsi_s[-1], 50.0)
    atr = _safe_float(compute_atr(bars, 14), last_close * 0.005)

    voters: list[dict[str, str]] = []

    # 1. EMA Trend Stack Voter
    if ema10 and ema20 and float(ema10) > float(ema20) and (not ema50 or float(ema20) >= float(ema50)):
        voters.append({"name": "EMA Stack", "vote": "BULL", "detail": "EMA10 > EMA20"})
    elif ema10 and ema20 and float(ema10) < float(ema20) and (not ema50 or float(ema20) <= float(ema50)):
        voters.append({"name": "EMA Stack", "vote": "BEAR", "detail": "EMA10 < EMA20"})
    else:
        voters.append({"name": "EMA Stack", "vote": "NEUTRAL", "detail": "Mixed EMAs"})

    # 2. RSI Wilder Voter
    if rsi >= 54:
        voters.append({"name": "RSI Momentum", "vote": "BULL", "detail": f"RSI {rsi:.1f} bullish"})
    elif rsi <= 46:
        voters.append({"name": "RSI Momentum", "vote": "BEAR", "detail": f"RSI {rsi:.1f} bearish"})
    elif rsi <= 34:
        voters.append({"name": "RSI Reversal", "vote": "BULL", "detail": f"Oversold {rsi:.1f}"})
    else:
        voters.append({"name": "RSI Momentum", "vote": "NEUTRAL", "detail": f"RSI {rsi:.1f}"})

    # 3. VWAP Gravity Voter
    if vwap_val and vwap_val > 0:
        if last_close >= vwap_val * 1.0005:
            voters.append({"name": "VWAP Gravity", "vote": "BULL", "detail": f"Above VWAP {vwap_val:.2f}"})
        elif last_close <= vwap_val * 0.9995:
            voters.append({"name": "VWAP Gravity", "vote": "BEAR", "detail": f"Below VWAP {vwap_val:.2f}"})
        else:
            voters.append({"name": "VWAP Gravity", "vote": "NEUTRAL", "detail": "At VWAP"})
    else:
        voters.append({"name": "VWAP Gravity", "vote": "NEUTRAL", "detail": "N/A"})

    # 4. Session Delta Flow Voter
    if cum_delta > 0:
        voters.append({"name": "Delta Flow", "vote": "BULL", "detail": f"Cum Δ +{cum_delta:,.0f}"})
    elif cum_delta < 0:
        voters.append({"name": "Delta Flow", "vote": "BEAR", "detail": f"Cum Δ {cum_delta:,.0f}"})
    else:
        voters.append({"name": "Delta Flow", "vote": "NEUTRAL", "detail": "Balanced Δ"})

    # 5. Regime Trend Voter
    t_dir = regime.get("trend_direction", "SIDEWAYS")
    if t_dir == "BULLISH":
        voters.append({"name": "Regime Detector", "vote": "BULL", "detail": str(regime.get("regime_name", ""))})
    elif t_dir == "BEARISH":
        voters.append({"name": "Regime Detector", "vote": "BEAR", "detail": str(regime.get("regime_name", ""))})
    else:
        voters.append({"name": "Regime Detector", "vote": "NEUTRAL", "detail": "Sideways Regime"})

    # 6. Demand / Supply Zone Proximity Voter
    in_demand = any(z["kind"] == "DEMAND" and z["status"] == "IN_ZONE" for z in zones)
    in_supply = any(z["kind"] == "SUPPLY" and z["status"] == "IN_ZONE" for z in zones)
    if in_demand and not in_supply:
        voters.append({"name": "Order-Block Zone", "vote": "BULL", "detail": "Inside Demand Zone"})
    elif in_supply and not in_demand:
        voters.append({"name": "Order-Block Zone", "vote": "BEAR", "detail": "Inside Supply Zone"})
    else:
        voters.append({"name": "Order-Block Zone", "vote": "NEUTRAL", "detail": "Between Zones"})

    bull_votes = sum(1 for v in voters if v["vote"] == "BULL")
    bear_votes = sum(1 for v in voters if v["vote"] == "BEAR")

    if bull_votes > bear_votes and bull_votes >= 2:
        direction = "BULLISH"
        lead = bull_votes
        stop = round(max(0.05, last_close - atr * 1.35), 2)
        target = round(last_close + atr * 2.7, 2)
    elif bear_votes > bull_votes and bear_votes >= 2:
        direction = "BEARISH"
        lead = bear_votes
        stop = round(last_close + atr * 1.35, 2)
        target = round(max(0.05, last_close - atr * 2.7), 2)
    else:
        direction = "NEUTRAL"
        lead = max(bull_votes, bear_votes)
        stop = None
        target = None

    confidence_pct = round(min(95.0, 50.0 + (lead / 6.0) * 42.0), 1)
    return {
        "direction": direction,
        "confidence_pct": confidence_pct,
        "bull_votes": bull_votes,
        "bear_votes": bear_votes,
        "voters": voters,
        "suggested_stop": stop,
        "suggested_target": target,
    }


def compute_pro_desk_analytics(
    *,
    bars: Sequence[OHLCVBar],
    quote: QuoteSnapshot | None,
) -> dict[str, Any]:
    """Assemble complete Pro Desk overlay bundle for interactive charts."""
    regime = detect_market_regime(bars)
    vwap_series = compute_vwap_series(bars)
    latest_vwap = vwap_series[-1]["value"] if vwap_series else None
    delta_tape, cum_delta, last_delta = compute_session_delta_tape(bars)
    prev_day = compute_previous_day_levels(bars)
    inst_candles, inst_counts = detect_institutional_candles(bars)
    zones = detect_supply_demand_zones(bars)
    trendlines, sweeps, reversals = detect_auto_trendlines_and_sweeps(bars)
    ensemble = evaluate_ensemble_confluence(
        bars,
        regime=regime,
        cum_delta=cum_delta,
        vwap_val=latest_vwap,
        zones=zones,
    )

    return {
        "regime": regime,
        "ensemble": ensemble,
        "previous_day": prev_day,
        "vwap": latest_vwap,
        "vwap_series": vwap_series,
        "institutional_candles": inst_candles,
        "institutional_counts": inst_counts,
        "zones": zones,
        "trendlines": trendlines,
        "sweeps": sweeps,
        "reversals": reversals,
        "delta_tape": delta_tape,
        "session_cum_delta": cum_delta,
        "last_candle_delta": last_delta,
        "live_price": float(quote.last_price) if quote else (_safe_float(bars[-1].close) if bars else 0.0),
    }


def run_strategy_backtest(
    bars: Sequence[OHLCVBar],
    *,
    strategy: str = "ensemble",
    initial_capital: float = 100_000.0,
    risk_per_trade_pct: float = 1.0,
) -> dict[str, Any]:
    """Run deterministic historical strategy simulation on bars and compute performance stats."""
    if len(bars) < 30:
        return {
            "strategy": strategy,
            "bars_tested": len(bars),
            "initial_capital": initial_capital,
            "final_equity": initial_capital,
            "total_return_pct": 0.0,
            "win_rate_pct": 0.0,
            "profit_factor": 0.0,
            "max_drawdown_pct": 0.0,
            "sharpe_ratio": 0.0,
            "expectancy_r": 0.0,
            "total_trades": 0,
            "winning_trades": 0,
            "losing_trades": 0,
            "equity_curve": [],
            "trades": [],
        }

    closes_dec = [b.close for b in bars]
    ema10_s = compute_ema_series(closes_dec, 10)
    ema20_s = compute_ema_series(closes_dec, 20)
    rsi_s = compute_rsi_series(closes_dec, 14)

    equity = initial_capital
    peak_equity = initial_capital
    max_dd = 0.0
    equity_curve: list[dict[str, Any]] = []
    trades: list[dict[str, Any]] = []
    trade_returns: list[float] = []

    open_pos: dict[str, Any] | None = None
    strat_key = strategy.lower().strip()

    for i in range(21, len(bars)):
        b = bars[i]
        cl = _safe_float(b.close)
        hi = _safe_float(b.high)
        lo = _safe_float(b.low)
        ts = int(b.bar_start_utc.timestamp())

        # Rolling 14-bar ATR
        tr_vals = [
            max(
                _safe_float(bars[j].high) - _safe_float(bars[j].low),
                abs(_safe_float(bars[j].high) - _safe_float(bars[j - 1].close)),
                abs(_safe_float(bars[j].low) - _safe_float(bars[j - 1].close)),
            )
            for j in range(max(1, i - 13), i + 1)
        ]
        atr = sum(tr_vals) / max(1, len(tr_vals))
        atr = max(atr, cl * 0.003)

        # Check exit first on open position
        if open_pos is not None:
            side = open_pos["side"]
            stop = open_pos["stop"]
            target = open_pos["target"]
            exit_px: float | None = None
            exit_reason = ""

            if side == "BUY":
                if lo <= stop:
                    exit_px, exit_reason = stop, "STOP_LOSS"
                elif hi >= target:
                    exit_px, exit_reason = target, "TARGET_HIT"
            else:
                if hi >= stop:
                    exit_px, exit_reason = stop, "STOP_LOSS"
                elif lo <= target:
                    exit_px, exit_reason = target, "TARGET_HIT"

            if exit_px is not None or i == len(bars) - 1:
                final_exit = exit_px if exit_px is not None else cl
                reason = exit_reason or "EOD_CLOSE"
                entry_px = open_pos["entry_price"]
                qty = open_pos["qty"]
                raw_pnl = (final_exit - entry_px) * qty if side == "BUY" else (entry_px - final_exit) * qty
                cost = (entry_px + final_exit) * qty * 0.0003
                net_pnl = raw_pnl - cost
                risk_amt = max(1.0, abs(entry_px - stop) * qty)
                r_mult = net_pnl / risk_amt
                trade_returns.append(net_pnl / max(1.0, equity))
                equity += net_pnl
                trades.append(
                    {
                        "side": side,
                        "entry_time": open_pos["entry_time"],
                        "exit_time": b.bar_start_utc.isoformat(),
                        "entry_price": round(entry_px, 2),
                        "exit_price": round(final_exit, 2),
                        "pnl": round(net_pnl, 2),
                        "r_multiple": round(r_mult, 2),
                        "outcome": reason,
                    }
                )
                open_pos = None

        # Check entry signal if flat
        if open_pos is None and i < len(bars) - 2:
            e10 = _safe_float(ema10_s[i])
            pe10 = _safe_float(ema10_s[i - 1])
            e20 = _safe_float(ema20_s[i])
            pe20 = _safe_float(ema20_s[i - 1])
            rsi = _safe_float(rsi_s[i], 50.0)
            prsi = _safe_float(rsi_s[i - 1], 50.0)

            sig_side: str | None = None
            if strat_key == "ema_trend":
                if pe10 <= pe20 and e10 > e20 and rsi >= 50:
                    sig_side = "BUY"
                elif pe10 >= pe20 and e10 < e20 and rsi <= 50:
                    sig_side = "SELL"
            elif strat_key == "rsi_momentum":
                if prsi <= 36 and rsi > 36:
                    sig_side = "BUY"
                elif prsi >= 68 and rsi < 68:
                    sig_side = "SELL"
            elif strat_key == "orb_breakout":
                prev_hi = max(_safe_float(bars[j].high) for j in range(max(0, i - 10), i))
                prev_lo = min(_safe_float(bars[j].low) for j in range(max(0, i - 10), i))
                if cl > prev_hi and rsi >= 52:
                    sig_side = "BUY"
                elif cl < prev_lo and rsi <= 48:
                    sig_side = "SELL"
            else:
                # Default: Multi-factor Ensemble (EMA + RSI + Momentum candle)
                bull_pts = (1 if e10 > e20 else 0) + (1 if rsi >= 54 else 0) + (1 if cl > _safe_float(b.open) else 0)
                bear_pts = (1 if e10 < e20 else 0) + (1 if rsi <= 46 else 0) + (1 if cl < _safe_float(b.open) else 0)
                if bull_pts == 3:
                    sig_side = "BUY"
                elif bear_pts == 3:
                    sig_side = "SELL"

            if sig_side is not None:
                stop_dist = atr * 1.4
                stop = cl - stop_dist if sig_side == "BUY" else cl + stop_dist
                target = cl + stop_dist * 2.0 if sig_side == "BUY" else cl - stop_dist * 2.0
                risk_capital = equity * (max(0.25, min(5.0, risk_per_trade_pct)) / 100.0)
                qty = max(1.0, risk_capital / max(0.05, stop_dist))
                open_pos = {
                    "side": sig_side,
                    "entry_price": cl,
                    "stop": stop,
                    "target": target,
                    "qty": qty,
                    "entry_time": b.bar_start_utc.isoformat(),
                }

        peak_equity = max(peak_equity, equity)
        dd_pct = ((equity - peak_equity) / max(1.0, peak_equity)) * 100.0
        max_dd = min(max_dd, dd_pct)
        equity_curve.append({"time": ts, "equity": round(equity, 2)})

    wins = [t for t in trades if t["pnl"] > 0]
    losses = [t for t in trades if t["pnl"] < 0]
    gross_profit = sum(t["pnl"] for t in wins)
    gross_loss = abs(sum(t["pnl"] for t in losses))
    profit_factor = round(gross_profit / gross_loss, 2) if gross_loss > 0 else (round(gross_profit, 2) if gross_profit > 0 else 0.0)
    win_rate = round((len(wins) / len(trades)) * 100.0, 1) if trades else 0.0
    total_ret = round(((equity - initial_capital) / max(1.0, initial_capital)) * 100.0, 2)
    expectancy_r = round(sum(t["r_multiple"] for t in trades) / len(trades), 2) if trades else 0.0

    sharpe = 0.0
    if len(trade_returns) >= 2:
        mean_tr = sum(trade_returns) / len(trade_returns)
        std_tr = math.sqrt(sum((r - mean_tr) ** 2 for r in trade_returns) / (len(trade_returns) - 1))
        if std_tr > 1e-9:
            sharpe = round((mean_tr / std_tr) * math.sqrt(len(trade_returns)), 2)

    return {
        "strategy": strat_key,
        "bars_tested": len(bars),
        "initial_capital": round(initial_capital, 2),
        "final_equity": round(equity, 2),
        "total_return_pct": total_ret,
        "win_rate_pct": win_rate,
        "profit_factor": profit_factor,
        "max_drawdown_pct": round(abs(max_dd), 2),
        "sharpe_ratio": sharpe,
        "expectancy_r": expectancy_r,
        "total_trades": len(trades),
        "winning_trades": len(wins),
        "losing_trades": len(losses),
        "equity_curve": equity_curve[-120:],
        "trades": trades[-50:][::-1],
    }
