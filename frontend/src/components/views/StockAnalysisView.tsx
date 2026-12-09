"use client";

import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  BarChart3,
  ExternalLink,
  LineChart,
  Newspaper,
  RefreshCw,
  Search,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { TradingViewWidget } from "@/components/charts/TradingViewWidget";
const CandlestickSignalChart = dynamic(
  () => import("@/components/charts/CandlestickSignalChart").then((m) => m.CandlestickSignalChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-[540px] flex items-center justify-center text-xs text-muted-foreground animate-pulse">
        Loading interactive chart...
      </div>
    ),
  }
);
import type { MarketScope } from "@/components/layout/AppShell";
import {
  fetchInstrumentBars,
  fetchInstrumentDossier,
  searchInstruments,
  type ChartTimeframe,
  type InstrumentDossierResponse,
  type InstrumentSummary,
  type LiveQuoteSnapshot,
  type OHLCVBarItem,
} from "@/lib/api";
import { cn, formatCurrencyPrice } from "@/lib/utils";
import { ENABLE_US_MARKET } from "@/lib/marketConfig";
import { fetchSwrDeduped, getSwrCached, isSwrFresh } from "@/lib/swrCache";
import { deriveChartTradeLevels } from "@/lib/tradeLevels";

interface StockAnalysisViewProps {
  marketScope: MarketScope;
  initialSymbol?: string;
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

const QUICK_POPULAR_PICKS = ["RELIANCE", "TATASTEEL", "HAL", "DMART", "SUZLON", "IRCTC", "TCS", "INFY"];

export function StockAnalysisView({ marketScope, initialSymbol }: StockAnalysisViewProps) {
  const effectiveScope: MarketScope = ENABLE_US_MARKET ? marketScope : "IN";
  const [query, setQuery] = useState(initialSymbol || (effectiveScope === "US" ? "TSLA" : "RELIANCE"));
  const [results, setResults] = useState<InstrumentSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [selected, setSelected] = useState<InstrumentSummary | null>(null);
  const [chartEngine, setChartEngine] = useState<"signals" | "tradingview">("signals");
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("5m");
  const [bars, setBars] = useState<OHLCVBarItem[]>([]);
  const [liveQuote, setLiveQuote] = useState<LiveQuoteSnapshot | null>(null);
  const [dossier, setDossier] = useState<InstrumentDossierResponse | null>(null);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [searchDropdownOpen, setSearchDropdownOpen] = useState(false);
  const [searchHighlightIdx, setSearchHighlightIdx] = useState(0);
  const searchListRef = React.useRef<HTMLDivElement | null>(null);
  const searchBoxRef = React.useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchDropdownOpen(false);
      }
    };
    window.addEventListener("mousedown", handleOutside);
    return () => window.removeEventListener("mousedown", handleOutside);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!searchDropdownOpen || trimmed.length < 1) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      searchInstruments(trimmed, effectiveScope)
        .then((list) => {
          if (!cancelled) {
            setResults(list);
            setSearchHighlightIdx(0);
          }
        })
        .catch(() => {});
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, effectiveScope, searchDropdownOpen]);

  useEffect(() => {
    const activeEl = searchListRef.current?.querySelector<HTMLElement>(`[data-idx="${searchHighlightIdx}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [searchHighlightIdx]);

  const canEmbedTradingView = ENABLE_US_MARKET && selected?.market_code === "US";

  useEffect(() => {
    if (!canEmbedTradingView && chartEngine === "tradingview") {
      setChartEngine("signals");
    }
  }, [canEmbedTradingView, chartEngine]);

  const runSearch = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setSearching(true);
    setSearchMessage(null);
    try {
      const list = await searchInstruments(trimmed, effectiveScope);
      setResults(list);
      if (list.length > 0) {
        const nextInst = list[0];
        setSelected((prev) =>
          prev && prev.instrument_id === nextInst.instrument_id
            ? { ...prev, company_name: nextInst.company_name, sector: nextInst.sector, lot_size: nextInst.lot_size }
            : nextInst
        );
      } else {
        setSearchMessage(`No matching NSE/BSE shares found for "${trimmed}".`);
      }
    } catch {
      setResults([]);
      setSearchMessage("Search temporarily unavailable.");
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    const startSym = (initialSymbol || (effectiveScope === "US" ? "TSLA" : "RELIANCE")).trim().toUpperCase();
    setQuery(startSym);
    setBars([]);
    setDossier(null);
    setLiveQuote(null);

    if (effectiveScope === "IN" && /^[A-Z0-9&-]{2,16}$/.test(startSym)) {
      const normalizedSym = startSym === "TATAMOTORS" ? "TMPV" : startSym;
      const optimisticId = `in_${normalizedSym.toLowerCase()}`;
      setSelected({
        instrument_id: optimisticId,
        market_code: "IN",
        exchange_code: "NSE",
        symbol: normalizedSym,
        canonical_code: `NSE:${normalizedSym}`,
        company_name: normalizedSym,
        asset_type: "EQUITY",
        currency: "INR",
        tick_size: "0.05",
        lot_size: 1,
        sector: null,
      });
    }

    void runSearch(startSym);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveScope, initialSymbol]);

  const loadBars = async (instId: string, isInitial: boolean, isCancelled: () => boolean) => {
    const barKey = `bars:${instId}:${timeframe}`;
    const cachedBars = getSwrCached<{ bars: OHLCVBarItem[]; live_quote: LiveQuoteSnapshot | null }>(barKey);
    if (cachedBars && isInitial) {
      setBars(cachedBars.bars);
      setLiveQuote(cachedBars.live_quote ?? null);
      setLoading(false);
      if (isSwrFresh(barKey, 8_000)) return;
    }
    if (isInitial && !cachedBars) {
      setBars([]);
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    try {
      const res = await fetchSwrDeduped(
        barKey,
        () => fetchInstrumentBars(instId, timeframe, timeframe === "1d" ? 260 : 380),
        isInitial ? 8_000 : 0
      );
      if (!isCancelled() && res.instrument.instrument_id === instId) {
        setBars(res.bars);
        setLiveQuote(res.live_quote ?? null);
      }
    } catch {
      if (!isCancelled() && isInitial && !cachedBars) {
        setBars([]);
      }
    } finally {
      if (!isCancelled()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    const id = selected.instrument_id;
    loadBars(id, true, () => cancelled);

    const dossierKey = `dossier:${id}`;
    const cachedDossier = getSwrCached<InstrumentDossierResponse>(dossierKey);
    if (cachedDossier) {
      setDossier(cachedDossier);
      if (cachedDossier.live_quote) setLiveQuote(cachedDossier.live_quote);
      setDossierLoading(false);
    } else {
      setDossierLoading(true);
    }
    if (!cachedDossier || !isSwrFresh(dossierKey, 20_000)) {
      fetchSwrDeduped(dossierKey, () => fetchInstrumentDossier(id), 20_000)
        .then((doc) => {
          if (!cancelled) {
            setDossier(doc);
            if (doc.live_quote) setLiveQuote(doc.live_quote);
          }
        })
        .catch(() => {
          if (!cancelled && !cachedDossier) setDossier(null);
        })
        .finally(() => {
          if (!cancelled) setDossierLoading(false);
        });
    }

    const timer = setInterval(() => {
      loadBars(id, false, () => cancelled);
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.instrument_id, timeframe]);

  const activeQuote = liveQuote ?? dossier?.live_quote ?? null;
  const liveChange = activeQuote ? Number(activeQuote.change) : 0;
  const liveChangePct = activeQuote ? Number(activeQuote.change_pct) : 0;
  const perf = dossier?.performance;
  const displayName = dossier?.instrument.company_name || selected?.company_name || "";

  // 52W range bar position percentage
  const low52 = perf?.fifty_two_week_low ? Number(perf.fifty_two_week_low) : null;
  const high52 = perf?.fifty_two_week_high ? Number(perf.fifty_two_week_high) : null;
  const curPrice = activeQuote ? Number(activeQuote.last_price) : null;
  const rangePosPct =
    low52 !== null && high52 !== null && curPrice !== null && high52 > low52
      ? Math.max(0, Math.min(100, ((curPrice - low52) / (high52 - low52)) * 100))
      : null;

  const tradePlan = React.useMemo(
    () =>
      selected
        ? deriveChartTradeLevels({
            bars,
            livePrice: curPrice,
            currency: selected.currency,
            signalSummary: dossier?.latest_signal_summary ?? null,
            trendLabel: perf?.trend_label ?? null,
          })
        : null,
    [selected, bars, curPrice, dossier?.latest_signal_summary, perf?.trend_label]
  );

  return (
    <div className="space-y-5">
      {/* Header + Search */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2">
            <LineChart className="h-5 w-5 text-accent" />
            Stock Explorer, Performance &amp; Live Charts
          </h1>
          <p className="text-xs text-muted-foreground">
            Search any of 2,800+ NSE listed companies by symbol or full name (e.g. TATASTEEL, Tata Steel, DMART, HAL, SUZLON) for live charts, 1W–1Y returns, technicals &amp; news.
          </p>
        </div>

        <form
          ref={searchBoxRef}
          onSubmit={(e) => {
            e.preventDefault();
            if (searchDropdownOpen && results.length > 0 && results[searchHighlightIdx]) {
              const chosen = results[searchHighlightIdx];
              setSelected(chosen);
              setQuery(chosen.symbol);
              setSearchDropdownOpen(false);
            } else {
              setSearchDropdownOpen(false);
              void runSearch(query);
            }
          }}
          className="flex gap-2 relative"
        >
          <div className="relative min-w-[260px]">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={query}
              onFocus={() => setSearchDropdownOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setSearchDropdownOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSearchDropdownOpen(true);
                  if (results.length > 0) {
                    setSearchHighlightIdx((prev) => (prev + 1) % Math.min(results.length, 12));
                  }
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSearchDropdownOpen(true);
                  if (results.length > 0) {
                    const count = Math.min(results.length, 12);
                    setSearchHighlightIdx((prev) => (prev - 1 + count) % count);
                  }
                } else if (e.key === "Escape") {
                  setSearchDropdownOpen(false);
                }
              }}
              placeholder="Search any NSE share (↑/↓ & Enter)..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-border bg-card text-xs outline-none focus:border-accent"
            />
            {searchDropdownOpen && results.length > 0 && (
              <div
                ref={searchListRef}
                className="absolute left-0 right-0 top-full mt-1.5 z-50 max-h-64 overflow-y-auto rounded-xl border border-amber-500/30 bg-card/95 backdrop-blur-xl shadow-2xl p-1"
              >
                {results.slice(0, 12).map((inst, idx) => {
                  const isHi = idx === searchHighlightIdx;
                  return (
                    <button
                      key={inst.instrument_id}
                      type="button"
                      data-idx={idx}
                      onMouseEnter={() => setSearchHighlightIdx(idx)}
                      onClick={() => {
                        setSelected(inst);
                        setQuery(inst.symbol);
                        setSearchDropdownOpen(false);
                      }}
                      className={cn(
                        "w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors",
                        isHi ? "bg-accent/15 text-accent font-semibold" : "hover:bg-muted/70 text-foreground"
                      )}
                    >
                      <span className="font-mono font-bold shrink-0">{inst.canonical_code}</span>
                      <span className="text-[11px] text-muted-foreground truncate">{inst.company_name}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <button
            type="submit"
            disabled={searching}
            className="px-3.5 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {searching ? "Searching..." : "Search"}
          </button>
        </form>
      </div>

      {/* Quick Discovery Bar + Search Results */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-muted-foreground mr-1 font-mono">Quick lookup:</span>
          {QUICK_POPULAR_PICKS.map((sym) => (
            <button
              key={sym}
              type="button"
              onClick={() => {
                setQuery(sym);
                void runSearch(sym);
              }}
              className={cn(
                "px-2 py-0.5 rounded border font-mono transition-colors",
                selected?.symbol === sym
                  ? "border-accent bg-accent/15 text-accent font-semibold"
                  : "border-border bg-muted/30 text-muted-foreground hover:text-foreground"
              )}
            >
              {sym}
            </button>
          ))}
        </div>

        {searchMessage && (
          <p className="text-xs text-amber-400">{searchMessage}</p>
        )}

        {results.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {results.slice(0, 12).map((inst) => (
              <button
                key={inst.instrument_id}
                type="button"
                onClick={() => setSelected(inst)}
                className={cn(
                  "px-3 py-1.5 rounded-lg border text-xs font-mono transition-colors",
                  selected?.instrument_id === inst.instrument_id
                    ? "border-accent bg-accent/15 text-accent font-semibold"
                    : "border-border bg-card text-muted-foreground hover:text-foreground"
                )}
              >
                {inst.canonical_code}
                {inst.company_name && !inst.company_name.includes("(NSE Equity)")
                  ? ` • ${inst.company_name.slice(0, 22)}`
                  : ""}
              </button>
            ))}
          </div>
        )}
      </div>

      {selected && (
        <div className="space-y-4">
          {/* Top Stock Identity, Live Price & 52W Range Card */}
          <section className="rounded-xl border border-border bg-card p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base font-bold font-mono">{selected.canonical_code}</h2>
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                    {selected.exchange_code} • AngelOne + Market Data
                  </span>
                  {perf?.trend_label && (
                    <span
                      className={cn(
                        "px-2 py-0.5 rounded text-[10px] font-semibold font-mono",
                        perf.trend_label.includes("Bullish")
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                          : perf.trend_label.includes("Bearish")
                            ? "bg-red-500/15 text-red-700 dark:text-red-400"
                            : "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                      )}
                    >
                      {perf.trend_label}
                    </span>
                  )}
                </div>
                <p className="text-xs font-medium text-foreground mt-0.5">{displayName}</p>
                {dossier?.overview_summary && (
                  <p className="text-[11px] text-muted-foreground mt-0.5">{dossier.overview_summary}</p>
                )}
              </div>

              {activeQuote && (
                <div className="text-right font-mono tabular-nums">
                  <div className="text-xl font-bold">
                    {formatCurrencyPrice(activeQuote.last_price, selected.currency)}
                  </div>
                  <div
                    className={cn(
                      "text-xs font-semibold",
                      liveChange >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"
                    )}
                  >
                    {liveChange >= 0 ? "+" : ""}
                    {liveChange.toFixed(2)} ({liveChange >= 0 ? "+" : ""}
                    {liveChangePct.toFixed(2)}%) today
                  </div>
                </div>
              )}
            </div>

            {/* Key Quote & 52-Week Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-2 border-t border-border/60 text-xs font-mono tabular-nums">
              <div>
                <div className="text-[11px] text-muted-foreground">Prev Close</div>
                <div className="font-semibold mt-0.5">
                  {activeQuote ? formatCurrencyPrice(activeQuote.prev_close, selected.currency) : "—"}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">Day Low / High</div>
                <div className="font-semibold mt-0.5">
                  {perf?.day_low && perf?.day_high
                    ? `${formatCurrencyPrice(perf.day_low, selected.currency)} - ${formatCurrencyPrice(perf.day_high, selected.currency)}`
                    : "—"}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">52W Low / High</div>
                <div className="font-semibold mt-0.5">
                  {perf?.fifty_two_week_low && perf?.fifty_two_week_high
                    ? `${formatCurrencyPrice(perf.fifty_two_week_low, selected.currency)} - ${formatCurrencyPrice(perf.fifty_two_week_high, selected.currency)}`
                    : dossierLoading
                      ? "Loading..."
                      : "—"}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">Volume</div>
                <div className="font-semibold mt-0.5">
                  {activeQuote ? activeQuote.volume.toLocaleString("en-IN") : "—"}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">52W Range Position</div>
                {rangePosPct !== null ? (
                  <div className="mt-1.5 space-y-1">
                    <div className="h-1.5 rounded-full bg-muted overflow-hidden relative">
                      <div
                        className="h-full bg-accent rounded-full"
                        style={{ width: `${rangePosPct}%` }}
                      />
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {rangePosPct.toFixed(0)}% of 52W range
                    </div>
                  </div>
                ) : (
                  <div className="font-semibold mt-0.5">—</div>
                )}
              </div>
            </div>

            {tradePlan && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-border/60 text-xs font-mono tabular-nums">
                <div className="rounded-lg border border-sky-500/25 bg-sky-500/5 px-3 py-2">
                  <div className="text-[10px] text-muted-foreground uppercase flex items-center justify-between">
                    <span>Entry ({tradePlan.side})</span>
                    <span className="text-sky-400">{tradePlan.sourceLabel}</span>
                  </div>
                  <div className="font-bold text-sm text-sky-400 mt-0.5">
                    {formatCurrencyPrice(tradePlan.entry, selected.currency)}
                  </div>
                </div>
                <div className="rounded-lg border border-red-500/25 bg-red-500/5 px-3 py-2">
                  <div className="text-[10px] text-muted-foreground uppercase">Stop-Loss (SL)</div>
                  <div className="font-bold text-sm text-red-400 mt-0.5">
                    {formatCurrencyPrice(tradePlan.sl, selected.currency)}
                  </div>
                </div>
                <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2">
                  <div className="text-[10px] text-muted-foreground uppercase flex items-center justify-between">
                    <span>Target (TG)</span>
                    <span className="text-accent">{tradePlan.rr}R</span>
                  </div>
                  <div className="font-bold text-sm text-emerald-400 mt-0.5">
                    {formatCurrencyPrice(tradePlan.target, selected.currency)}
                  </div>
                </div>
                <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2">
                  <div className="text-[10px] text-muted-foreground uppercase">Exit Plan</div>
                  <div className="font-semibold text-[11px] text-foreground mt-1 truncate" title={tradePlan.exitLabel}>
                    {tradePlan.exitLabel}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Interactive Live Candlestick + Volume Chart */}
          <section className="rounded-xl border border-border bg-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold flex items-center gap-2">
                  <span>Live Candlestick &amp; Volume Chart</span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-mono text-emerald-700 dark:text-emerald-400">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    REAL-TIME 5S
                  </span>
                </h3>
              </div>

              <div className="flex items-center flex-wrap gap-2">
                {canEmbedTradingView && (
                  <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs font-mono">
                    <button
                      type="button"
                      onClick={() => setChartEngine("signals")}
                      className={cn(
                        "px-3 py-1 rounded transition-colors font-medium",
                        chartEngine === "signals"
                          ? "bg-accent text-accent-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      Live Candles Chart
                    </button>
                    <button
                      type="button"
                      onClick={() => setChartEngine("tradingview")}
                      className={cn(
                        "px-3 py-1 rounded flex items-center gap-1.5 transition-colors font-medium",
                        chartEngine === "tradingview"
                          ? "bg-accent text-accent-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <Sparkles className="h-3.5 w-3.5" />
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
                        "px-2.5 py-1 rounded",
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
                  onClick={() => loadBars(selected.instrument_id, false, () => false)}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs font-mono text-muted-foreground hover:text-foreground transition-colors"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin text-accent")} />
                  <span className="hidden sm:inline">Refresh</span>
                </button>

                <a
                  href={`https://www.tradingview.com/chart/?symbol=${encodeURIComponent(selected.canonical_code)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs font-mono text-sky-400 hover:bg-muted transition-colors"
                >
                  <span>Open TradingView</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>

            {chartEngine === "tradingview" && canEmbedTradingView ? (
              <TradingViewWidget
                key={`${selected.canonical_code}-${timeframe}`}
                symbol={selected.canonical_code}
                height={540}
                interval={TV_INTERVAL_MAP[timeframe]}
              />
            ) : loading ? (
              <div className="h-[540px] flex items-center justify-center text-xs text-muted-foreground bg-card rounded-xl border border-border">
                Loading live OHLCV bars...
              </div>
            ) : (
              <CandlestickSignalChart
                key={`stock-${selected.instrument_id}-${timeframe}`}
                bars={bars}
                symbolKey={selected.instrument_id}
                timeframe={timeframe}
                entryPrice={tradePlan?.entry}
                stopLoss={tradePlan?.sl}
                targetPrice={tradePlan?.target}
                currency={selected.currency}
                height={540}
                isLive={true}
              />
            )}
          </section>

          {/* Performance Returns + Technical Summary + Company News */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left (5 cols): Multi-Horizon Performance & Technicals */}
            <div className="lg:col-span-5 space-y-4">
              <section className="rounded-xl border border-border bg-card p-5 space-y-3">
                <h3 className="text-sm font-semibold flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-accent" />
                  Historical Performance Returns
                </h3>
                <div className="grid grid-cols-5 gap-2 text-center font-mono tabular-nums text-xs">
                  {[
                    { label: "1W", val: perf?.perf_1w_pct },
                    { label: "1M", val: perf?.perf_1m_pct },
                    { label: "3M", val: perf?.perf_3m_pct },
                    { label: "6M", val: perf?.perf_6m_pct },
                    { label: "1Y", val: perf?.perf_1y_pct },
                  ].map((item) => {
                    const num = item.val !== null && item.val !== undefined ? Number(item.val) : null;
                    return (
                      <div
                        key={item.label}
                        className="rounded-lg border border-border bg-background/60 p-2.5"
                      >
                        <div className="text-[10px] text-muted-foreground">{item.label}</div>
                        <div
                          className={cn(
                            "text-sm font-bold mt-1",
                            num === null
                              ? "text-muted-foreground"
                              : num >= 0
                                ? "text-emerald-400"
                                : "text-red-400"
                          )}
                        >
                          {num !== null ? `${num >= 0 ? "+" : ""}${num.toFixed(1)}%` : "—"}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="rounded-xl border border-border bg-card p-5 space-y-3">
                <h3 className="text-sm font-semibold flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-accent" />
                  Technical Indicators &amp; Positioning
                </h3>
                <div className="grid grid-cols-2 gap-2.5 text-xs font-mono tabular-nums">
                  <div className="p-2.5 rounded-lg bg-muted/40">
                    <div className="text-[11px] text-muted-foreground">RSI (14) / MA</div>
                    <div className="text-base font-bold mt-0.5">
                      {perf?.rsi_14 ?? "—"}{" "}
                      {perf?.rsi_ma_14 && (
                        <span className="text-xs font-normal text-muted-foreground">
                          / {perf.rsi_ma_14}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-muted/40">
                    <div className="text-[11px] text-muted-foreground">EMA Alignment</div>
                    <div
                      className={cn(
                        "text-xs font-bold mt-1",
                        perf?.ema_alignment?.startsWith("BULLISH")
                          ? "text-emerald-400"
                          : perf?.ema_alignment?.startsWith("BEARISH")
                            ? "text-red-400"
                            : "text-foreground"
                      )}
                    >
                      {perf?.ema_alignment ?? "—"}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-muted/40">
                    <div className="text-[11px] text-amber-400/90">EMA 10 / EMA 20</div>
                    <div className="text-xs font-bold mt-1">
                      {perf?.ema_10 ? formatCurrencyPrice(perf.ema_10, selected.currency) : "—"} /{" "}
                      {perf?.ema_20 ? formatCurrencyPrice(perf.ema_20, selected.currency) : "—"}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-muted/40">
                    <div className="text-[11px] text-purple-400/90">EMA 50 / EMA 200</div>
                    <div className="text-xs font-bold mt-1">
                      {perf?.ema_50 ? formatCurrencyPrice(perf.ema_50, selected.currency) : "—"} /{" "}
                      {perf?.ema_200 ? formatCurrencyPrice(perf.ema_200, selected.currency) : "—"}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-muted/40">
                    <div className="text-[11px] text-muted-foreground">% From 200 EMA</div>
                    <div
                      className={cn(
                        "text-sm font-bold mt-0.5",
                        perf?.pct_from_ema200 && Number(perf.pct_from_ema200) >= 0
                          ? "text-emerald-400"
                          : "text-red-400"
                      )}
                    >
                      {perf?.pct_from_ema200
                        ? `${Number(perf.pct_from_ema200) >= 0 ? "+" : ""}${perf.pct_from_ema200}%`
                        : "—"}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-muted/40">
                    <div className="text-[11px] text-muted-foreground">From 52W High</div>
                    <div className="text-sm font-bold text-red-400 mt-0.5">
                      {perf?.pct_from_52w_high ? `${perf.pct_from_52w_high}%` : "—"}
                    </div>
                  </div>
                </div>

                {dossier?.latest_signal_summary && (
                  <div className="rounded-lg border border-accent/40 bg-accent/10 p-3 text-xs font-mono space-y-1">
                    <div className="font-semibold text-accent flex items-center gap-1.5">
                      <Activity className="h-3.5 w-3.5" />
                      Active Platform Signal: {dossier.latest_signal_summary.signal_type} (
                      {dossier.latest_signal_summary.strategy})
                    </div>
                    <div className="text-muted-foreground">
                      Entry {formatCurrencyPrice(dossier.latest_signal_summary.entry_price, selected.currency)}{" "}
                      • SL {formatCurrencyPrice(dossier.latest_signal_summary.stop_loss, selected.currency)}{" "}
                      • Target {formatCurrencyPrice(dossier.latest_signal_summary.target_price, selected.currency)}{" "}
                      • Score {dossier.latest_signal_summary.confidence_score}/100
                    </div>
                  </div>
                )}

                {dossier?.data_sources && (
                  <p className="text-[10px] text-muted-foreground font-mono">
                    Data Sources: {dossier.data_sources.join(" • ")}
                  </p>
                )}
              </section>
            </div>

            {/* Right (7 cols): Live Company News Headlines */}
            <section className="lg:col-span-7 rounded-xl border border-border bg-card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold flex items-center gap-2">
                  <Newspaper className="h-4 w-4 text-accent" />
                  Latest News &amp; Market Headlines for {selected.symbol}
                </h3>
                <span className="text-[11px] font-mono text-muted-foreground">
                  Google News India
                </span>
              </div>

              {dossierLoading ? (
                <div className="py-10 text-center text-xs text-muted-foreground animate-pulse">
                  Loading latest news and performance dossier...
                </div>
              ) : dossier && dossier.news.length > 0 ? (
                <div className="space-y-2.5">
                  {dossier.news.map((item, idx) => (
                    <a
                      key={idx}
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block rounded-lg border border-border bg-background/60 p-3.5 hover:bg-muted/40 hover:border-accent/40 transition-colors space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-muted-foreground">
                        <span className="text-accent font-semibold">{item.source}</span>
                        <span>{item.published_at}</span>
                      </div>
                      <div className="text-xs font-medium text-foreground flex items-start justify-between gap-2">
                        <span>{item.title}</span>
                        <ExternalLink className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
                      </div>
                    </a>
                  ))}
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-muted-foreground">
                  No recent company headlines found for {selected.symbol}.
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
