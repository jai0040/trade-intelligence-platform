"use client";

import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import {
  AlertCircle,
  Bot,
  Calculator,
  Check,
  Copy,
  ExternalLink,
  FileText,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { TradingViewWidget } from "@/components/charts/TradingViewWidget";
const CandlestickSignalChart = dynamic(
  () => import("@/components/charts/CandlestickSignalChart").then((m) => m.CandlestickSignalChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-[460px] flex items-center justify-center text-xs text-muted-foreground animate-pulse">
        Loading interactive chart...
      </div>
    ),
  }
);
import {
  calculatePositionSize,
  fetchInstrumentBars,
  type ChartTimeframe,
  type LiveQuoteSnapshot,
  type OHLCVBarItem,
  type TradingSignalItem,
} from "@/lib/api";
import { cn, formatCurrencyPrice, formatUtcTimestamp } from "@/lib/utils";
import { ENABLE_US_MARKET } from "@/lib/marketConfig";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { AnimatedMetricValue, useAnimatedProgress } from "@/components/ui/AnimatedMetrics";
import type { LiveChartIndicators } from "@/components/charts/CandlestickSignalChart";

interface SignalDetailPanelProps {
  signal: TradingSignalItem;
  onClose: () => void;
}

const TIMEFRAMES: ChartTimeframe[] = ["1m", "5m", "10m", "15m", "30m", "1h", "1d"];

const TV_INTERVAL_MAP: Record<ChartTimeframe, string> = {
  "1m": "1",
  "5m": "5",
  "10m": "10",
  "15m": "15",
  "30m": "30",
  "1h": "60",
  "1d": "D",
};

