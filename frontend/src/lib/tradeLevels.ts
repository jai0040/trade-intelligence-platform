import type {
  OHLCVBarItem,
  ProAnalyticsBundle,
  ScannerHit,
  TradingSignalItem,
} from "@/lib/api";
import { formatCurrencyPrice } from "@/lib/utils";

export interface DerivedTradeLevels {
  side: "BUY" | "SELL" | "WATCH";
  entry: number;
  sl: number;
  target: number;
  exitLabel: string;
  rr: number;
  sourceLabel: string;
}

export function formatSignalExitText(
  sig: Pick<
    TradingSignalItem,
    "signal_type" | "target_price" | "stop_loss" | "current_status" | "currency"
  >
): string {
  const st = (sig.current_status || "").toUpperCase();
  if (st.includes("TARGET")) {
    return `${formatCurrencyPrice(sig.target_price, sig.currency)} (Booked TG)`;
  }
  if (st.includes("STOP")) {
    return `${formatCurrencyPrice(sig.stop_loss, sig.currency)} (SL Hit)`;
  }
  if (st.includes("EXPIRED")) {
    return "Closed / Expired";
  }
  return `${formatCurrencyPrice(sig.target_price, sig.currency)} (Trail @ 1R)`;
}

export function deriveScannerTradeLevels(
  hit: ScannerHit,
  matchedSignal?: TradingSignalItem | null
): DerivedTradeLevels | null {
  if (matchedSignal) {
    const entry = Number(matchedSignal.entry_price);
    const sl = Number(matchedSignal.stop_loss);
    const target = Number(matchedSignal.target_price);
    const rr = Number(matchedSignal.risk_reward_ratio);
    if (entry > 0 && sl > 0 && target > 0) {
      return {
        side: matchedSignal.signal_type,
        entry,
        sl,
        target,
        exitLabel: formatSignalExitText(matchedSignal),
        rr: Number.isFinite(rr) && rr > 0 ? rr : 1.5,
        sourceLabel: "Signal",
      };
    }
  }

  const last = Number(hit.last_price);
  if (!Number.isFinite(last) || last <= 0) return null;

  const rawAtr = Number(hit.atr_14);
  const atr = Number.isFinite(rawAtr) && rawAtr > 0 ? rawAtr : last * 0.012;
  const risk = Math.max(last * 0.005, Math.min(last * 0.035, atr * 1.25));
  const isSell = hit.signal_bias === "SELL";

  const entry = last;
  const sl = isSell ? entry + risk : Math.max(0.05, entry - risk);
  const target = isSell ? Math.max(0.05, entry - risk * 1.8) : entry + risk * 1.8;

  return {
    side: hit.signal_bias,
    entry: Number(entry.toFixed(2)),
    sl: Number(sl.toFixed(2)),
    target: Number(target.toFixed(2)),
    exitLabel: `${formatCurrencyPrice(target.toFixed(2), hit.currency)} (Trail @ 1R)`,
    rr: 1.8,
    sourceLabel: "ATR Ref",
  };
}

export function deriveChartTradeLevels(params: {
  bars: OHLCVBarItem[];
  livePrice: number | null;
  currency: "INR" | "USD";
  signalSummary?: {
    signal_type: string;
    entry_price: string;
    stop_loss: string;
    target_price: string;
  } | null;
  proEnsemble?: ProAnalyticsBundle["ensemble"] | null;
  trendLabel?: string | null;
}): DerivedTradeLevels | null {
  const { bars, livePrice, currency, signalSummary, proEnsemble, trendLabel } = params;

  if (
    proEnsemble &&
    livePrice &&
    livePrice > 0 &&
    proEnsemble.suggested_stop !== null &&
    proEnsemble.suggested_target !== null &&
    proEnsemble.suggested_stop > 0 &&
    proEnsemble.suggested_target > 0
  ) {
    const entry = livePrice;
    const sl = proEnsemble.suggested_stop;
    const target = proEnsemble.suggested_target;
    const risk = Math.abs(entry - sl);
    const reward = Math.abs(target - entry);
    const rr = risk > 1e-6 ? Number((reward / risk).toFixed(2)) : 1.5;
    const side: "BUY" | "SELL" | "WATCH" =
      proEnsemble.direction === "BEARISH"
        ? "SELL"
        : proEnsemble.direction === "BULLISH"
          ? "BUY"
          : target >= entry
            ? "BUY"
            : "SELL";
    return {
      side,
      entry: Number(entry.toFixed(2)),
      sl: Number(sl.toFixed(2)),
      target: Number(target.toFixed(2)),
      exitLabel: `${formatCurrencyPrice(target.toFixed(2), currency)} (Trail @ 1R)`,
      rr,
      sourceLabel: "Pro Quant",
    };
  }

  if (signalSummary) {
    const entry = Number(signalSummary.entry_price);
    const sl = Number(signalSummary.stop_loss);
    const target = Number(signalSummary.target_price);
    if (entry > 0 && sl > 0 && target > 0) {
      const risk = Math.abs(entry - sl);
      const reward = Math.abs(target - entry);
      const rr = risk > 1e-6 ? Number((reward / risk).toFixed(2)) : 1.5;
      const side =
        signalSummary.signal_type === "SELL"
          ? "SELL"
          : signalSummary.signal_type === "BUY"
            ? "BUY"
            : "WATCH";
      return {
        side,
        entry,
        sl,
        target,
        exitLabel: `${formatCurrencyPrice(target.toFixed(2), currency)} (Trail @ 1R)`,
        rr,
        sourceLabel: "Active Signal",
      };
    }
  }

  if (!bars || bars.length < 14) return null;
  const latestClose = livePrice && livePrice > 0 ? livePrice : Number(bars[bars.length - 1].close);
  if (!Number.isFinite(latestClose) || latestClose <= 0) return null;

  const tail = bars.slice(-15);
  let trSum = 0;
  let trCount = 0;
  for (let i = 1; i < tail.length; i += 1) {
    const h = Number(tail[i].high);
    const l = Number(tail[i].low);
    const pc = Number(tail[i - 1].close);
    if (Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(pc)) {
      const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
      trSum += tr;
      trCount += 1;
    }
  }
  const atr = trCount > 0 ? trSum / trCount : latestClose * 0.01;
  const risk = Math.max(latestClose * 0.005, Math.min(latestClose * 0.035, atr * 1.35));

  const trendUpper = (trendLabel || "").toUpperCase();
  const isBear = trendUpper.includes("BEAR");
  const side: "BUY" | "SELL" = isBear ? "SELL" : "BUY";
  const sl = isBear ? latestClose + risk : Math.max(0.05, latestClose - risk);
  const target = isBear ? Math.max(0.05, latestClose - risk * 1.8) : latestClose + risk * 1.8;

  return {
    side,
    entry: Number(latestClose.toFixed(2)),
    sl: Number(sl.toFixed(2)),
    target: Number(target.toFixed(2)),
    exitLabel: `${formatCurrencyPrice(target.toFixed(2), currency)} (Trail @ 1R)`,
    rr: 1.8,
    sourceLabel: "ATR Ref",
  };
}
