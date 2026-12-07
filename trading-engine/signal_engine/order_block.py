"""Order Block, Buyer/Seller Pressure, VWAP, Pivot S/R, and Build-Up Flow analytics."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from domain.models import Instrument, OHLCVBar, QuoteSnapshot
from signal_engine.indicators import compute_atr

_Q2 = Decimal("0.01")


def _q2(val: float | Decimal) -> Decimal:
    return Decimal(str(val)).quantize(_Q2, rounding=ROUND_HALF_UP)


def _compute_session_vwap(bars: Sequence[OHLCVBar]) -> Decimal | None:
    if not bars:
        return None
    recent = bars[-30:] if len(bars) > 30 else bars
    pv_sum = 0.0
    vol_sum = 0.0
    for b in recent:
        typical = (float(b.high) + float(b.low) + float(b.close)) / 3.0
        vol = max(1.0, float(b.volume))
        pv_sum += typical * vol
        vol_sum += vol
    if vol_sum <= 0:
        return None
    return _q2(pv_sum / vol_sum)


def _compute_session_volume_pressure(bars: Sequence[OHLCVBar]) -> tuple[int, int]:
    """Estimate buying vs selling volume from bar close location value (CLV) when order book is closed."""
    window = bars[-20:] if len(bars) > 20 else bars
    buy_vol = 0.0
    sell_vol = 0.0
    for b in window:
        hi = float(b.high)
        lo = float(b.low)
        cl = float(b.close)
        vol = max(1.0, float(b.volume))
        rng = hi - lo
        if rng > 1e-6:
            clv = (cl - lo) / rng  # 1.0 = closed at high (buyers), 0.0 = closed at low (sellers)
        else:
            clv = 0.55 if cl >= float(b.open) else 0.45
        buy_vol += vol * clv
        sell_vol += vol * (1.0 - clv)
    return int(round(buy_vol)), int(round(sell_vol))


def _detect_order_block(bars: Sequence[OHLCVBar], atr_14: Decimal, bias: str) -> dict[str, Any]:
    """Identify the strongest recent Bullish Demand or Bearish Supply Order Block zone."""
    last_close = bars[-1].close
    atr_f = max(float(atr_14), float(last_close) * 0.004)
    window = bars[-40:] if len(bars) > 40 else bars

    chosen_bar: OHLCVBar | None = None
    ob_type = "BULLISH_OB" if bias == "BULL" else "BEARISH_OB"

    for idx in range(len(window) - 3, 0, -1):
        candle = window[idx]
        nxt = window[idx + 1]
        nxt2 = window[idx + 2]
        if bias == "BULL":
            # Last bearish/red candle before strong upward displacement
            disp = max(float(nxt.close), float(nxt2.close)) - float(candle.high)
            if candle.close <= candle.open and disp >= atr_f * 0.75:
                chosen_bar = candle
                break
        else:
            # Last bullish/green candle before strong downward displacement
            disp = float(candle.low) - min(float(nxt.close), float(nxt2.close))
            if candle.close >= candle.open and disp >= atr_f * 0.75:
                chosen_bar = candle
                break

    if chosen_bar is None:
        # Clean structural swing block fallback from recent consolidation
        slice_w = window[-12:-2] if len(window) >= 12 else window[:-1]
        if slice_w:
            if bias == "BULL":
                chosen_bar = min(slice_w, key=lambda b: b.low)
            else:
                chosen_bar = max(slice_w, key=lambda b: b.high)
        else:
            chosen_bar = window[-1]

    ob_low = min(chosen_bar.open, chosen_bar.low)
    ob_high = max(chosen_bar.high, chosen_bar.close) if bias == "BEAR" else max(chosen_bar.open, chosen_bar.close)
    if ob_high <= ob_low:
        ob_high = ob_low + _q2(atr_f * 0.35)

    # Evaluate zone status relative to current price
    if bias == "BULL":
        if last_close >= ob_low and last_close <= ob_high:
            ob_status = "IN_ZONE"
        elif last_close > ob_high:
            ob_status = "FRESH"
        else:
            ob_status = "BROKEN"
    else:
        if last_close >= ob_low and last_close <= ob_high:
            ob_status = "IN_ZONE"
        elif last_close < ob_low:
            ob_status = "FRESH"
        else:
            ob_status = "BROKEN"

    return {
        "ob_type": ob_type,
        "ob_zone_low": _q2(ob_low),
        "ob_zone_high": _q2(ob_high),
        "ob_status": ob_status,
    }


def _compute_pivots(bars: Sequence[OHLCVBar], last_price: Decimal, ob_low: Decimal, ob_high: Decimal, bias: str) -> dict[str, Decimal]:
    """Compute classical Pivot + S1/S2 and R1/R2/R3/R4 levels anchored to completed bar structure."""
    ref_window = bars[-20:] if len(bars) >= 20 else bars
    hi = max(b.high for b in ref_window)
    lo = min(b.low for b in ref_window)
    cl = bars[-1].close
    pivot = (hi + lo + cl) / Decimal("3")
    rng = max(hi - lo, last_price * Decimal("0.01"))

    s1 = _q2(min(last_price * Decimal("0.994"), max(lo, (Decimal("2") * pivot) - hi)))
    s2 = _q2(min(s1 * Decimal("0.992"), pivot - rng * Decimal("0.75")))
    r1 = _q2(max(last_price * Decimal("1.006"), min(hi, (Decimal("2") * pivot) - lo)))
    r2 = _q2(max(r1 * Decimal("1.008"), pivot + rng * Decimal("0.75")))
    r3 = _q2(r2 + (r2 - r1))
    r4 = _q2(r3 + (r2 - r1))

    if bias == "BULL":
        stop = min(s1, ob_low * Decimal("0.996"))
        risk = max(last_price - stop, last_price * Decimal("0.004"))
        reward = max(r2 - last_price, risk * Decimal("1.5"))
    else:
        stop = max(r1, ob_high * Decimal("1.004"))
        risk = max(stop - last_price, last_price * Decimal("0.004"))
        reward = max(last_price - s2, risk * Decimal("1.5"))

    rr_ratio = _q2(reward / risk)
    risk_pct = _q2((risk / max(Decimal("1"), last_price)) * Decimal("100"))

    return {
        "s1": s1,
        "s2": s2,
        "r1": r1,
        "r2": r2,
        "r3": r3,
        "r4": r4,
        "rr_ratio": rr_ratio,
        "risk_pct": risk_pct,
    }


def _build_quote_fallback_bars(
    inst: Instrument,
    quote: QuoteSnapshot,
    flow_meta: dict[str, Any],
) -> list[OHLCVBar]:
    """Synthesize a clean 6-bar intraday anchor when historical bars are still warming in background."""
    ltp = quote.last_price
    prev_close = quote.prev_close if quote.prev_close > Decimal("0") else ltp
    day_open = Decimal(str(flow_meta.get("day_open") or 0))
    if day_open <= Decimal("0"):
        day_open = prev_close
    day_high = Decimal(str(flow_meta.get("day_high") or 0))
    if day_high <= Decimal("0"):
        day_high = max(day_open, ltp)
    day_low = Decimal(str(flow_meta.get("day_low") or 0))
    if day_low <= Decimal("0"):
        day_low = min(day_open, ltp)
    vwap = Decimal(str(flow_meta.get("vwap") or 0))
    if vwap <= Decimal("0"):
        vwap = (day_high + day_low + ltp) / Decimal("3")

    mid = (day_open + vwap) / Decimal("2")
    if ltp >= day_open:
        waypoints = [prev_close, day_open, day_low, mid, vwap, ltp]
    else:
        waypoints = [prev_close, day_open, day_high, mid, vwap, ltp]

    bar_vol = max(1, int(quote.volume // 6)) if quote.volume > 0 else 10_000
    base_ts = quote.quote_timestamp_utc
    bars_out: list[OHLCVBar] = []
    for idx in range(6):
        op = waypoints[idx - 1] if idx > 0 else prev_close
        cl = waypoints[idx]
        hi = max(op, cl, day_high if idx == 4 and ltp < day_open else cl)
        lo = min(op, cl, day_low if idx == 2 and ltp >= day_open else cl)
        bs = base_ts - timedelta(minutes=5 * (6 - idx))
        bars_out.append(
            OHLCVBar(
                instrument_id=inst.instrument_id,
                timeframe="5m",
                bar_start_utc=bs,
                bar_end_utc=bs + timedelta(minutes=5),
                open=op,
                high=hi,
                low=lo,
                close=cl,
                volume=bar_vol,
                is_complete=idx < 5,
                source_provider=quote.source_provider,
                fetched_at_utc=quote.fetched_at_utc,
            )
        )
    return bars_out


def evaluate_instrument_order_flow(
    *,
    inst: Instrument,
    quote: QuoteSnapshot,
    flow_meta: dict[str, Any],
    bars: Sequence[OHLCVBar],
    is_market_open: bool = True,
) -> dict[str, Any] | None:
    """Build complete Buyer/Seller Flow, Order Block, Build-Up, and S/R profile for one instrument."""
    if quote.last_price <= Decimal("0"):
        return None
    has_real_bars = len(bars) >= 6
    active_bars: Sequence[OHLCVBar] = bars if has_real_bars else _build_quote_fallback_bars(inst, quote, flow_meta)

    last_price = quote.last_price
    prev_close = quote.prev_close if quote.prev_close > Decimal("0") else active_bars[-2].close
    change = _q2(last_price - prev_close)
    change_pct = (
        _q2(((last_price - prev_close) / prev_close) * Decimal("100"))
        if prev_close > Decimal("0")
        else Decimal("0.00")
    )

    vwap_raw = flow_meta.get("vwap") or Decimal("0")
    vwap = _q2(vwap_raw) if vwap_raw > Decimal("0") else (_compute_session_vwap(active_bars) or _q2(last_price))

    raw_buy = int(flow_meta.get("total_buy_qty") or 0)
    raw_sell = int(flow_meta.get("total_sell_qty") or 0)
    vol_buy_qty, vol_sell_qty = _compute_session_volume_pressure(active_bars)
    vol_tot = max(1, vol_buy_qty + vol_sell_qty)
    vol_buy_pct = (vol_buy_qty / vol_tot) * 100.0

    # During active market hours, blend resting exchange bid/ask depth with executed candle volume flow
    # so passive limit-ask/bid walls cannot spoof a stock violently on a single tick.
    if is_market_open and raw_buy > 0 and raw_sell > 0:
        book_tot = max(1, raw_buy + raw_sell)
        book_buy_pct = (raw_buy / book_tot) * 100.0
        if has_real_bars:
            diverges = abs(book_buy_pct - vol_buy_pct) >= 18.0
            book_weight = 0.45 if diverges else 0.72
            blended_buy_pct = (book_buy_pct * book_weight) + (vol_buy_pct * (1.0 - book_weight))
            buy_qty = int(round(book_tot * (blended_buy_pct / 100.0)))
            sell_qty = max(1, book_tot - buy_qty)
        else:
            buy_qty = raw_buy
            sell_qty = raw_sell
        pressure_source = "LIVE_ORDER_BOOK"
    else:
        buy_qty, sell_qty = vol_buy_qty, vol_sell_qty
        pressure_source = "SESSION_VOLUME_FLOW"

    tot_qty = max(1, buy_qty + sell_qty)
    buy_pct = round((buy_qty / tot_qty) * 100.0, 1)
    sell_pct = round(100.0 - buy_pct, 1)
    buy_sell_ratio = round(buy_qty / max(1.0, float(sell_qty)), 2)

    pct_f = float(change_pct)
    above_vwap = last_price >= vwap
    vwap_gap_pct = (float(last_price - vwap) / max(1.0, float(vwap))) * 100.0

    tail_start = active_bars[max(0, len(active_bars) - 6)].open
    tail_move_pct = (
        ((float(last_price) - float(tail_start)) / max(1.0, float(tail_start))) * 100.0
    )

    fut_chg = flow_meta.get("futures_pct_change")
    fut_chg_f = float(fut_chg) if fut_chg is not None else pct_f

    # Multi-factor bias with +-0.15% deadband so flat ticks (-0.02%) do not whiplash BULL <-> BEAR
    dir_score = 0
    if pct_f >= 0.15:
        dir_score += 2
    elif pct_f <= -0.15:
        dir_score -= 2

    if buy_pct >= 54.0:
        dir_score += 2
    elif buy_pct >= 51.0:
        dir_score += 1
    elif sell_pct >= 54.0:
        dir_score -= 2
    elif sell_pct >= 51.0:
        dir_score -= 1

    if vwap_gap_pct >= 0.08:
        dir_score += 1
    elif vwap_gap_pct <= -0.08:
        dir_score -= 1

    if tail_move_pct >= 0.05:
        dir_score += 1
    elif tail_move_pct <= -0.05:
        dir_score -= 1

    if dir_score > 0 or (dir_score == 0 and (pct_f >= 0.0 or buy_pct >= 50.0)):
        bias = "BULL"
        if pct_f >= 0.05 or (buy_pct >= 53.0 and fut_chg_f >= 0.0):
            buildup_type = "LONG BUILD-UP"
        else:
            buildup_type = "SHORT COVERING"
    else:
        bias = "BEAR"
        if pct_f <= -0.15 and sell_pct >= 53.0:
            buildup_type = "SHORT BUILD-UP"
        else:
            buildup_type = "LONG UNWINDING"

    atr_14 = compute_atr(active_bars, 14)
    ob = _detect_order_block(active_bars, atr_14, bias)
    pivots = _compute_pivots(active_bars, last_price, ob["ob_zone_low"], ob["ob_zone_high"], bias)

    # Conviction score [0, 100] from imbalance strength, VWAP position, OB status, and R:R
    imbalance_pts = min(35.0, abs(buy_pct - 50.0) * 1.4)
    vwap_pts = 20.0 if ((bias == "BULL" and above_vwap) or (bias == "BEAR" and not above_vwap)) else 8.0
    ob_pts = 25.0 if ob["ob_status"] == "IN_ZONE" else (18.0 if ob["ob_status"] == "FRESH" else 8.0)
    rr_pts = min(20.0, float(pivots["rr_ratio"]) * 8.0)
    conviction = round(min(99.0, max(15.0, imbalance_pts + vwap_pts + ob_pts + rr_pts)), 1)

    # Normalized intraday price/volume curve (trailing 24 bars) for rich Divergence Flow visualization
    tail_bars = active_bars[-24:] if len(active_bars) >= 24 else active_bars
    base_c = float(tail_bars[0].open) or float(last_price)
    flow_series: list[float] = []
    sparkline: list[float] = []
    running_cum = 0.0
    for idx, b in enumerate(tail_bars):
        c = float(b.close)
        sparkline.append(round(c, 2))
        pct_move = ((c - base_c) / max(0.01, base_c)) * 100.0
        rng = max(0.01, float(b.high) - float(b.low))
        bar_pressure = ((c - float(b.low)) / rng) - 0.5
        running_cum += bar_pressure * 0.45
        tilt = (buy_pct - 50.0) * 0.03 * ((idx + 1) / max(1, len(tail_bars)))
        flow_series.append(round((pct_move * 1.4) + running_cum + tilt, 3))

    rule_summary = (
        f"{buildup_type}: {buy_pct:.0f}% Buyers vs {sell_pct:.0f}% Sellers ({pressure_source.replace('_', ' ').title()}), "
        f"Price {'above' if above_vwap else 'below'} VWAP ₹{vwap}, OB {ob['ob_status']} [₹{ob['ob_zone_low']}–₹{ob['ob_zone_high']}]"
    )

    return {
        "instrument_id": inst.instrument_id,
        "symbol": inst.symbol,
        "canonical_code": inst.canonical_code,
        "company_name": inst.company_name,
        "sector": inst.sector or "Equity",
        "currency": inst.currency,
        "last_price": str(_q2(last_price)),
        "prev_close": str(_q2(prev_close)),
        "change": str(change),
        "change_pct": str(change_pct),
        "vwap": str(vwap),
        "volume": quote.volume,
        "total_buy_qty": buy_qty,
        "total_sell_qty": sell_qty,
        "buy_pct": buy_pct,
        "sell_pct": sell_pct,
        "buy_sell_ratio": buy_sell_ratio,
        "pressure_source": pressure_source,
        "futures_oi": flow_meta.get("futures_oi"),
        "futures_symbol": flow_meta.get("futures_symbol"),
        "futures_pct_change": (
            str(flow_meta["futures_pct_change"])
            if flow_meta.get("futures_pct_change") is not None
            else None
        ),
        "oi_source": flow_meta.get("oi_source", "SPOT_ORDERBOOK"),
        "buildup_type": buildup_type,
        "bias": bias,
        "conviction_score": conviction,
        "ob_type": ob["ob_type"],
        "ob_zone_low": str(ob["ob_zone_low"]),
        "ob_zone_high": str(ob["ob_zone_high"]),
        "ob_status": ob["ob_status"],
        "s1": str(pivots["s1"]),
        "s2": str(pivots["s2"]),
        "r1": str(pivots["r1"]),
        "r2": str(pivots["r2"]),
        "r3": str(pivots["r3"]),
        "r4": str(pivots["r4"]),
        "rr_ratio": str(pivots["rr_ratio"]),
        "risk_pct": str(pivots["risk_pct"]),
        "rule_summary": rule_summary,
        "flow_series": flow_series,
        "sparkline": sparkline,
        "depth_buy": flow_meta.get("depth_buy") or [],
        "depth_sell": flow_meta.get("depth_sell") or [],
        "quote_timestamp_utc": quote.quote_timestamp_utc.isoformat(),
        "source_provider": quote.source_provider,
    }
