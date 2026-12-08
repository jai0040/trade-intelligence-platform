"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Layers,
  LayoutGrid,
  RefreshCw,
  Search,
  ShieldCheck,
  Table2,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import type { MarketScope } from "@/components/layout/AppShell";
import {
  fetchInstrumentOrderBlock,
  fetchMarketOrderBlocks,
  searchInstruments,
  type InstrumentSummary,
  type OrderBlockBoardResponse,
  type OrderBlockItem,
} from "@/lib/api";
import { cn, formatCurrencyPrice } from "@/lib/utils";
import { fetchSwrDeduped, getSwrCached, isSwrFresh } from "@/lib/swrCache";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { MoneyWellSelect } from "@/components/ui/MoneyWellSelect";

interface OrderBlockFlowViewProps {
  marketScope: MarketScope;
  onInspectSymbol?: (symbol: string) => void;
}

function formatQtyCompact(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "0";
  if (val >= 10_000_000) return `${(val / 10_000_000).toFixed(2)}Cr`;
  if (val >= 100_000) return `${(val / 100_000).toFixed(2)}L`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return String(val);
}

function MiniOrderBlockSparkline({
  points,
  isBull,
  obLow,
  obHigh,
  r1,
  s1,
}: {
  points: number[];
  isBull: boolean;
  obLow: number;
  obHigh: number;
  r1: number;
  s1: number;
}) {
  if (points.length < 2) return null;
  const allVals = [...points, obLow, obHigh, r1, s1].filter((v) => Number.isFinite(v) && v > 0);
  const min = Math.min(...allVals);
  const max = Math.max(...allVals);
  const span = Math.max(0.01, max - min);
  const w = 160;
  const h = 56;
  const yOf = (val: number) => h - 6 - ((val - min) / span) * (h - 12);

  const path = points
    .map((p, idx) => {
      const x = 4 + (idx / Math.max(1, points.length - 1)) * (w - 8);
      return `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${yOf(p).toFixed(1)}`;
    })
    .join(" ");

  const zTop = Math.min(yOf(obHigh), yOf(obLow));
  const zHeight = Math.max(4, Math.abs(yOf(obLow) - yOf(obHigh)));

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-14 rounded bg-muted/40 border border-border/60">
      <rect
        x={4}
        y={zTop}
        width={w - 8}
        height={zHeight}
        fill={isBull ? "rgba(16,185,129,0.16)" : "rgba(239,68,68,0.16)"}
      />
      <line
        x1={4}
        y1={yOf(r1)}
        x2={w - 4}
        y2={yOf(r1)}
        stroke="rgba(16,185,129,0.45)"
        strokeDasharray="3 3"
        strokeWidth="1"
      />
      <line
        x1={4}
        y1={yOf(s1)}
        x2={w - 4}
        y2={yOf(s1)}
        stroke="rgba(239,68,68,0.45)"
        strokeDasharray="3 3"
        strokeWidth="1"
      />
      <path
        d={path}
        fill="none"
        stroke={isBull ? "#10b981" : "#ef4444"}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DetailedOrderBlockSvg({ item }: { item: OrderBlockItem }) {
  const pts = item.sparkline.length >= 2 ? item.sparkline : [Number(item.last_price)];
  const r4 = Number(item.r4);
  const r3 = Number(item.r3);
  const r2 = Number(item.r2);
  const r1 = Number(item.r1);
  const s1 = Number(item.s1);
  const s2 = Number(item.s2);
  const obLow = Number(item.ob_zone_low);
  const obHigh = Number(item.ob_zone_high);
  const vwap = Number(item.vwap);

  const vals = [...pts, r2, s2, obLow, obHigh, vwap].filter((v) => Number.isFinite(v) && v > 0);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = Math.max(0.01, max - min);
  const w = 520;
  const h = 210;
  const yOf = (v: number) => Math.max(12, Math.min(h - 12, h - 18 - ((v - min) / span) * (h - 36)));

  const path = pts
    .map((p, idx) => {
      const x = 14 + (idx / Math.max(1, pts.length - 1)) * (w - 86);
      return `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${yOf(p).toFixed(1)}`;
    })
    .join(" ");

  const isBull = item.bias === "BULL";
  const zTop = Math.min(yOf(obHigh), yOf(obLow));
  const zH = Math.max(8, Math.abs(yOf(obLow) - yOf(obHigh)));

  const levels = [
    { label: "R4", val: r4, col: "#f59e0b" },
    { label: "R3", val: r3, col: "#f59e0b" },
    { label: "R2", val: r2, col: "#10b981" },
    { label: "R1", val: r1, col: "#10b981" },
    { label: "VWAP", val: vwap, col: "#0ea5e9" },
    { label: "S1", val: s1, col: "#ef4444" },
    { label: "S2", val: s2, col: "#ef4444" },
  ];

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto rounded-lg border border-border bg-muted/25">
      {/* Order Block Zone Box */}
      <rect
        x={14}
        y={zTop}
        width={w - 86}
        height={zH}
        fill={isBull ? "rgba(16,185,129,0.18)" : "rgba(239,68,68,0.18)"}
        stroke={isBull ? "rgba(16,185,129,0.55)" : "rgba(239,68,68,0.55)"}
        strokeWidth="1"
      />
      <text
        x={18}
        y={Math.max(14, zTop - 3)}
        fontSize="11"
        fontFamily="monospace"
        fontWeight="bold"
        fill={isBull ? "#10b981" : "#ef4444"}
      >
        OB ZONE {item.ob_status}
      </text>

      {levels.map((lv) => {
        const y = yOf(lv.val);
        return (
          <g key={lv.label}>
            <line
              x1={14}
              y1={y}
              x2={w - 72}
              y2={y}
              stroke={lv.col}
              strokeOpacity="0.45"
              strokeDasharray="4 3"
              strokeWidth="1"
            />
            <text
              x={w - 66}
              y={y + 3}
              fontSize="10"
              fontFamily="monospace"
              fill={lv.col}
            >
              {lv.label} {lv.val.toFixed(0)}
            </text>
          </g>
        );
      })}

      <path
        d={path}
        fill="none"
        stroke={isBull ? "#10b981" : "#ef4444"}
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const NIFTY50_SET = new Set([
  "ADANIENT", "ADANIPORTS", "APOLLOHOSP", "ASIANPAINT", "AXISBANK",
  "BAJAJ-AUTO", "BAJFINANCE", "BAJAJFINSV", "BEL", "BHARTIARTL",
  "CIPLA", "COALINDIA", "DRREDDY", "EICHERMOT", "ETERNAL",
  "GRASIM", "HCLTECH", "HDFCBANK", "HDFCLIFE", "HEROMOTOCO",
  "HINDALCO", "HINDUNILVR", "ICICIBANK", "INDUSINDBK", "INFY",
  "ITC", "JIOFIN", "JSWSTEEL", "KOTAKBANK", "LT",
  "M&M", "MARUTI", "NESTLEIND", "NTPC", "ONGC",
  "POWERGRID", "RELIANCE", "SBILIFE", "SBIN", "SHRIRAMFIN",
  "SUNPHARMA", "TATACONSUM", "TATASTEEL", "TCS", "TECHM",
  "TITAN", "TMPV", "TRENT", "ULTRACEMCO", "WIPRO",
]);

export function OrderBlockFlowView({ marketScope, onInspectSymbol }: OrderBlockFlowViewProps) {
  const effectiveMarket: "IN" | "US" = marketScope === "US" ? "US" : "IN";
  const [timeframe, setTimeframe] = useState<"5m" | "15m" | "1d">("5m");
  const [search, setSearch] = useState("");
  const [segmentFilter, setSegmentFilter] = useState<"ALL" | "NIFTY50" | "BROAD" | "PINNED">("ALL");
  const [selectedSector, setSelectedSector] = useState<string>("ALL");
  const [biasFilter, setBiasFilter] = useState<"ALL" | "BULL" | "BEAR">("ALL");
  const [layoutMode, setLayoutMode] = useState<"table" | "cards">("table");
  const [sortBy, setSortBy] = useState<"conviction" | "buy_pct" | "sell_pct" | "change_pct" | "symbol">("conviction");
  const [page, setPage] = useState(1);
  const cacheKey = `order-blocks:${effectiveMarket}:${timeframe}`;
  const [data, setData] = useState<OrderBlockBoardResponse | null>(() =>
    getSwrCached<OrderBlockBoardResponse>(cacheKey)
  );
  const [loading, setLoading] = useState(() => !getSwrCached<OrderBlockBoardResponse>(cacheKey));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedItem, setSelectedItem] = useState<OrderBlockItem | null>(null);
  const [pinnedItems, setPinnedItems] = useState<OrderBlockItem[]>([]);
  const [catalogHits, setCatalogHits] = useState<InstrumentSummary[]>([]);
  const [catalogDropdownOpen, setCatalogDropdownOpen] = useState(false);
  const [inspectingId, setInspectingId] = useState<string | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const [activeScrollZone, setActiveScrollZone] = useState<"BULL" | "BEAR">("BULL");
  const bullBandRef = useRef<HTMLDivElement | null>(null);
  const bearBandRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (biasFilter === "BULL") {
      setActiveScrollZone("BULL");
      return;
    }
    if (biasFilter === "BEAR") {
      setActiveScrollZone("BEAR");
      return;
    }
    let rafId = 0;
    const updateScrollZone = () => {
      rafId = 0;
      const bearEl = bearBandRef.current;
      if (!bearEl) {
        setActiveScrollZone("BULL");
        return;
      }
      const bearRect = bearEl.getBoundingClientRect();
      // Switch focus to BEAR when Sell section enters the upper-middle viewport
      const viewportMid = window.innerHeight * 0.48;
      setActiveScrollZone(bearRect.top <= viewportMid ? "BEAR" : "BULL");
    };
    const onScroll = () => {
      if (!rafId) rafId = window.requestAnimationFrame(updateScrollZone);
    };
    updateScrollZone();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [biasFilter, data, selectedSector, search]);

  const loadBoard = useCallback(
    async (isInitial: boolean) => {
      const cached = getSwrCached<OrderBlockBoardResponse>(cacheKey);
      if (cached) {
        setData(cached);
        setLoading(false);
        if (isInitial && isSwrFresh(cacheKey, 15_000)) {
          return;
        }
      }
      if (isInitial && !cached) setLoading(true);
      else setRefreshing(true);
      setError(null);
      try {
        const res = await fetchSwrDeduped(
          cacheKey,
          () => fetchMarketOrderBlocks(effectiveMarket, timeframe),
          isInitial ? 15_000 : 0
        );
        setData(res);
      } catch (err: unknown) {
        if (!cached) {
          setError(err instanceof Error ? err.message : "Failed to load Order Block flow data.");
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [cacheKey, effectiveMarket, timeframe]
  );

  useEffect(() => {
    void loadBoard(true);
    const timer = setInterval(() => {
      void loadBoard(false);
    }, 15000);
    return () => clearInterval(timer);
  }, [loadBoard]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setCatalogDropdownOpen(false);
      }
    };
    window.addEventListener("mousedown", onOutside);
    return () => window.removeEventListener("mousedown", onOutside);
  }, []);

  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setCatalogHits([]);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      searchInstruments(q, effectiveMarket)
        .then((res) => {
          if (!cancelled) setCatalogHits(res.slice(0, 10));
        })
        .catch(() => {
          if (!cancelled) setCatalogHits([]);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [search, effectiveMarket]);

  const handleInspectCatalogSymbol = async (inst: InstrumentSummary) => {
    setCatalogDropdownOpen(false);
    setInspectingId(inst.instrument_id);
    try {
      const res = await fetchInstrumentOrderBlock(effectiveMarket, inst.instrument_id, timeframe);
      const item = res.item;
      setPinnedItems((prev) => [item, ...prev.filter((p) => p.instrument_id !== item.instrument_id)].slice(0, 10));
      setSelectedItem(item);
      setSearch(item.symbol);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Could not inspect order flow for ${inst.symbol}`);
    } finally {
      setInspectingId(null);
    }
  };

  const filteredItems = useMemo(() => {
    const baseItems = data?.items ?? [];
    const seenIds = new Set(pinnedItems.map((p) => p.instrument_id));
    const merged = [...pinnedItems, ...baseItems.filter((i) => !seenIds.has(i.instrument_id))];
    const q = search.trim().toUpperCase();
    const list = merged.filter((item) => {
      if (segmentFilter === "NIFTY50" && !NIFTY50_SET.has(item.symbol.toUpperCase())) return false;
      if (segmentFilter === "BROAD" && NIFTY50_SET.has(item.symbol.toUpperCase())) return false;
      if (segmentFilter === "PINNED" && !seenIds.has(item.instrument_id)) return false;
      if (selectedSector !== "ALL" && item.sector !== selectedSector) return false;
      if (q && !item.symbol.toUpperCase().includes(q) && !item.company_name.toUpperCase().includes(q)) {
        return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === "buy_pct") return b.buy_pct - a.buy_pct;
      if (sortBy === "sell_pct") return b.sell_pct - a.sell_pct;
      if (sortBy === "change_pct") return Number(b.change_pct) - Number(a.change_pct);
      if (sortBy === "symbol") return a.symbol.localeCompare(b.symbol);
      return b.conviction_score - a.conviction_score;
    });
  }, [data, pinnedItems, search, segmentFilter, selectedSector, sortBy]);

  const sideScopedItems = useMemo(() => {
    if (biasFilter === "BULL") return filteredItems.filter((i) => i.bias === "BULL");
    if (biasFilter === "BEAR") return filteredItems.filter((i) => i.bias === "BEAR");
    return filteredItems;
  }, [filteredItems, biasFilter]);

  const bullItems = useMemo(() => filteredItems.filter((i) => i.bias === "BULL"), [filteredItems]);
  const bearItems = useMemo(() => filteredItems.filter((i) => i.bias === "BEAR"), [filteredItems]);
  const topBull = useMemo(() => bullItems.slice(0, 2), [bullItems]);
  const topBear = useMemo(() => bearItems.slice(0, 2), [bearItems]);
  const pageSize = layoutMode === "table" ? 15 : 12;
  const totalPages = Math.max(1, Math.ceil(sideScopedItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedItems = useMemo(
    () => sideScopedItems.slice((safePage - 1) * pageSize, safePage * pageSize),
    [sideScopedItems, safePage, pageSize]
  );

  useEffect(() => {
    setPage(1);
  }, [search, segmentFilter, selectedSector, biasFilter, layoutMode, sortBy]);

  const activeHoverItem = useMemo(
    () => filteredItems.find((i) => i.instrument_id === hoveredId) ?? null,
    [filteredItems, hoveredId]
  );

  const summary = data?.summary;

  return (
    <div className="space-y-4">
      {/* Header + Market-Wide Buyer vs Seller Bar */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Layers className="h-5 w-5 text-accent" />
              <h1 className="text-lg font-bold tracking-tight">
                Order Flow &amp; Zones
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="h-3 w-3" />
                SIGNALS-ONLY
              </span>
              {summary && (
                <span
                  className={cn(
                    "px-2 py-0.5 rounded-full text-[10px] font-mono font-bold",
                    summary.market_buy_pct >= 52
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                      : summary.market_sell_pct >= 52
                        ? "bg-red-500/15 text-red-600 dark:text-red-400"
                        : "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                  )}
                >
                  {summary.sentiment_label}
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              Live AngelOne Order Book Buyers vs Sellers, Futures OI Build-Up, VWAP &amp; Smart-Money Order Block zones across 85+ NSE stocks + search all 2,800+ equities, NFO Futures &amp; MCX Commodities.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div ref={searchWrapRef} className="relative">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={search}
                onFocus={() => setCatalogDropdownOpen(true)}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setCatalogDropdownOpen(true);
                }}
                placeholder="Search or add any NSE/NFO/MCX..."
                className="pl-8 pr-3 py-1.5 rounded-lg border border-border bg-background text-xs outline-none focus:border-accent w-56"
              />
              {catalogDropdownOpen && search.trim().length > 0 && catalogHits.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1 z-50 w-72 max-h-64 overflow-y-auto rounded-xl border border-amber-500/30 bg-card/95 backdrop-blur-xl shadow-2xl p-1">
                  <div className="px-2 py-1 text-[10px] font-mono text-muted-foreground uppercase border-b border-border/60 mb-1">
                    {inspectingId ? "Loading live order flow..." : "Inspect any Indian Market symbol"}
                  </div>
                  {catalogHits.map((inst) => (
                    <button
                      key={inst.instrument_id}
                      type="button"
                      onClick={() => void handleInspectCatalogSymbol(inst)}
                      className="w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center justify-between gap-2 hover:bg-accent/15 transition-colors"
                    >
                      <span className="font-mono font-bold text-foreground shrink-0">{inst.canonical_code}</span>
                      <span className="text-[10px] text-muted-foreground truncate">{inst.company_name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <MoneyWellSelect
              value={segmentFilter}
              onChange={(val) => setSegmentFilter(val as "ALL" | "NIFTY50" | "BROAD" | "PINNED")}
              ariaLabel="Filter by index segment"
              options={[
                { value: "ALL", label: "Universe: All Shares (88+)" },
                { value: "NIFTY50", label: "Nifty 50 Constituents" },
                { value: "BROAD", label: "Nifty Next 50 & Midcap" },
                ...(pinnedItems.length > 0
                  ? [{ value: "PINNED", label: `Inspected Custom (${pinnedItems.length})` }]
                  : []),
              ]}
            />

            <MoneyWellSelect
              value={selectedSector}
              onChange={setSelectedSector}
              ariaLabel="Filter by sector"
              options={[
                { value: "ALL", label: "All Sectors" },
                ...(data?.sectors ?? []).map((s) => ({
                  value: s.sector,
                  label: `${s.sector} (${s.bullish_count}B / ${s.bearish_count}S)`,
                })),
              ]}
            />

            <MoneyWellSelect
              value={sortBy}
              onChange={(val) =>
                setSortBy(val as "conviction" | "buy_pct" | "sell_pct" | "change_pct" | "symbol")
              }
              ariaLabel="Sort order flow shares"
              options={[
                { value: "conviction", label: "Sort: Conviction Score" },
                { value: "buy_pct", label: "Sort: Highest Buy %" },
                { value: "sell_pct", label: "Sort: Highest Sell %" },
                { value: "change_pct", label: "Sort: % Change" },
                { value: "symbol", label: "Sort: Symbol A-Z" },
              ]}
            />

            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs font-mono">
              <button
                type="button"
                onClick={() => setLayoutMode("table")}
                title="Compact Terminal Table View"
                className={cn(
                  "px-2 py-1 rounded inline-flex items-center gap-1 font-semibold transition-colors",
                  layoutMode === "table"
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Table2 className="h-3.5 w-3.5" />
                <span>Table</span>
              </button>
              <button
                type="button"
                onClick={() => setLayoutMode("cards")}
                title="Compact 3-Col Card Grid"
                className={cn(
                  "px-2 py-1 rounded inline-flex items-center gap-1 font-semibold transition-colors",
                  layoutMode === "cards"
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>Cards</span>
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs font-mono">
              {(["ALL", "BULL", "BEAR"] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => setBiasFilter(side)}
                  className={cn(
                    "px-2.5 py-1 rounded font-semibold transition-colors",
                    biasFilter === side
                      ? side === "BULL"
                        ? "bg-emerald-600 text-white"
                        : side === "BEAR"
                          ? "bg-red-600 text-white"
                          : "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {side === "ALL" ? "All" : side === "BULL" ? "Buy Side" : "Sell Side"}
                </button>
              ))}
            </div>

            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs font-mono">
              {(["5m", "15m", "1d"] as const).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={cn(
                    "px-2.5 py-1 rounded uppercase font-semibold transition-colors",
                    timeframe === tf
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {tf}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void loadBoard(false)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs hover:bg-muted transition-colors"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Aggregate Buyers vs Sellers Ratio Progress Bar */}
        {summary && (
          <div className="pt-2 border-t border-border/60 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between text-xs font-mono tabular-nums gap-2">
              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                TOTAL BUYERS: {formatQtyCompact(summary.total_buy_qty)} ({summary.market_buy_pct}%) • {summary.bullish_count} Bullish
              </span>
              <span className="text-red-600 dark:text-red-400 font-semibold">
                {summary.bearish_count} Bearish • TOTAL SELLERS: {formatQtyCompact(summary.total_sell_qty)} ({summary.market_sell_pct}%)
              </span>
            </div>
            <div
              className={cn(
                "h-2.5 w-full rounded-full overflow-hidden flex border border-border/50",
                summary.total_buy_qty + summary.total_sell_qty > 0
                  ? "bg-red-500/30"
                  : "bg-muted/60"
              )}
            >
              {summary.total_buy_qty + summary.total_sell_qty > 0 && (
                <div
                  className="h-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${summary.market_buy_pct}%` }}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="rounded-xl border border-border bg-card p-12 text-center text-xs text-muted-foreground animate-pulse">
          Loading live Buyer vs Seller order flow &amp; Order Block zones...
        </div>
      ) : (
        /* 3-Stage OrderBlock Workspace */
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          {/* LEFT STAGE (3 cols, Sticky Scroll-Tracked): Live Mirror Buyer/Seller Flow Map + Sector Breakdown */}
          <div className="xl:col-span-3 xl:sticky xl:top-20 xl:max-h-[calc(100vh-5.5rem)] xl:overflow-y-auto space-y-4">
            <section className="rounded-xl border border-border bg-card p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <h2 className="font-semibold flex items-center gap-1.5">
                  <Activity className="h-3.5 w-3.5 text-accent" />
                  Market Divergence Flow
                </h2>
                <span
                  className={cn(
                    "px-1.5 py-0.5 rounded text-[10px] font-mono font-bold transition-colors",
                    activeHoverItem
                      ? "bg-accent/15 text-accent"
                      : activeScrollZone === "BEAR"
                        ? "bg-red-500/15 text-red-600 dark:text-red-400"
                        : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                  )}
                >
                  {activeHoverItem
                    ? activeHoverItem.symbol
                    : activeScrollZone === "BEAR"
                      ? "SELL FOCUS"
                      : "BUY FOCUS"}
                </span>
              </div>

              <svg viewBox="0 0 320 340" className="w-full h-auto rounded-lg border border-border bg-muted/20">
                {/* Active half subtle highlight synced with scroll position */}
                <rect
                  x="0"
                  y={activeScrollZone === "BULL" ? 0 : 170}
                  width="320"
                  height="170"
                  fill={activeScrollZone === "BULL" ? "rgba(16,185,129,0.06)" : "rgba(239,68,68,0.06)"}
                />
                {/* Mirror Center Zero Line */}
                <line x1="12" y1="170" x2="308" y2="170" stroke="currentColor" strokeOpacity="0.2" strokeDasharray="4 4" />
                <text
                  x="16"
                  y="20"
                  fontSize="11"
                  fontFamily="monospace"
                  fontWeight="bold"
                  fill="#10b981"
                  className="cursor-pointer"
                  opacity={activeScrollZone === "BULL" ? 1 : 0.55}
                  onClick={() => bullBandRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                >
                  ▲ BULLISH BUYERS ({bullItems.length})
                </text>
                <text
                  x="16"
                  y="330"
                  fontSize="11"
                  fontFamily="monospace"
                  fontWeight="bold"
                  fill="#ef4444"
                  className="cursor-pointer"
                  opacity={activeScrollZone === "BEAR" ? 1 : 0.55}
                  onClick={() => bearBandRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                >
                  ▼ BEARISH SELLERS ({bearItems.length})
                </text>

                {filteredItems.map((item, idx) => {
                  const series = item.flow_series.length >= 2 ? item.flow_series : [0, 0];
                  const isBull = item.bias === "BULL";
                  const isHovered = hoveredId === item.instrument_id;
                  const zoneMatch = (isBull && activeScrollZone === "BULL") || (!isBull && activeScrollZone === "BEAR");
                  const baseOpacity = zoneMatch ? 0.68 : 0.22;
                  const targetBandY = isBull
                    ? 36 + ((idx % Math.max(1, bullItems.length)) / Math.max(1, bullItems.length)) * 115
                    : 188 + ((idx % Math.max(1, bearItems.length)) / Math.max(1, bearItems.length)) * 115;

                  const pts = series.map((v, i) => {
                    const t = i / Math.max(1, series.length - 1);
                    const x = 14 + t * 290;
                    const clamped = Math.max(-5, Math.min(5, v));
                    const waveY = 170 - clamped * 16;
                    const y = 170 * (1 - t) + targetBandY * t + (waveY - 170) * 0.28 * (1 - t);
                    return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${Math.max(28, Math.min(314, y)).toFixed(1)}`;
                  });

                  return (
                    <g
                      key={item.instrument_id}
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredId(item.instrument_id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onClick={() => setSelectedItem(item)}
                    >
                      <path
                        d={pts.join(" ")}
                        fill="none"
                        stroke={isBull ? "#10b981" : "#ef4444"}
                        strokeOpacity={hoveredId ? (isHovered ? 1 : 0.14) : baseOpacity}
                        strokeWidth={isHovered ? 2.6 : zoneMatch ? 1.4 : 1.0}
                      />
                      <circle
                        cx={304}
                        cy={Math.max(28, Math.min(314, targetBandY))}
                        r={isHovered ? 4 : zoneMatch ? 2.6 : 1.8}
                        fill={isBull ? "#10b981" : "#ef4444"}
                        opacity={hoveredId ? (isHovered ? 1 : 0.2) : zoneMatch ? 0.9 : 0.35}
                      />
                    </g>
                  );
                })}
              </svg>

              {/* Sector Buyer/Seller Breadth List */}
              <div className="space-y-1.5 pt-1">
                <div className="text-[11px] font-mono text-muted-foreground uppercase">
                  Sector Imbalance (Click to Filter)
                </div>
                {(data?.sectors ?? []).map((sec) => (
                  <button
                    key={sec.sector}
                    type="button"
                    onClick={() =>
                      setSelectedSector((prev) => (prev === sec.sector ? "ALL" : sec.sector))
                    }
                    className={cn(
                      "w-full rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors flex items-center justify-between font-mono",
                      selectedSector === sec.sector
                        ? "border-accent bg-accent/10"
                        : "border-border/70 bg-background/60 hover:bg-muted/50"
                    )}
                  >
                    <span className="font-sans font-medium">{sec.sector}</span>
                    <span
                      className={cn(
                        "font-semibold",
                        sec.buy_pct >= 50
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-red-600 dark:text-red-400"
                      )}
                    >
                      {sec.buy_pct}% Buy ({sec.bullish_count}B/{sec.bearish_count}S)
                    </span>
                  </button>
                ))}
              </div>
            </section>
          </div>

          {/* RIGHT WORKSPACE (9 cols): Compact High-Conviction Strip + Screener Table / Compact Card Matrix */}
          <div className="xl:col-span-9 space-y-4">
            {/* TOP HIGH-CONVICTION SPOTLIGHT STRIP */}
            {(topBull.length > 0 || topBear.length > 0) && (
              <div ref={bullBandRef} className="rounded-xl border border-border bg-card p-3.5 space-y-2.5 scroll-mt-20">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-mono font-bold uppercase tracking-wide text-accent">
                    Top High-Conviction Flow Leaders (Click any card for OB Chart &amp; Depth)
                  </span>
                  <span className="text-[10px] font-mono text-muted-foreground">
                    Showing top {biasFilter === "ALL" ? "BUY & SELL" : biasFilter} leaders
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  {(biasFilter === "BEAR" ? [] : topBull).map((item) => (
                    <div
                      key={`spot-bull-${item.instrument_id}`}
                      onMouseEnter={() => setHoveredId(item.instrument_id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onClick={() => setSelectedItem(item)}
                      className="rounded-xl border border-emerald-500/35 hover:border-emerald-500 p-2.5 cursor-pointer transition-all space-y-2 font-mono bg-emerald-500/5"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/20 text-emerald-400 shrink-0">
                            BUY
                          </span>
                          <div className="text-xs font-bold truncate">{item.symbol}</div>
                        </div>
                        <div className="text-right tabular-nums shrink-0">
                          <div className="text-xs font-bold">{formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}</div>
                          <div className="text-[10px] font-semibold text-emerald-400">+{item.change_pct}%</div>
                        </div>
                      </div>
                      <MiniOrderBlockSparkline
                        points={item.sparkline}
                        isBull={true}
                        obLow={Number(item.ob_zone_low)}
                        obHigh={Number(item.ob_zone_high)}
                        r1={Number(item.r1)}
                        s1={Number(item.s1)}
                      />
                      <div className="flex items-center justify-between text-[10px] tabular-nums">
                        <span className="text-red-400">SL {item.s1}</span>
                        <span className="text-accent font-bold">{item.rr_ratio}R</span>
                        <span className="text-emerald-400">TGT {item.r1}</span>
                      </div>
                    </div>
                  ))}
                  {(biasFilter === "BULL" ? [] : topBear).map((item) => (
                    <div
                      key={`spot-bear-${item.instrument_id}`}
                      onMouseEnter={() => setHoveredId(item.instrument_id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onClick={() => setSelectedItem(item)}
                      className="rounded-xl border border-red-500/35 hover:border-red-500 p-2.5 cursor-pointer transition-all space-y-2 font-mono bg-red-500/5"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-red-500/20 text-red-400 shrink-0">
                            SELL
                          </span>
                          <div className="text-xs font-bold truncate">{item.symbol}</div>
                        </div>
                        <div className="text-right tabular-nums shrink-0">
                          <div className="text-xs font-bold">{formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}</div>
                          <div className="text-[10px] font-semibold text-red-400">{item.change_pct}%</div>
                        </div>
                      </div>
                      <MiniOrderBlockSparkline
                        points={item.sparkline}
                        isBull={false}
                        obLow={Number(item.ob_zone_low)}
                        obHigh={Number(item.ob_zone_high)}
                        r1={Number(item.r1)}
                        s1={Number(item.s1)}
                      />
                      <div className="flex items-center justify-between text-[10px] tabular-nums">
                        <span className="text-emerald-400">TGT {item.s1}</span>
                        <span className="text-accent font-bold">{item.rr_ratio}R</span>
                        <span className="text-red-400">SL {item.r1}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* COMPACT ALL-SHARES ORDER FLOW TERMINAL (TABLE OR PAGINATED 3-COL GRID) */}
            <div ref={bearBandRef} className="rounded-xl border border-border bg-card overflow-hidden">
              <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2 bg-muted/20">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setBiasFilter("ALL")}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-mono font-semibold transition-colors",
                      biasFilter === "ALL" ? "bg-accent text-accent-foreground" : "bg-muted/50 text-muted-foreground hover:text-foreground"
                    )}
                  >
                    All Stocks ({filteredItems.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBiasFilter("BULL")}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-mono font-semibold inline-flex items-center gap-1 transition-colors",
                      biasFilter === "BULL" ? "bg-emerald-600 text-white" : "bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20"
                    )}
                  >
                    <TrendingUp className="h-3.5 w-3.5" />
                    Bullish Buyers ({bullItems.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBiasFilter("BEAR")}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-mono font-semibold inline-flex items-center gap-1 transition-colors",
                      biasFilter === "BEAR" ? "bg-red-600 text-white" : "bg-red-500/10 text-red-400 hover:bg-red-500/20"
                    )}
                  >
                    <TrendingDown className="h-3.5 w-3.5" />
                    Bearish Sellers ({bearItems.length})
                  </button>
                </div>
                <span className="text-[11px] font-mono text-muted-foreground">
                  Page {safePage} / {totalPages} • Showing {pagedItems.length} of {sideScopedItems.length}
                </span>
              </div>

              {sideScopedItems.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted-foreground">
                  No stocks match current filters. Type any symbol in search above to inspect live Order Flow &amp; Zones.
                </div>
              ) : layoutMode === "table" ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-muted/40 text-muted-foreground font-mono text-[10px] uppercase">
                      <tr>
                        <th className="px-3 py-2.5">#</th>
                        <th className="px-3 py-2.5">Symbol / Sector</th>
                        <th className="px-3 py-2.5 text-right">LTP / Chg</th>
                        <th className="px-3 py-2.5 min-w-[180px]">Buyers vs Sellers Pressure</th>
                        <th className="px-3 py-2.5">Build-Up</th>
                        <th className="px-3 py-2.5 text-right">VWAP</th>
                        <th className="px-3 py-2.5 text-right">OB Zone &amp; Status</th>
                        <th className="px-3 py-2.5 text-right">S1 / R1</th>
                        <th className="px-3 py-2.5 text-right">Conv</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border font-mono tabular-nums">
                      {pagedItems.map((item) => {
                        const isBull = item.bias === "BULL";
                        const pos = Number(item.change_pct) >= 0;
                        return (
                          <tr
                            key={item.instrument_id}
                            onMouseEnter={() => setHoveredId(item.instrument_id)}
                            onMouseLeave={() => setHoveredId(null)}
                            onClick={() => setSelectedItem(item)}
                            className={cn(
                              "cursor-pointer transition-colors",
                              hoveredId === item.instrument_id ? "bg-accent/10" : "hover:bg-muted/40"
                            )}
                          >
                            <td className="px-3 py-2.5 text-muted-foreground">{item.rank}</td>
                            <td className="px-3 py-2.5">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    "h-2 w-2 rounded-full shrink-0",
                                    isBull ? "bg-emerald-500" : "bg-red-500"
                                  )}
                                />
                                <span className="font-bold text-foreground">{item.symbol}</span>
                              </div>
                              <div className="text-[10px] font-sans text-muted-foreground">{item.sector}</div>
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <div className="font-bold">{formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}</div>
                              <div className={cn("text-[10px]", pos ? "text-emerald-400" : "text-red-400")}>
                                {pos ? "+" : ""}
                                {item.change_pct}%
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="flex justify-between text-[10px] mb-1">
                                <span className="text-emerald-400 font-semibold">
                                  {item.buy_pct}% ({formatQtyCompact(item.total_buy_qty)})
                                </span>
                                <span className="text-red-400 font-semibold">
                                  {item.sell_pct}% ({formatQtyCompact(item.total_sell_qty)})
                                </span>
                              </div>
                              <div className="h-1.5 w-full rounded-full overflow-hidden bg-red-500/35 flex">
                                <div className="h-full bg-emerald-500" style={{ width: `${item.buy_pct}%` }} />
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              <span
                                className={cn(
                                  "px-1.5 py-0.5 rounded text-[10px] font-semibold",
                                  isBull ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"
                                )}
                              >
                                {item.buildup_type}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-right text-sky-400">
                              {formatCurrencyPrice(item.vwap, item.currency === "USD" ? "USD" : "INR")}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <div className="text-[11px]">{item.ob_zone_low}–{item.ob_zone_high}</div>
                              <div className="text-[10px] text-accent">{item.ob_status}</div>
                            </td>
                            <td className="px-3 py-2.5 text-right text-[11px]">
                              <span className="text-red-400">{item.s1}</span> / <span className="text-emerald-400">{item.r1}</span>
                            </td>
                            <td className="px-3 py-2.5 text-right font-bold text-accent">
                              {item.conviction_score}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {pagedItems.map((item) => {
                    const isBull = item.bias === "BULL";
                    return (
                      <div
                        key={item.instrument_id}
                        onMouseEnter={() => setHoveredId(item.instrument_id)}
                        onMouseLeave={() => setHoveredId(null)}
                        onClick={() => setSelectedItem(item)}
                        className={cn(
                          "rounded-lg border p-2.5 cursor-pointer transition-all space-y-2 font-mono",
                          hoveredId === item.instrument_id
                            ? isBull
                              ? "border-emerald-500 bg-emerald-500/15"
                              : "border-red-500 bg-red-500/15"
                            : isBull
                              ? "border-emerald-500/25 bg-emerald-500/5 hover:border-emerald-500/60"
                              : "border-red-500/25 bg-red-500/5 hover:border-red-500/60"
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-bold flex items-center gap-1.5">
                              <span>{item.symbol}</span>
                              <span
                                className={cn(
                                  "text-[10px] px-1 py-0.5 rounded",
                                  isBull ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"
                                )}
                              >
                                #{item.rank}
                              </span>
                            </div>
                            <div className="text-[10px] font-sans text-muted-foreground truncate max-w-[140px]">
                              {item.buildup_type}
                            </div>
                          </div>
                          <div className="text-right tabular-nums">
                            <div className="text-xs font-bold">{formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}</div>
                            <div className={cn("text-[10px] font-semibold", Number(item.change_pct) >= 0 ? "text-emerald-400" : "text-red-400")}>
                              {Number(item.change_pct) >= 0 ? "+" : ""}
                              {item.change_pct}%
                            </div>
                          </div>
                        </div>
                        <div className="space-y-1">
                          <div className="flex justify-between text-[10px] tabular-nums">
                            <span className="text-emerald-400 font-semibold">B: {item.buy_pct}% ({formatQtyCompact(item.total_buy_qty)})</span>
                            <span className="text-red-400 font-semibold">S: {item.sell_pct}% ({formatQtyCompact(item.total_sell_qty)})</span>
                          </div>
                          <div className="h-1.5 rounded-full overflow-hidden bg-red-500/30 flex">
                            <div className="h-full bg-emerald-500" style={{ width: `${item.buy_pct}%` }} />
                          </div>
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                          <span>VWAP {item.vwap}</span>
                          <span>OB: {item.ob_status}</span>
                          <span>Conv {item.conviction_score}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Pagination Controls */}
              {totalPages > 1 && (
                <div className="px-4 py-2.5 border-t border-border flex items-center justify-between text-xs font-mono">
                  <span className="text-muted-foreground">
                    {sideScopedItems.length} stocks across {(data?.sectors ?? []).length} sectors
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-muted"
                    >
                      Prev
                    </button>
                    {Array.from({ length: totalPages }, (_, i) => i + 1).map((pNum) => (
                      <button
                        key={pNum}
                        type="button"
                        onClick={() => setPage(pNum)}
                        className={cn(
                          "px-2.5 py-1 rounded border",
                          pNum === safePage
                            ? "border-accent bg-accent/15 text-accent font-bold"
                            : "border-border hover:bg-muted text-muted-foreground"
                        )}
                      >
                        {pNum}
                      </button>
                    ))}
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
              )}
            </div>
          </div>
        </div>
      )}

      {/* Full Unlocked Stock Order-Block & Depth Inspection Modal */}
      {selectedItem && (
        <ModalPortal isOpen={!!selectedItem} onClose={() => setSelectedItem(null)}>
          <div
            className="fixed inset-0 z-[100] bg-black/55 backdrop-blur-md flex items-center justify-center p-3 sm:p-5"
            onClick={(e) => {
              if (e.target === e.currentTarget) setSelectedItem(null);
            }}
          >
            <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto rounded-2xl border border-amber-500/25 bg-card/95 backdrop-blur-xl shadow-[0_0_50px_-12px_rgba(212,175,55,0.28)] p-5 space-y-4 mw-modal-enter">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-lg font-bold font-mono">{selectedItem.canonical_code}</h3>
                  <span
                    className={cn(
                      "px-2 py-0.5 rounded text-xs font-mono font-bold",
                      selectedItem.bias === "BULL"
                        ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-400"
                        : "bg-red-500/20 text-red-600 dark:text-red-400"
                    )}
                  >
                    {selectedItem.bias} • {selectedItem.buildup_type}
                  </span>
                  <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-muted text-muted-foreground">
                    Rank #{selectedItem.rank} • Conv {selectedItem.conviction_score}/100
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {selectedItem.company_name} • Sector: {selectedItem.sector}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedItem(null)}
                className="p-1.5 rounded-lg border border-border hover:bg-muted"
                aria-label="Close Order Block detail"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Key OrderBlock Metrics Matrix */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
              <div className="rounded-lg border border-border p-2.5">
                <div className="text-[10px] text-muted-foreground">LTP &amp; CHANGE</div>
                <div className="font-bold text-sm mt-0.5">
                  {formatCurrencyPrice(selectedItem.last_price, "INR")} ({selectedItem.change_pct}%)
                </div>
              </div>
              <div className="rounded-lg border border-border p-2.5">
                <div className="text-[10px] text-muted-foreground">BUYERS vs SELLERS</div>
                <div className="font-bold text-sm mt-0.5 text-emerald-700 dark:text-emerald-400">
                  {selectedItem.buy_pct}% B / {selectedItem.sell_pct}% S
                </div>
              </div>
              <div className="rounded-lg border border-border p-2.5">
                <div className="text-[10px] text-muted-foreground">VWAP / OB ZONE</div>
                <div className="font-bold text-sm mt-0.5">
                  ₹{selectedItem.vwap} • {selectedItem.ob_status}
                </div>
              </div>
              <div className="rounded-lg border border-border p-2.5">
                <div className="text-[10px] text-muted-foreground">FUTURES OI / R:R</div>
                <div className="font-bold text-sm mt-0.5">
                  {selectedItem.futures_oi ? formatQtyCompact(selectedItem.futures_oi) : "Spot Flow"} • {selectedItem.rr_ratio}R
                </div>
              </div>
            </div>

            <DetailedOrderBlockSvg item={selectedItem} />

            {/* Live 5-Level AngelOne Bid vs Ask Order Book Depth */}
            {(selectedItem.depth_buy.length > 0 || selectedItem.depth_sell.length > 0) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono tabular-nums">
                <div className="rounded-lg border border-emerald-500/25 p-2.5 space-y-1">
                  <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                    Top 5 Bid Depth (Buyers: {formatQtyCompact(selectedItem.total_buy_qty)})
                  </div>
                  {selectedItem.depth_buy.map((b, i) => (
                    <div key={i} className="flex justify-between text-[11px]">
                      <span>₹{b.price}</span>
                      <span>Qty {b.quantity.toLocaleString("en-IN")}</span>
                      <span className="text-muted-foreground">{b.orders} ord</span>
                    </div>
                  ))}
                </div>
                <div className="rounded-lg border border-red-500/25 p-2.5 space-y-1">
                  <div className="text-[11px] font-bold text-red-600 dark:text-red-400">
                    Top 5 Ask Depth (Sellers: {formatQtyCompact(selectedItem.total_sell_qty)})
                  </div>
                  {selectedItem.depth_sell.map((s, i) => (
                    <div key={i} className="flex justify-between text-[11px]">
                      <span>₹{s.price}</span>
                      <span>Qty {s.quantity.toLocaleString("en-IN")}</span>
                      <span className="text-muted-foreground">{s.orders} ord</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-lg bg-muted/40 border border-border p-3 text-xs flex flex-wrap items-center justify-between gap-3">
              <span className="text-muted-foreground">{selectedItem.rule_summary}</span>
              {onInspectSymbol && (
                <button
                  type="button"
                  onClick={() => {
                    const sym = selectedItem.symbol;
                    setSelectedItem(null);
                    onInspectSymbol(sym);
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-accent text-accent-foreground font-semibold hover:opacity-90"
                >
                  Open Full Candlestick &amp; EMA Chart
                </button>
              )}
            </div>
          </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
}
