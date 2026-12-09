"use client";

import React, { useMemo, useState } from "react";
import { Filter, Search, X } from "lucide-react";
import type { MarketScope } from "@/components/layout/AppShell";
import type { ScannerHit, TradingSignalItem } from "@/lib/api";
import { cn, formatCurrencyPrice } from "@/lib/utils";
import { deriveScannerTradeLevels, formatSignalExitText } from "@/lib/tradeLevels";
import { MoneyWellMultiSelect, MoneyWellSelect } from "@/components/ui/MoneyWellSelect";

const STRATEGY_PRESETS: Array<{ value: string; label: string; matchers: string[] }> = [
  { value: "ema_trend", label: "EMA Trend & Momentum", matchers: ["ema_trend"] },
  { value: "rsi_momentum", label: "RSI Bullish Momentum (> 50)", matchers: ["rsi_momentum"] },
  { value: "oversold", label: "RSI Oversold Bounce (< 38)", matchers: ["oversold", "rsi_oversold"] },
  { value: "rsi_overbought", label: "RSI Overbought (>= 70)", matchers: ["rsi_overbought"] },
  { value: "orb_15m", label: "ORB 15m Breakout", matchers: ["orb_15m", "orb"] },
  { value: "20d_breakout", label: "20D Breakout", matchers: ["20d_breakout", "breakout_20d"] },
  { value: "reclaim_20sma", label: "Reclaim 20 SMA", matchers: ["reclaim_20sma", "reclaim_ma20"] },
  { value: "bull_flag", label: "Bull Flag", matchers: ["bull_flag"] },
];

function matchesAnyStrategy(
  rawStrategy: string,
  selectedStrategies: string[],
  rsi14?: number | string | null,
  rsiMa14?: number | string | null
): boolean {
  if (selectedStrategies.length === 0) return true;
  const hay = rawStrategy.toLowerCase();
  const r14 = rsi14 !== undefined && rsi14 !== null ? Number(rsi14) : NaN;
  const rMa = rsiMa14 !== undefined && rsiMa14 !== null ? Number(rsiMa14) : NaN;

  return selectedStrategies.some((sel) => {
    if (sel === "rsi_momentum" && Number.isFinite(r14)) {
      if (r14 > 50 && (!Number.isFinite(rMa) || r14 >= rMa)) return true;
    }
    if (sel === "oversold" && Number.isFinite(r14) && r14 <= 38) {
      return true;
    }
    if (sel === "rsi_overbought" && Number.isFinite(r14) && r14 >= 70) {
      return true;
    }
    const preset = STRATEGY_PRESETS.find((p) => p.value === sel);
    const terms = preset ? preset.matchers : [sel];
    return terms.some((term) => hay.includes(term.toLowerCase()));
  });
}

interface ScannerAndSignalsViewProps {
  mode: "scanner" | "opportunities";
  title: string;
  marketScope: MarketScope;
  scannerHits: ScannerHit[];
  signals: TradingSignalItem[];
  onSelectSignal: (signal: TradingSignalItem) => void;
  onInspectSymbol?: (symbol: string) => void;
}

