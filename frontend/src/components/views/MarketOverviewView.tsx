"use client";

import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Clock,
  Flame,
  Gauge,
  Layers,
  TrendingUp,
} from "lucide-react";
import {
  fetchInstrumentBars,
  type ChartTimeframe,
  type IndexSnapshot,
  type MarketStatusItem,
  type OHLCVBarItem,
  type ScannerHit,
  type TradingSignalItem,
} from "@/lib/api";
import type { MarketScope } from "@/components/layout/AppShell";
import { cn, formatCurrencyPrice } from "@/lib/utils";
import { deriveScannerTradeLevels } from "@/lib/tradeLevels";

const CandlestickSignalChart = dynamic(
  () => import("@/components/charts/CandlestickSignalChart").then((m) => m.CandlestickSignalChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-[360px] flex items-center justify-center text-xs text-muted-foreground animate-pulse">
        Loading index chart...
      </div>
    ),
  }
);

interface MarketOverviewViewProps {
  marketScope: MarketScope;
  marketStatuses: MarketStatusItem[];
  indices: IndexSnapshot[];
  scannerHits: ScannerHit[];
  signals: TradingSignalItem[];
  onSelectSignal: (signal: TradingSignalItem) => void;
  onOpenStockAnalysis: () => void;
}

const INDEX_TIMEFRAMES: ChartTimeframe[] = ["1m", "5m", "10m", "15m", "30m", "1h", "1d"];

