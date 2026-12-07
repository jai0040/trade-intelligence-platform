"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { IChartApi, ISeriesApi, Time } from "lightweight-charts";
import type { ProTrendline, ProZoneBox } from "@/lib/api";

export type DrawToolMode = "none" | "trendline" | "hline" | "box" | "pen" | "text";

export interface UserChartDrawing {
  id: string;
  tool: Exclude<DrawToolMode, "none">;
  color: string;
  lineWidth: number;
  points: Array<{ time: number; price: number }>;
  text?: string;
}

interface ChartDrawingAndZonesOverlayProps {
  chart: IChartApi | null;
  series: ISeriesApi<"Candlestick"> | null;
  width: number;
  height: number;
  zones: ProZoneBox[];
  trendlines: ProTrendline[];
  showZones: boolean;
  showTrendlines: boolean;
  cleanMode: boolean;
  drawTool: DrawToolMode;
  drawColor: string;
  drawings: UserChartDrawing[];
  onAddDrawing: (d: UserChartDrawing) => void;
  chartTimes: number[];
}

/**
 * Synchronized SVG layer anchored directly to Lightweight Charts (time, price) coordinates.
 * Renders shaded institutional Supply/Demand zones, auto-detected S/R trendlines,
 * and interactive user annotations (Trendline, Horizontal Level, Zone Box, Freehand Pen, Text).
 */
