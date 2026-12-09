"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  Bot,
  Compass,
  FlaskConical,
  Layers,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import type { MarketScope } from "@/components/layout/AppShell";
import { MoneyWellSelect } from "@/components/ui/MoneyWellSelect";
import {
  fetchInstrumentCatalog,
  fetchInstrumentProAnalytics,
  runInstrumentBacktest,
  searchInstruments,
  type BacktestResult,
  type CatalogSegment,
  type ChartTimeframe,
  type InstrumentProAnalyticsResponse,
  type InstrumentSummary,
} from "@/lib/api";
import { cn, formatCurrencyPrice } from "@/lib/utils";
import { fetchSwrDeduped, getSwrCached, isSwrFresh } from "@/lib/swrCache";
import { deriveChartTradeLevels } from "@/lib/tradeLevels";
import type { ProLayerConfig } from "@/components/charts/CandlestickSignalChart";

const CandlestickSignalChart = dynamic(
  () => import("@/components/charts/CandlestickSignalChart").then((m) => m.CandlestickSignalChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-[580px] flex items-center justify-center text-xs text-muted-foreground animate-pulse">
        Loading Pro Zone &amp; Order-Flow Chart...
      </div>
    ),
  }
);

interface ProZoneDeskViewProps {
  marketScope: MarketScope;
}

type DeskSegment = CatalogSegment;

const DESK_SEGMENT_OPTIONS: Array<{ value: DeskSegment; label: string }> = [
  { value: "ALL", label: "Segment: Flagship & All Markets" },
  { value: "NIFTY50", label: "Segment: Nifty 50 (50 Stocks)" },
  { value: "NIFTY100", label: "Segment: Nifty 100 / Next 50" },
  { value: "FUTURE_STOCKS", label: "Segment: Future Stocks (NFO FUTSTK)" },
  { value: "INDEX_FUTURES", label: "Segment: Index Futures (NFO FUTIDX)" },
  { value: "MCX", label: "Segment: MCX Commodities" },
  { value: "GLOBAL_SPOT", label: "Segment: Global Spot (XAUUSD / Oil / FX)" },
];

const DESK_PICKS_BY_SEGMENT: Record<DeskSegment, Array<{ id: string; label: string; tag: string }>> = {
  ALL: [
    { id: "in_global_xauusd", label: "XAUUSD", tag: "SPOT" },
    { id: "in_nifty50", label: "NIFTY 50", tag: "IDX" },
    { id: "in_nfo_nifty", label: "NIFTY FUT", tag: "NFO" },
    { id: "in_nfo_banknifty", label: "BANKNIFTY FUT", tag: "NFO" },
    { id: "in_mcx_gold", label: "GOLD", tag: "MCX" },
    { id: "in_mcx_crudeoil", label: "CRUDEOIL", tag: "MCX" },
    { id: "in_reliance", label: "RELIANCE", tag: "NSE" },
    { id: "in_tcs", label: "TCS", tag: "NSE" },
  ],
  GLOBAL_SPOT: [
    { id: "in_global_xauusd", label: "XAUUSD", tag: "GOLD" },
    { id: "in_global_xagusd", label: "XAGUSD", tag: "SLV" },
    { id: "in_global_usoil", label: "USOIL", tag: "WTI" },
    { id: "in_global_natgasusd", label: "NATGASUSD", tag: "NG" },
    { id: "in_global_usdinr", label: "USDINR", tag: "FX" },
    { id: "in_global_eurusd", label: "EURUSD", tag: "FX" },
  ],
  MCX: [
    { id: "in_mcx_gold", label: "GOLD", tag: "MCX" },
    { id: "in_mcx_goldm", label: "GOLDM", tag: "MCX" },
    { id: "in_mcx_silver", label: "SILVER", tag: "MCX" },
    { id: "in_mcx_crudeoil", label: "CRUDEOIL", tag: "MCX" },
    { id: "in_mcx_naturalgas", label: "NATURALGAS", tag: "MCX" },
    { id: "in_mcx_copper", label: "COPPER", tag: "MCX" },
    { id: "in_mcx_zinc", label: "ZINC", tag: "MCX" },
  ],
  INDEX_FUTURES: [
    { id: "in_nfo_nifty", label: "NIFTY FUT", tag: "IDX" },
    { id: "in_nfo_banknifty", label: "BANKNIFTY FUT", tag: "IDX" },
    { id: "in_nfo_finnifty", label: "FINNIFTY FUT", tag: "IDX" },
    { id: "in_nfo_midcpnifty", label: "MIDCPNIFTY FUT", tag: "IDX" },
    { id: "in_nfo_niftynxt50", label: "NIFTYNXT50 FUT", tag: "IDX" },
  ],
  FUTURE_STOCKS: [
    { id: "in_nfo_reliance", label: "RELIANCE FUT", tag: "FUT" },
    { id: "in_nfo_tcs", label: "TCS FUT", tag: "FUT" },
    { id: "in_nfo_hdfcbank", label: "HDFCBANK FUT", tag: "FUT" },
    { id: "in_nfo_icicibank", label: "ICICIBANK FUT", tag: "FUT" },
    { id: "in_nfo_sbin", label: "SBIN FUT", tag: "FUT" },
    { id: "in_nfo_hal", label: "HAL FUT", tag: "FUT" },
    { id: "in_nfo_tatasteel", label: "TATASTEEL FUT", tag: "FUT" },
    { id: "in_nfo_infy", label: "INFY FUT", tag: "FUT" },
  ],
  NIFTY50: [
    { id: "in_reliance", label: "RELIANCE", tag: "ENG" },
    { id: "in_tcs", label: "TCS", tag: "IT" },
    { id: "in_infy", label: "INFY", tag: "IT" },
    { id: "in_hdfcbank", label: "HDFCBANK", tag: "BNK" },
    { id: "in_icicibank", label: "ICICIBANK", tag: "BNK" },
    { id: "in_sbin", label: "SBIN", tag: "BNK" },
    { id: "in_tatasteel", label: "TATASTEEL", tag: "MTL" },
    { id: "in_tmpv", label: "TMPV", tag: "AUTO" },
  ],
  NIFTY100: [
    { id: "in_hal", label: "HAL", tag: "DEF" },
    { id: "in_bel", label: "BEL", tag: "DEF" },
    { id: "in_mazdock", label: "MAZDOCK", tag: "DEF" },
    { id: "in_irctc", label: "IRCTC", tag: "RLY" },
    { id: "in_rvnl", label: "RVNL", tag: "RLY" },
    { id: "in_trent", label: "TRENT", tag: "RET" },
    { id: "in_dixon", label: "DIXON", tag: "MFG" },
    { id: "in_bse", label: "BSE", tag: "CAP" },
    { id: "in_cdsl", label: "CDSL", tag: "CAP" },
    { id: "in_suzlon", label: "SUZLON", tag: "PWR" },
  ],
};