export function MarketOverviewView({
  marketScope,
  marketStatuses,
  indices,
  scannerHits,
  signals,
  onSelectSignal,
  onOpenStockAnalysis,
}: MarketOverviewViewProps) {
  const scopedStatuses = marketStatuses.filter(
    (m) => marketScope === "ALL" || m.market_code === marketScope
  );
  const scopedIndices = indices.filter(
    (idx) => marketScope === "ALL" || idx.market_code === marketScope
  );
  const scopedHits = scannerHits.filter(
    (h) => marketScope === "ALL" || h.market_code === marketScope
  );
  const scopedSignals = signals.filter(
    (s) => marketScope === "ALL" || s.market_code === marketScope
  );

  const [selectedIndexId, setSelectedIndexId] = useState<string>("");
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("5m");
  const [indexBars, setIndexBars] = useState<OHLCVBarItem[]>([]);
  const [barsLoading, setBarsLoading] = useState(false);

  const activeIndex =
    scopedIndices.find((idx) => idx.instrument_id === selectedIndexId) ?? scopedIndices[0] ?? null;

  useEffect(() => {
    if (!activeIndex) return;
    let cancelled = false;

    const loadBars = async (isInitial: boolean) => {
      if (isInitial) setBarsLoading(true);
      try {
        const res = await fetchInstrumentBars(activeIndex.instrument_id, timeframe, 120);
        if (!cancelled) setIndexBars(res.bars);
      } catch {
        if (!cancelled && isInitial) setIndexBars([]);
      } finally {
        if (!cancelled) setBarsLoading(false);
      }
    };

    void loadBars(true);
    const timer = setInterval(() => {
      void loadBars(false);
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeIndex, timeframe]);

  // Compute live market breadth metrics from scanned stocks
  const totalScanned = scopedHits.length;
  const buyBiasHits = scopedHits.filter((h) => h.signal_bias === "BUY").length;
  const sellBiasHits = scopedHits.filter((h) => h.signal_bias === "SELL").length;
  const watchBiasHits = Math.max(0, totalScanned - buyBiasHits - sellBiasHits);

  const aboveSmaCount = scopedHits.filter(
    (h) => Number(h.sma_20) > 0 && Number(h.last_price) >= Number(h.sma_20)
  ).length;
  const aboveSmaPct = totalScanned > 0 ? Math.round((aboveSmaCount / totalScanned) * 100) : 0;

  const rsiValues = scopedHits.map((h) => Number(h.rsi_14)).filter((n) => Number.isFinite(n));
  const avgRsi =
    rsiValues.length > 0
      ? (rsiValues.reduce((acc, v) => acc + v, 0) / rsiValues.length).toFixed(1)
      : "—";
  const overboughtCount = rsiValues.filter((r) => r >= 70).length;
  const oversoldCount = rsiValues.filter((r) => r <= 30).length;

  const avgVolRatio =
    scopedHits.length > 0
      ? (
          scopedHits.reduce((acc, h) => acc + (Number(h.volume_ratio) || 0), 0) /
          scopedHits.length
        ).toFixed(2)
      : "—";

  // Top Volume Surge Leaders
  const volumeLeaders = [...scopedHits]
    .sort((a, b) => Number(b.volume_ratio) - Number(a.volume_ratio))
    .slice(0, 6);

  // Setup / Strategy distribution across signals + scanner hits
  const setupCounts = scopedHits.reduce<Record<string, number>>((acc, hit) => {
    const key = hit.setup_type || "unknown";
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});

  const signalByInstrument = new Map<string, TradingSignalItem>();
  for (const sig of scopedSignals) {
    if (!signalByInstrument.has(sig.instrument_id)) {
      signalByInstrument.set(sig.instrument_id, sig);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2">
            <Activity className="h-5 w-5 text-accent" />
            Market Overview &amp; Breadth Pulse
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Benchmark index live charts, advance/decline breadth, volume surge leaders, and NSE technical heatmap.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs font-mono">
          {scopedStatuses.map((ms) => (
            <span
              key={ms.exchange_code}
              className={cn(
                "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border",
                ms.is_open
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                  : "border-border bg-card text-muted-foreground"
              )}
            >
              <Clock className="h-3 w-3" />
              <span>
                {ms.exchange_code}: {ms.session_phase}
              </span>
            </span>
          ))}
        </div>
      </div>

      {/* Market Breadth KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-border bg-card p-4 space-y-2">
          <div className="text-xs text-muted-foreground flex items-center justify-between">
            <span>Bull / Bear / Neutral Mix</span>
            <Gauge className="h-3.5 w-3.5 text-accent" />
          </div>
          <div className="text-xl font-bold font-mono tabular-nums flex items-center gap-1.5">
            <span className="text-emerald-400">{buyBiasHits}</span>
            <span className="text-muted-foreground text-sm">/</span>
            <span className="text-red-400">{sellBiasHits}</span>
            <span className="text-muted-foreground text-sm">/</span>
            <span className="text-amber-400">{watchBiasHits}</span>
          </div>
          {totalScanned > 0 && (
            <div className="h-1.5 rounded-full overflow-hidden bg-muted flex">
              <div
                className="bg-emerald-500 h-full"
                style={{ width: `${(buyBiasHits / totalScanned) * 100}%` }}
              />
              <div
                className="bg-red-500 h-full"
                style={{ width: `${(sellBiasHits / totalScanned) * 100}%` }}
              />
              <div
                className="bg-amber-400 h-full"
                style={{ width: `${(watchBiasHits / totalScanned) * 100}%` }}
              />
            </div>
          )}
        </div>

        <div className="rounded-xl border border-border bg-card p-4 space-y-1">
          <div className="text-xs text-muted-foreground">Stocks Above SMA-20</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-sky-400">
            {aboveSmaPct}%
          </div>
          <div className="text-[11px] text-muted-foreground font-mono">
            {aboveSmaCount} of {totalScanned} scanned equities
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 space-y-1">
          <div className="text-xs text-muted-foreground">Market Avg RSI (14)</div>
          <div className="text-2xl font-bold font-mono tabular-nums">{avgRsi}</div>
          <div className="text-[11px] text-muted-foreground font-mono">
            <span className="text-red-400">{overboughtCount} overbought</span> •{" "}
            <span className="text-emerald-400">{oversoldCount} oversold</span>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 space-y-1">
          <div className="text-xs text-muted-foreground">Avg Relative Volume</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-accent">
            {avgVolRatio}x
          </div>
          <div className="text-[11px] text-muted-foreground font-mono">
            {volumeLeaders[0]
              ? `Top: ${volumeLeaders[0].symbol} (${volumeLeaders[0].volume_ratio}x)`
              : "Awaiting volume scans"}
          </div>
        </div>
      </section>

      {/* Live Benchmark Index Selector + Interactive Index Chart */}
      <section className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-accent" />
              Live Benchmark Index Chart
            </h2>
            <p className="text-[11px] text-muted-foreground">
              Select an index below to inspect real-time price action across timeframes.
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs font-mono">
            {INDEX_TIMEFRAMES.map((tf) => (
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
        </div>

        {/* Selectable Index Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {scopedIndices.map((idx) => {
            const positive = Number(idx.change) >= 0;
            const selected = activeIndex?.instrument_id === idx.instrument_id;
            return (
              <button
                key={idx.instrument_id}
                type="button"
                onClick={() => setSelectedIndexId(idx.instrument_id)}
                className={cn(
                  "text-left rounded-xl border p-3.5 transition-all font-mono tabular-nums",
                  selected
                    ? "border-accent bg-accent/10 shadow-sm"
                    : "border-border bg-background/60 hover:bg-muted/40"
                )}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-foreground">{idx.symbol}</span>
                  <span className="text-[10px] text-muted-foreground">
                    Prev Close: {formatCurrencyPrice(idx.prev_close, idx.currency)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between mt-1.5">
                  <span className="text-lg font-bold">
                    {formatCurrencyPrice(idx.last_price, idx.currency)}
                  </span>
                  <span
                    className={cn(
                      "text-xs font-semibold flex items-center gap-0.5",
                      positive ? "text-emerald-400" : "text-red-400"
                    )}
                  >
                    {positive ? (
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    ) : (
                      <ArrowDownRight className="h-3.5 w-3.5" />
                    )}
                    {positive ? "+" : ""}
                    {idx.change} ({positive ? "+" : ""}
                    {idx.change_pct}%)
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {activeIndex && (
          <div>
            {barsLoading ? (
              <div className="h-[360px] rounded-xl border border-border bg-card flex items-center justify-center text-xs text-muted-foreground">
                Loading {activeIndex.symbol} bars...
              </div>
            ) : (
              <CandlestickSignalChart
                key={`mkt-idx-${activeIndex.instrument_id}-${timeframe}`}
                bars={indexBars}
                symbolKey={activeIndex.instrument_id}
                timeframe={timeframe}
                currency={activeIndex.currency}
                height={360}
                isLive={true}
              />
            )}
          </div>
        )}
      </section>

      {/* Volume Surge Leaders & Setup Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Volume Surge Leaders (7 cols) */}
        <section className="lg:col-span-7 rounded-xl border border-border bg-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Flame className="h-4 w-4 text-amber-400" />
              Unusual Volume Surge Leaders
            </h2>
            <button
              type="button"
              onClick={onOpenStockAnalysis}
              className="text-xs font-medium text-accent hover:underline"
            >
              Open Charts →
            </button>
          </div>
          {volumeLeaders.length === 0 ? (
            <p className="text-xs text-muted-foreground py-6 text-center">
              No scanner volume records available yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="bg-muted/40 text-muted-foreground text-[11px]">
                  <tr>
                    <th className="px-3 py-2">Symbol</th>
                    <th className="px-3 py-2">Setup</th>
                    <th className="px-3 py-2 text-right">LTP</th>
                    <th className="px-3 py-2 text-right">Entry / SL</th>
                    <th className="px-3 py-2 text-right">TG / Exit</th>
                    <th className="px-3 py-2 text-right">RSI (14)</th>
                    <th className="px-3 py-2 text-right">Vol Ratio</th>
                    <th className="px-3 py-2">Bias</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {volumeLeaders.map((hit) => {
                    const matchedSig = signalByInstrument.get(hit.instrument_id);
                    const levels = deriveScannerTradeLevels(hit, matchedSig);
                    return (
                      <tr
                        key={`${hit.instrument_id}-${hit.mode}`}
                        onClick={() => matchedSig && onSelectSignal(matchedSig)}
                        className={cn(
                          "hover:bg-muted/40 transition-colors",
                          matchedSig && "cursor-pointer"
                        )}
                      >
                        <td className="px-3 py-2.5 font-semibold text-foreground">
                          {hit.symbol}
                        </td>
                        <td className="px-3 py-2.5 text-muted-foreground">{hit.setup_type}</td>
                        <td className="px-3 py-2.5 text-right">
                          {formatCurrencyPrice(hit.last_price, hit.currency)}
                        </td>
                        <td className="px-3 py-2.5 text-right text-[11px]">
                          {levels ? (
                            <>
                              <div className="text-sky-400">E: {formatCurrencyPrice(levels.entry, hit.currency)}</div>
                              <div className="text-red-400">SL: {formatCurrencyPrice(levels.sl, hit.currency)}</div>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right text-[11px]">
                          {levels ? (
                            <>
                              <div className="text-emerald-400">TG: {formatCurrencyPrice(levels.target, hit.currency)}</div>
                              <div className="text-[10px] text-amber-300/90 truncate max-w-[120px] ml-auto" title={levels.exitLabel}>
                                {levels.exitLabel}
                              </div>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right">{hit.rsi_14}</td>
                        <td className="px-3 py-2.5 text-right font-bold text-amber-400">
                          {hit.volume_ratio}x
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={cn(
                              "px-2 py-0.5 rounded text-[10px] font-semibold",
                              hit.signal_bias === "BUY"
                                ? "bg-emerald-500/15 text-emerald-400"
                                : hit.signal_bias === "SELL"
                                  ? "bg-red-500/15 text-red-400"
                                  : "bg-amber-500/15 text-amber-400"
                            )}
                          >
                            {hit.signal_bias}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Setup & Strategy Breakdown (5 cols) */}
        <section className="lg:col-span-5 rounded-xl border border-border bg-card p-5 space-y-3">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Layers className="h-4 w-4 text-accent" />
            Active Setup Pattern Breakdown
          </h2>
          {Object.keys(setupCounts).length === 0 ? (
            <p className="text-xs text-muted-foreground py-6 text-center">
              No setup patterns scanned yet.
            </p>
          ) : (
            <div className="space-y-2.5 text-xs font-mono">
              {Object.entries(setupCounts)
                .sort((a, b) => b[1] - a[1])
                .map(([setup, count]) => {
                  const pct = totalScanned > 0 ? Math.round((count / totalScanned) * 100) : 0;
                  return (
                    <div key={setup} className="space-y-1">
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">{setup}</span>
                        <span className="font-semibold">
                          {count} ({pct}%)
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                        <div
                          className="h-full bg-accent rounded-full"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </section>
      </div>

      {/* Live NSE Equity Technical Heatmap */}
      <section className="rounded-xl border border-border bg-card p-5 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-accent" />
              Scanned Stocks Technical Heatmap
            </h2>
            <p className="text-[11px] text-muted-foreground">
              Click any highlighted tile with an active signal to inspect its chart &amp; trade levels.
            </p>
          </div>
          <span className="text-xs font-mono text-muted-foreground">
            {totalScanned} stocks tracked
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5 font-mono tabular-nums">
          {scopedHits.map((hit) => {
            const matchedSig = signalByInstrument.get(hit.instrument_id);
            const levels = deriveScannerTradeLevels(hit, matchedSig);
            const isBuy = hit.signal_bias === "BUY";
            const isSell = hit.signal_bias === "SELL";
            return (
              <div
                key={`${hit.instrument_id}-${hit.mode}`}
                onClick={() => matchedSig && onSelectSignal(matchedSig)}
                className={cn(
                  "rounded-lg border p-2.5 transition-all space-y-1",
                  isBuy
                    ? "border-emerald-500/35 bg-emerald-500/10"
                    : isSell
                      ? "border-red-500/35 bg-red-500/10"
                      : "border-border bg-background/60",
                  matchedSig && "cursor-pointer hover:ring-1 hover:ring-accent"
                )}
              >
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="truncate">{hit.symbol}</span>
                  <span
                    className={cn(
                      "text-[10px]",
                      isBuy ? "text-emerald-400" : isSell ? "text-red-400" : "text-amber-400"
                    )}
                  >
                    {hit.signal_bias}
                  </span>
                </div>
                <div className="text-sm font-bold">
                  {formatCurrencyPrice(hit.last_price, hit.currency)}
                </div>
                <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>RSI {hit.rsi_14}</span>
                  <span>Vol {hit.volume_ratio}x</span>
                </div>
                {levels && (
                  <div className="pt-1 border-t border-border/50 text-[9.5px] space-y-0.5">
                    <div className="flex justify-between">
                      <span className="text-sky-400">E {formatCurrencyPrice(levels.entry, hit.currency)}</span>
                      <span className="text-red-400">SL {formatCurrencyPrice(levels.sl, hit.currency)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-emerald-400">TG {formatCurrencyPrice(levels.target, hit.currency)}</span>
                      <span className="text-amber-300/90">{levels.rr}R Exit</span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