export function ChartDrawingAndZonesOverlay({
  chart,
  series,
  width,
  height,
  zones,
  trendlines,
  showZones,
  showTrendlines,
  cleanMode,
  drawTool,
  drawColor,
  drawings,
  onAddDrawing,
  chartTimes,
}: ChartDrawingAndZonesOverlayProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [, setRenderTick] = useState(0);
  const [draftDrawing, setDraftDrawing] = useState<UserChartDrawing | null>(null);

  const forceReposition = useCallback(() => {
    setRenderTick((t) => (t + 1) % 1_000_000);
  }, []);

  useEffect(() => {
    if (!chart) return;
    const unsubRange = () => forceReposition();
    chart.timeScale().subscribeVisibleLogicalRangeChange(unsubRange);
    return () => {
      try {
        chart.timeScale().unsubscribeVisibleLogicalRangeChange(unsubRange);
      } catch {
        // Chart instance may already be disposed
      }
    };
  }, [chart, forceReposition]);

  // Also refresh projection whenever underlying data changes
  useEffect(() => {
    forceReposition();
  }, [zones, trendlines, drawings, width, height, showZones, showTrendlines, forceReposition]);

  const toXY = useCallback(
    (timeSec: number, priceVal: number): { x: number; y: number } | null => {
      if (!chart || !series || chartTimes.length === 0) return null;
      const y = series.priceToCoordinate(priceVal);
      if (y === null || y === undefined) return null;
      let x = chart.timeScale().timeToCoordinate(timeSec as Time);
      if (x === null || x === undefined) {
        // Clamp out-of-range timestamps gracefully using nearest loaded candle
        if (timeSec <= chartTimes[0]) {
          x = chart.timeScale().timeToCoordinate(chartTimes[0] as Time);
        } else if (timeSec >= chartTimes[chartTimes.length - 1]) {
          x = chart.timeScale().timeToCoordinate(chartTimes[chartTimes.length - 1] as Time);
        }
      }
      if (x === null || x === undefined) return null;
      return { x: Number(x), y: Number(y) };
    },
    [chart, series, chartTimes]
  );

  const fromClientXY = useCallback(
    (clientX: number, clientY: number): { time: number; price: number } | null => {
      if (!svgRef.current || !chart || !series || chartTimes.length === 0) return null;
      const rect = svgRef.current.getBoundingClientRect();
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const price = series.coordinateToPrice(localY);
      if (price === null || price === undefined || !Number.isFinite(Number(price))) return null;

      const t = chart.timeScale().coordinateToTime(localX);
      let timeSec = t ? Number(t) : NaN;
      if (!Number.isFinite(timeSec)) {
        const logical = chart.timeScale().coordinateToLogical(localX);
        if (logical !== null && logical !== undefined) {
          const clamped = Math.max(0, Math.min(chartTimes.length - 1, Math.round(Number(logical))));
          timeSec = chartTimes[clamped];
        } else {
          timeSec = chartTimes[chartTimes.length - 1];
        }
      }
      return { time: timeSec, price: Number(price) };
    },
    [chart, series, chartTimes]
  );

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (drawTool === "none") return;
    const pt = fromClientXY(e.clientX, e.clientY);
    if (!pt) return;

    if (drawTool === "hline") {
      onAddDrawing({
        id: `d_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        tool: "hline",
        color: drawColor,
        lineWidth: 2,
        points: [pt],
      });
      return;
    }

    if (drawTool === "text") {
      const label = window.prompt("Enter chart annotation text:");
      if (label && label.trim()) {
        onAddDrawing({
          id: `d_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          tool: "text",
          color: drawColor,
          lineWidth: 1,
          points: [pt],
          text: label.trim(),
        });
      }
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    setDraftDrawing({
      id: `draft_${Date.now()}`,
      tool: drawTool,
      color: drawColor,
      lineWidth: drawTool === "pen" ? 2.5 : 2,
      points: [pt, pt],
    });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draftDrawing) return;
    const pt = fromClientXY(e.clientX, e.clientY);
    if (!pt) return;
    setDraftDrawing((prev) => {
      if (!prev) return null;
      if (prev.tool === "pen") {
        return { ...prev, points: [...prev.points, pt] };
      }
      return { ...prev, points: [prev.points[0], pt] };
    });
  };

  const handlePointerUp = () => {
    if (!draftDrawing) return;
    if (draftDrawing.points.length >= 2) {
      onAddDrawing({
        ...draftDrawing,
        id: `d_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      });
    }
    setDraftDrawing(null);
  };

  const renderUserDrawing = (d: UserChartDrawing) => {
    if (d.tool === "hline" && d.points[0]) {
      const p = toXY(d.points[0].time, d.points[0].price);
      if (!p) return null;
      return (
        <g key={d.id}>
          <line x1={0} y1={p.y} x2={width - 56} y2={p.y} stroke={d.color} strokeWidth={d.lineWidth} strokeDasharray="5 4" />
          <text x={12} y={p.y - 4} fill={d.color} fontSize="10" fontFamily="monospace" fontWeight="bold">
            {d.points[0].price.toFixed(2)}
          </text>
        </g>
      );
    }

    if (d.tool === "text" && d.points[0] && d.text) {
      const p = toXY(d.points[0].time, d.points[0].price);
      if (!p) return null;
      return (
        <g key={d.id}>
          <rect x={p.x - 4} y={p.y - 14} width={Math.max(40, d.text.length * 6.5 + 10)} height={18} rx={4} fill="rgba(15,23,42,0.85)" stroke={d.color} strokeWidth={1} />
          <text x={p.x + 2} y={p.y - 2} fill={d.color} fontSize="11" fontFamily="monospace" fontWeight="bold">
            {d.text}
          </text>
        </g>
      );
    }

    if (d.tool === "trendline" && d.points.length >= 2) {
      const a = toXY(d.points[0].time, d.points[0].price);
      const b = toXY(d.points[1].time, d.points[1].price);
      if (!a || !b) return null;
      return (
        <g key={d.id}>
          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={d.color} strokeWidth={d.lineWidth} />
          <circle cx={a.x} cy={a.y} r={3.5} fill={d.color} />
          <circle cx={b.x} cy={b.y} r={3.5} fill={d.color} />
        </g>
      );
    }

    if (d.tool === "box" && d.points.length >= 2) {
      const a = toXY(d.points[0].time, d.points[0].price);
      const b = toXY(d.points[1].time, d.points[1].price);
      if (!a || !b) return null;
      const rx = Math.min(a.x, b.x);
      const ry = Math.min(a.y, b.y);
      const rw = Math.max(4, Math.abs(b.x - a.x));
      const rh = Math.max(4, Math.abs(b.y - a.y));
      return (
        <rect
          key={d.id}
          x={rx}
          y={ry}
          width={rw}
          height={rh}
          fill={d.color}
          fillOpacity={0.14}
          stroke={d.color}
          strokeWidth={1.5}
        />
      );
    }

    if (d.tool === "pen" && d.points.length >= 2) {
      const coords = d.points
        .map((pt) => toXY(pt.time, pt.price))
        .filter((pt): pt is { x: number; y: number } => pt !== null);
      if (coords.length < 2) return null;
      const pathStr = coords.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
      return <path key={d.id} d={pathStr} fill="none" stroke={d.color} strokeWidth={d.lineWidth} strokeLinecap="round" strokeLinejoin="round" />;
    }

    return null;
  };

  if (width <= 0 || height <= 0) return null;

  return (
    <svg
      ref={svgRef}
      width={width}
      height={height}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className={drawTool !== "none" ? "absolute inset-0 z-20 cursor-crosshair" : "pointer-events-none absolute inset-0 z-10"}
    >
      {/* Shaded Supply & Demand Order Block Zone Rectangles */}
      {!cleanMode &&
        showZones &&
        zones.map((z, idx) => {
          const pTop = toXY(z.start_time, z.high);
          const pBot = toXY(z.end_time, z.low);
          if (!pTop || !pBot) return null;
          const x1 = Math.max(0, Math.min(pTop.x, width - 80));
          const x2 = Math.max(x1 + 30, Math.min(width - 62, pBot.x));
          const yTop = Math.min(pTop.y, pBot.y);
          const rectH = Math.max(8, Math.abs(pBot.y - pTop.y));
          const isDemand = z.kind === "DEMAND";
          const fillCol = isDemand ? "rgba(16, 185, 129, 0.14)" : "rgba(244, 63, 94, 0.14)";
          const strokeCol = isDemand ? "rgba(16, 185, 129, 0.65)" : "rgba(244, 63, 94, 0.65)";
          const textCol = isDemand ? "#34D399" : "#FB7185";
          return (
            <g key={`zone-${idx}-${z.label}`}>
              <rect
                x={x1}
                y={yTop}
                width={x2 - x1}
                height={rectH}
                fill={fillCol}
                stroke={strokeCol}
                strokeWidth={1}
                strokeDasharray={z.status === "BROKEN" ? "4 3" : undefined}
              />
              <text
                x={x1 + 6}
                y={yTop + 12}
                fill={textCol}
                fontSize="9.5"
                fontFamily="monospace"
                fontWeight="bold"
              >
                {z.label} ({z.low.toFixed(1)}–{z.high.toFixed(1)})
              </text>
            </g>
          );
        })}

      {/* Auto Trendlines with Anchor Dots & Touch Count Badges */}
      {!cleanMode &&
        showTrendlines &&
        trendlines.map((tl, idx) => {
          const a = toXY(tl.t1, tl.v1);
          const b = toXY(tl.t2, tl.v2);
          if (!a || !b) return null;
          const isSupport = tl.kind === "SUPPORT";
          const col = isSupport ? "#22D3EE" : "#E879F9";
          const clampedBx = Math.min(width - 70, b.x);
          return (
            <g key={`tl-${idx}`}>
              <line x1={a.x} y1={a.y} x2={clampedBx} y2={b.y} stroke={col} strokeWidth={1.75} />
              <circle cx={a.x} cy={a.y} r={3.5} fill={col} stroke="#0B0F1A" strokeWidth={1} />
              <text
                x={Math.max(10, clampedBx - 110)}
                y={isSupport ? b.y - 6 : b.y - 6}
                fill={col}
                fontSize="9.5"
                fontFamily="monospace"
                fontWeight="bold"
              >
                {tl.label}
              </text>
            </g>
          );
        })}

      {/* User Interactive Drawings */}
      {drawings.map(renderUserDrawing)}
      {draftDrawing && renderUserDrawing(draftDrawing)}
    </svg>
  );
}
