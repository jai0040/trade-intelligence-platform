"use client";

import React from "react";
import type { IndexSnapshot, ScannerHit } from "@/lib/api";
import { cn, formatCurrencyPrice } from "@/lib/utils";

interface MarketMarqueeBarProps {
  indices: IndexSnapshot[];
  scannerHits: ScannerHit[];
  onInspectSymbol?: (symbol: string) => void;
}

export function MarketMarqueeBar({
  indices,
  scannerHits,
  onInspectSymbol,
}: MarketMarqueeBarProps) {
  const indexItems = indices.map((idx) => ({
    key: `idx-${idx.instrument_id}`,
    label: idx.symbol,
    price: idx.last_price,
    currency: idx.currency,
    badge: `${Number(idx.change_pct) >= 0 ? "+" : ""}${Number(idx.change_pct).toFixed(2)}%`,
    up: Number(idx.change_pct) >= 0,
    inspectSym: idx.symbol,
  }));

  const uniqueHits: ScannerHit[] = [];
  const seen = new Set<string>();
  for (const h of scannerHits) {
    if (!seen.has(h.symbol)) {
      seen.add(h.symbol);
      uniqueHits.push(h);
    }
    if (uniqueHits.length >= 12) break;
  }

  const stockItems = uniqueHits.map((h) => ({
    key: `stk-${h.instrument_id}`,
    label: h.symbol,
    price: h.last_price,
    currency: h.currency,
    badge: h.signal_bias,
    up: h.signal_bias !== "SELL",
    inspectSym: h.symbol,
  }));

  const feed = [...indexItems, ...stockItems];
  if (feed.length === 0) return null;

  const doubled = [...feed, ...feed];

  return (
    <div className="mw-marquee-wrap overflow-hidden border-b border-border bg-card/85 backdrop-blur-md py-1.5 text-[11px] font-mono">
      <div className="mw-marquee-track items-center gap-6 px-4">
        {doubled.map((item, i) => (
          <button
            key={`${item.key}-${i}`}
            type="button"
            onClick={() => onInspectSymbol?.(item.inspectSym)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap hover:text-accent transition-colors tabular-nums"
          >
            <span className="font-bold text-foreground">{item.label}</span>
            <span className="text-muted-foreground">
              {formatCurrencyPrice(item.price, item.currency)}
            </span>
            <span
              className={cn(
                "font-semibold",
                item.up
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-red-600 dark:text-red-400"
              )}
            >
              {item.badge}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