export function SignalDetailPanel({ signal, onClose }: SignalDetailPanelProps) {
  const canEmbedTradingView = ENABLE_US_MARKET && signal.market_code === "US";
  const animKey = `${signal.instrument_id}-${signal.generated_at_utc}`;
  const { containerRef: qualityRef, progress: qualityProgress } = useAnimatedProgress(animKey, 900);
  const { containerRef: tmRef, progress: tmProgress } = useAnimatedProgress(animKey, 900);
  const [chartView, setChartView] = useState<"levels" | "tradingview">("levels");
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("5m");
  const [bars, setBars] = useState<OHLCVBarItem[]>([]);
  const [liveQuote, setLiveQuote] = useState<LiveQuoteSnapshot | null>(null);
  const [barsLoading, setBarsLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [barsError, setBarsError] = useState<string | null>(null);
  const [liveIndicators, setLiveIndicators] = useState<LiveChartIndicators | null>(null);
  const [copiedTicket, setCopiedTicket] = useState(false);

  // Personal position sizing calculator state (never places orders)
  const [budget, setBudget] = useState(signal.currency === "INR" ? "200000" : "5000");
  const [maxLoss, setMaxLoss] = useState(signal.currency === "INR" ? "2000" : "50");
  const [sizingResult, setSizingResult] = useState<{
    shares: string | number;
    binding: string | number;
    notional: string | number;
    riskStatus: string;
  } | null>(null);
  const [sizingError, setSizingError] = useState<string | null>(null);

  useEffect(() => {
    if (!canEmbedTradingView && chartView === "tradingview") {
      setChartView("levels");
    }
  }, [canEmbedTradingView, chartView]);

  const loadBars = async (isInitial: boolean, isCancelled: () => boolean) => {
    if (isInitial) {
      setBarsLoading(true);
    } else {
      setRefreshing(true);
    }
    setBarsError(null);
    try {
      const res = await fetchInstrumentBars(
        signal.instrument_id,
        timeframe,
        timeframe === "1d" ? 260 : 380
      );
      if (!isCancelled()) {
        setBars(res.bars);
        setLiveQuote(res.live_quote ?? null);
      }
    } catch (err: unknown) {
      if (!isCancelled() && isInitial) {
        setBars([]);
        setBarsError(err instanceof Error ? err.message : "Bars unavailable");
      }
    } finally {
      if (!isCancelled()) {
        setBarsLoading(false);
        setRefreshing(false);
      }
    }
  };

  useEffect(() => {
    setLiveIndicators(null);
  }, [signal.instrument_id, timeframe]);

  useEffect(() => {
    let cancelled = false;
    loadBars(true, () => cancelled);

    // Live auto-refresh every 5 seconds for real-time market updates
    const intervalId = setInterval(() => {
      loadBars(false, () => cancelled);
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signal.instrument_id, timeframe]);

  const handleCalculateSize = async (e: React.FormEvent) => {
    e.preventDefault();
    setSizingError(null);
    try {
      const res = await calculatePositionSize({
        market_code: signal.market_code,
        exchange_code: signal.exchange_code,
        symbol: signal.symbol,
        signal_type: signal.signal_type === "SELL" ? "SELL" : "BUY",
        entry_price: signal.entry_price,
        stop_loss: signal.stop_loss,
        target_price: signal.target_price,
        capital_budget: budget,
        max_loss_amount: maxLoss,
      });
      setSizingResult({
        shares: res.sizing.recommended_shares,
        binding: res.sizing.binding_limit,
        notional: res.sizing.position_notional,
        riskStatus: res.risk_validation.status,
      });
    } catch (err: unknown) {
      setSizingError(err instanceof Error ? err.message : "Calculation failed");
    }
  };

  const ticketSummary = String(signal.broker_ticket_preview?.formatted_summary ?? "");
  const copyTicket = () => {
    if (!ticketSummary) return;
    navigator.clipboard?.writeText(ticketSummary);
    setCopiedTicket(true);
    setTimeout(() => setCopiedTicket(false), 1800);
  };

  const tm = signal.timemachine_summary as Record<string, string | number> | undefined;
  const tradingViewExternalUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(
    signal.canonical_code
  )}`;
  const liveChange = liveQuote
    ? Number(liveQuote.change)
    : signal.change !== undefined && signal.change !== null
      ? Number(signal.change)
      : 0;
  const liveChangePct = liveQuote
    ? Number(liveQuote.change_pct)
    : signal.change_pct !== undefined && signal.change_pct !== null
      ? Number(signal.change_pct)
      : 0;
  const displayLtp = liveQuote?.last_price ?? (bars.length > 0 ? bars[bars.length - 1].close : signal.last_price) ?? null;

  return (
    <ModalPortal onClose={onClose}>
      <div
        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-md p-2 sm:p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full max-w-[96vw] xl:max-w-[1560px] max-h-[92vh] bg-card/95 backdrop-blur-xl border border-amber-500/25 rounded-2xl shadow-[0_0_50px_-12px_rgba(212,175,55,0.28)] flex flex-col overflow-hidden mw-modal-enter">
        {/* Sticky Header */}
        <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-3.5 bg-card/70 backdrop-blur-sm shrink-0">
          <div className="flex items-center gap-3 flex-wrap">
            <span
              className={cn(
                "px-2.5 py-0.5 rounded-md text-xs font-mono font-bold uppercase",
                signal.signal_type === "BUY"
                  ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                  : signal.signal_type === "SELL"
                    ? "bg-red-500/15 text-red-400 border border-red-500/30"
                    : "bg-amber-500/15 text-amber-400 border border-amber-500/30"
              )}
            >
              {signal.signal_type}
            </span>
            <h2 className="text-xl font-bold font-mono tracking-tight">{signal.canonical_code}</h2>
            <span className="text-xs px-2.5 py-0.5 rounded-md bg-muted text-muted-foreground font-mono">
              {signal.strategy}
            </span>
            <span className="text-xs px-2.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 font-mono">
              RISK: {signal.risk_validation_status}
            </span>
            <span className="text-xs text-muted-foreground hidden sm:inline">
              {signal.company_name} •{" "}
              {signal.data_source_provider === "angelone"
                ? "AngelOne Live"
                : "Data Provider: " + signal.data_source_provider}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {ticketSummary && (
              <button
                type="button"
                onClick={copyTicket}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card text-xs font-medium hover:bg-muted transition-colors"
              >
                {copiedTicket ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedTicket ? "Ticket Copied" : "Copy Ticket"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title="Close popup (Esc)"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
              aria-label="Close signal details"
            >
              <span className="hidden sm:inline text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                Esc
              </span>
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Full-Width Chart Top -> Diagnostics Below */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
          {/* Exact Levels + Live Market Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 font-mono tabular-nums">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 shadow-sm">
              <div className="text-[11px] text-muted-foreground uppercase font-medium flex items-center justify-between">
                <span>Live Market LTP</span>
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              </div>
              <div className="text-base font-bold text-foreground mt-0.5 flex items-baseline gap-2 flex-wrap">
                <span>
                  {displayLtp ? formatCurrencyPrice(displayLtp, signal.currency) : "—"}
                </span>
                {(liveQuote || (signal.change_pct !== undefined && signal.change_pct !== null)) && (
                  <span
                    className={cn(
                      "text-[11px] font-semibold",
                      liveChange >= 0 ? "text-emerald-400" : "text-red-400"
                    )}
                  >
                    {liveChange >= 0 ? "+" : ""}
                    {liveChangePct.toFixed(2)}%
                  </span>
                )}
              </div>
              <div className="text-[10px] text-muted-foreground mt-0.5">
                Status: <span className="text-foreground font-semibold">{signal.current_status}</span>
              </div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3 shadow-sm">
              <div className="text-[11px] text-muted-foreground uppercase font-medium">Entry Price</div>
              <div className="text-base font-bold text-sky-400 mt-0.5">
                {formatCurrencyPrice(signal.entry_price, signal.currency)}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3 shadow-sm">
              <div className="text-[11px] text-muted-foreground uppercase font-medium">Stop-Loss</div>
              <div className="text-base font-bold text-red-400 mt-0.5">
                {formatCurrencyPrice(signal.stop_loss, signal.currency)}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3 shadow-sm">
              <div className="text-[11px] text-muted-foreground uppercase font-medium">Target Price</div>
              <div className="text-base font-bold text-emerald-400 mt-0.5">
                {formatCurrencyPrice(signal.target_price, signal.currency)}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3 shadow-sm">
              <div className="text-[11px] text-muted-foreground uppercase font-medium">Risk / Reward</div>
              <div className="text-base font-bold text-foreground mt-0.5">{signal.risk_reward_ratio}R</div>
            </div>
          </div>

          {/* FULL-WIDTH LARGER INTERACTIVE CHART */}
          <section className="rounded-xl border border-border bg-card p-4 space-y-3 shadow-sm">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div>
                <h3 className="text-sm font-semibold flex items-center gap-2">
                  <span>Interactive Chart &amp; Levels</span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-mono text-emerald-400">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    REAL-TIME 5S
                  </span>
                </h3>
                <p className="text-[11px] text-muted-foreground">
                  {chartView === "levels"
                    ? "Live exchange OHLCV candles with AngelOne real-time LTP sync + Entry, Stop-Loss & Target overlays"
                    : "TradingView live feed with real-time exchange candles"}
                </p>
              </div>

              <div className="flex items-center flex-wrap gap-2">
                {canEmbedTradingView && (
                  <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs font-mono">
                    <button
                      type="button"
                      onClick={() => setChartView("levels")}
                      className={cn(
                        "px-2.5 py-1 rounded transition-colors font-medium",
                        chartView === "levels"
                          ? "bg-accent text-accent-foreground shadow-sm font-semibold"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      Signals &amp; Levels
                    </button>
                    <button
                      type="button"
                      onClick={() => setChartView("tradingview")}
                      className={cn(
                        "px-2.5 py-1 rounded flex items-center gap-1 transition-colors font-medium",
                        chartView === "tradingview"
                          ? "bg-accent text-accent-foreground shadow-sm font-semibold"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <Sparkles className="h-3 w-3" />
                      TradingView Live
                    </button>
                  </div>
                )}

                <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs font-mono">
                  {TIMEFRAMES.map((tf) => (
                    <button
                      key={tf}
                      type="button"
                      onClick={() => setTimeframe(tf)}
                      className={cn(
                        "px-2.5 py-1 rounded transition-colors",
                        timeframe === tf
                          ? "bg-accent text-accent-foreground shadow-sm font-semibold"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {tf}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => loadBars(false, () => false)}
                  title="Refresh live quote & candles"
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs font-mono text-muted-foreground hover:text-foreground transition-colors"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin text-accent")} />
                  <span className="hidden sm:inline">Refresh</span>
                </button>

                <a
                  href={tradingViewExternalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open full chart on TradingView.com (NSE embeds are restricted on third-party sites)"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs font-mono text-sky-400 hover:bg-muted transition-colors"
                >
                  <span>Open TradingView</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>

            {/* Level Summary HUD Bar */}
            <div className="flex items-center gap-2.5 flex-wrap py-2 px-3 rounded-lg bg-muted/40 border border-border text-xs font-mono">
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-sky-400" />
                <span className="text-muted-foreground text-[10px] font-semibold">ENTRY:</span>
                <span className="text-sky-300 font-bold">
                  {formatCurrencyPrice(signal.entry_price, signal.currency)}
                </span>
              </div>
              <span className="text-muted-foreground/30">•</span>
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-red-400" />
                <span className="text-muted-foreground text-[10px] font-semibold">STOP-LOSS:</span>
                <span className="text-red-300 font-bold">
                  {formatCurrencyPrice(signal.stop_loss, signal.currency)}
                </span>
              </div>
              <span className="text-muted-foreground/30">•</span>
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                <span className="text-muted-foreground text-[10px] font-semibold">TARGET:</span>
                <span className="text-emerald-300 font-bold">
                  {formatCurrencyPrice(signal.target_price, signal.currency)}
                </span>
              </div>
              <span className="text-muted-foreground/30">•</span>
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground text-[10px] font-semibold">R:R:</span>
                <span className="text-foreground font-bold">{signal.risk_reward_ratio}R</span>
              </div>
              {signal.technical_indicators?.ema_alignment && (
                <>
                  <span className="text-muted-foreground/30">•</span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground text-[10px] font-semibold">EMA:</span>
                    <span
                      className={cn(
                        "font-bold",
                        signal.technical_indicators.ema_alignment.startsWith("BULLISH")
                          ? "text-emerald-400"
                          : signal.technical_indicators.ema_alignment.startsWith("BEARISH")
                            ? "text-red-400"
                            : "text-foreground"
                      )}
                    >
                      {signal.technical_indicators.ema_alignment}
                    </span>
                  </div>
                </>
              )}
              {(liveIndicators?.rsi14 !== null && liveIndicators?.rsi14 !== undefined) ||
              signal.technical_indicators?.rsi_14 ? (
                <>
                  <span className="text-muted-foreground/30">•</span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground text-[10px] font-semibold">
                      RSI ({timeframe}):
                    </span>
                    <span className="text-foreground font-bold">
                      {liveIndicators?.rsi14 !== null && liveIndicators?.rsi14 !== undefined
                        ? liveIndicators.rsi14.toFixed(2)
                        : signal.technical_indicators?.rsi_14}
                      {liveIndicators?.rsiMa14 !== null && liveIndicators?.rsiMa14 !== undefined
                        ? ` / MA ${liveIndicators.rsiMa14.toFixed(2)}`
                        : signal.technical_indicators?.rsi_ma_14
                          ? ` / MA ${signal.technical_indicators.rsi_ma_14}`
                          : ""}
                    </span>
                  </div>
                </>
              ) : null}
            </div>

            <div className="relative rounded-xl overflow-hidden">
              {chartView === "tradingview" && canEmbedTradingView ? (
                <TradingViewWidget
                  key={`${signal.canonical_code}-${timeframe}`}
                  symbol={signal.canonical_code}
                  height={460}
                  interval={TV_INTERVAL_MAP[timeframe]}
                />
              ) : barsLoading ? (
                <div className="h-[460px] flex items-center justify-center text-xs text-muted-foreground bg-card rounded-xl border border-border">
                  Loading live OHLCV candles...
                </div>
              ) : barsError ? (
                <div className="h-[460px] flex items-center justify-center gap-2 text-xs text-amber-600 dark:text-amber-400 bg-card rounded-xl border border-border">
                  <AlertCircle className="h-4 w-4" />
                  <span>{barsError}</span>
                </div>
              ) : (
                <CandlestickSignalChart
                  bars={bars}
                  symbolKey={signal.instrument_id}
                  timeframe={timeframe}
                  entryPrice={Number(signal.entry_price)}
                  stopLoss={Number(signal.stop_loss)}
                  targetPrice={Number(signal.target_price)}
                  currency={signal.currency}
                  height={460}
                  isLive={true}
                  onIndicatorsUpdate={setLiveIndicators}
                />
              )}
            </div>

            <div className="text-[11px] text-muted-foreground bg-muted/30 rounded-lg px-3 py-2 flex items-center justify-between flex-wrap gap-2">
              <span>
                AngelOne Live Feed ({timeframe}): Plots real-time candles &amp; volume with algorithmic Entry, Stop-Loss, and Target overlays.
              </span>
              <span className="font-mono text-[10px]">
                Signal generated: {formatUtcTimestamp(signal.generated_at_utc)}
                {liveQuote ? ` • Quote: ${formatUtcTimestamp(liveQuote.quote_timestamp_utc)}` : ""}
              </span>
            </div>
          </section>

          {/* BELOW GRAPH: Setup Quality Score & Time Machine Diagnostics */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            {/* Setup Quality Score Card */}
            <section ref={qualityRef} className="rounded-xl border border-border bg-card p-5 space-y-3 shadow-sm h-full">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Setup Quality Score</h3>
                <div className="flex items-baseline gap-1">
                  <span className="text-2xl font-mono font-bold tabular-nums text-accent">
                    <AnimatedMetricValue value={signal.confidence_score} progress={qualityProgress} />
                  </span>
                  <span className="text-xs text-muted-foreground font-mono">/100</span>
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">{signal.confidence_label}</p>
              <div className="space-y-2.5 pt-1">
                {Object.entries(signal.confidence_breakdown?.components ?? {}).map(([key, comp]) => {
                  const pct = Math.min(100, Math.max(0, (comp.score / comp.max) * 100));
                  const animatedPct = pct * qualityProgress;
                  return (
                    <div key={key} className="space-y-1 text-xs">
                      <div className="flex justify-between font-mono tabular-nums">
                        <span className="capitalize text-muted-foreground">
                          {key.replaceAll("_", " ")}
                        </span>
                        <span className="font-semibold">
                          <AnimatedMetricValue value={comp.score} progress={qualityProgress} />/{comp.max}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                        <div
                          className="h-full bg-accent rounded-full shadow-[0_0_8px_rgba(212,175,55,0.45)]"
                          style={{ width: `${animatedPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Time Machine Diagnostics */}
            <section ref={tmRef} className="rounded-xl border border-border bg-card p-5 space-y-3 shadow-sm h-full">
              <h3 className="text-sm font-semibold">Time Machine Diagnostics</h3>
              {tm ? (
                <div className="grid grid-cols-2 gap-3 text-xs font-mono tabular-nums">
                  <div className="p-3 rounded-lg bg-muted/40">
                    <div className="text-muted-foreground text-[11px]">MC Target Reach</div>
                    <div className="text-lg font-bold text-emerald-400 mt-0.5">
                      <AnimatedMetricValue value={tm.mc_target_hit_prob_pct} progress={tmProgress} />%
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-muted/40">
                    <div className="text-muted-foreground text-[11px]">MC Stop Hit</div>
                    <div className="text-lg font-bold text-red-400 mt-0.5">
                      <AnimatedMetricValue value={tm.mc_stop_hit_prob_pct} progress={tmProgress} />%
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-muted/40">
                    <div className="text-muted-foreground text-[11px]">Expected R</div>
                    <div className="text-lg font-bold mt-0.5">
                      <AnimatedMetricValue value={tm.expected_r_multiple} progress={tmProgress} />R
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-muted/40">
                    <div className="text-muted-foreground text-[11px]">Session 5m Bars</div>
                    <div className="text-lg font-bold mt-0.5">
                      <AnimatedMetricValue value={tm.session_5m_bars_used} progress={tmProgress} /> bars
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">No Time Machine replay available.</p>
              )}
              <p className="text-[10px] text-muted-foreground leading-relaxed pt-1">
                Statistical simulation diagnostic only — never a guarantee of future performance.
              </p>
            </section>
          </div>

          {/* EXECUTION TOOLS & AI ANALYST */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <div className="space-y-4">
              {/* Read-Only Broker Reference Ticket */}
              {signal.broker_ticket_preview && (
                <section className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-emerald-400">
                      <FileText className="h-4 w-4" />
                      <h3 className="text-sm font-semibold">
                        Broker-Ready Reference Ticket (NOT EXECUTED)
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={copyTicket}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-border bg-card text-xs hover:bg-muted transition-colors font-medium"
                    >
                      {copiedTicket ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedTicket ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                  <pre className="text-xs font-mono bg-background/90 rounded-lg p-3 border border-border overflow-x-auto select-all">
                    {ticketSummary}
                  </pre>
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                    <span>
                      SIGNALS-ONLY mode: No live broker orders are placed automatically. Execute manually in your own broker.
                    </span>
                  </div>
                </section>
              )}

              {/* Position Sizing Calculator */}
              <section className="rounded-xl border border-border bg-card p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Calculator className="h-4 w-4 text-accent" />
                  <h3 className="text-sm font-semibold">
                    Position Size Calculator ({signal.currency})
                  </h3>
                </div>
                <form onSubmit={handleCalculateSize} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="text-[11px] text-muted-foreground block mb-1">
                      Capital Budget ({signal.currency})
                    </label>
                    <input
                      type="number"
                      step="any"
                      required
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-mono outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-muted-foreground block mb-1">
                      Max Loss Budget ({signal.currency})
                    </label>
                    <input
                      type="number"
                      step="any"
                      required
                      value={maxLoss}
                      onChange={(e) => setMaxLoss(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-mono outline-none focus:border-accent"
                    />
                  </div>
                  <div className="flex items-end">
                    <button
                      type="submit"
                      className="w-full rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-foreground hover:opacity-90 transition-opacity"
                    >
                      Calculate Shares
                    </button>
                  </div>
                </form>
                {sizingError && <p className="text-xs text-red-400">{sizingError}</p>}
                {sizingResult && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono pt-2 border-t border-border">
                    <div>
                      <div className="text-muted-foreground">Shares</div>
                      <div className="font-semibold text-accent">{sizingResult.shares} shares</div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">Binding Limit</div>
                      <div className="font-semibold">{sizingResult.binding}</div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">Notional</div>
                      <div className="font-semibold">
                        {formatCurrencyPrice(sizingResult.notional, signal.currency)}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">Risk Gate</div>
                      <div className="font-semibold text-emerald-400">{sizingResult.riskStatus}</div>
                    </div>
                  </div>
                )}
              </section>
            </div>

            {/* AI Analyst Structured Reasoning */}
            {signal.ai_explanation && (
              <section className="rounded-xl border border-border bg-card p-5 space-y-3 shadow-sm">
                <div className="flex items-center gap-2 text-accent">
                  <Bot className="h-4 w-4" />
                  <h3 className="text-sm font-semibold text-foreground">
                    AI Analyst Explanation (Read-Only)
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-foreground/90 font-medium">
                  {signal.ai_explanation.thesis}
                </p>
                <p className="text-xs font-mono text-muted-foreground bg-muted/40 p-2 rounded-lg">
                  {signal.ai_explanation.key_levels_summary}
                </p>
                <div>
                  <div className="text-[11px] font-semibold text-muted-foreground mb-1.5 uppercase">
                    Key Risk Factors:
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-xs text-muted-foreground">
                    {signal.ai_explanation.risk_factors.map((rf, i) => (
                      <li key={i}>{rf}</li>
                    ))}
                  </ul>
                </div>
                <p className="text-[11px] text-amber-300/90 border-t border-border pt-2 leading-relaxed">
                  {signal.ai_explanation.disclaimer}
                </p>
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
    </ModalPortal>
  );
}
