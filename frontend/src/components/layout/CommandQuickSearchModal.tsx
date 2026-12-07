"use client";

import React, { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { searchInstruments, type InstrumentSummary } from "@/lib/api";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { cn } from "@/lib/utils";

interface CommandQuickSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectSymbol: (symbol: string) => void;
}

const DEFAULT_QUICK_STOCKS = [
  { symbol: "RELIANCE", company_name: "Reliance Industries Ltd." },
  { symbol: "TCS", company_name: "Tata Consultancy Services Ltd." },
  { symbol: "WIPRO", company_name: "Wipro Ltd." },
  { symbol: "HDFCBANK", company_name: "HDFC Bank Ltd." },
  { symbol: "ICICIBANK", company_name: "ICICI Bank Ltd." },
  { symbol: "KOTAKBANK", company_name: "Kotak Mahindra Bank Ltd." },
  { symbol: "SBIN", company_name: "State Bank of India" },
  { symbol: "BHARTIARTL", company_name: "Bharti Airtel Ltd." },
];

export function CommandQuickSearchModal({
  isOpen,
  onClose,
  onSelectSymbol,
}: CommandQuickSearchModalProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<InstrumentSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const displayedItems = query.trim()
    ? results.map((inst) => ({
        key: inst.instrument_id,
        symbol: inst.symbol,
        code: inst.canonical_code,
        companyName: inst.company_name,
      }))
    : DEFAULT_QUICK_STOCKS.map((item) => ({
        key: item.symbol,
        symbol: item.symbol,
        code: `NSE:${item.symbol}`,
        companyName: item.company_name,
      }));

  useEffect(() => {
    setActiveIndex(0);
  }, [query, isOpen, results.length]);

  useEffect(() => {
    const activeBtn = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`);
    activeBtn?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      searchInstruments(trimmed, "IN")
        .then((list) => {
          if (!cancelled) setResults(list.slice(0, 10));
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, query]);

  if (!isOpen) return null;

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (displayedItems.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % displayedItems.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + displayedItems.length) % displayedItems.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = displayedItems[activeIndex] ?? displayedItems[0];
      if (target) {
        onSelectSymbol(target.symbol);
        onClose();
      }
    }
  };

  return (
    <ModalPortal isOpen={isOpen} onClose={onClose}>
      <div
        className="fixed inset-0 z-[100] bg-black/55 backdrop-blur-md flex items-start justify-center pt-20 p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="mw-modal-enter w-full max-w-lg rounded-2xl border border-amber-500/25 bg-card/95 backdrop-blur-xl shadow-2xl overflow-hidden">
          <div className="p-3 border-b border-border flex items-center gap-2.5">
            <Search className="h-4 w-4 text-accent shrink-0" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder="Search any of 2,800+ NSE stocks (↑/↓ & Enter to open)..."
              className="w-full bg-transparent text-sm outline-none"
            />
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md border border-border text-muted-foreground hover:text-foreground"
              aria-label="Close quick search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div ref={listRef} className="max-h-72 overflow-y-auto divide-y divide-border">
            {loading ? (
              <div className="p-4 text-xs text-muted-foreground text-center">Searching NSE catalog...</div>
            ) : query.trim() && displayedItems.length === 0 ? (
              <div className="p-4 text-xs text-muted-foreground text-center">No matching NSE stocks found.</div>
            ) : (
              displayedItems.map((item, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-idx={idx}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      onSelectSymbol(item.symbol);
                      onClose();
                    }}
                    className={cn(
                      "w-full px-4 py-2.5 text-left flex items-center justify-between text-xs transition-colors",
                      isActive ? "bg-accent/15 border-l-2 border-accent" : "hover:bg-muted/60"
                    )}
                  >
                    <div className="truncate pr-2">
                      <span className={cn("font-mono font-bold", isActive ? "text-accent" : "text-foreground")}>
                        {item.code}
                      </span>
                      <span className="text-muted-foreground ml-2">{item.companyName}</span>
                    </div>
                    <span className="text-[11px] font-mono text-accent shrink-0">Open Chart →</span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
