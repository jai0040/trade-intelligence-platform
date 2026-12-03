"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  createChart,
  ColorType,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import type { OHLCVBarItem } from "@/lib/api";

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
}: CandlestickSignalChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const boundsSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const lastViewKeyRef = useRef<string>("");
  const barLookupRef = useRef<Map<number, { bar: OHLCVBarItem; prevClose: number }>>(new Map());
  const [hovered, setHovered] = useState<HoveredBarStats | null>(null);

  // 1. Initialize chart once per container/height/currency/timeframe
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.innerHTML = "";
    const isDark = document.documentElement.classList.contains("dark");

    const chart = createChart(container, {
      height,
      width: container.clientWidth || 840,
      layout: {
        background: { type: ColorType.Solid, color: "#131722" },
        textColor: isDark ? "#94A3B8" : "#CBD5E1",
      },
      grid: {
        vertLines: { color: "rgba(148,163,184,0.07)" },
        horzLines: { color: "rgba(148,163,184,0.07)" },
      },
      crosshair: {
        vertLine: { color: "rgba(148,163,184,0.35)", labelBackgroundColor: "#1E293B" },
        horzLine: { color: "rgba(148,163,184,0.35)", labelBackgroundColor: "#1E293B" },
      },
      localization: {
        timeFormatter: (time: UTCTimestamp) => formatExchangeTime(Number(time), currency, timeframe),
      },
      rightPriceScale: {
        borderColor: "rgba(148,163,184,0.18)",
        autoScale: true,
        scaleMargins: {
          top: 0.08,
          bottom: 0.22,
        },
      },
      timeScale: {
        borderColor: "rgba(148,163,184,0.18)",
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
      });
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    boundsSeriesRef.current = boundsSeries;
    priceLinesRef.current = [];
    lastViewKeyRef.current = "";

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.contentRect.width > 0) {
        chart.applyOptions({ width: Math.floor(entry.contentRect.width) });
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      priceLinesRef.current = [];
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      boundsSeriesRef.current = null;
      chartRef.current = null;
      chart.remove();
    };
  }, [height, currency, timeframe]);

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

    const lookup = new Map<number, { bar: OHLCVBarItem; prevClose: number }>();
    normalized.forEach((pt, idx) => {
      const prev = idx > 0 ? normalized[idx - 1].close : pt.open;
      lookup.set(Number(pt.time), { bar: pt.bar, prevClose: prev });
    });
    barLookupRef.current = lookup;

    candleSeries.setData(
      normalized.map((pt) => ({
        time: pt.time,
        open: pt.open,
        high: pt.high,
        low: pt.low,
        close: pt.close,
      }))
    );

    volumeSeries.setData(
      normalized.map((pt) => ({
        time: pt.time,
        value: pt.volume,
        color: pt.close >= pt.open ? "rgba(16, 185, 129, 0.35)" : "rgba(239, 68, 68, 0.35)",
      }))
    );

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
      lastViewKeyRef.current = viewKey;
    }
  }, [bars, symbolKey, timeframe, entryPrice, stopLoss, targetPrice, currency]);

  if (bars.length === 0) {
    return (
      <div
        style={{ height }}
        className="rounded-xl border border-dashed border-border bg-[#131722] flex items-center justify-center text-xs text-muted-foreground"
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
  };
  const isUp = activeStats.close >= activeStats.open;
  const sym = currency === "INR" ? "₹" : "$";

  return (
    <div
      className="relative w-full rounded-xl overflow-hidden border border-border bg-[#131722]"
      style={{ height, minHeight: height }}
    >
      {/* Top-Left Live OHLCV + Volume Legend HUD */}
      <div className="pointer-events-none absolute top-2.5 left-3 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-[#131722]/85 px-2.5 py-1 text-[11px] font-mono backdrop-blur-sm border border-white/5">
        <span className="text-slate-300 font-semibold">
          {activeStats.timeText} {currency === "INR" ? "IST" : "ET"}
        </span>
        <span className="text-slate-400">
          O <span className={isUp ? "text-emerald-400" : "text-red-400"}>{sym}{activeStats.open.toFixed(2)}</span>
        </span>
        <span className="text-slate-400">
          H <span className={isUp ? "text-emerald-400" : "text-red-400"}>{sym}{activeStats.high.toFixed(2)}</span>
        </span>
        <span className="text-slate-400">
          L <span className={isUp ? "text-emerald-400" : "text-red-400"}>{sym}{activeStats.low.toFixed(2)}</span>
        </span>
        <span className="text-slate-400">
          C{" "}
          <span className={isUp ? "text-emerald-400 font-bold" : "text-red-400 font-bold"}>
            {sym}{activeStats.close.toFixed(2)}
          </span>
        </span>
        <span className={activeStats.change >= 0 ? "text-emerald-400" : "text-red-400"}>
          {activeStats.change >= 0 ? "+" : ""}
          {activeStats.change.toFixed(2)} ({activeStats.changePct >= 0 ? "+" : ""}
          {activeStats.changePct.toFixed(2)}%)
        </span>
        <span className="text-slate-400">
          Vol <span className="text-sky-300">{formatVolume(activeStats.volume)}</span>
        </span>
        {(isLive || !activeStats.isComplete) && (
          <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
            LIVE
          </span>
        )}
      </div>

      <div ref={containerRef} className="w-full h-full" />
    </div>
  );
}
