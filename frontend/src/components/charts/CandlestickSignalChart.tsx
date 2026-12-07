"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  createChart,
  ColorType,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { OHLCVBarItem, ProAnalyticsBundle } from "@/lib/api";
import {
  ChartDrawingAndZonesOverlay,
  type DrawToolMode,
  type UserChartDrawing,
} from "@/components/charts/ChartDrawingAndZonesOverlay";
import { Eraser, Minus, MousePointer, PenTool, Square, TrendingUp, Type, Undo2 } from "lucide-react";

export interface LiveChartIndicators {
  ema10: number | null;
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  rsi14: number | null;
  rsiMa14: number | null;
}

export interface ProLayerConfig {
  showVwap?: boolean;
  showPrevDay?: boolean;
  showInstCandles?: boolean;
  showZones?: boolean;
  showTrendlines?: boolean;
  showSweeps?: boolean;
  showReversals?: boolean;
  showDeltaPane?: boolean;
  cleanMode?: boolean;
}

interface CandlestickSignalChartProps {
  bars: OHLCVBarItem[];
  symbolKey?: string;
  timeframe?: string;
  entryPrice?: number;
  stopLoss?: number;
  targetPrice?: number;
  currency: "INR" | "USD";
  height?: number;
  isLive?: boolean;
  proAnalytics?: ProAnalyticsBundle | null;
  layerOverrides?: ProLayerConfig;
  onIndicatorsUpdate?: (indicators: LiveChartIndicators) => void;
}

interface HoveredBarStats {
  timeText: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  change: number;
  changePct: number;
  isComplete: boolean;
  rsi14: number | null;
  rsiMa14: number | null;
}

function formatExchangeTime(epochSec: number, currency: "INR" | "USD", timeframe?: string): string {
  const tz = currency === "INR" ? "Asia/Kolkata" : "America/New_York";
  const d = new Date(epochSec * 1000);
  if (timeframe === "1d") {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: tz,
      day: "2-digit",
      month: "short",
      year: "2-digit",
    }).format(d);
  }
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: tz,
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function formatAxisTick(epochSec: number, currency: "INR" | "USD", timeframe?: string): string {
  const tz = currency === "INR" ? "Asia/Kolkata" : "America/New_York";
  const d = new Date(epochSec * 1000);
  if (timeframe === "1d") {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: tz,
      day: "2-digit",
      month: "short",
    }).format(d);
  }
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function formatVolume(vol: number): string {
  if (!Number.isFinite(vol) || vol <= 0) return "0";
  if (vol >= 10_000_000) return `${(vol / 10_000_000).toFixed(2)}Cr`;
  if (vol >= 100_000) return `${(vol / 100_000).toFixed(2)}L`;
  if (vol >= 1_000) return `${(vol / 1_000).toFixed(1)}K`;
  return String(Math.round(vol));
}