const DESK_TIMEFRAMES: ChartTimeframe[] = ["1m", "5m", "15m", "30m", "1h", "1d"];

export function ProZoneDeskView({ marketScope }: ProZoneDeskViewProps) {
  const [selectedId, setSelectedId] = useState<string>("in_mcx_gold");
  const [segment, setSegment] = useState<DeskSegment>("ALL");
  const [segmentCatalog, setSegmentCatalog] = useState<InstrumentSummary[]>([]);
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("5m");
  const initialCacheKey = `pro-analytics:${selectedId}:${timeframe}`;
  const [data, setData] = useState<InstrumentProAnalyticsResponse | null>(() => {
    const c = getSwrCached<InstrumentProAnalyticsResponse>(initialCacheKey);
    return c && c.instrument.instrument_id === selectedId ? c : null;
  });
  const [loading, setLoading] = useState(() => !getSwrCached<InstrumentProAnalyticsResponse>(initialCacheKey));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  // Search box with Up/Down keyboard nav
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<InstrumentSummary[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);

  // User-selectable chart layers
  const [layers, setLayers] = useState<Required<ProLayerConfig>>({
    showInstCandles: true,
    showPrevDay: true,
    showVwap: true,
    showZones: true,
    showTrendlines: true,
    showSweeps: true,
    showReversals: true,
    showDeltaPane: true,
    cleanMode: false,
  });

  // Inspector right rail tabs: Live Desk Telemetry vs Strategy Backtester
  const [railTab, setRailTab] = useState<"live" | "backtest">("live");
  const [btStrategy, setBtStrategy] = useState<"ensemble" | "ema_trend" | "rsi_momentum" | "orb_breakout">("ensemble");
  const [btCapital, setBtCapital] = useState("100000");
  const [btRiskPct, setBtRiskPct] = useState("1.0");
  const [btRunning, setBtRunning] = useState(false);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);
  const [btError, setBtError] = useState<string | null>(null);

  const loadAnalytics = useCallback(
    async (isInitial: boolean, targetId = selectedId, targetTf = timeframe) => {
      const seq = ++requestSeqRef.current;
      const cacheKey = `pro-analytics:${targetId}:${targetTf}`;
      const cached = getSwrCached<InstrumentProAnalyticsResponse>(cacheKey);
      const hasValidCache = Boolean(cached && cached.instrument.instrument_id === targetId);

      if (isInitial) {
        if (hasValidCache && cached) {
          setData(cached);
          setLoading(false);
          setError(null);
          if (isSwrFresh(cacheKey, 8_000)) {
            return;
          }
        } else {
          // Immediately clear previous symbol's bars & header so stale price/candles never display
          setData(null);
          setLoading(true);
          setError(null);
        }
      }

      if (!isInitial || hasValidCache) {
        setRefreshing(true);
      }

      try {
        const res = await fetchSwrDeduped(
          cacheKey,
          () => fetchInstrumentProAnalytics(targetId, targetTf),
          isInitial ? 8_000 : 0
        );
        if (seq !== requestSeqRef.current || res.instrument.instrument_id !== targetId) {
          return;
        }
        setData(res);
        setError(null);
      } catch (err: unknown) {
        if (seq !== requestSeqRef.current) {
          return;
        }
        if (isInitial && !hasValidCache) {
          setError(err instanceof Error ? err.message : "Failed to load Pro Desk analytics");
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [selectedId, timeframe]
  );

  useEffect(() => {
    setBtResult(null);
    void loadAnalytics(true, selectedId, timeframe);
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void loadAnalytics(false, selectedId, timeframe);
    }, 6000);
    return () => {
      clearInterval(timer);
    };
  }, [loadAnalytics, selectedId, timeframe]);

  // Background pre-warm flagship segment pills sequentially so switching NIFTY <-> BANKNIFTY <-> GOLD is 0ms
  useEffect(() => {
    const picks = DESK_PICKS_BY_SEGMENT[segment] ?? [];
    const others = picks.filter((p) => p.id !== selectedId).slice(0, 7);
    if (others.length === 0) return;
    let cancelled = false;
    const warmTimer = window.setTimeout(async () => {
      for (const pick of others) {
        if (cancelled) break;
        const cKey = `pro-analytics:${pick.id}:${timeframe}`;
        if (isSwrFresh(cKey, 20_000)) continue;
        try {
          await fetchSwrDeduped(
            cKey,
            () => fetchInstrumentProAnalytics(pick.id, timeframe),
            20_000
          );
        } catch {
          // Ignore prefetch failure
        }
        await new Promise((resolve) => window.setTimeout(resolve, 250));
      }
    }, 900);
    return () => {
      cancelled = true;
      window.clearTimeout(warmTimer);
    };
  }, [segment, timeframe, selectedId]);

  useEffect(() => {
    let cancelled = false;
    fetchInstrumentCatalog(segment, marketScope === "US" ? "US" : "IN", 250)
      .then((list) => {
        if (!cancelled) setSegmentCatalog(list);
      })
      .catch(() => {
        if (!cancelled) setSegmentCatalog([]);
      });
    return () => {
      cancelled = true;
    };
  }, [segment, marketScope]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    window.addEventListener("mousedown", onOutside);
    return () => window.removeEventListener("mousedown", onOutside);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!dropdownOpen || !trimmed) {
      setSearchResults([]);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      searchInstruments(trimmed, marketScope === "US" ? "US" : "IN")
        .then((list) => {
          if (!cancelled) {
            setSearchResults(list.slice(0, 12));
            setHighlightIdx(0);
          }
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [query, dropdownOpen, marketScope]);

  const handleRunBacktest = async (e: React.FormEvent) => {
    e.preventDefault();
    setBtRunning(true);
    setBtError(null);
    try {
      const res = await runInstrumentBacktest(selectedId, {
        strategy: btStrategy,
        timeframe,
        initial_capital: Number(btCapital) || 100_000,
        risk_per_trade_pct: Number(btRiskPct) || 1.0,
      });
      setBtResult(res.backtest);
    } catch (err: unknown) {
      setBtError(err instanceof Error ? err.message : "Backtest failed");
    } finally {
      setBtRunning(false);
    }
  };

  const toggleLayer = (key: keyof Required<ProLayerConfig>) => {
    setLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const isMatchedData = data?.instrument?.instrument_id === selectedId ? data : null;
  const pa = isMatchedData?.pro_analytics;
  const inst = isMatchedData?.instrument;
  const lq = isMatchedData?.live_quote;
  const currency = inst?.currency === "USD" ? "USD" : "INR";

  const deskLevels = useMemo(() => {
    if (!isMatchedData || !inst) return null;
    const lp = Number(lq?.last_price ?? pa?.live_price ?? 0);
    return deriveChartTradeLevels({
      bars: isMatchedData.bars,
      livePrice: Number.isFinite(lp) && lp > 0 ? lp : null,
      currency: inst.currency === "USD" ? "USD" : "INR",
      proEnsemble: pa?.ensemble ?? null,
      trendLabel: pa?.regime?.trend_direction ?? null,
    });
  }, [isMatchedData, inst, lq?.last_price, pa]);

  // Equity curve SVG path for Backtester
  const eqSvgPath = useMemo(() => {
    const curve = btResult?.equity_curve ?? [];
    if (curve.length < 2) return "";
    const minEq = Math.min(...curve.map((p) => p.equity));
    const maxEq = Math.max(...curve.map((p) => p.equity));
    const rng = Math.max(1, maxEq - minEq);
    const w = 280;
    const h = 76;
    return curve
      .map((p, idx) => {
        const x = (idx / (curve.length - 1)) * w;
        const y = h - 6 - ((p.equity - minEq) / rng) * (h - 12);
        return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [btResult]);

  return (
    <div className="space-y-4">
      {/* Top Pro Desk Bar: Quick Instruments (MCX Gold/Crude, NFO Futures, NSE) + Search */}
      <div className="rounded-xl border border-border bg-card p-3.5 space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-2 pr-2 border-r border-border">
              <Compass className="h-5 w-5 text-accent" />
              <div>
                <h1 className="text-base font-bold tracking-tight flex items-center gap-2">
                  <span>Pro Zone &amp; AI Quant Desk</span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono text-emerald-400">
                    <ShieldCheck className="h-3 w-3" />
                    SIGNALS-ONLY
                  </span>
                </h1>
              </div>
            </div>

            {/* Whole India & Global Market Segment Dropdowns + Quick Switchers */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <MoneyWellSelect
                  value={segment}
                  onChange={(val) => {
                    const nextSeg = val as DeskSegment;
                    setSegment(nextSeg);
                    const picks = DESK_PICKS_BY_SEGMENT[nextSeg];
                    if (picks && picks.length > 0 && nextSeg !== "ALL") {
                      setSelectedId(picks[0].id);
                    }
                  }}
                  ariaLabel="Select market segment"
                  className="font-mono text-xs"
                  options={DESK_SEGMENT_OPTIONS}
                />

                {segmentCatalog.length > 0 && (
                  <MoneyWellSelect
                    value={segmentCatalog.some((i) => i.instrument_id === selectedId) ? selectedId : ""}
                    onChange={(val) => {
                      if (val) setSelectedId(val);
                    }}
                    ariaLabel="Select instrument in segment"
                    className="font-mono text-xs max-w-[260px]"
                    options={[
                      { value: "", label: `Pick from ${segmentCatalog.length} symbols...` },
                      ...segmentCatalog.map((item) => ({
                        value: item.instrument_id,
                        label: `${item.canonical_code} — ${item.company_name.slice(0, 26)}`,
                      })),
                    ]}
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {DESK_PICKS_BY_SEGMENT[segment].map((item) => {
                  const active = selectedId === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      className={cn(
                        "px-2.5 py-1 rounded-lg border text-[11px] font-mono transition-all flex items-center gap-1.5",
                        active
                          ? "border-accent bg-accent/20 text-accent font-bold shadow-sm"
                          : "border-border bg-background/60 text-muted-foreground hover:text-foreground hover:border-accent/40"
                      )}
                    >
                      <span>{item.label}</span>
                      <span className="text-[9px] px-1 rounded bg-muted text-muted-foreground">
                        {item.tag}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Keyboard Search */}
            <div ref={searchWrapRef} className="relative min-w-[230px]">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={query}
                onFocus={() => setDropdownOpen(true)}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setDropdownOpen(true);
                }}
                onKeyDown={(e) => {
                  if (searchResults.length === 0) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setHighlightIdx((p) => (p + 1) % searchResults.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setHighlightIdx((p) => (p - 1 + searchResults.length) % searchResults.length);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const picked = searchResults[highlightIdx];
                    if (picked) {
                      setSelectedId(picked.instrument_id);
                      setQuery("");
                      setDropdownOpen(false);
                    }
                  } else if (e.key === "Escape") {
                    setDropdownOpen(false);
                  }
                }}
                placeholder="Search 2,800+ NSE, NFO FUT, MCX..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-border bg-background text-xs font-mono outline-none focus:border-accent"
              />
              {dropdownOpen && searchResults.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1 z-50 max-h-60 overflow-y-auto rounded-xl border border-amber-500/30 bg-card/95 backdrop-blur-xl shadow-2xl p-1">
                  {searchResults.map((r, idx) => (
                    <button
                      key={r.instrument_id}
                      type="button"
                      onMouseEnter={() => setHighlightIdx(idx)}
                      onClick={() => {
                        setSelectedId(r.instrument_id);
                        setQuery("");
                        setDropdownOpen(false);
                      }}
                      className={cn(
                        "w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors",
                        idx === highlightIdx
                          ? "bg-accent/15 text-accent font-semibold"
                          : "hover:bg-muted/70"
                      )}
                    >
                      <span className="font-mono font-bold shrink-0">{r.canonical_code}</span>
                      <span className="text-[10px] text-muted-foreground truncate">{r.company_name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Timeframe */}
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs font-mono">
              {DESK_TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={cn(
                    "px-2 py-1 rounded transition-colors",
                    timeframe === tf
                      ? "bg-accent text-accent-foreground font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {tf}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void loadAnalytics(false)}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs hover:bg-muted"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin text-accent")} />
              <span>Sync</span>
            </button>
          </div>
        </div>

        {/* Interactive Layer Selector Strip (User chooses exactly what overlays they want) */}
        <div className="pt-2 border-t border-border/60 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground uppercase mr-1">Layers:</span>
            {(
              [
                ["showInstCandles", "Inst. Candles", "bg-fuchsia-500/20 border-fuchsia-500/40 text-fuchsia-300"],
                ["showZones", "Supply/Demand Zones", "bg-emerald-500/20 border-emerald-500/40 text-emerald-300"],
                ["showPrevDay", "PDH / PDL / PDO / PDC", "bg-amber-500/20 border-amber-500/40 text-amber-300"],
                ["showVwap", "VWAP", "bg-slate-200/15 border-slate-300/40 text-slate-200"],
                ["showTrendlines", "Auto Trendlines", "bg-cyan-500/20 border-cyan-500/40 text-cyan-300"],
                ["showReversals", "Reversal Levels", "bg-pink-500/20 border-pink-500/40 text-pink-300"],
                ["showSweeps", "Liq Sweeps", "bg-yellow-500/20 border-yellow-500/40 text-yellow-300"],
                ["showDeltaPane", "Session Delta Tape", "bg-teal-500/20 border-teal-500/40 text-teal-300"],
              ] as const
            ).map(([key, label, activeCls]) => {
              const active = !layers.cleanMode && layers[key];
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => toggleLayer(key)}
                  className={cn(
                    "px-2.5 py-0.5 rounded-full border transition-colors",
                    active
                      ? activeCls
                      : "border-border bg-background/50 text-muted-foreground hover:text-foreground"
                  )}
                >
                  {label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => toggleLayer("cleanMode")}
              className={cn(
                "px-2.5 py-0.5 rounded-full border font-bold transition-colors",
                layers.cleanMode
                  ? "bg-amber-500 border-amber-400 text-slate-950"
                  : "border-border bg-background/50 text-muted-foreground hover:text-foreground"
              )}
            >
              CLEAN MODE
            </button>
          </div>

          {pa && (
            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
              <span
                className={cn(
                  "px-2 py-0.5 rounded border font-semibold",
                  pa.regime.trend_direction === "BULLISH"
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400"
                    : pa.regime.trend_direction === "BEARISH"
                      ? "border-red-500/40 bg-red-500/15 text-red-400"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-400"
                )}
              >
                REGIME: {pa.regime.trend_direction} • {pa.regime.price_action} ({pa.regime.volatility_level} VOL)
              </span>
              <span
                className={cn(
                  "px-2 py-0.5 rounded border font-semibold",
                  pa.ensemble.direction === "BULLISH"
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-400"
                    : pa.ensemble.direction === "BEARISH"
                      ? "border-red-500/40 bg-red-500/15 text-red-400"
                      : "border-border bg-muted text-muted-foreground"
                )}
              >
                AI ENSEMBLE: {pa.ensemble.direction} {pa.ensemble.confidence_pct}% ({pa.ensemble.bull_votes}B/{pa.ensemble.bear_votes}S)
              </span>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
          {error}
        </div>
      )}

      {/* Main 12-Col Desk Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left 9 cols: Interactive Pro Chart */}
        <div className="xl:col-span-9 space-y-2">
          {inst && lq && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border border-border bg-card text-xs font-mono">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <span className="font-bold text-sm text-foreground">{inst.canonical_code}</span>
                  <span className="text-muted-foreground font-sans">{inst.company_name}</span>
                  <span className="text-base font-bold text-accent">
                    {formatCurrencyPrice(lq.last_price, currency)}
                  </span>
                  <span className={Number(lq.change_pct) >= 0 ? "text-emerald-400 font-semibold" : "text-red-400 font-semibold"}>
                    {Number(lq.change_pct) >= 0 ? "+" : ""}
                    {lq.change_pct}%
                  </span>
                </div>
                {pa?.vwap && (
                  <div className="flex items-center gap-3 text-[11px]">
                    <span className="text-muted-foreground">
                      VWAP: <strong className="text-foreground">{formatCurrencyPrice(pa.vwap, currency)}</strong>
                    </span>
                    <span className={pa.session_cum_delta >= 0 ? "text-emerald-400 font-semibold" : "text-red-400 font-semibold"}>
                      Cum Δ: {pa.session_cum_delta >= 0 ? "+" : ""}
                      {Math.round(pa.session_cum_delta).toLocaleString("en-IN")}
                    </span>
                  </div>
                )}
              </div>

              {deskLevels && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono tabular-nums">
                  <div className="rounded-lg border border-sky-500/25 bg-card px-3 py-2 flex items-center justify-between">
                    <span className="text-[10px] text-muted-foreground">ENTRY ({deskLevels.side})</span>
                    <span className="font-bold text-sky-400">
                      {formatCurrencyPrice(deskLevels.entry, currency)}
                    </span>
                  </div>
                  <div className="rounded-lg border border-red-500/25 bg-card px-3 py-2 flex items-center justify-between">
                    <span className="text-[10px] text-muted-foreground">SL</span>
                    <span className="font-bold text-red-400">
                      {formatCurrencyPrice(deskLevels.sl, currency)}
                    </span>
                  </div>
                  <div className="rounded-lg border border-emerald-500/25 bg-card px-3 py-2 flex items-center justify-between">
                    <span className="text-[10px] text-muted-foreground">TG ({deskLevels.rr}R)</span>
                    <span className="font-bold text-emerald-400">
                      {formatCurrencyPrice(deskLevels.target, currency)}
                    </span>
                  </div>
                  <div className="rounded-lg border border-amber-500/25 bg-card px-3 py-2 flex items-center justify-between gap-2">
                    <span className="text-[10px] text-muted-foreground shrink-0">EXIT</span>
                    <span className="font-semibold text-[11px] text-amber-300 truncate" title={deskLevels.exitLabel}>
                      {deskLevels.exitLabel}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {loading || !isMatchedData ? (
            <div className="h-[580px] rounded-xl border border-border bg-card flex items-center justify-center text-xs text-muted-foreground animate-pulse">
              Loading live candles, Institutional footprints &amp; AI Regime analytics for {selectedId.replace(/^in_(?:nfo_|mcx_|global_)?/i, "").toUpperCase()}...
            </div>
          ) : (
            <CandlestickSignalChart
              key={`pro-${isMatchedData.instrument.instrument_id}-${timeframe}`}
              bars={isMatchedData.bars}
              symbolKey={`pro-${isMatchedData.instrument.instrument_id}`}
              timeframe={timeframe}
              entryPrice={layers.cleanMode ? undefined : deskLevels?.entry}
              stopLoss={layers.cleanMode ? undefined : deskLevels?.sl}
              targetPrice={layers.cleanMode ? undefined : deskLevels?.target}
              currency={currency}
              height={600}
              isLive={true}
              proAnalytics={pa}
              layerOverrides={layers}
            />
          )}
        </div>

        {/* Right 3 cols: Pro Inspector & Strategy Backtest Lab */}
        <div className="xl:col-span-3 space-y-3">
          <div className="grid grid-cols-2 rounded-xl border border-border bg-card p-1 text-xs font-mono">
            <button
              type="button"
              onClick={() => setRailTab("live")}
              className={cn(
                "py-1.5 rounded-lg flex items-center justify-center gap-1.5 transition-colors",
                railTab === "live"
                  ? "bg-accent text-accent-foreground font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Live Desk</span>
            </button>
            <button
              type="button"
              onClick={() => setRailTab("backtest")}
              className={cn(
                "py-1.5 rounded-lg flex items-center justify-center gap-1.5 transition-colors",
                railTab === "backtest"
                  ? "bg-accent text-accent-foreground font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <FlaskConical className="h-3.5 w-3.5" />
              <span>Backtest Lab</span>
            </button>
          </div>

          {railTab === "live" && pa ? (
            <div className="space-y-3 text-xs font-mono">
              {/* Previous Day Levels */}
              {pa.previous_day && (
                <section className="rounded-xl border border-border bg-card p-3.5 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Previous Day ({pa.previous_day.session_date})
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div className="flex justify-between p-1.5 rounded bg-muted/40">
                      <span className="text-red-400">PDH</span>
                      <span className="font-bold">{formatCurrencyPrice(pa.previous_day.pdh, currency)}</span>
                    </div>
                    <div className="flex justify-between p-1.5 rounded bg-muted/40">
                      <span className="text-fuchsia-400">PDL</span>
                      <span className="font-bold">{formatCurrencyPrice(pa.previous_day.pdl, currency)}</span>
                    </div>
                    <div className="flex justify-between p-1.5 rounded bg-muted/40">
                      <span className="text-amber-400">PDO</span>
                      <span className="font-bold">{formatCurrencyPrice(pa.previous_day.pdo, currency)}</span>
                    </div>
                    <div className="flex justify-between p-1.5 rounded bg-muted/40">
                      <span className="text-emerald-400">PDC</span>
                      <span className="font-bold">{formatCurrencyPrice(pa.previous_day.pdc, currency)}</span>
                    </div>
                  </div>
                </section>
              )}

              {/* Institutional Candles */}
              <section className="rounded-xl border border-border bg-card p-3.5 space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Institutional Candles (On Screen)
                </div>
                <div className="space-y-1.5 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-sm bg-fuchsia-600 inline-block" />
                      <span>Open = High</span>
                    </span>
                    <span className="font-bold">{pa.institutional_counts.open_high}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-sm bg-sky-600 inline-block" />
                      <span>Open = Low</span>
                    </span>
                    <span className="font-bold">{pa.institutional_counts.open_low}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-sm bg-rose-500 inline-block" />
                      <span>Bear Marubozu</span>
                    </span>
                    <span className="font-bold">{pa.institutional_counts.bear_marubozu}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500 inline-block" />
                      <span>Bull Marubozu</span>
                    </span>
                    <span className="font-bold">{pa.institutional_counts.bull_marubozu}</span>
                  </div>
                </div>
              </section>

              {/* AI Market Regime & Optimal Strategies (from ai-gold-scalper) */}
              <section className="rounded-xl border border-amber-500/25 bg-card p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-accent flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5" />
                    AI Market Regime
                  </span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/15 text-accent font-bold">
                    {pa.regime.confidence_score}%
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="p-2 rounded bg-muted/40">
                    <div className="text-[10px] text-muted-foreground">Direction</div>
                    <div className="font-bold mt-0.5">{pa.regime.trend_direction}</div>
                  </div>
                  <div className="p-2 rounded bg-muted/40">
                    <div className="text-[10px] text-muted-foreground">Volatility</div>
                    <div className="font-bold mt-0.5">
                      {pa.regime.volatility_level} ({pa.regime.volatility_pct}%)
                    </div>
                  </div>
                  <div className="p-2 rounded bg-muted/40">
                    <div className="text-[10px] text-muted-foreground">Action</div>
                    <div className="font-bold mt-0.5">{pa.regime.price_action}</div>
                  </div>
                  <div className="p-2 rounded bg-muted/40">
                    <div className="text-[10px] text-muted-foreground">Trend R²</div>
                    <div className="font-bold mt-0.5">{pa.regime.trend_strength}</div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  {pa.regime.optimal_strategies.map((st) => (
                    <span key={st} className="px-1.5 py-0.5 rounded bg-accent/10 border border-accent/25 text-[10px] text-accent">
                      {st}
                    </span>
                  ))}
                </div>
              </section>

              {/* 6-Voter Ensemble Confluence */}
              <section className="rounded-xl border border-border bg-card p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Bot className="h-3.5 w-3.5 text-accent" />
                    6-Voter Ensemble
                  </span>
                  <span
                    className={cn(
                      "px-1.5 py-0.5 rounded text-[10px] font-bold flex items-center gap-1",
                      pa.ensemble.direction === "BULLISH"
                        ? "bg-emerald-500/15 text-emerald-400"
                        : pa.ensemble.direction === "BEARISH"
                          ? "bg-red-500/15 text-red-400"
                          : "bg-muted text-muted-foreground"
                    )}
                  >
                    {pa.ensemble.direction === "BULLISH" ? (
                      <TrendingUp className="h-3 w-3" />
                    ) : pa.ensemble.direction === "BEARISH" ? (
                      <TrendingDown className="h-3 w-3" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    {pa.ensemble.direction} {pa.ensemble.confidence_pct}%
                  </span>
                </div>

                <div className="space-y-1">
                  {pa.ensemble.voters.map((v) => (
                    <div key={v.name} className="flex items-center justify-between text-[11px] py-0.5 border-b border-border/40 last:border-0">
                      <span className="text-muted-foreground">{v.name}</span>
                      <span
                        className={cn(
                          "font-semibold",
                          v.vote === "BULL"
                            ? "text-emerald-400"
                            : v.vote === "BEAR"
                              ? "text-red-400"
                              : "text-muted-foreground"
                        )}
                      >
                        {v.vote}
                      </span>
                    </div>
                  ))}
                </div>

                {pa.ensemble.suggested_target && pa.ensemble.suggested_stop && (
                  <div className="grid grid-cols-2 gap-2 pt-1 text-[10px]">
                    <div className="p-2 rounded bg-emerald-500/10 border border-emerald-500/25">
                      <div className="text-muted-foreground">Ref Target (ATR)</div>
                      <div className="font-bold text-emerald-400">
                        {formatCurrencyPrice(pa.ensemble.suggested_target, currency)}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-red-500/10 border border-red-500/25">
                      <div className="text-muted-foreground">Ref Stop (ATR)</div>
                      <div className="font-bold text-red-400">
                        {formatCurrencyPrice(pa.ensemble.suggested_stop, currency)}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          ) : (
            /* Historical Strategy Backtest Lab */
            <div className="space-y-3 text-xs font-mono">
              <form onSubmit={handleRunBacktest} className="rounded-xl border border-amber-500/25 bg-card p-3.5 space-y-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-accent flex items-center gap-1.5">
                  <FlaskConical className="h-3.5 w-3.5" />
                  Historical Backtester ({timeframe})
                </div>

                <div>
                  <label className="text-[10px] text-muted-foreground block mb-1">Strategy Model</label>
                  <MoneyWellSelect
                    value={btStrategy}
                    onChange={(v) => setBtStrategy(v as typeof btStrategy)}
                    className="w-full font-mono"
                    ariaLabel="Backtest strategy"
                    options={[
                      { value: "ensemble", label: "AI Ensemble Multi-Voter" },
                      { value: "ema_trend", label: "EMA 10/20 Momentum" },
                      { value: "rsi_momentum", label: "RSI Reversal Strategy" },
                      { value: "orb_breakout", label: "Range Breakout" },
                    ]}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-muted-foreground block mb-1">Capital ({currency})</label>
                    <input
                      type="number"
                      min={1000}
                      value={btCapital}
                      onChange={(e) => setBtCapital(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted-foreground block mb-1">Risk / Trade (%)</label>
                    <input
                      type="number"
                      step="0.25"
                      min={0.25}
                      max={5}
                      value={btRiskPct}
                      onChange={(e) => setBtRiskPct(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-accent"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={btRunning}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{btRunning ? "Simulating..." : "Run Strategy Backtest"}</span>
                </button>
              </form>

              {btError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-2.5 text-[11px] text-red-300">
                  {btError}
                </div>
              )}

              {btResult && (
                <div className="rounded-xl border border-border bg-card p-3.5 space-y-3">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-muted-foreground">{btResult.bars_tested} bars simulated</span>
                    <span className={btResult.total_return_pct >= 0 ? "text-emerald-400 font-bold" : "text-red-400 font-bold"}>
                      {btResult.total_return_pct >= 0 ? "+" : ""}
                      {btResult.total_return_pct}% Return
                    </span>
                  </div>

                  {eqSvgPath && (
                    <svg viewBox="0 0 280 76" className="w-full h-20 rounded-lg bg-background/60 border border-border/60">
                      <path
                        d={eqSvgPath}
                        fill="none"
                        stroke={btResult.total_return_pct >= 0 ? "#10B981" : "#EF4444"}
                        strokeWidth={2}
                      />
                    </svg>
                  )}

                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div className="p-2 rounded bg-muted/40">
                      <div className="text-[10px] text-muted-foreground">Win Rate</div>
                      <div className="font-bold text-accent">
                        {btResult.win_rate_pct}% ({btResult.winning_trades}W/{btResult.losing_trades}L)
                      </div>
                    </div>
                    <div className="p-2 rounded bg-muted/40">
                      <div className="text-[10px] text-muted-foreground">Profit Factor</div>
                      <div className="font-bold">{btResult.profit_factor}x</div>
                    </div>
                    <div className="p-2 rounded bg-muted/40">
                      <div className="text-[10px] text-muted-foreground">Max Drawdown</div>
                      <div className="font-bold text-red-400">-{btResult.max_drawdown_pct}%</div>
                    </div>
                    <div className="p-2 rounded bg-muted/40">
                      <div className="text-[10px] text-muted-foreground">Sharpe / Exp R</div>
                      <div className="font-bold">
                        {btResult.sharpe_ratio} / {btResult.expectancy_r}R
                      </div>
                    </div>
                  </div>

                  {btResult.trades.length > 0 && (
                    <div className="space-y-1 max-h-44 overflow-y-auto pt-1 border-t border-border/60">
                      <div className="text-[10px] text-muted-foreground uppercase">Recent Simulated Fills</div>
                      {btResult.trades.slice(0, 10).map((t, i) => (
                        <div key={i} className="flex items-center justify-between text-[10px] py-1 border-b border-border/30 last:border-0">
                          <span className={t.side === "BUY" ? "text-emerald-400 font-bold" : "text-red-400 font-bold"}>
                            {t.side} @ {t.entry_price}
                          </span>
                          <span className={t.pnl >= 0 ? "text-emerald-400 font-semibold" : "text-red-400 font-semibold"}>
                            {t.pnl >= 0 ? "+" : ""}
                            {t.pnl.toFixed(0)} ({t.r_multiple}R)
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
