"use client";

import React, { useState } from "react";
import { BarChart3, Layers, LayoutDashboard, LineChart, Radar, Search, Sparkles } from "lucide-react";
import type { NavSectionId } from "@/components/layout/AppShell";
import { cn } from "@/lib/utils";

interface MoneyWellQuickDockProps {
  activeNav: NavSectionId;
  onNavigate: (nav: NavSectionId) => void;
  onOpenSearch?: () => void;
  restrictedNav?: string[];
}

export function MoneyWellQuickDock({
  activeNav,
  onNavigate,
  onOpenSearch,
  restrictedNav = [],
}: MoneyWellQuickDockProps) {
  const [open, setOpen] = useState(false);
  const blocked = new Set(restrictedNav);

  const rawActions: Array<{ id: NavSectionId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: "overview", label: "Dashboard", icon: LayoutDashboard },
    { id: "order-block", label: "Order Flow & Zones", icon: Layers },
    { id: "scanner", label: "Stock Scanner", icon: Radar },
    { id: "opportunities", label: "Trading Opportunities", icon: Sparkles },
    { id: "stock-analysis", label: "Stock Analysis & Charts", icon: LineChart },
    { id: "performance", label: "Historical Performance", icon: BarChart3 },
  ];
  const actions = rawActions.filter((item) => !blocked.has(item.id));

  return (
    <div className="fixed bottom-5 right-5 z-40 flex flex-col items-end gap-2">
      {open && (
        <div className="mw-modal-enter rounded-2xl border border-border bg-card/95 backdrop-blur-md shadow-2xl p-2 space-y-1 text-xs font-mono min-w-[220px]">
          <div className="px-2.5 py-1 text-[11px] font-bold text-accent border-b border-border">
            MoneyWell Quick Jump
          </div>
          {actions.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setOpen(false);
                  onNavigate(item.id);
                }}
                className={cn(
                  "w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors",
                  activeNav === item.id
                    ? "bg-accent/15 text-accent font-semibold"
                    : "text-foreground/85 hover:bg-muted"
                )}
              >
                <Icon className="h-3.5 w-3.5 text-accent shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
          {onOpenSearch && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenSearch();
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-accent/15 text-accent font-semibold border border-accent/30 mt-1"
            >
              <span className="inline-flex items-center gap-2">
                <Search className="h-3.5 w-3.5" />
                Search Any Share
              </span>
              <span className="text-[10px] opacity-80">Ctrl+K</span>
            </button>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="MoneyWell Quick Jump Dock"
        aria-label="Toggle MoneyWell Quick Jump Dock"
        className="mw-coin-fab rounded-full p-1 border-2 border-accent/80 bg-card shadow-xl transition-transform hover:scale-105 active:scale-95"
      >
        <img
          src="/moneywell-logo.jpg"
          alt="MoneyWell Quick Dock"
          className="h-10 w-10 rounded-full object-cover"
        />
      </button>
    </div>
  );
}