function calcEmaSeries(closes: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (period <= 0 || closes.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += closes[i];
  let ema = sum / period;
  const k = 2 / (period + 1);
  out[period - 1] = ema;
  for (let i = period; i < closes.length; i += 1) {
    ema = closes[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function calcRsiSeries(closes: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i += 1) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d;
    else losses += -d;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  out[period] = avgLoss <= 1e-12 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i += 1) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = avgLoss <= 1e-12 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function calcRsiMaSeries(rsiVals: (number | null)[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(rsiVals.length).fill(null);
  const window: number[] = [];
  for (let i = 0; i < rsiVals.length; i += 1) {
    const val = rsiVals[i];
    if (val === null) continue;
    window.push(val);
    if (window.length > period) window.shift();
    out[i] = window.reduce((acc, v) => acc + v, 0) / window.length;
  }
  return out;
}

export function CandlestickSignalChart({
  bars,
  symbolKey = "",
  timeframe = "5m",
  entryPrice,
  stopLoss,
  targetPrice,
  currency,
  height = 560,
  isLive = false,
  proAnalytics = null,
  layerOverrides,
  onIndicatorsUpdate,
}: CandlestickSignalChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rsiContainerRef = useRef<HTMLDivElement | null>(null);
  const deltaContainerRef = useRef<HTMLDivElement | null>(null);
  const onIndicatorsUpdateRef = useRef(onIndicatorsUpdate);
  onIndicatorsUpdateRef.current = onIndicatorsUpdate;
  const chartRef = useRef<IChartApi | null>(null);
  const rsiChartRef = useRef<IChartApi | null>(null);
  const deltaChartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const boundsSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const ema10SeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const ema20SeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const ema50SeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const ema200SeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const vwapSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const rsiLineSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const rsiMaSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const deltaHistSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const cumDeltaLineSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const lastViewKeyRef = useRef<string>("");
  const barLookupRef = useRef<
    Map<number, { bar: OHLCVBarItem; prevClose: number; rsi14: number | null; rsiMa14: number | null }>
  >(new Map());
  const [chartDims, setChartDims] = useState<{ width: number; height: number }>({ width: 840, height: 340 });
  const [chartTimes, setChartTimes] = useState<number[]>([]);
  const [hovered, setHovered] = useState<HoveredBarStats | null>(null);
  const [showEma, setShowEma] = useState(true);
  const [showMarkers, setShowMarkers] = useState(true);
  const [showRsiPane, setShowRsiPane] = useState(true);
  const [showVwap, setShowVwap] = useState<boolean>(layerOverrides?.showVwap ?? true);
  const [showPrevDay, setShowPrevDay] = useState<boolean>(layerOverrides?.showPrevDay ?? true);
  const [showInstCandles, setShowInstCandles] = useState<boolean>(layerOverrides?.showInstCandles ?? true);
  const [showZones, setShowZones] = useState<boolean>(layerOverrides?.showZones ?? true);
  const [showTrendlines, setShowTrendlines] = useState<boolean>(layerOverrides?.showTrendlines ?? true);
  const [showSweeps, setShowSweeps] = useState<boolean>(layerOverrides?.showSweeps ?? true);
  const [showReversals, setShowReversals] = useState<boolean>(layerOverrides?.showReversals ?? false);
  const [showDeltaPane, setShowDeltaPane] = useState<boolean>(layerOverrides?.showDeltaPane ?? false);
  const [cleanMode, setCleanMode] = useState<boolean>(layerOverrides?.cleanMode ?? false);
  const [showDrawBar, setShowDrawBar] = useState(false);
  const [drawTool, setDrawTool] = useState<DrawToolMode>("none");
  const [drawColor, setDrawColor] = useState<string>("#F59E0B");
  const [drawings, setDrawings] = useState<UserChartDrawing[]>([]);
  const [deltaStats, setDeltaStats] = useState<{ cumDelta: number; lastDelta: number }>({
    cumDelta: 0,
    lastDelta: 0,
  });
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.documentElement.classList.contains("dark") : true
  );
  const [latestIndicators, setLatestIndicators] = useState<{
    ema10: number | null;
    ema20: number | null;
    ema50: number | null;
    ema200: number | null;
    rsi14: number | null;
    rsiMa14: number | null;
  }>({ ema10: null, ema20: null, ema50: null, ema200: null, rsi14: null, rsiMa14: null });

  const effVwap = !cleanMode && (layerOverrides?.showVwap ?? showVwap);
  const effPrevDay = !cleanMode && (layerOverrides?.showPrevDay ?? showPrevDay);
  const effInstCandles = !cleanMode && (layerOverrides?.showInstCandles ?? showInstCandles);
  const effZones = !cleanMode && (layerOverrides?.showZones ?? showZones);
  const effTrendlines = !cleanMode && (layerOverrides?.showTrendlines ?? showTrendlines);
  const effSweeps = !cleanMode && (layerOverrides?.showSweeps ?? showSweeps);
  const effReversals = !cleanMode && (layerOverrides?.showReversals ?? showReversals);
  const effDeltaPane = !cleanMode && (layerOverrides?.showDeltaPane ?? showDeltaPane);
  const effEma = !cleanMode && showEma;

  const rsiPaneHeight = showRsiPane ? 108 : 0;
  const deltaPaneHeight = effDeltaPane ? 106 : 0;
  const mainHeight = Math.max(240, height - rsiPaneHeight - deltaPaneHeight);

  // Sync chart theme cleanly whenever Light/Dark mode is toggled
  useEffect(() => {
    if (typeof document === "undefined") return;
    const syncTheme = () => {
      setIsDark(document.documentElement.classList.contains("dark"));
    };
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  // 1. Initialize chart once per container/height/currency/timeframe
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.innerHTML = "";
    const darkNow = document.documentElement.classList.contains("dark");
    const bgHex = darkNow ? "#131722" : "#FFFFFF";
    const textHex = darkNow ? "#94A3B8" : "#334155";
    const gridColor = darkNow ? "rgba(148,163,184,0.07)" : "rgba(15,23,42,0.06)";
    const borderCol = darkNow ? "rgba(148,163,184,0.18)" : "rgba(15,23,42,0.15)";
    const crossCol = darkNow ? "rgba(148,163,184,0.35)" : "rgba(51,65,85,0.35)";
    const crossBg = darkNow ? "#1E293B" : "#334155";

    const chart = createChart(container, {
      height: mainHeight,
      width: container.clientWidth || 840,
      layout: {
        background: { type: ColorType.Solid, color: bgHex },
        textColor: textHex,
      },
      grid: {
        vertLines: { color: gridColor },
        horzLines: { color: gridColor },
      },
      crosshair: {
        vertLine: { color: crossCol, labelBackgroundColor: crossBg },
        horzLine: { color: crossCol, labelBackgroundColor: crossBg },
      },
      localization: {
        timeFormatter: (time: UTCTimestamp) => formatExchangeTime(Number(time), currency, timeframe),
      },
      rightPriceScale: {
        borderColor: borderCol,
        autoScale: true,
        scaleMargins: {
          top: 0.08,
          bottom: 0.22,
        },
      },
      timeScale: {
        borderColor: borderCol,
        timeVisible: timeframe !== "1d",
        secondsVisible: false,
        rightOffset: 6,
        tickMarkFormatter: (time: UTCTimestamp) => formatAxisTick(Number(time), currency, timeframe),
      },
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: "#10B981",
      downColor: "#EF4444",
      borderUpColor: "#10B981",
      borderDownColor: "#EF4444",
      wickUpColor: "#10B981",
      wickDownColor: "#EF4444",
    });

    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
    });
    chart.priceScale("volume").applyOptions({
      scaleMargins: {
        top: 0.82,
        bottom: 0.0,
      },
    });

    const boundsSeries = chart.addLineSeries({
      color: "transparent",
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    const ema10Series = chart.addLineSeries({
      color: "#F59E0B",
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const ema20Series = chart.addLineSeries({
      color: "#38BDF8",
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const ema50Series = chart.addLineSeries({
      color: "#A855F7",
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const ema200Series = chart.addLineSeries({
      color: "#F43F5E",
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const vwapSeries = chart.addLineSeries({
      color: "#E2E8F0",
      lineWidth: 2,
      lineStyle: LineStyle.Solid,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHovered(null);
        return;
      }
      const match = barLookupRef.current.get(Number(param.time));
      if (!match) {
        setHovered(null);
        return;
      }
      const o = Number(match.bar.open);
      const h = Number(match.bar.high);
      const l = Number(match.bar.low);
      const c = Number(match.bar.close);
      const base = match.prevClose > 0 ? match.prevClose : o;
      const chg = c - base;
      const chgPct = base > 0 ? (chg / base) * 100 : 0;
      setHovered({
        timeText: formatExchangeTime(Number(param.time), currency, timeframe),
        open: o,
        high: h,
        low: l,
        close: c,
        volume: match.bar.volume,
        change: chg,
        changePct: chgPct,
        isComplete: match.bar.is_complete,
        rsi14: match.rsi14,
        rsiMa14: match.rsiMa14,
      });
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    boundsSeriesRef.current = boundsSeries;
    ema10SeriesRef.current = ema10Series;
    ema20SeriesRef.current = ema20Series;
    ema50SeriesRef.current = ema50Series;
    ema200SeriesRef.current = ema200Series;
    vwapSeriesRef.current = vwapSeries;
    priceLinesRef.current = [];
    lastViewKeyRef.current = "";
    setChartDims({ width: container.clientWidth || 840, height: mainHeight });

    let rsiChart: IChartApi | null = null;
    const rsiContainer = rsiContainerRef.current;
    if (showRsiPane && rsiContainer) {
      rsiContainer.innerHTML = "";
      rsiChart = createChart(rsiContainer, {
        height: 107,
        width: rsiContainer.clientWidth || container.clientWidth || 840,
        layout: {
          background: { type: ColorType.Solid, color: bgHex },
          textColor: textHex,
        },
        grid: {
          vertLines: { color: gridColor },
          horzLines: { color: gridColor },
        },
        rightPriceScale: {
          borderColor: borderCol,
          scaleMargins: { top: 0.1, bottom: 0.1 },
        },
        timeScale: {
          visible: false,
          borderColor: borderCol,
          rightOffset: 6,
        },
      });
      const rsiLine = rsiChart.addLineSeries({
        color: "#A855F7",
        lineWidth: 2,
        priceLineVisible: false,
        autoscaleInfoProvider: (original: () => { priceRange?: { minValue: number; maxValue: number } } | null) => {
          const res = original();
          const minVal = res?.priceRange ? Math.min(20, res.priceRange.minValue) : 20;
          const maxVal = res?.priceRange ? Math.max(80, res.priceRange.maxValue) : 80;
          return {
            priceRange: {
              minValue: Math.max(0, minVal),
              maxValue: Math.min(100, maxVal),
            },
          };
        },
      });
      const rsiMaLine = rsiChart.addLineSeries({
        color: "#F59E0B",
        lineWidth: 1,
        priceLineVisible: false,
      });
      rsiLine.createPriceLine({
        price: 70,
        color: "rgba(239,68,68,0.45)",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "70",
      });
      rsiLine.createPriceLine({
        price: 50,
        color: "rgba(148,163,184,0.4)",
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: "50",
      });
      rsiLine.createPriceLine({
        price: 30,
        color: "rgba(16,185,129,0.45)",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "30",
      });
      rsiChartRef.current = rsiChart;
      rsiLineSeriesRef.current = rsiLine;
      rsiMaSeriesRef.current = rsiMaLine;
    } else {
      rsiChartRef.current = null;
      rsiLineSeriesRef.current = null;
      rsiMaSeriesRef.current = null;
    }

    let deltaChart: IChartApi | null = null;
    const deltaContainer = deltaContainerRef.current;
    if (effDeltaPane && deltaContainer) {
      deltaContainer.innerHTML = "";
      deltaChart = createChart(deltaContainer, {
        height: 105,
        width: deltaContainer.clientWidth || container.clientWidth || 840,
        layout: {
          background: { type: ColorType.Solid, color: bgHex },
          textColor: textHex,
        },
        grid: {
          vertLines: { color: gridColor },
          horzLines: { color: gridColor },
        },
        rightPriceScale: {
          borderColor: borderCol,
          scaleMargins: { top: 0.14, bottom: 0.14 },
        },
        timeScale: {
          visible: false,
          borderColor: borderCol,
          rightOffset: 6,
        },
      });
      const deltaHist = deltaChart.addHistogramSeries({
        priceFormat: { type: "volume" },
        priceLineVisible: false,
      });
      const cumDeltaLine = deltaChart.addLineSeries({
        color: "#FACC15",
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: true,
      });
      deltaChartRef.current = deltaChart;
      deltaHistSeriesRef.current = deltaHist;
      cumDeltaLineSeriesRef.current = cumDeltaLine;
    } else {
      deltaChartRef.current = null;
      deltaHistSeriesRef.current = null;
      cumDeltaLineSeriesRef.current = null;
    }

    let syncing = false;
    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncing || !range) return;
      syncing = true;
      rsiChart?.timeScale().setVisibleLogicalRange(range);
      deltaChart?.timeScale().setVisibleLogicalRange(range);
      syncing = false;
    });
    rsiChart?.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncing || !range) return;
      syncing = true;
      chart.timeScale().setVisibleLogicalRange(range);
      deltaChart?.timeScale().setVisibleLogicalRange(range);
      syncing = false;
    });
    deltaChart?.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncing || !range) return;
      syncing = true;
      chart.timeScale().setVisibleLogicalRange(range);
      rsiChart?.timeScale().setVisibleLogicalRange(range);
      syncing = false;
    });

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.contentRect.width > 0) {
        const w = Math.floor(entry.contentRect.width);
        setChartDims({ width: w, height: mainHeight });
        chart.applyOptions({ width: w });
        rsiChart?.applyOptions({ width: w });
        deltaChart?.applyOptions({ width: w });
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      priceLinesRef.current = [];
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      boundsSeriesRef.current = null;
      ema10SeriesRef.current = null;
      ema20SeriesRef.current = null;
      ema50SeriesRef.current = null;
      ema200SeriesRef.current = null;
      vwapSeriesRef.current = null;
      rsiLineSeriesRef.current = null;
      rsiMaSeriesRef.current = null;
      rsiChartRef.current = null;
      deltaHistSeriesRef.current = null;
      cumDeltaLineSeriesRef.current = null;
      deltaChartRef.current = null;
      chartRef.current = null;
      chart.remove();
      rsiChart?.remove();
      deltaChart?.remove();
    };
  }, [height, mainHeight, showRsiPane, effDeltaPane, currency, timeframe]);

  // Update chart colors live when user toggles Dark/Light theme without resetting zoom
  useEffect(() => {
    const bgHex = isDark ? "#131722" : "#FFFFFF";
    const textHex = isDark ? "#94A3B8" : "#334155";
    const gridColor = isDark ? "rgba(148,163,184,0.07)" : "rgba(15,23,42,0.06)";
    const borderCol = isDark ? "rgba(148,163,184,0.18)" : "rgba(15,23,42,0.15)";
    const crossCol = isDark ? "rgba(148,163,184,0.35)" : "rgba(51,65,85,0.35)";
    const crossBg = isDark ? "#1E293B" : "#334155";

    chartRef.current?.applyOptions({
      layout: { background: { type: ColorType.Solid, color: bgHex }, textColor: textHex },
      grid: { vertLines: { color: gridColor }, horzLines: { color: gridColor } },
      crosshair: {
        vertLine: { color: crossCol, labelBackgroundColor: crossBg },
        horzLine: { color: crossCol, labelBackgroundColor: crossBg },
      },
      rightPriceScale: { borderColor: borderCol },
      timeScale: { borderColor: borderCol },
    });
    rsiChartRef.current?.applyOptions({
      layout: { background: { type: ColorType.Solid, color: bgHex }, textColor: textHex },
      grid: { vertLines: { color: gridColor }, horzLines: { color: gridColor } },
      rightPriceScale: { borderColor: borderCol },
      timeScale: { borderColor: borderCol },
    });
    deltaChartRef.current?.applyOptions({
      layout: { background: { type: ColorType.Solid, color: bgHex }, textColor: textHex },
      grid: { vertLines: { color: gridColor }, horzLines: { color: gridColor } },
      rightPriceScale: { borderColor: borderCol },
      timeScale: { borderColor: borderCol },
    });
  }, [isDark]);

  // 2. Push bar updates in-place without tearing down zoom/scroll state
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    const boundsSeries = boundsSeriesRef.current;
    if (!chart || !candleSeries || !volumeSeries || !boundsSeries || bars.length === 0) return;

    const seen = new Set<number>();
    const normalized = bars
      .map((bar) => ({
        bar,
        time: Math.floor(new Date(bar.bar_start_utc).getTime() / 1000) as UTCTimestamp,
        open: Number(bar.open),
        high: Number(bar.high),
        low: Number(bar.low),
        close: Number(bar.close),
        volume: Number(bar.volume) || 0,
      }))
      .filter((pt) => {
        if (!Number.isFinite(pt.time) || seen.has(pt.time)) return false;
        seen.add(pt.time);
        return true;
      })
      .sort((a, b) => a.time - b.time);

    if (normalized.length === 0) return;
    setChartTimes(normalized.map((pt) => Number(pt.time)));

    const instMap = new Map<number, string>();
    if (proAnalytics?.institutional_candles) {
      for (const ic of proAnalytics.institutional_candles) {
        instMap.set(ic.time, ic.kind);
      }
    } else if (effInstCandles) {
      const avgVol =
        normalized.slice(-50).reduce((acc, p) => acc + p.volume, 0) /
        Math.max(1, Math.min(50, normalized.length));
      for (const pt of normalized) {
        const rng = pt.high - pt.low;
        if (rng <= 1e-6 || pt.open <= 0) continue;
        const body = Math.abs(pt.close - pt.open);
        const bodyRatio = body / rng;
        const upperWick = pt.high - Math.max(pt.open, pt.close);
        const lowerWick = Math.min(pt.open, pt.close) - pt.low;
        const tol = Math.max(rng * 0.04, pt.open * 0.0003);
        if (pt.close < pt.open && upperWick <= tol && bodyRatio >= 0.55) instMap.set(Number(pt.time), "OPEN_HIGH");
        else if (pt.close > pt.open && lowerWick <= tol && bodyRatio >= 0.55) instMap.set(Number(pt.time), "OPEN_LOW");
        else if (pt.close > pt.open && bodyRatio >= 0.78 && pt.volume >= avgVol * 0.85) instMap.set(Number(pt.time), "BULL_MARUBOZU");
        else if (pt.close < pt.open && bodyRatio >= 0.78 && pt.volume >= avgVol * 0.85) instMap.set(Number(pt.time), "BEAR_MARUBOZU");
      }
    }

    candleSeries.setData(
      normalized.map((pt) => {
        const instKind = effInstCandles ? instMap.get(Number(pt.time)) : undefined;
        if (instKind === "OPEN_HIGH" || instKind === "BEAR_MARUBOZU") {
          return {
            time: pt.time,
            open: pt.open,
            high: pt.high,
            low: pt.low,
            close: pt.close,
            color: instKind === "OPEN_HIGH" ? "#C026D3" : "#F43F5E",
            borderColor: "#FDE047",
            wickColor: "#FDE047",
          };
        }
        if (instKind === "OPEN_LOW" || instKind === "BULL_MARUBOZU") {
          return {
            time: pt.time,
            open: pt.open,
            high: pt.high,
            low: pt.low,
            close: pt.close,
            color: instKind === "OPEN_LOW" ? "#0284C7" : "#10B981",
            borderColor: "#FACC15",
            wickColor: "#FACC15",
          };
        }
        return {
          time: pt.time,
          open: pt.open,
          high: pt.high,
          low: pt.low,
          close: pt.close,
        };
      })
    );

    volumeSeries.setData(
      normalized.map((pt) => ({
        time: pt.time,
        value: pt.volume,
        color: pt.close >= pt.open ? "rgba(16, 185, 129, 0.35)" : "rgba(239, 68, 68, 0.35)",
      }))
    );

    const closes = normalized.map((p) => p.close);
    const ema10Vals = calcEmaSeries(closes, 10);
    const ema20Vals = calcEmaSeries(closes, 20);
    const ema50Vals = calcEmaSeries(closes, 50);
    const ema200Vals = calcEmaSeries(closes, 200);
    const rsiVals = calcRsiSeries(closes, 14);
    const rsiMaVals = calcRsiMaSeries(rsiVals, 14);

    const lookup = new Map<
      number,
      { bar: OHLCVBarItem; prevClose: number; rsi14: number | null; rsiMa14: number | null }
    >();
    normalized.forEach((pt, idx) => {
      const prev = idx > 0 ? normalized[idx - 1].close : pt.open;
      lookup.set(Number(pt.time), {
        bar: pt.bar,
        prevClose: prev,
        rsi14: rsiVals[idx] ?? null,
        rsiMa14: rsiMaVals[idx] ?? null,
      });
    });
    barLookupRef.current = lookup;

    const latestRsi = rsiVals[rsiVals.length - 1] ?? null;
    const rsiMa14 = rsiMaVals[rsiMaVals.length - 1] ?? null;
    const nextIndicators: LiveChartIndicators = {
      ema10: ema10Vals[ema10Vals.length - 1] ?? null,
      ema20: ema20Vals[ema20Vals.length - 1] ?? null,
      ema50: ema50Vals[ema50Vals.length - 1] ?? null,
      ema200: ema200Vals[ema200Vals.length - 1] ?? null,
      rsi14: latestRsi,
      rsiMa14,
    };

    setLatestIndicators(nextIndicators);
    onIndicatorsUpdateRef.current?.(nextIndicators);

    const toLineData = (vals: (number | null)[]) =>
      effEma
        ? normalized.map((pt, i) =>
            vals[i] !== null ? { time: pt.time, value: vals[i] as number } : { time: pt.time }
          )
        : [];

    ema10SeriesRef.current?.setData(toLineData(ema10Vals));
    ema20SeriesRef.current?.setData(toLineData(ema20Vals));
    ema50SeriesRef.current?.setData(toLineData(ema50Vals));
    ema200SeriesRef.current?.setData(toLineData(ema200Vals));

    if (effVwap) {
      if (proAnalytics?.vwap_series && proAnalytics.vwap_series.length > 0) {
        const vMap = new Map(proAnalytics.vwap_series.map((v) => [v.time, v.value]));
        vwapSeriesRef.current?.setData(
          normalized.map((pt) => {
            const v = vMap.get(Number(pt.time));
            return v !== undefined ? { time: pt.time, value: v } : { time: pt.time };
          })
        );
      } else {
        let pv = 0;
        let vv = 0;
        let prevDay = "";
        vwapSeriesRef.current?.setData(
          normalized.map((pt) => {
            const dayKey = pt.bar.bar_start_utc.slice(0, 10);
            if (timeframe !== "1d" && prevDay && dayKey !== prevDay) {
              pv = 0;
              vv = 0;
            }
            prevDay = dayKey;
            const tp = (pt.high + pt.low + pt.close) / 3;
            const vol = Math.max(1, pt.volume);
            pv += tp * vol;
            vv += vol;
            return { time: pt.time, value: pv / vv };
          })
        );
      }
    } else {
      vwapSeriesRef.current?.setData([]);
    }

    if (effDeltaPane || showDeltaPane) {
      let runningCum = 0;
      let lastD = 0;
      let prevDay = "";
      const deltaPts = normalized.map((pt) => {
        const dayKey = pt.bar.bar_start_utc.slice(0, 10);
        if (timeframe !== "1d" && prevDay && dayKey !== prevDay) runningCum = 0;
        prevDay = dayKey;
        const rng = pt.high - pt.low;
        const buyRatio = rng > 1e-6 ? Math.max(0, Math.min(1, (pt.close - pt.low) / rng)) : pt.close >= pt.open ? 0.65 : 0.35;
        const delta = (2 * buyRatio - 1) * pt.volume;
        runningCum += delta;
        lastD = delta;
        return { time: pt.time, delta, cum: runningCum };
      });
      setDeltaStats({ cumDelta: runningCum, lastDelta: lastD });
      if (effDeltaPane) {
        deltaHistSeriesRef.current?.setData(
          deltaPts.map((d) => ({
            time: d.time,
            value: d.delta,
            color: d.delta >= 0 ? "rgba(16, 185, 129, 0.78)" : "rgba(239, 68, 68, 0.78)",
          }))
        );
        cumDeltaLineSeriesRef.current?.setData(deltaPts.map((d) => ({ time: d.time, value: d.cum })));
      }
    }

    if (showRsiPane) {
      // Preserve exact 1:1 logical index alignment with candles using WhitespaceData for initial warm-up bars
      rsiLineSeriesRef.current?.setData(
        normalized.map((pt, i) =>
          rsiVals[i] !== null ? { time: pt.time, value: rsiVals[i] as number } : { time: pt.time }
        )
      );
      rsiMaSeriesRef.current?.setData(
        normalized.map((pt, i) =>
          rsiMaVals[i] !== null ? { time: pt.time, value: rsiMaVals[i] as number } : { time: pt.time }
        )
      );
    }

    if (showMarkers) {
      const markers: SeriesMarker<Time>[] = [];
      let lastMarkerIdx = -10;
      for (let i = 21; i < normalized.length; i += 1) {
        if (i - lastMarkerIdx < 6) continue;
        const e10 = ema10Vals[i];
        const e20 = ema20Vals[i];
        const e50 = ema50Vals[i];
        const pe10 = ema10Vals[i - 1];
        const pe20 = ema20Vals[i - 1];
        const e200 = ema200Vals[i];
        const rsi = rsiVals[i];
        if (e10 === null || e20 === null || pe10 === null || pe20 === null) continue;
        const avgVol20 =
          normalized.slice(Math.max(0, i - 20), i).reduce((acc, b) => acc + b.volume, 0) /
          Math.min(20, i);
        const volOk = avgVol20 <= 0 || normalized[i].volume >= avgVol20;

        if (
          pe10 <= pe20 &&
          e10 > e20 &&
          (e50 === null || e20 >= e50 * 0.998) &&
          (e200 === null || closes[i] > e200) &&
          (rsi === null || rsi > 50) &&
          volOk
        ) {
          markers.push({
            time: normalized[i].time,
            position: "belowBar",
            color: "#38BDF8",
            shape: "arrowUp",
            text: "BUY",
          });
          lastMarkerIdx = i;
        } else if (
          pe10 >= pe20 &&
          e10 < e20 &&
          (e50 === null || e20 <= e50 * 1.002) &&
          (e200 === null || closes[i] < e200) &&
          (rsi === null || rsi < 50) &&
          volOk
        ) {
          markers.push({
            time: normalized[i].time,
            position: "aboveBar",
            color: "#F43F5E",
            shape: "arrowDown",
            text: "SELL",
          });
          lastMarkerIdx = i;
        }
      }
      if (effSweeps && proAnalytics?.sweeps) {
        for (const sw of proAnalytics.sweeps) {
          markers.push({
            time: sw.time as UTCTimestamp,
            position: sw.kind === "BEAR_SWEEP" ? "aboveBar" : "belowBar",
            color: "#FACC15",
            shape: "circle",
            text: sw.label,
          });
        }
      }
      markers.sort((a, b) => Number(a.time) - Number(b.time));
      candleSeries.setMarkers(markers);
    } else if (effSweeps && proAnalytics?.sweeps && proAnalytics.sweeps.length > 0) {
      candleSeries.setMarkers(
        proAnalytics.sweeps
          .map((sw) => ({
            time: sw.time as UTCTimestamp,
            position: (sw.kind === "BEAR_SWEEP" ? "aboveBar" : "belowBar") as "aboveBar" | "belowBar",
            color: "#FACC15",
            shape: "circle" as const,
            text: sw.label,
          }))
          .sort((a, b) => Number(a.time) - Number(b.time))
      );
    } else {
      candleSeries.setMarkers([]);
    }

    // Clear old price lines cleanly before recreating
    for (const pl of priceLinesRef.current) {
      try {
        candleSeries.removePriceLine(pl);
      } catch {
        // Ignore if already removed
      }
    }
    priceLinesRef.current = [];

    const sym = currency === "INR" ? "₹" : "$";
    if (entryPrice && Number.isFinite(entryPrice)) {
      priceLinesRef.current.push(
        candleSeries.createPriceLine({
          price: entryPrice,
          color: "#38BDF8",
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: `ENTRY ${sym}${entryPrice.toFixed(2)}`,
        })
      );
    }
    if (targetPrice && Number.isFinite(targetPrice)) {
      priceLinesRef.current.push(
        candleSeries.createPriceLine({
          price: targetPrice,
          color: "#10B981",
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `TARGET ${sym}${targetPrice.toFixed(2)}`,
        })
      );
    }
    if (stopLoss && Number.isFinite(stopLoss)) {
      priceLinesRef.current.push(
        candleSeries.createPriceLine({
          price: stopLoss,
          color: "#EF4444",
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `STOP ${sym}${stopLoss.toFixed(2)}`,
        })
      );
    }

    // Previous Day High / Low / Open / Close horizontal lines
    if (effPrevDay) {
      let prevLevels = proAnalytics?.previous_day ?? null;
      if (!prevLevels && normalized.length >= 2) {
        if (timeframe === "1d") {
          const p = normalized[normalized.length - 2];
          prevLevels = { session_date: "", pdh: p.high, pdl: p.low, pdo: p.open, pdc: p.close };
        } else {
          const byDate = new Map<string, typeof normalized>();
          for (const pt of normalized) {
            const dk = pt.bar.bar_start_utc.slice(0, 10);
            const arr = byDate.get(dk) ?? [];
            arr.push(pt);
            byDate.set(dk, arr);
          }
          const dKeys = Array.from(byDate.keys()).sort();
          if (dKeys.length >= 2) {
            const pBars = byDate.get(dKeys[dKeys.length - 2])!;
            prevLevels = {
              session_date: dKeys[dKeys.length - 2],
              pdh: Math.max(...pBars.map((b) => b.high)),
              pdl: Math.min(...pBars.map((b) => b.low)),
              pdo: pBars[0].open,
              pdc: pBars[pBars.length - 1].close,
            };
          }
        }
      }
      if (prevLevels) {
        priceLinesRef.current.push(
          candleSeries.createPriceLine({
            price: prevLevels.pdh,
            color: "#EF4444",
            lineWidth: 1,
            lineStyle: LineStyle.Solid,
            axisLabelVisible: true,
            title: "PDH",
          }),
          candleSeries.createPriceLine({
            price: prevLevels.pdl,
            color: "#D946EF",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: "PDL",
          }),
          candleSeries.createPriceLine({
            price: prevLevels.pdo,
            color: "#FACC15",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: "PDO",
          }),
          candleSeries.createPriceLine({
            price: prevLevels.pdc,
            color: "#22C55E",
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: "PDC",
          })
        );
      }
    }

    if (effReversals && proAnalytics?.reversals) {
      for (const rv of proAnalytics.reversals) {
        priceLinesRef.current.push(
          candleSeries.createPriceLine({
            price: rv.price,
            color: rv.kind === "BUY_REV" ? "#10B981" : "#E879F9",
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: rv.label,
          })
        );
      }
    }

    if (normalized.length >= 2) {
      let minPrice = Math.min(...normalized.map((d) => d.low));
      let maxPrice = Math.max(...normalized.map((d) => d.high));

      if (entryPrice && Number.isFinite(entryPrice)) {
        minPrice = Math.min(minPrice, entryPrice);
        maxPrice = Math.max(maxPrice, entryPrice);
      }
      if (stopLoss && Number.isFinite(stopLoss)) {
        minPrice = Math.min(minPrice, stopLoss);
        maxPrice = Math.max(maxPrice, stopLoss);
      }
      if (targetPrice && Number.isFinite(targetPrice)) {
        minPrice = Math.min(minPrice, targetPrice);
        maxPrice = Math.max(maxPrice, targetPrice);
      }

      const padding = (maxPrice - minPrice) * 0.04 || 1;
      boundsSeries.setData([
        { time: normalized[0].time, value: minPrice - padding },
        { time: normalized[normalized.length - 1].time, value: maxPrice + padding },
      ]);
    }

    const viewKey = `${symbolKey}:${timeframe}`;
    if (lastViewKeyRef.current !== viewKey) {
      chart.timeScale().fitContent();
      rsiChartRef.current?.timeScale().fitContent();
      deltaChartRef.current?.timeScale().fitContent();
      lastViewKeyRef.current = viewKey;
    }
  }, [
    bars,
    symbolKey,
    timeframe,
    entryPrice,
    stopLoss,
    targetPrice,
    currency,
    effEma,
    effVwap,
    effPrevDay,
    effInstCandles,
    effSweeps,
    effReversals,
    effDeltaPane,
    showMarkers,
    showRsiPane,
    showDeltaPane,
    proAnalytics,
  ]);

  if (bars.length === 0) {
    return (
      <div
        style={{ height }}
        className="rounded-xl border border-dashed border-border bg-card flex items-center justify-center text-xs text-muted-foreground"
      >
        OHLCV bars unavailable for this timeframe.
      </div>
    );
  }

  // Fallback display stats for the latest bar when pointer isn't hovering
  const latest = bars[bars.length - 1];
  const prev = bars.length > 1 ? bars[bars.length - 2] : latest;
  const latestTimeSec = Math.floor(new Date(latest.bar_start_utc).getTime() / 1000);
  const activeStats: HoveredBarStats = hovered ?? {
    timeText: formatExchangeTime(latestTimeSec, currency, timeframe),
    open: Number(latest.open),
    high: Number(latest.high),
    low: Number(latest.low),
    close: Number(latest.close),
    volume: latest.volume,
    change: Number(latest.close) - Number(prev.close),
    changePct:
      Number(prev.close) > 0
        ? ((Number(latest.close) - Number(prev.close)) / Number(prev.close)) * 100
        : 0,
    isComplete: latest.is_complete,
    rsi14: latestIndicators.rsi14,
    rsiMa14: latestIndicators.rsiMa14,
  };
  const isUp = activeStats.close >= activeStats.open;
  const sym = currency === "INR" ? "₹" : "$";

  return (
    <div className="w-full rounded-xl overflow-hidden border border-border bg-white dark:bg-[#131722]">
      {/* Non-overlapping Top OHLCV + EMA / RSI Toolbar Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-slate-50 dark:bg-[#10141f] px-3 py-2 text-[11px] font-mono">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-slate-800 dark:text-slate-200 font-semibold">
            {activeStats.timeText} {currency === "INR" ? "IST" : "ET"}
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            O{" "}
            <span className={isUp ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}>
              {sym}{activeStats.open.toFixed(2)}
            </span>
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            H{" "}
            <span className={isUp ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}>
              {sym}{activeStats.high.toFixed(2)}
            </span>
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            L{" "}
            <span className={isUp ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}>
              {sym}{activeStats.low.toFixed(2)}
            </span>
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            C{" "}
            <span
              className={
                isUp ? "text-emerald-600 dark:text-emerald-400 font-bold" : "text-red-600 dark:text-red-400 font-bold"
              }
            >
              {sym}{activeStats.close.toFixed(2)}
            </span>
          </span>
          <span className={activeStats.change >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}>
            {activeStats.change >= 0 ? "+" : ""}
            {activeStats.change.toFixed(2)} ({activeStats.changePct >= 0 ? "+" : ""}
            {activeStats.changePct.toFixed(2)}%)
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            Vol <span className="text-sky-600 dark:text-sky-300">{formatVolume(activeStats.volume)}</span>
          </span>
          {(isLive || !activeStats.isComplete) && (
            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400 animate-pulse" />
              LIVE
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[10px]">
          {showEma && (
            <div className="flex flex-wrap items-center gap-2 pr-2 border-r border-border">
              <span className="text-amber-600 dark:text-amber-400 font-semibold">
                E10 {latestIndicators.ema10 ? latestIndicators.ema10.toFixed(1) : "—"}
              </span>
              <span className="text-sky-600 dark:text-sky-400 font-semibold">
                E20 {latestIndicators.ema20 ? latestIndicators.ema20.toFixed(1) : "—"}
              </span>
              <span className="text-purple-600 dark:text-purple-400 font-semibold">
                E50 {latestIndicators.ema50 ? latestIndicators.ema50.toFixed(1) : "—"}
              </span>
              <span className="text-rose-600 dark:text-rose-400 font-semibold">
                E200 {latestIndicators.ema200 ? latestIndicators.ema200.toFixed(1) : "—"}
              </span>
            </div>
          )}
          <div className="flex items-center flex-wrap gap-1">
            {[
              { key: "ema", label: "EMAs", active: effEma, onClick: () => setShowEma((v) => !v), cls: "bg-sky-500/20 text-sky-300" },
              { key: "sig", label: "Signals", active: showMarkers, onClick: () => setShowMarkers((v) => !v), cls: "bg-emerald-500/20 text-emerald-300" },
              { key: "rsi", label: "RSI", active: showRsiPane, onClick: () => setShowRsiPane((v) => !v), cls: "bg-purple-500/20 text-purple-300" },
              { key: "vwap", label: "VWAP", active: effVwap, onClick: () => setShowVwap((v) => !v), cls: "bg-slate-200/20 text-slate-200" },
              { key: "pd", label: "PDH/L", active: effPrevDay, onClick: () => setShowPrevDay((v) => !v), cls: "bg-amber-500/20 text-amber-300" },
              { key: "inst", label: "Inst.", active: effInstCandles, onClick: () => setShowInstCandles((v) => !v), cls: "bg-fuchsia-500/20 text-fuchsia-300" },
              { key: "delta", label: "Delta", active: effDeltaPane, onClick: () => setShowDeltaPane((v) => !v), cls: "bg-teal-500/20 text-teal-300" },
              ...(proAnalytics
                ? [
                    { key: "zones", label: "Zones", active: effZones, onClick: () => setShowZones((v) => !v), cls: "bg-emerald-500/20 text-emerald-300" },
                    { key: "trend", label: "Trend", active: effTrendlines, onClick: () => setShowTrendlines((v) => !v), cls: "bg-cyan-500/20 text-cyan-300" },
                    { key: "rev", label: "Rev", active: effReversals, onClick: () => setShowReversals((v) => !v), cls: "bg-pink-500/20 text-pink-300" },
                  ]
                : []),
            ].map((btn) => (
              <button
                key={btn.key}
                type="button"
                onClick={btn.onClick}
                className={`px-2 py-0.5 rounded font-semibold transition-colors ${
                  btn.active ? btn.cls : "text-slate-500 dark:text-slate-400 hover:text-foreground"
                }`}
              >
                {btn.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setCleanMode((v) => !v)}
              className={`px-2 py-0.5 rounded font-semibold transition-colors ${
                cleanMode
                  ? "bg-amber-500 text-slate-950"
                  : "text-slate-500 dark:text-slate-400 hover:text-foreground"
              }`}
              title="Toggle Clean Chart Mode"
            >
              Clean
            </button>
            <button
              type="button"
              onClick={() => setShowDrawBar((v) => !v)}
              className={`px-2 py-0.5 rounded font-semibold transition-colors inline-flex items-center gap-1 ${
                showDrawBar || drawTool !== "none"
                  ? "bg-accent/25 text-accent"
                  : "text-slate-500 dark:text-slate-400 hover:text-foreground"
              }`}
              title="Toggle Drawing Tools"
            >
              <PenTool className="h-3 w-3" />
              <span>Draw</span>
            </button>
          </div>
        </div>
      </div>

      {/* Interactive Chart Drawing Toolbar */}
      {(showDrawBar || drawTool !== "none") && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-slate-900/90 px-3 py-1.5 text-[11px] font-mono">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: "none", label: "Cursor", Icon: MousePointer },
                { id: "trendline", label: "Trendline", Icon: TrendingUp },
                { id: "hline", label: "H-Line", Icon: Minus },
                { id: "box", label: "Zone Box", Icon: Square },
                { id: "pen", label: "Freehand", Icon: PenTool },
                { id: "text", label: "Text", Icon: Type },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setDrawTool(id)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded transition-colors ${
                  drawTool === id
                    ? "bg-accent text-accent-foreground font-semibold"
                    : "text-slate-300 hover:bg-white/10"
                }`}
              >
                <Icon className="h-3 w-3" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1">
              {["#F59E0B", "#EF4444", "#10B981", "#38BDF8", "#E879F9", "#FFFFFF"].map((col) => (
                <button
                  key={col}
                  type="button"
                  onClick={() => setDrawColor(col)}
                  aria-label={`Drawing color ${col}`}
                  className={`h-4 w-4 rounded-full border transition-transform ${
                    drawColor === col ? "scale-125 border-white ring-1 ring-accent" : "border-white/30"
                  }`}
                  style={{ backgroundColor: col }}
                />
              ))}
            </div>
            {drawings.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setDrawings((d) => d.slice(0, -1))}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border text-slate-300 hover:text-white"
                  title="Undo last drawing"
                >
                  <Undo2 className="h-3 w-3" />
                  <span>Undo</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDrawings([])}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-red-500/40 text-red-400 hover:bg-red-500/15"
                  title="Clear all drawings"
                >
                  <Eraser className="h-3 w-3" />
                  <span>Clear ({drawings.length})</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      <div className="relative w-full" style={{ height: mainHeight }}>
        <div ref={containerRef} style={{ height: mainHeight }} className="w-full" />
        <ChartDrawingAndZonesOverlay
          chart={chartRef.current}
          series={candleSeriesRef.current}
          width={chartDims.width}
          height={chartDims.height}
          zones={proAnalytics?.zones ?? []}
          trendlines={proAnalytics?.trendlines ?? []}
          showZones={effZones}
          showTrendlines={effTrendlines}
          cleanMode={cleanMode}
          drawTool={drawTool}
          drawColor={drawColor}
          drawings={drawings}
          onAddDrawing={(d) => {
            setDrawings((prev) => [...prev, d]);
            if (d.tool !== "pen") setDrawTool("none");
          }}
          chartTimes={chartTimes}
        />
      </div>

      {showRsiPane && (
        <div className="relative w-full border-t border-border bg-white dark:bg-[#131722]" style={{ height: 108 }}>
          <div className="pointer-events-none absolute top-1 left-3 z-10 flex items-center gap-2 text-[10px] font-mono">
            <span className="text-purple-600 dark:text-purple-400 font-semibold">
              RSI(14) {activeStats.rsi14 !== null ? activeStats.rsi14.toFixed(2) : "—"}
            </span>
            <span className="text-amber-600 dark:text-amber-400 font-semibold">
              RSI MA {activeStats.rsiMa14 !== null ? activeStats.rsiMa14.toFixed(2) : "—"}
            </span>
          </div>
          <div ref={rsiContainerRef} style={{ height: 107 }} className="w-full" />
        </div>
      )}

      {effDeltaPane && (
        <div className="relative w-full border-t border-border bg-white dark:bg-[#131722]" style={{ height: 106 }}>
          <div className="pointer-events-none absolute top-1 left-3 z-10 flex items-center gap-2 text-[10px] font-mono">
            <span className="text-muted-foreground font-semibold uppercase">Session Tape Delta:</span>
            <span className={deltaStats.cumDelta >= 0 ? "text-emerald-400 font-bold" : "text-red-400 font-bold"}>
              CUM Δ {deltaStats.cumDelta >= 0 ? "+" : ""}
              {formatVolume(Math.abs(deltaStats.cumDelta))}
              {deltaStats.cumDelta < 0 ? " (Sell)" : " (Buy)"}
            </span>
            <span className={deltaStats.lastDelta >= 0 ? "text-emerald-400" : "text-red-400"}>
              Last {deltaStats.lastDelta >= 0 ? "+" : "-"}
              {formatVolume(Math.abs(deltaStats.lastDelta))}
            </span>
          </div>
          <div ref={deltaContainerRef} style={{ height: 105 }} className="w-full" />
        </div>
      )}
    </div>
  );
}