export function ScannerAndSignalsView({
  mode,
  title,
  marketScope,
  scannerHits,
  signals,
  onSelectSignal,
  onInspectSymbol,
}: ScannerAndSignalsViewProps) {
  const [search, setSearch] = useState("");
  const [sideFilter, setSideFilter] = useState<"ALL" | "BUY" | "SELL" | "WATCH">("ALL");
  const [selectedStrategies, setSelectedStrategies] = useState<string[]>([]);
  const [emaScreenerOnly, setEmaScreenerOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"confidence" | "rr" | "symbol">("confidence");
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const strategyOptions = useMemo(() => {
    const base = STRATEGY_PRESETS.map((p) => ({ value: p.value, label: p.label }));
    const seen = new Set(STRATEGY_PRESETS.flatMap((p) => p.matchers.map((m) => m.toLowerCase())));
    const extras: Array<{ value: string; label: string }> = [];
    const registerRaw = (raw?: string) => {
      if (!raw) return;
      const lower = raw.toLowerCase();
      for (const known of seen) {
        if (lower.includes(known)) return;
      }
      if (!seen.has(lower)) {
        seen.add(lower);
        extras.push({ value: lower, label: raw.replaceAll("_", " ") });
      }
    };
    scannerHits.forEach((h) => registerRaw(h.setup_type));
    signals.forEach((s) => registerRaw(s.strategy));
    return [...base, ...extras];
  }, [scannerHits, signals]);

  const filteredSignals = useMemo(() => {
    const q = search.trim().toUpperCase();
    const list = signals.filter((s) => {
      if (marketScope !== "ALL" && s.market_code !== marketScope) return false;
      if (sideFilter !== "ALL" && s.signal_type !== sideFilter) return false;
      if (
        !matchesAnyStrategy(
          s.strategy,
          selectedStrategies,
          s.technical_indicators?.rsi_14,
          s.technical_indicators?.rsi_ma_14
        )
      ) {
        return false;
      }
      if (q && !s.symbol.toUpperCase().includes(q) && !s.company_name.toUpperCase().includes(q)) {
        return false;
      }
      return true;
    });
    return list.sort((a, b) => {
      if (sortBy === "rr") return Number(b.risk_reward_ratio) - Number(a.risk_reward_ratio);
      if (sortBy === "symbol") return a.symbol.localeCompare(b.symbol);
      return b.confidence_score - a.confidence_score;
    });
  }, [signals, marketScope, sideFilter, selectedStrategies, search, sortBy]);

  const filteredHits = useMemo(() => {
    const q = search.trim().toUpperCase();
    return scannerHits.filter((h) => {
      if (marketScope !== "ALL" && h.market_code !== marketScope) return false;
      if (sideFilter !== "ALL" && h.signal_bias !== sideFilter) return false;
      if (!matchesAnyStrategy(h.setup_type, selectedStrategies, h.rsi_14, h.rsi_ma_14)) {
        return false;
      }
      if (emaScreenerOnly) {
        const align = (h.ema_alignment ?? "").toUpperCase();
        const isBull = align.startsWith("BULLISH") || h.setup_type.startsWith("ema_trend");
        const volOk = Number(h.volume_ratio || 0) >= 1.0;
        const rsiOk = Number(h.rsi_14 || 0) > 50;
        if (!(isBull && volOk && rsiOk)) return false;
      }
      if (q && !h.symbol.toUpperCase().includes(q) && !h.company_name.toUpperCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [scannerHits, marketScope, sideFilter, selectedStrategies, emaScreenerOnly, search]);

  const signalByInstrument = useMemo(() => {
    const map = new Map<string, TradingSignalItem>();
    for (const s of signals) {
      if (!map.has(s.instrument_id)) map.set(s.instrument_id, s);
    }
    return map;
  }, [signals]);

  const totalItems = mode === "scanner" ? filteredHits.length : filteredSignals.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);

  return (
    <div className="space-y-4">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          <p className="text-xs text-muted-foreground">
            Scope: {marketScope === "ALL" ? "India + US Markets" : marketScope === "IN" ? "India (NSE/BSE)" : "US (NASDAQ/NYSE)"} • {totalItems} matched entries
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search ticker or company..."
              className="pl-8 pr-3 py-1.5 rounded-lg border border-border bg-card text-xs outline-none focus:border-accent"
            />
          </div>

          <div className="inline-flex items-center rounded-lg border border-border bg-card p-0.5 text-xs">
            <Filter className="h-3.5 w-3.5 text-muted-foreground mx-1.5" />
            {(["ALL", "BUY", "SELL", "WATCH"] as const).map((side) => (
              <button
                key={side}
                type="button"
                onClick={() => {
                  setSideFilter(side);
                  setPage(1);
                }}
                className={cn(
                  "px-2 py-1 rounded font-mono text-[11px]",
                  sideFilter === side
                    ? "bg-accent/15 text-accent"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {side}
              </button>
            ))}
          </div>

          <MoneyWellMultiSelect
            values={selectedStrategies}
            onChange={(vals) => {
              setSelectedStrategies(vals);
              setPage(1);
            }}
            allLabel="Strategy: All Setups"
            multiLabelPrefix="Strategies"
            ariaLabel="Filter by multiple strategies"
            options={strategyOptions}
          />

          {mode === "scanner" && (
            <button
              type="button"
              onClick={() => {
                setEmaScreenerOnly((v) => !v);
                setPage(1);
              }}
              className={cn(
                "px-2.5 py-1.5 rounded-lg border text-xs font-mono transition-colors",
                emaScreenerOnly
                  ? "border-accent bg-accent/15 text-accent font-semibold"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              )}
            >
              EMA Bullish Screener
            </button>
          )}

          {mode === "opportunities" && (
            <MoneyWellSelect
              value={sortBy}
              onChange={(val) => setSortBy(val as "confidence" | "rr" | "symbol")}
              ariaLabel="Sort opportunities"
              options={[
                { value: "confidence", label: "Sort: Quality Score" },
                { value: "rr", label: "Sort: Risk/Reward" },
                { value: "symbol", label: "Sort: Symbol A-Z" },
              ]}
            />
          )}
        </div>
      </div>

      {selectedStrategies.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-muted-foreground font-mono">Active strategies:</span>
          {selectedStrategies.map((val) => {
            const label = strategyOptions.find((o) => o.value === val)?.label ?? val;
            return (
              <button
                key={val}
                type="button"
                onClick={() => {
                  setSelectedStrategies((prev) => prev.filter((s) => s !== val));
                  setPage(1);
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-accent/40 bg-accent/10 text-accent font-medium hover:bg-accent/20 transition-colors"
                title={`Remove ${label}`}
              >
                <span>{label}</span>
                <X className="h-3 w-3" />
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => {
              setSelectedStrategies([]);
              setPage(1);
            }}
            className="text-muted-foreground hover:text-foreground underline ml-1"
          >
            Clear all
          </button>
        </div>
      )}

      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="overflow-x-auto">
          {mode === "scanner" ? (
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/40 text-muted-foreground font-mono text-[11px]">
                <tr>
                  <th className="px-4 py-2.5">Symbol</th>
                  <th className="px-4 py-2.5">TF</th>
                  <th className="px-4 py-2.5">Bias</th>
                  <th className="px-4 py-2.5">Rule / EMA Align</th>
                  <th className="px-4 py-2.5 text-right">Last Price</th>
                  <th className="px-4 py-2.5 text-right">Entry / SL</th>
                  <th className="px-4 py-2.5 text-right">Target / Exit</th>
                  <th className="px-4 py-2.5 text-right">EMA 10 / 20</th>
                  <th className="px-4 py-2.5 text-right">EMA 50 / 200</th>
                  <th className="px-4 py-2.5 text-right">% 200 EMA</th>
                  <th className="px-4 py-2.5 text-right">RSI / MA</th>
                  <th className="px-4 py-2.5 text-right">Vol Ratio</th>
                  <th className="px-4 py-2.5 text-right">52W High</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border font-mono tabular-nums">
                {filteredHits
                  .slice((safePage - 1) * pageSize, safePage * pageSize)
                  .map((hit, idx) => {
                    const levels = deriveScannerTradeLevels(hit, signalByInstrument.get(hit.instrument_id));
                    return (
                    <tr
                      key={`${hit.canonical_code}-${hit.setup_type}-${idx}`}
                      onClick={() => onInspectSymbol?.(hit.symbol)}
                      className={cn(
                        "hover:bg-muted/30",
                        onInspectSymbol && "cursor-pointer"
                      )}
                      title={onInspectSymbol ? `Open ${hit.symbol} chart with EMA 10/20/50/200 & RSI` : undefined}
                    >
                      <td className="px-4 py-3">
                        <div className="font-semibold">{hit.canonical_code}</div>
                        <div className="font-sans text-[11px] text-muted-foreground">
                          {hit.company_name}
                        </div>
                      </td>
                      <td className="px-4 py-3 uppercase text-sky-400">
                        {hit.timeframe || (hit.mode === "orb" ? "5m" : "1d")}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={cn(
                            "px-2 py-0.5 rounded text-[11px] font-semibold",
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
                      <td className="px-4 py-3">
                        <div className="text-foreground">{hit.setup_type}</div>
                        {hit.ema_alignment && (
                          <div
                            className={cn(
                              "text-[10px]",
                              hit.ema_alignment.startsWith("BULLISH")
                                ? "text-emerald-400"
                                : hit.ema_alignment.startsWith("BEARISH")
                                  ? "text-red-400"
                                  : "text-muted-foreground"
                            )}
                          >
                            {hit.ema_alignment}
                            {hit.ema_cross && hit.ema_cross !== "NONE" ? ` • ${hit.ema_cross}` : ""}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {formatCurrencyPrice(hit.last_price, hit.currency)}
                      </td>
                      <td className="px-4 py-3 text-right text-[11px]">
                        {levels ? (
                          <>
                            <div className="text-sky-400 font-semibold">
                              E: {formatCurrencyPrice(levels.entry, hit.currency)}
                            </div>
                            <div className="text-red-400">
                              SL: {formatCurrencyPrice(levels.sl, hit.currency)}
                            </div>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-4 py-3 text-right text-[11px]">
                        {levels ? (
                          <>
                            <div className="text-emerald-400 font-semibold">
                              TG: {formatCurrencyPrice(levels.target, hit.currency)}
                            </div>
                            <div className="text-[10px] text-amber-300/90 truncate max-w-[140px] ml-auto" title={levels.exitLabel}>
                              Exit: {levels.exitLabel}
                            </div>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-4 py-3 text-right text-[11px]">
                        <div>{hit.ema_10 ? formatCurrencyPrice(hit.ema_10, hit.currency) : "—"}</div>
                        <div className="text-sky-400">
                          {hit.ema_20 ? formatCurrencyPrice(hit.ema_20, hit.currency) : "—"}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right text-[11px]">
                        <div>{hit.ema_50 ? formatCurrencyPrice(hit.ema_50, hit.currency) : "—"}</div>
                        <div className="text-rose-400">
                          {hit.ema_200 ? formatCurrencyPrice(hit.ema_200, hit.currency) : "—"}
                        </div>
                      </td>
                      <td
                        className={cn(
                          "px-4 py-3 text-right",
                          hit.pct_from_ema200 && Number(hit.pct_from_ema200) >= 0
                            ? "text-emerald-400"
                            : "text-red-400"
                        )}
                      >
                        {hit.pct_from_ema200
                          ? `${Number(hit.pct_from_ema200) >= 0 ? "+" : ""}${hit.pct_from_ema200}%`
                          : "—"}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span>{hit.rsi_14}</span>
                        {hit.rsi_ma_14 && (
                          <span className="text-muted-foreground text-[10px]"> / {hit.rsi_ma_14}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">{hit.volume_ratio}x</td>
                      <td className="px-4 py-3 text-right text-muted-foreground">
                        {hit.pct_from_52w_high ? `${hit.pct_from_52w_high}%` : "—"}
                      </td>
                    </tr>
                    );
                  })}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/40 text-muted-foreground font-mono text-[11px]">
                <tr>
                  <th className="px-4 py-2.5">Instrument</th>
                  <th className="px-4 py-2.5">Side</th>
                  <th className="px-4 py-2.5">Strategy</th>
                  <th className="px-4 py-2.5 text-right">Live LTP</th>
                  <th className="px-4 py-2.5 text-right">Entry</th>
                  <th className="px-4 py-2.5 text-right">Stop-Loss</th>
                  <th className="px-4 py-2.5 text-right">Target</th>
                  <th className="px-4 py-2.5 text-right">Exit Plan</th>
                  <th className="px-4 py-2.5 text-right">R:R</th>
                  <th className="px-4 py-2.5 text-right">Quality</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border font-mono tabular-nums">
                {filteredSignals
                  .slice((safePage - 1) * pageSize, safePage * pageSize)
                  .map((sig) => (
                    <tr
                      key={sig.id}
                      onClick={() => onSelectSignal(sig)}
                      className="hover:bg-muted/40 cursor-pointer"
                    >
                      <td className="px-4 py-3">
                        <div className="font-semibold">{sig.canonical_code}</div>
                        <div className="font-sans text-[11px] text-muted-foreground">
                          {sig.company_name}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={cn(
                            "px-2 py-0.5 rounded text-[11px] font-semibold",
                            sig.signal_type === "BUY"
                              ? "bg-emerald-500/15 text-emerald-400"
                              : sig.signal_type === "SELL"
                                ? "bg-red-500/15 text-red-400"
                                : "bg-amber-500/15 text-amber-400"
                          )}
                        >
                          {sig.signal_type}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">{sig.strategy}</td>
                      <td className="px-4 py-3 text-right">
                        {sig.last_price ? (
                          <div>
                            <div className="font-semibold text-foreground">
                              {formatCurrencyPrice(sig.last_price, sig.currency)}
                            </div>
                            {sig.change_pct !== undefined && sig.change_pct !== null && (
                              <div
                                className={cn(
                                  "text-[10px]",
                                  Number(sig.change_pct) >= 0 ? "text-emerald-400" : "text-red-400"
                                )}
                              >
                                {Number(sig.change_pct) >= 0 ? "+" : ""}
                                {sig.change_pct}%
                              </div>
                            )}
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-4 py-3 text-right text-sky-400">
                        {formatCurrencyPrice(sig.entry_price, sig.currency)}
                      </td>
                      <td className="px-4 py-3 text-right text-red-400">
                        {formatCurrencyPrice(sig.stop_loss, sig.currency)}
                      </td>
                      <td className="px-4 py-3 text-right text-emerald-400">
                        {formatCurrencyPrice(sig.target_price, sig.currency)}
                      </td>
                      <td className="px-4 py-3 text-right text-[11px] text-amber-300/90 whitespace-nowrap">
                        {formatSignalExitText(sig)}
                      </td>
                      <td className="px-4 py-3 text-right">{sig.risk_reward_ratio}R</td>
                      <td className="px-4 py-3 text-right font-semibold text-accent">
                        {sig.confidence_score}
                      </td>
                      <td className="px-4 py-3">{sig.current_status}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination Footer */}
        <div className="px-4 py-3 border-t border-border flex items-center justify-between text-xs text-muted-foreground">
          <span>
            Page {safePage} of {totalPages} ({totalItems} records)
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-muted"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-muted"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
