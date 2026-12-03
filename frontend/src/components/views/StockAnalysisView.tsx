"use client";

import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { ExternalLink, LineChart, RefreshCw, Search, Sparkles } from "lucide-react";
import { TradingViewWidget } from "@/components/charts/TradingViewWidget";
const CandlestickSignalChart = dynamic(
  () => import("@/components/charts/CandlestickSignalChart").then((m) => m.CandlestickSignalChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-[560px] flex items-center justify-center text-xs text-muted-foreground animate-pulse">
        Loading interactive chart...
      </div>
    ),
  }
);
import type { MarketScope } from "@/components/layout/AppShell";
import {
  fetchInstrumentBars,
  searchInstruments,
  type ChartTimeframe,
  type InstrumentSummary,
  type LiveQuoteSnapshot,
  type OHLCVBarItem,
} from "@/lib/api";
import { cn, formatCurrencyPrice } from "@/lib/utils";
import { ENABLE_US_MARKET } from "@/lib/marketConfig";

interface StockAnalysisViewProps {
  marketScope: MarketScope;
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

export function StockAnalysisView({ marketScope }: StockAnalysisViewProps) {
  const effectiveScope: MarketScope = ENABLE_US_MARKET ? marketScope : "IN";
  const [query, setQuery] = useState("RELIANCE");
  const [results, setResults] = useState<InstrumentSummary[]>([]);
  const [selected, setSelected] = useState<InstrumentSummary | null>(null);
  const [chartEngine, setChartEngine] = useState<"signals" | "tradingview">("signals");
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("5m");
  const [bars, setBars] = useState<OHLCVBarItem[]>([]);
  const [liveQuote, setLiveQuote] = useState<LiveQuoteSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const canEmbedTradingView = ENABLE_US_MARKET && selected?.market_code === "US";

  useEffect(() => {
    if (!canEmbedTradingView && chartEngine === "tradingview") {
      setChartEngine("signals");
    }
  }, [canEmbedTradingView, chartEngine]);

  const runSearch = async (q: string) => {
    if (!q.trim()) return;
    try {
      const list = await searchInstruments(q.trim(), effectiveScope);
      setResults(list);
      if (list.length > 0) {
        setSelected(list[0]);
      }
    } catch {
      setResults([]);
    }
  };

  useEffect(() => {
    runSearch(effectiveScope === "US" ? "TSLA" : "RELIANCE");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveScope]);

  const loadBars = async (instId: string, isInitial: boolean, isCancelled: () => boolean) => {
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    try {
      const res = await fetchInstrumentBars(instId, timeframe, 180);
      if (!isCancelled()) {
        setBars(res.bars);
        setLiveQuote(res.live_quote ?? null);
      }
    } catch {
      if (!isCancelled() && isInitial) {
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

    const timer = setInterval(() => {
      loadBars(id, false, () => cancelled);
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, timeframe]);

  const liveChange = liveQuote ? Number(liveQuote.change) : 0;
  const liveChangePct = liveQuote ? Number(liveQuote.change_pct) : 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2">
            <LineChart className="h-5 w-5 text-accent" />
            Stock Analysis &amp; Live Charts
          </h1>
          <p className="text-xs text-muted-foreground">
            {ENABLE_US_MARKET
              ? "Search NSE/BSE (e.g. RELIANCE, M&M, NIFTYBEES) or NASDAQ/NYSE (e.g. TSLA, NVDA, BRK.B)"
              : "Search NSE/BSE equities & indices (e.g. RELIANCE, TITAN, TCS, INFY, HDFCBANK)"}
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            runSearch(query);
          }}
          className="flex gap-2"
        >
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={ENABLE_US_MARKET ? "Ticker (M&M, BRK.B...)" : "Ticker (RELIANCE, TITAN...)"}
              className="pl-8 pr-3 py-1.5 rounded-lg border border-border bg-card text-xs outline-none focus:border-accent"
            />
          </div>
          <button
            type="submit"
            className="px-3 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold"
          >
            Search
          </button>
        </form>
      </div>

      {results.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {results.slice(0, 10).map((inst) => (
            <button
              key={inst.instrument_id}
              type="button"
              onClick={() => setSelected(inst)}
              className={cn(
                "px-3 py-1.5 rounded-lg border text-xs font-mono transition-colors",
                selected?.instrument_id === inst.instrument_id
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              )}
            >
              {inst.canonical_code}
            </button>
          ))}
        </div>
      )}

      {selected && (
        <section className="rounded-xl border border-border bg-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-base font-semibold font-mono">{selected.canonical_code}</h2>
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-400">
                  {selected.market_code === "IN" ? "NSE/BSE India • AngelOne Live" : "US Market"}
                </span>
                {liveQuote && (
                  <span className="px-2.5 py-0.5 rounded-md bg-muted/50 border border-border text-xs font-mono font-bold flex items-center gap-2">
                    <span>{formatCurrencyPrice(liveQuote.last_price, selected.currency)}</span>
                    <span className={liveChange >= 0 ? "text-emerald-400" : "text-red-400"}>
                      {liveChange >= 0 ? "+" : ""}
                      {liveChangePct.toFixed(2)}%
                    </span>
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                {selected.company_name} • {selected.asset_type} • Tick {selected.tick_size}{" "}
                {selected.currency} • {selected.sector ?? "Equity"}
              </p>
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
              height={580}
              interval={TV_INTERVAL_MAP[timeframe]}
            />
          ) : loading ? (
            <div className="h-[580px] flex items-center justify-center text-xs text-muted-foreground bg-[#131722] rounded-xl border border-border">
              Loading live OHLCV bars...
            </div>
          ) : (
            <CandlestickSignalChart
              bars={bars}
              symbolKey={selected.instrument_id}
              timeframe={timeframe}
              currency={selected.currency}
              height={580}
              isLive={true}
            />
          )}
        </section>
      )}
    </div>
  );
}
