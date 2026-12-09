"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  History,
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
  fetchMarketOrderBlocksHistory,
  searchInstruments,
  type InstrumentSummary,
  type OrderBlockBoardResponse,
  type OrderBlockHistoryDay,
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
  const [divergenceMode, setDivergenceMode] = useState<"ladder" | "scatter">("ladder");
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
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyDays, setHistoryDays] = useState<OrderBlockHistoryDay[]>([]);
  const [selectedHistoryDate, setSelectedHistoryDate] = useState<string | null>(null);
  const [pinnedItems, setPinnedItems] = useState<OrderBlockItem[]>([]);
  const [catalogHits, setCatalogHits] = useState<InstrumentSummary[]>([]);
  const [catalogDropdownOpen, setCatalogDropdownOpen] = useState(false);
  const [inspectingId, setInspectingId] = useState<string | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);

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

  const openHistoryModal = useCallback(async () => {
    setHistoryOpen(true);
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await fetchMarketOrderBlocksHistory(effectiveMarket, timeframe, 7);
      setHistoryDays(res.days);
      if (res.days.length > 0) {
        setSelectedHistoryDate((prev) =>
          prev && res.days.some((d) => d.session_date === prev) ? prev : res.days[0].session_date
        );
      } else {
        setSelectedHistoryDate(null);
      }
    } catch (err: unknown) {
      setHistoryError(
        err instanceof Error ? err.message : "Failed to load Previous Days' high-conviction lists."
      );
    } finally {
      setHistoryLoading(false);
    }
  }, [effectiveMarket, timeframe]);

  useEffect(() => {
    if (historyOpen) {
      void openHistoryModal();
    }
  }, [effectiveMarket, timeframe, historyOpen, openHistoryModal]);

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
  const topBull = useMemo(() => bullItems.slice(0, 4), [bullItems]);
  const topBear = useMemo(() => bearItems.slice(0, 4), [bearItems]);
  const buySectors = useMemo(
    () => (data?.sectors ?? []).filter((s) => s.buy_pct >= 50).sort((a, b) => b.buy_pct - a.buy_pct),
    [data]
  );
  const sellSectors = useMemo(
    () => (data?.sectors ?? []).filter((s) => s.buy_pct < 50).sort((a, b) => a.buy_pct - b.buy_pct),
    [data]
  );
  const divergenceBullRows = useMemo(() => bullItems.slice(0, 7), [bullItems]);
  const divergenceBearRows = useMemo(() => bearItems.slice(0, 7), [bearItems]);
  const activeHistoryDay = useMemo(
    () => historyDays.find((d) => d.session_date === selectedHistoryDate) ?? historyDays[0] ?? null,
    [historyDays, selectedHistoryDate]
  );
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
              onClick={() => void openHistoryModal()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-semibold text-amber-600 dark:text-amber-300 hover:bg-amber-500/20 transition-colors"
              title="View Previous Days' Top High-Conviction Stock Lists"
            >
              <History className="h-3.5 w-3.5" />
              <span>History</span>
            </button>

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
          {/* LEFT STAGE (3 cols, Sticky Scroll-Tracked): Market Divergence Flow + Buy/Sell Sector Bubbles */}
          <div className="xl:col-span-3 xl:sticky xl:top-20 xl:max-h-[calc(100vh-5.5rem)] xl:overflow-y-auto space-y-4">
            <section className="rounded-xl border border-border bg-card p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <h2 className="font-semibold flex items-center gap-1.5">
                  <Activity className="h-3.5 w-3.5 text-accent" />
                  Market Divergence Flow
                </h2>
                <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-[10px] font-mono">
                  <button
                    type="button"
                    onClick={() => setDivergenceMode("ladder")}
                    className={cn(
                      "px-1.5 py-0.5 rounded font-semibold transition-colors",
                      divergenceMode === "ladder"
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    Tug-of-War
                  </button>
                  <button
                    type="button"
                    onClick={() => setDivergenceMode("scatter")}
                    className={cn(
                      "px-1.5 py-0.5 rounded font-semibold transition-colors",
                      divergenceMode === "scatter"
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    Quadrant
                  </button>
                </div>
              </div>

              {divergenceMode === "ladder" ? (
                <div className="rounded-lg border border-border/80 bg-muted/20 p-2.5 space-y-2">
                  <div className="flex items-center justify-between text-[10px] font-mono font-bold">
                    <span className="text-red-500 dark:text-red-400">◀ SELLERS ({bearItems.length})</span>
                    <span className="text-muted-foreground">50% MID</span>
                    <span className="text-emerald-600 dark:text-emerald-400">BUYERS ({bullItems.length}) ▶</span>
                  </div>
                  <div className="space-y-1.5">
                    {Array.from(
                      { length: Math.max(divergenceBearRows.length, divergenceBullRows.length, 1) },
                      (_, rowIdx) => {
                        const bear = divergenceBearRows[rowIdx];
                        const bull = divergenceBullRows[rowIdx];
                        const bearStrength = bear ? Math.min(100, Math.max(14, (bear.sell_pct - 50) * 3.2 + 18)) : 0;
                        const bullStrength = bull ? Math.min(100, Math.max(14, (bull.buy_pct - 50) * 3.2 + 18)) : 0;
                        return (
                          <div key={`div-row-${rowIdx}`} className="grid grid-cols-2 gap-1.5 items-center text-[10px] font-mono">
                            {/* Left: Bearish Sell Pressure */}
                            {bear ? (
                              <button
                                type="button"
                                onMouseEnter={() => setHoveredId(bear.instrument_id)}
                                onMouseLeave={() => setHoveredId(null)}
                                onClick={() => setSelectedItem(bear)}
                                title={`${bear.symbol}: ${bear.sell_pct}% Sell • Conv ${bear.conviction_score}`}
                                className={cn(
                                  "group relative flex items-center justify-end gap-1 rounded px-1.5 py-1 overflow-hidden border transition-all text-right",
                                  hoveredId === bear.instrument_id
                                    ? "border-red-500 bg-red-500/20"
                                    : "border-red-500/20 bg-red-500/5 hover:border-red-500/60"
                                )}
                              >
                                <div
                                  className="absolute right-0 top-0 bottom-0 bg-red-500/20 transition-all"
                                  style={{ width: `${bearStrength}%` }}
                                />
                                <span className="relative z-10 text-red-500 dark:text-red-400 font-semibold tabular-nums">
                                  {bear.sell_pct}%
                                </span>
                                <span className="relative z-10 font-bold text-foreground truncate max-w-[68px]">
                                  {bear.symbol}
                                </span>
                              </button>
                            ) : (
                              <div className="h-6 rounded border border-dashed border-border/40 bg-muted/10" />
                            )}

                            {/* Right: Bullish Buy Pressure */}
                            {bull ? (
                              <button
                                type="button"
                                onMouseEnter={() => setHoveredId(bull.instrument_id)}
                                onMouseLeave={() => setHoveredId(null)}
                                onClick={() => setSelectedItem(bull)}
                                title={`${bull.symbol}: ${bull.buy_pct}% Buy • Conv ${bull.conviction_score}`}
                                className={cn(
                                  "group relative flex items-center justify-start gap-1 rounded px-1.5 py-1 overflow-hidden border transition-all text-left",
                                  hoveredId === bull.instrument_id
                                    ? "border-emerald-500 bg-emerald-500/20"
                                    : "border-emerald-500/20 bg-emerald-500/5 hover:border-emerald-500/60"
                                )}
                              >
                                <div
                                  className="absolute left-0 top-0 bottom-0 bg-emerald-500/20 transition-all"
                                  style={{ width: `${bullStrength}%` }}
                                />
                                <span className="relative z-10 font-bold text-foreground truncate max-w-[68px]">
                                  {bull.symbol}
                                </span>
                                <span className="relative z-10 text-emerald-600 dark:text-emerald-400 font-semibold tabular-nums">
                                  {bull.buy_pct}%
                                </span>
                              </button>
                            ) : (
                              <div className="h-6 rounded border border-dashed border-border/40 bg-muted/10" />
                            )}
                          </div>
                        );
                      }
                    )}
                  </div>
                  <div className="flex items-center justify-between pt-1 border-t border-border/50 text-[10px] font-mono text-muted-foreground">
                    <span>Click any ticker to inspect OB &amp; Depth</span>
                    {activeHoverItem && (
                      <span className="text-accent font-bold">
                        {activeHoverItem.symbol} ({activeHoverItem.conviction_score})
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <svg viewBox="0 0 320 250" className="w-full h-auto rounded-lg border border-border bg-muted/20">
                  {/* Quadrants: Left = Sell, Right = Buy, Top = High Conviction */}
                  <rect x="0" y="0" width="160" height="250" fill="rgba(239,68,68,0.04)" />
                  <rect x="160" y="0" width="160" height="250" fill="rgba(16,185,129,0.04)" />
                  <line x1="160" y1="16" x2="160" y2="232" stroke="currentColor" strokeOpacity="0.25" strokeDasharray="4 4" />
                  <line x1="14" y1="125" x2="306" y2="125" stroke="currentColor" strokeOpacity="0.15" strokeDasharray="3 3" />
                  <text x="12" y="14" fontSize="9.5" fontFamily="monospace" fontWeight="bold" fill="#ef4444">
                    ◀ SELL EDGE
                  </text>
                  <text x="242" y="14" fontSize="9.5" fontFamily="monospace" fontWeight="bold" fill="#10b981">
                    BUY EDGE ▶
                  </text>
                  <text x="132" y="244" fontSize="9" fontFamily="monospace" fill="currentColor" fillOpacity="0.55">
                    50% BALANCE
                  </text>
                  {filteredItems.map((item) => {
                    const isBull = item.bias === "BULL";
                    const isHovered = hoveredId === item.instrument_id;
                    const clampedBuy = Math.max(15, Math.min(85, item.buy_pct));
                    const x = 16 + ((clampedBuy - 15) / 70) * 288;
                    const y = 224 - ((Math.max(15, Math.min(99, item.conviction_score)) - 15) / 84) * 194;
                    const radius = isHovered ? 7.5 : Math.max(3.5, Math.min(6.5, 3 + Math.abs(item.buy_pct - 50) * 0.14));
                    const showLabel =
                      isHovered ||
                      topBull.slice(0, 3).some((b) => b.instrument_id === item.instrument_id) ||
                      topBear.slice(0, 3).some((b) => b.instrument_id === item.instrument_id);
                    return (
                      <g
                        key={`quad-${item.instrument_id}`}
                        className="cursor-pointer"
                        onMouseEnter={() => setHoveredId(item.instrument_id)}
                        onMouseLeave={() => setHoveredId(null)}
                        onClick={() => setSelectedItem(item)}
                      >
                        <circle
                          cx={x}
                          cy={y}
                          r={radius}
                          fill={isBull ? "#10b981" : "#ef4444"}
                          fillOpacity={hoveredId ? (isHovered ? 0.95 : 0.25) : 0.72}
                          stroke={isHovered ? "#f59e0b" : isBull ? "#34d399" : "#f87171"}
                          strokeWidth={isHovered ? 1.8 : 0.8}
                        />
                        {showLabel && (
                          <text
                            x={Math.min(266, Math.max(16, x + radius + 3))}
                            y={Math.max(24, y + 3)}
                            fontSize="9"
                            fontFamily="monospace"
                            fontWeight="bold"
                            fill="currentColor"
                          >
                            {item.symbol}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              )}

              {/* Sector Buyer & Seller Bubbles */}
              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-muted-foreground uppercase">
                    Sector Buy &amp; Sell Bubbles
                  </span>
                  {selectedSector !== "ALL" && (
                    <button
                      type="button"
                      onClick={() => setSelectedSector("ALL")}
                      className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[10px] font-mono font-semibold hover:bg-accent/25"
                    >
                      Clear: {selectedSector} ×
                    </button>
                  )}
                </div>

                {/* Buyers Sector Bubbles (Green) */}
                {buySectors.length > 0 && (
                  <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[10px] font-mono font-bold text-emerald-600 dark:text-emerald-400">
                      <span>▲ BUYERS SECTORS ({buySectors.length})</span>
                      <span>Click to filter</span>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {buySectors.map((sec) => {
                        const strength = Math.max(0, sec.buy_pct - 50);
                        const sizePx = Math.round(Math.min(92, Math.max(66, 66 + strength * 1.4)));
                        const active = selectedSector === sec.sector;
                        return (
                          <button
                            key={`buy-sec-${sec.sector}`}
                            type="button"
                            onClick={() =>
                              setSelectedSector((prev) => (prev === sec.sector ? "ALL" : sec.sector))
                            }
                            style={{ width: sizePx, height: sizePx }}
                            title={`${sec.sector}: ${sec.buy_pct}% Buy (${sec.bullish_count}B / ${sec.bearish_count}S)`}
                            className={cn(
                              "rounded-full border flex flex-col items-center justify-center p-1.5 text-center transition-all shrink-0 shadow-sm",
                              active
                                ? "border-amber-400 bg-emerald-500/30 ring-2 ring-amber-400/60 scale-105"
                                : "border-emerald-500/45 bg-emerald-500/15 hover:bg-emerald-500/25 hover:scale-105"
                            )}
                          >
                            <span className="text-[10px] font-semibold leading-tight line-clamp-1 max-w-[92%] text-foreground">
                              {sec.sector}
                            </span>
                            <span className="text-[11px] font-mono font-bold text-emerald-700 dark:text-emerald-300 leading-tight mt-0.5">
                              {sec.buy_pct}% Buy
                            </span>
                            <span className="text-[9px] font-mono text-muted-foreground leading-none mt-0.5">
                              {sec.bullish_count}B/{sec.bearish_count}S
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Sellers Sector Bubbles (Red) */}
                {sellSectors.length > 0 && (
                  <div className="rounded-lg border border-red-500/20 bg-red-500/5 p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[10px] font-mono font-bold text-red-600 dark:text-red-400">
                      <span>▼ SELLERS SECTORS ({sellSectors.length})</span>
                      <span>Click to filter</span>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {sellSectors.map((sec) => {
                        const sellPct = Math.round((100 - sec.buy_pct) * 10) / 10;
                        const strength = Math.max(0, sellPct - 50);
                        const sizePx = Math.round(Math.min(92, Math.max(66, 66 + strength * 1.4)));
                        const active = selectedSector === sec.sector;
                        return (
                          <button
                            key={`sell-sec-${sec.sector}`}
                            type="button"
                            onClick={() =>
                              setSelectedSector((prev) => (prev === sec.sector ? "ALL" : sec.sector))
                            }
                            style={{ width: sizePx, height: sizePx }}
                            title={`${sec.sector}: ${sellPct}% Sell (${sec.bullish_count}B / ${sec.bearish_count}S)`}
                            className={cn(
                              "rounded-full border flex flex-col items-center justify-center p-1.5 text-center transition-all shrink-0 shadow-sm",
                              active
                                ? "border-amber-400 bg-red-500/30 ring-2 ring-amber-400/60 scale-105"
                                : "border-red-500/45 bg-red-500/15 hover:bg-red-500/25 hover:scale-105"
                            )}
                          >
                            <span className="text-[10px] font-semibold leading-tight line-clamp-1 max-w-[92%] text-foreground">
                              {sec.sector}
                            </span>
                            <span className="text-[11px] font-mono font-bold text-red-600 dark:text-red-300 leading-tight mt-0.5">
                              {sellPct}% Sell
                            </span>
                            <span className="text-[9px] font-mono text-muted-foreground leading-none mt-0.5">
                              {sec.bullish_count}B/{sec.bearish_count}S
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* RIGHT WORKSPACE (9 cols): Compact High-Conviction 4 Buyers + 4 Sellers Strip + Screener Table / Compact Card Matrix */}
          <div className="xl:col-span-9 space-y-4">
            {/* TOP HIGH-CONVICTION SPOTLIGHT STRIP (4 BUYERS + 4 BEARISH) */}
            {(topBull.length > 0 || topBear.length > 0) && (
              <div className="rounded-xl border border-border bg-card p-3.5 space-y-3 scroll-mt-20">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-mono font-bold uppercase tracking-wide text-accent">
                    Top High-Conviction Flow Leaders (Click any card for OB Chart &amp; Depth)
                  </span>
                  <span className="text-[10px] font-mono text-muted-foreground">
                    Up to 4 Buyers &amp; 4 Bearish Leaders
                  </span>
                </div>

                {biasFilter !== "BEAR" && topBull.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[10px] font-mono font-bold text-emerald-600 dark:text-emerald-400">
                      <span>▲ TOP BULLISH BUYERS ({topBull.length})</span>
                      <span>CONVICTION &amp; IMBALANCE LEADERS</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {topBull.map((item) => (
                        <div
                          key={`spot-bull-${item.instrument_id}`}
                          onMouseEnter={() => setHoveredId(item.instrument_id)}
                          onMouseLeave={() => setHoveredId(null)}
                          onClick={() => setSelectedItem(item)}
                          className={cn(
                            "rounded-xl border p-2.5 cursor-pointer transition-all space-y-2 font-mono bg-emerald-500/5",
                            hoveredId === item.instrument_id
                              ? "border-emerald-400 bg-emerald-500/15"
                              : "border-emerald-500/35 hover:border-emerald-500"
                          )}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1 min-w-0">
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 shrink-0">
                                BUY
                              </span>
                              <div className="text-xs font-bold truncate">{item.symbol}</div>
                            </div>
                            <div className="text-right tabular-nums shrink-0">
                              <div className="text-xs font-bold">{formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}</div>
                              <div className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                                {Number(item.change_pct) >= 0 ? "+" : ""}
                                {item.change_pct}%
                              </div>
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
                          <div className="space-y-1 text-[10px] tabular-nums">
                            <div className="flex items-center justify-between">
                              <span className="text-sky-500 dark:text-sky-400">
                                E {formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}
                              </span>
                              <span className="text-red-500 dark:text-red-400">SL {item.s1}</span>
                              <span className="text-emerald-600 dark:text-emerald-400">TG {item.r1}</span>
                            </div>
                            <div className="flex items-center justify-between text-[9px] text-muted-foreground">
                              <span className="text-accent font-bold">{item.buy_pct}% B • {item.rr_ratio}R</span>
                              <span className="text-amber-500 dark:text-amber-300">Exit @ {item.r1} / SL {item.s1}</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {biasFilter !== "BULL" && topBear.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[10px] font-mono font-bold text-red-600 dark:text-red-400">
                      <span>▼ TOP BEARISH SELLERS ({topBear.length})</span>
                      <span>DISTRIBUTION &amp; SELL LEADERS</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {topBear.map((item) => (
                        <div
                          key={`spot-bear-${item.instrument_id}`}
                          onMouseEnter={() => setHoveredId(item.instrument_id)}
                          onMouseLeave={() => setHoveredId(null)}
                          onClick={() => setSelectedItem(item)}
                          className={cn(
                            "rounded-xl border p-2.5 cursor-pointer transition-all space-y-2 font-mono bg-red-500/5",
                            hoveredId === item.instrument_id
                              ? "border-red-400 bg-red-500/15"
                              : "border-red-500/35 hover:border-red-500"
                          )}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1 min-w-0">
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-red-500/20 text-red-600 dark:text-red-400 shrink-0">
                                SELL
                              </span>
                              <div className="text-xs font-bold truncate">{item.symbol}</div>
                            </div>
                            <div className="text-right tabular-nums shrink-0">
                              <div className="text-xs font-bold">{formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}</div>
                              <div className="text-[10px] font-semibold text-red-600 dark:text-red-400">
                                {Number(item.change_pct) >= 0 ? "+" : ""}
                                {item.change_pct}%
                              </div>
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
                          <div className="space-y-1 text-[10px] tabular-nums">
                            <div className="flex items-center justify-between">
                              <span className="text-sky-500 dark:text-sky-400">
                                E {formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}
                              </span>
                              <span className="text-red-500 dark:text-red-400">SL {item.r1}</span>
                              <span className="text-emerald-600 dark:text-emerald-400">TG {item.s1}</span>
                            </div>
                            <div className="flex items-center justify-between text-[9px] text-muted-foreground">
                              <span className="text-accent font-bold">{item.sell_pct}% S • {item.rr_ratio}R</span>
                              <span className="text-amber-500 dark:text-amber-300">Exit @ {item.s1} / SL {item.r1}</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* COMPACT ALL-SHARES ORDER FLOW TERMINAL (TABLE OR PAGINATED 3-COL GRID) */}
            <div className="rounded-xl border border-border bg-card overflow-hidden">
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
                        <th className="px-3 py-2.5 text-right">Entry / SL</th>
                        <th className="px-3 py-2.5 text-right">Target / Exit</th>
                        <th className="px-3 py-2.5 text-right">Conv</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border font-mono tabular-nums">
                      {pagedItems.map((item) => {
                        const isBull = item.bias === "BULL";
                        const pos = Number(item.change_pct) >= 0;
                        const ccy = item.currency === "USD" ? "USD" : "INR";
                        const slVal = isBull ? Number(item.s1) : Number(item.r1);
                        const tgVal = isBull ? Number(item.r1) : Number(item.s1);
                        const hasPlan = Number(item.last_price) > 0 && slVal > 0 && tgVal > 0;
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
                            <td className="px-3 py-2.5 text-right text-[11px] tabular-nums">
                              {hasPlan ? (
                                <>
                                  <div className="text-sky-400">{formatCurrencyPrice(item.last_price, ccy)}</div>
                                  <div className="text-[10px] text-red-400">SL {formatCurrencyPrice(slVal, ccy)}</div>
                                </>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right text-[11px] tabular-nums">
                              {hasPlan ? (
                                <>
                                  <div className="text-emerald-400">{formatCurrencyPrice(tgVal, ccy)}</div>
                                  <div className="text-[10px] text-amber-300/90">
                                    Exit @ TG / SL ({item.rr_ratio}R)
                                  </div>
                                </>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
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
                        {Number(item.last_price) > 0 && Number(item.s1) > 0 && Number(item.r1) > 0 && (
                          <div className="pt-1 border-t border-border/50 flex items-center justify-between text-[10px] tabular-nums">
                            <span className="text-sky-400">E {formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}</span>
                            <span className="text-red-400">SL {isBull ? item.s1 : item.r1}</span>
                            <span className="text-emerald-400">TG {isBull ? item.r1 : item.s1}</span>
                            <span className="text-amber-300/90">{item.rr_ratio}R</span>
                          </div>
                        )}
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

      {/* Previous Days' Top High-Conviction Stock Lists History Modal */}
      {historyOpen && (
        <ModalPortal isOpen={historyOpen} onClose={() => setHistoryOpen(false)}>
          <div
            className="fixed inset-0 z-[95] bg-black/60 backdrop-blur-md flex items-center justify-center p-3 sm:p-5"
            onClick={(e) => {
              if (e.target === e.currentTarget) setHistoryOpen(false);
            }}
          >
            <div className="w-full max-w-5xl max-h-[92vh] overflow-y-auto rounded-2xl border border-amber-500/25 bg-card/95 backdrop-blur-xl shadow-[0_0_50px_-12px_rgba(212,175,55,0.28)] p-5 space-y-4 mw-modal-enter">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <History className="h-5 w-5 text-accent" />
                    <h3 className="text-lg font-bold tracking-tight">
                      Previous Days&apos; High-Conviction Stock Lists
                    </h3>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-accent/15 text-accent uppercase">
                      {effectiveMarket} • {timeframe}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Review top High-Conviction Buyer &amp; Seller leaders from prior trading sessions. Click any stock to inspect its Order Block chart &amp; pivots.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setHistoryOpen(false)}
                  className="p-1.5 rounded-lg border border-border hover:bg-muted"
                  aria-label="Close History modal"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {historyLoading ? (
                <div className="py-12 text-center text-xs text-muted-foreground animate-pulse font-mono">
                  Loading Previous Days&apos; Order Flow snapshots &amp; top High-Conviction winners...
                </div>
              ) : historyError ? (
                <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-xs text-red-500 dark:text-red-400">
                  {historyError}
                </div>
              ) : historyDays.length === 0 ? (
                <div className="rounded-xl border border-border bg-muted/20 p-8 text-center text-xs text-muted-foreground">
                  No previous trading sessions found yet for {effectiveMarket} ({timeframe}). Historical sessions appear automatically as market data bars load.
                </div>
              ) : (
                <>
                  {/* Session Date Pills */}
                  <div className="flex flex-wrap gap-2 pb-1">
                    {historyDays.map((day) => {
                      const isSelected = activeHistoryDay?.session_date === day.session_date;
                      const formattedDate = new Date(`${day.session_date}T00:00:00`).toLocaleDateString("en-IN", {
                        weekday: "short",
                        day: "2-digit",
                        month: "short",
                      });
                      const isBullDom = (day.summary?.market_buy_pct ?? 50) >= 50;
                      return (
                        <button
                          key={day.session_date}
                          type="button"
                          onClick={() => setSelectedHistoryDate(day.session_date)}
                          className={cn(
                            "rounded-xl border px-3 py-2 text-left transition-all font-mono",
                            isSelected
                              ? "border-accent bg-accent/15 shadow-sm"
                              : "border-border bg-background/60 hover:bg-muted/50"
                          )}
                        >
                          <div className="text-xs font-bold text-foreground">{formattedDate}</div>
                          <div className="text-[10px] flex items-center gap-1.5 mt-0.5">
                            <span
                              className={cn(
                                "font-semibold",
                                isBullDom ? "text-emerald-600 dark:text-emerald-400" : "text-red-500 dark:text-red-400"
                              )}
                            >
                              {isBullDom
                                ? `${day.summary?.market_buy_pct ?? 50}% Buy`
                                : `${day.summary?.market_sell_pct ?? 50}% Sell`}
                            </span>
                            <span className="text-muted-foreground">
                              • {day.summary?.total_stocks ?? 0} stocks
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {activeHistoryDay && (
                    <div className="space-y-4">
                      {/* Day Summary Strip */}
                      <div className="rounded-xl border border-border bg-muted/20 p-3 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-foreground">
                            Session {activeHistoryDay.session_date}
                          </span>
                          <span
                            className={cn(
                              "px-2 py-0.5 rounded-full text-[10px] font-bold",
                              (activeHistoryDay.summary?.market_buy_pct ?? 50) >= 50
                                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                : "bg-red-500/15 text-red-600 dark:text-red-400"
                            )}
                          >
                            {activeHistoryDay.summary?.sentiment_label}
                          </span>
                          <span className="text-[10px] px-2 py-0.5 rounded bg-muted text-muted-foreground">
                            {activeHistoryDay.snapshot_mode === "LIVE_SNAPSHOT"
                              ? "Saved Live Book Snapshot"
                              : "Historical Session Flow"}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-[11px]">
                          <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                            {activeHistoryDay.summary?.bullish_count ?? 0} Bullish ({activeHistoryDay.summary?.market_buy_pct ?? 50}%)
                          </span>
                          <span className="text-red-500 dark:text-red-400 font-semibold">
                            {activeHistoryDay.summary?.bearish_count ?? 0} Bearish ({activeHistoryDay.summary?.market_sell_pct ?? 50}%)
                          </span>
                        </div>
                      </div>

                      {/* Top High-Conviction 4 Buyers + 4 Bearish for that Previous Day */}
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                        <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3 space-y-2">
                          <div className="text-[11px] font-mono font-bold text-emerald-600 dark:text-emerald-400 uppercase">
                            ▲ Top Bullish Conviction Leaders ({activeHistoryDay.top_bull.length})
                          </div>
                          {activeHistoryDay.top_bull.length === 0 ? (
                            <div className="text-xs text-muted-foreground py-3">No bullish leaders recorded for this session.</div>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {activeHistoryDay.top_bull.map((item) => (
                                <button
                                  key={`hist-bull-${activeHistoryDay.session_date}-${item.instrument_id}`}
                                  type="button"
                                  onClick={() => setSelectedItem(item)}
                                  className="rounded-lg border border-emerald-500/30 bg-card/80 hover:border-emerald-400 p-2.5 text-left font-mono transition-all space-y-1"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-bold text-xs text-foreground truncate">{item.symbol}</span>
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] font-bold">
                                      Conv {item.conviction_score}
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between text-[11px] tabular-nums">
                                    <span>{formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}</span>
                                    <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                                      {Number(item.change_pct) >= 0 ? "+" : ""}
                                      {item.change_pct}%
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                                    <span>{item.buy_pct}% Buy</span>
                                    <span>{item.buildup_type}</span>
                                  </div>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="rounded-xl border border-red-500/25 bg-red-500/5 p-3 space-y-2">
                          <div className="text-[11px] font-mono font-bold text-red-600 dark:text-red-400 uppercase">
                            ▼ Top Bearish Conviction Leaders ({activeHistoryDay.top_bear.length})
                          </div>
                          {activeHistoryDay.top_bear.length === 0 ? (
                            <div className="text-xs text-muted-foreground py-3">No bearish leaders recorded for this session.</div>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {activeHistoryDay.top_bear.map((item) => (
                                <button
                                  key={`hist-bear-${activeHistoryDay.session_date}-${item.instrument_id}`}
                                  type="button"
                                  onClick={() => setSelectedItem(item)}
                                  className="rounded-lg border border-red-500/30 bg-card/80 hover:border-red-400 p-2.5 text-left font-mono transition-all space-y-1"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-bold text-xs text-foreground truncate">{item.symbol}</span>
                                    <span className="px-1.5 py-0.5 rounded bg-red-500/15 text-red-600 dark:text-red-400 text-[10px] font-bold">
                                      Conv {item.conviction_score}
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between text-[11px] tabular-nums">
                                    <span>{formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}</span>
                                    <span className="text-red-500 dark:text-red-400 font-semibold">
                                      {Number(item.change_pct) >= 0 ? "+" : ""}
                                      {item.change_pct}%
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                                    <span>{item.sell_pct}% Sell</span>
                                    <span>{item.buildup_type}</span>
                                  </div>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Ranked Top 15 Historical Leaderboard */}
                      {activeHistoryDay.top_stocks.length > 0 && (
                        <div className="rounded-xl border border-border overflow-hidden">
                          <div className="px-3 py-2 bg-muted/40 border-b border-border text-[11px] font-mono font-bold uppercase text-muted-foreground">
                            Overall High-Conviction Leaderboard ({activeHistoryDay.session_date})
                          </div>
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs font-mono tabular-nums">
                              <thead className="bg-muted/25 text-[10px] uppercase text-muted-foreground">
                                <tr>
                                  <th className="px-3 py-2">#</th>
                                  <th className="px-3 py-2">Symbol</th>
                                  <th className="px-3 py-2">Side</th>
                                  <th className="px-3 py-2 text-right">Session Close</th>
                                  <th className="px-3 py-2 text-right">Day Chg</th>
                                  <th className="px-3 py-2 text-right">Buy / Sell %</th>
                                  <th className="px-3 py-2">Build-Up</th>
                                  <th className="px-3 py-2 text-right">OB Zone</th>
                                  <th className="px-3 py-2 text-right">Conv</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-border">
                                {activeHistoryDay.top_stocks.map((item) => {
                                  const isBull = item.bias === "BULL";
                                  const pos = Number(item.change_pct) >= 0;
                                  return (
                                    <tr
                                      key={`hist-row-${activeHistoryDay.session_date}-${item.instrument_id}`}
                                      onClick={() => setSelectedItem(item)}
                                      className="cursor-pointer hover:bg-muted/40 transition-colors"
                                    >
                                      <td className="px-3 py-2 text-muted-foreground">{item.rank}</td>
                                      <td className="px-3 py-2 font-bold">
                                        {item.symbol}
                                        <div className="text-[10px] font-sans font-normal text-muted-foreground">
                                          {item.sector}
                                        </div>
                                      </td>
                                      <td className="px-3 py-2">
                                        <span
                                          className={cn(
                                            "px-1.5 py-0.5 rounded text-[10px] font-bold",
                                            isBull
                                              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                              : "bg-red-500/15 text-red-600 dark:text-red-400"
                                          )}
                                        >
                                          {item.bias}
                                        </span>
                                      </td>
                                      <td className="px-3 py-2 text-right">
                                        {formatCurrencyPrice(item.last_price, item.currency === "USD" ? "USD" : "INR")}
                                      </td>
                                      <td
                                        className={cn(
                                          "px-3 py-2 text-right font-semibold",
                                          pos ? "text-emerald-600 dark:text-emerald-400" : "text-red-500 dark:text-red-400"
                                        )}
                                      >
                                        {pos ? "+" : ""}
                                        {item.change_pct}%
                                      </td>
                                      <td className="px-3 py-2 text-right">
                                        <span className="text-emerald-600 dark:text-emerald-400">{item.buy_pct}%</span>
                                        {" / "}
                                        <span className="text-red-500 dark:text-red-400">{item.sell_pct}%</span>
                                      </td>
                                      <td className="px-3 py-2 text-[11px]">{item.buildup_type}</td>
                                      <td className="px-3 py-2 text-right text-[11px]">
                                        {item.ob_zone_low}–{item.ob_zone_high}
                                        <div className="text-[9px] text-accent">{item.ob_status}</div>
                                      </td>
                                      <td className="px-3 py-2 text-right font-bold text-accent">
                                        {item.conviction_score}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </ModalPortal>
      )}

      {/* Full Unlocked Stock Order-Block & Depth Inspection Modal */}
      {selectedItem && (
        <ModalPortal isOpen={!!selectedItem} onClose={() => setSelectedItem(null)}>
          <div
            className="fixed inset-0 z-[110] bg-black/55 backdrop-blur-md flex items-center justify-center p-3 sm:p-5"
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
                  {formatCurrencyPrice(selectedItem.last_price, selectedItem.currency === "USD" ? "USD" : "INR")} ({selectedItem.change_pct}%)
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
                  {formatCurrencyPrice(selectedItem.vwap, selectedItem.currency === "USD" ? "USD" : "INR")} • {selectedItem.ob_status}
                </div>
              </div>
              <div className="rounded-lg border border-border p-2.5">
                <div className="text-[10px] text-muted-foreground">FUTURES OI / R:R</div>
                <div className="font-bold text-sm mt-0.5">
                  {selectedItem.futures_oi ? formatQtyCompact(selectedItem.futures_oi) : "Spot Flow"} • {selectedItem.rr_ratio}R
                </div>
              </div>
            </div>

            {Number(selectedItem.last_price) > 0 && Number(selectedItem.s1) > 0 && Number(selectedItem.r1) > 0 && (() => {
              const ccy = selectedItem.currency === "USD" ? "USD" : "INR";
              const isBullSel = selectedItem.bias === "BULL";
              const slSel = isBullSel ? selectedItem.s1 : selectedItem.r1;
              const tgSel = isBullSel ? selectedItem.r1 : selectedItem.s1;
              return (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
                  <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-2.5">
                    <div className="text-[10px] text-muted-foreground">ENTRY ({selectedItem.bias})</div>
                    <div className="font-bold text-sm text-sky-400 mt-0.5">
                      {formatCurrencyPrice(selectedItem.last_price, ccy)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-2.5">
                    <div className="text-[10px] text-muted-foreground">STOP-LOSS (SL)</div>
                    <div className="font-bold text-sm text-red-400 mt-0.5">
                      {formatCurrencyPrice(slSel, ccy)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5">
                    <div className="text-[10px] text-muted-foreground">TARGET (TG)</div>
                    <div className="font-bold text-sm text-emerald-400 mt-0.5">
                      {formatCurrencyPrice(tgSel, ccy)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5">
                    <div className="text-[10px] text-muted-foreground">EXIT PLAN ({selectedItem.rr_ratio}R)</div>
                    <div className="font-bold text-xs text-amber-300 mt-0.5">
                      Exit @ {formatCurrencyPrice(tgSel, ccy)} / SL {formatCurrencyPrice(slSel, ccy)}
                    </div>
                  </div>
                </div>
              );
            })()}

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
