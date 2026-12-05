"""Stateless wrapper for trader-exit computing Decimal tick-aligned stop-loss and target levels."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from domain.models import Instrument, SignalType
from skill_wrappers.base import BaseSkill, SkillContext, SkillResult


class ExitSkillWrapper(BaseSkill):
    """Calculates deterministic Decimal stop-loss, target, and R:R for BUY, SELL, and WATCH setups."""

    skill_name = "trader-exit"

    def _execute(self, ctx: SkillContext, payload: dict[str, Any]) -> SkillResult:
        inst: Instrument = payload["instrument"]
        signal_type = str(payload.get("signal_type", SignalType.BUY.value)).upper()
        entry_price = Decimal(str(payload["entry_price"]))
        atr_14 = Decimal(str(payload.get("atr_14", "0")))
        timeframe = str(payload.get("timeframe", "5m")).lower()
        target_rr = Decimal(str(payload.get("target_rr", "2.0" if timeframe == "1d" else "1.5")))
        atr_stop_mult = Decimal(str(payload.get("atr_stop_mult", "1.25" if timeframe == "1d" else "1.00")))
        max_1day_target_pct = Decimal(
            str(payload.get("max_1day_target_pct", "0.060" if timeframe == "1d" else "0.018"))
        )

        if entry_price <= Decimal("0"):
            raise ValueError("entry_price must be strictly positive.")

        # Default fallback risk distance = 1.5% swing (1d) or 1.0% intraday if ATR is tiny/missing
        raw_risk = (
            atr_14 * atr_stop_mult
            if atr_14 > Decimal("0")
            else entry_price * Decimal("0.015" if timeframe == "1d" else "0.010")
        )
        # Clamp raw risk between 0.5% and 4.0% (swing) / 2.5% (intraday) of entry price
        min_risk = entry_price * Decimal("0.005")
        max_risk = entry_price * Decimal("0.040" if timeframe == "1d" else "0.025")
        raw_risk = max(min_risk, min(max_risk, raw_risk))

        entry_rounded = ctx.market_adapter.round_to_tick(entry_price, inst, "nearest")

        # Target cap: expected move scaled cleanly for intraday (1d cap) vs daily swing (3x ATR / 6%)
        max_move_cap = entry_rounded * max_1day_target_pct
        if atr_14 > Decimal("0"):
            atr_cap = atr_14 * (Decimal("3.0") if timeframe == "1d" else Decimal("1.0"))
            max_1day_move = min(max_move_cap, atr_cap)
        else:
            max_1day_move = max_move_cap

        if signal_type == SignalType.SELL.value:
            # Short trade: stop ABOVE entry (rounded UP conservatively)
            stop_loss = ctx.market_adapter.round_to_tick(entry_rounded + raw_risk, inst, "up")
            risk_per_share = stop_loss - entry_rounded
            target_distance = max(min(risk_per_share * target_rr, max_1day_move), risk_per_share)
            target_price = ctx.market_adapter.round_to_tick(
                entry_rounded - target_distance, inst, "up"
            )
            if entry_rounded - target_price < risk_per_share:
                target_price = ctx.market_adapter.round_to_tick(
                    entry_rounded - risk_per_share, inst, "down"
                )
            reward_per_share = entry_rounded - target_price
        else:
            # Long (BUY / WATCH): stop BELOW entry (rounded DOWN conservatively)
            stop_loss = ctx.market_adapter.round_to_tick(entry_rounded - raw_risk, inst, "down")
            risk_per_share = entry_rounded - stop_loss
            target_distance = max(min(risk_per_share * target_rr, max_1day_move), risk_per_share)
            target_price = ctx.market_adapter.round_to_tick(
                entry_rounded + target_distance, inst, "down"
            )
            if target_price - entry_rounded < risk_per_share:
                target_price = ctx.market_adapter.round_to_tick(
                    entry_rounded + risk_per_share, inst, "up"
                )
            reward_per_share = target_price - entry_rounded

        if risk_per_share <= Decimal("0"):
            raise ValueError("Computed stop-loss yields non-positive risk per share.")

        rr_ratio = (reward_per_share / risk_per_share).quantize(Decimal("0.001"))
        stop_distance_pct = ((risk_per_share / entry_rounded) * Decimal("100")).quantize(
            Decimal("0.01")
        )

        return SkillResult(
            skill_name=self.skill_name,
            status="SUCCEEDED",
            data={
                "signal_type": signal_type,
                "entry_price": entry_rounded,
                "stop_loss": stop_loss,
                "target_price": target_price,
                "risk_per_share": risk_per_share,
                "reward_per_share": reward_per_share,
                "risk_reward_ratio": rr_ratio,
                "stop_distance_pct": stop_distance_pct,
                "currency": inst.currency,
            },
            metrics={"target_rr_requested": float(target_rr)},
        )
