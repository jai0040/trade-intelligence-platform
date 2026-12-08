"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  ChevronRight,
  Compass,
  CreditCard,
  Globe,
  Layers,
  LayoutDashboard,
  LineChart,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Newspaper,
  Pin,
  PinOff,
  Radar,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Star,
  Sun,
  TrendingUp,
  UserCircle,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type { IndexSnapshot, ScannerHit, UserProfile } from "@/lib/api";
import type { StreamConnectionState } from "@/lib/useRealtimeStream";
import { cn, formatMarketClock } from "@/lib/utils";
import { ENABLE_US_MARKET } from "@/lib/marketConfig";
import { ComplianceModal } from "@/components/legal/ComplianceModal";
import { CommandQuickSearchModal } from "@/components/layout/CommandQuickSearchModal";
import { MarketMarqueeBar } from "@/components/layout/MarketMarqueeBar";
import { MoneyWellMotionLayer, triggerGoldSweepBeam } from "@/components/layout/MoneyWellMotionLayer";
import { MoneyWellQuickDock } from "@/components/layout/MoneyWellQuickDock";

export type MarketScope = "ALL" | "IN" | "US";

export type NavSectionId =
  | "overview"
  | "india-market"
  | "us-market"
  | "market-overview"
  | "scanner"
  | "opportunities"
  | "order-block"
  | "pro-desk"
  | "stock-analysis"
  | "news"
  | "ai-analyst"
  | "watchlist"
  | "journal"
  | "performance"
  | "notifications"
  | "subscription"
  | "settings"
  | "admin";

interface NavItem {
  id: NavSectionId;
  label: string;
  group: "Markets" | "Intelligence & Flow" | "Portfolio & Logs" | "Research & Account" | "Administration";
  badge?: string;
  adminOnly?: boolean;
  superAdminOnly?: boolean;
  hiddenInSidebar?: boolean;
  icon: React.ComponentType<{ className?: string }>;
}

const SUBSCRIBER_NAV: NavItem[] = [
  { id: "overview", label: "Dashboard", group: "Markets", icon: LayoutDashboard },
  { id: "india-market", label: "India Market (NSE/BSE)", group: "Markets", icon: TrendingUp },
  { id: "us-market", label: "US Market (NASDAQ/NYSE)", group: "Markets", icon: Globe },
  { id: "market-overview", label: "Market Overview", group: "Markets", icon: Activity },
  { id: "scanner", label: "Stock Scanner", group: "Intelligence & Flow", icon: Radar },
  { id: "opportunities", label: "Trading Opportunities", group: "Intelligence & Flow", icon: Sparkles },
  { id: "order-block", label: "Order Flow & Zones", group: "Intelligence & Flow", badge: "LIVE", icon: Layers },
  { id: "pro-desk", label: "Pro Zone & AI Desk", group: "Intelligence & Flow", badge: "PRO", icon: Compass },
  { id: "stock-analysis", label: "Stock Analysis & Charts", group: "Intelligence & Flow", icon: LineChart },
  { id: "watchlist", label: "Portfolio / Watchlist", group: "Portfolio & Logs", icon: Star },
  { id: "journal", label: "Trading Journal", group: "Portfolio & Logs", icon: BookOpen },
  { id: "performance", label: "Historical Performance", group: "Portfolio & Logs", icon: BarChart3 },
  { id: "news", label: "News & Filings", group: "Research & Account", icon: Newspaper },
  { id: "ai-analyst", label: "AI Analyst", group: "Research & Account", superAdminOnly: true, icon: Bot },
  { id: "notifications", label: "Notifications", group: "Research & Account", icon: Bell },
  { id: "subscription", label: "Subscription & Billing", group: "Research & Account", icon: CreditCard },
  { id: "settings", label: "Account Settings", group: "Research & Account", hiddenInSidebar: true, icon: Settings },
  { id: "admin", label: "Super Admin Panel", group: "Administration", adminOnly: true, icon: ShieldAlert },
];

const NAV_GROUPS: NavItem["group"][] = [
  "Markets",
  "Intelligence & Flow",
  "Portfolio & Logs",
  "Research & Account",
  "Administration",
];

interface AppShellProps {
  children: React.ReactNode;
  activeNav: NavSectionId;
  onNavChange: (nav: NavSectionId) => void;
  marketScope: MarketScope;
  onMarketScopeChange: (scope: MarketScope) => void;
  user: UserProfile | null;
  onLogout?: () => void;
  unreadNotifications?: number;
  streamState?: StreamConnectionState;
  killSwitchEnabled?: boolean;
  indices?: IndexSnapshot[];
  scannerHits?: ScannerHit[];
  onInspectSymbol?: (symbol: string) => void;
}

export function AppShell({
  children,
  activeNav,
  onNavChange,
  marketScope,
  onMarketScopeChange,
  user,
  onLogout,
  unreadNotifications = 0,
  streamState = "offline",
  killSwitchEnabled = false,
  indices = [],
  scannerHits = [],
  onInspectSymbol,
}: AppShellProps) {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarPinned, setSidebarPinned] = useState(false);
  const closeSidebarTimerRef = useRef<number | null>(null);
  const [complianceModalOpen, setComplianceModalOpen] = useState(false);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [clocks, setClocks] = useState<{ ist: string; et: string }>({
    ist: "--:--:--",
    et: "--:--:--",
  });

  // Ensure Dark Mode is strictly applied by default on load
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  // Global Ctrl+K Quick Search shortcut & Escape for mobile drawer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuickSearchOpen((v) => !v);
      } else if (e.key === "Escape") {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const updateClocks = () => {
      const now = new Date();
      setClocks({
        ist: formatMarketClock("Asia/Kolkata", now),
        et: formatMarketClock("America/New_York", now),
      });
    };
    updateClocks();
    const timer = setInterval(updateClocks, 1000);
    return () => clearInterval(timer);
  }, []);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    triggerGoldSweepBeam();
  };

  const restrictedSet = new Set(
    user?.role === "subscriber" ? (user.restricted_nav ?? []) : []
  );

  const visibleNav = SUBSCRIBER_NAV.filter((item) => {
    if (item.hiddenInSidebar) return false;
    if (!ENABLE_US_MARKET && item.id === "us-market") return false;
    if (restrictedSet.has(item.id)) return false;
    if (item.superAdminOnly) return user?.role === "super_admin";
    return !item.adminOnly || user?.role === "super_admin" || user?.role === "admin";
  }).map((item) =>
    item.id === "admin" && user?.role === "admin"
      ? { ...item, label: "Admin Panel" }
      : item
  );

  const openSidebar = () => {
    if (closeSidebarTimerRef.current !== null) {
      window.clearTimeout(closeSidebarTimerRef.current);
      closeSidebarTimerRef.current = null;
    }
    setSidebarOpen(true);
  };

  const scheduleCloseSidebar = () => {
    if (sidebarPinned) return;
    if (closeSidebarTimerRef.current !== null) {
      window.clearTimeout(closeSidebarTimerRef.current);
    }
    closeSidebarTimerRef.current = window.setTimeout(() => {
      closeSidebarTimerRef.current = null;
      setSidebarOpen(false);
    }, 180);
  };

  useEffect(() => {
    return () => {
      if (closeSidebarTimerRef.current !== null) {
        window.clearTimeout(closeSidebarTimerRef.current);
      }
    };
  }, []);

  const isSidebarVisible = sidebarPinned || sidebarOpen;

  const handleNavSelect = (id: NavSectionId) => {
    triggerGoldSweepBeam();
    onNavChange(id);
    if (id === "india-market") onMarketScopeChange("IN");
    if (ENABLE_US_MARKET && id === "us-market") onMarketScopeChange("US");
    setMobileMenuOpen(false);
    if (!sidebarPinned) {
      setSidebarOpen(false);
    }
  };

  return (
    <div className="min-h-screen text-foreground flex flex-col relative">
      <MoneyWellMotionLayer />

      <div className="relative z-30">
        <MarketMarqueeBar
          indices={indices}
          scannerHits={scannerHits}
          onInspectSymbol={onInspectSymbol}
        />
      </div>

      {/* Desktop Left-Edge Hover Sensor + Arrow Handle (when Auto-Hide active) */}
      {!sidebarPinned && !isSidebarVisible && (
        <div
          onMouseEnter={openSidebar}
          onClick={openSidebar}
          title="Hover or click to open MoneyWell menu"
          className="hidden lg:flex fixed left-0 top-[30px] bottom-0 w-4 z-40 items-center cursor-pointer group"
        >
          <div className="h-20 w-3.5 rounded-r-xl border border-l-0 border-accent/45 bg-card/75 backdrop-blur-md flex items-center justify-center text-accent shadow-lg transition-all duration-200 group-hover:w-5 group-hover:bg-accent/20">
            <ChevronRight className="h-3.5 w-3.5" />
          </div>
        </div>
      )}

      <div className="flex flex-1 min-h-0 relative z-10">
        {/* Desktop Auto-Hide / Pinnable Sidebar */}
        <aside
          onMouseEnter={openSidebar}
          onMouseLeave={scheduleCloseSidebar}
          className={cn(
            "hidden lg:flex lg:w-64 lg:flex-col border-r border-border backdrop-blur-xl transition-transform duration-300 ease-out",
            sidebarPinned
              ? "relative z-20 bg-card/45"
              : cn(
                  "fixed left-0 top-[29px] bottom-0 z-40 bg-card/85 shadow-2xl shadow-black/50",
                  isSidebarVisible ? "translate-x-0" : "-translate-x-full pointer-events-none"
                )
          )}
        >
        <div className="h-16 px-4 flex items-center justify-between border-b border-border">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/moneywell-logo.jpg"
              alt="MoneyWell AI Dashboard"
              className="h-10 w-10 rounded-full object-cover shrink-0 shadow-sm ring-1 ring-amber-500/40"
            />
            <div className="min-w-0">
              <div className="text-sm font-bold tracking-tight truncate">MoneyWell AI</div>
              <div className="text-[10px] uppercase tracking-wider text-accent font-medium truncate">
                Dashboard • {ENABLE_US_MARKET ? "Multi-Market" : "NSE/BSE"}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setSidebarPinned((p) => !p);
              setSidebarOpen(true);
            }}
            title={sidebarPinned ? "Auto-hide sidebar on mouse leave" : "Pin sidebar open"}
            aria-label={sidebarPinned ? "Unpin sidebar" : "Pin sidebar"}
            className="p-1.5 rounded-md border border-border/70 text-muted-foreground hover:text-accent hover:border-accent/40 transition-colors shrink-0"
          >
            {sidebarPinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
          {NAV_GROUPS.map((groupName) => {
            const groupItems = visibleNav.filter((item) => item.group === groupName);
            if (groupItems.length === 0) return null;
            return (
              <div key={groupName} className="space-y-1">
                <div className="px-2.5 pt-1 text-[10px] font-mono uppercase tracking-wider text-muted-foreground/80">
                  {groupName}
                </div>
                {groupItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeNav === item.id;
                  const showUnread = item.id === "notifications" && unreadNotifications > 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleNavSelect(item.id)}
                      className={cn(
                        "mw-nav-btn w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium",
                        isActive
                          ? "bg-accent/15 text-accent border border-accent/40 shadow-sm font-semibold"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                      )}
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        {isActive && <span className="h-3.5 w-1 rounded-full bg-accent shrink-0" />}
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {showUnread ? (
                        <span className="px-1.5 py-0.5 rounded-full bg-accent text-accent-foreground text-[10px] font-mono tabular-nums">
                          {unreadNotifications}
                        </span>
                      ) : item.badge ? (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                          {item.badge}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="p-3 border-t border-border text-[11px] text-muted-foreground space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-medium text-foreground">Mode</span>
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-mono text-[10px]">
              SIGNALS-ONLY
            </span>
          </div>
          <p className="text-[10px] leading-relaxed">
            No live broker execution. Charts powered by TradingView Lightweight Charts (Apache-2.0).
          </p>
          <button
            type="button"
            onClick={() => setComplianceModalOpen(true)}
            className="text-[10px] text-accent hover:underline flex items-center gap-1 font-medium pt-0.5"
          >
            Legal &amp; Compliance Disclosures
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/60" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative z-10 w-72 max-w-[85vw] bg-card border-r border-border flex flex-col">
            <div className="h-16 px-4 flex items-center justify-between border-b border-border">
              <div className="flex items-center gap-2.5">
                <img
                  src="/moneywell-logo.jpg"
                  alt="MoneyWell AI Dashboard"
                  className="h-9 w-9 rounded-full object-cover shrink-0 ring-1 ring-amber-500/40"
                />
                <span className="text-sm font-bold tracking-tight">MoneyWell AI Dashboard</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 rounded-md hover:bg-muted"
                aria-label="Close navigation menu"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {visibleNav.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavSelect(item.id)}
                    className={cn(
                      "w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs",
                      activeNav === item.id
                        ? "bg-accent/15 text-accent"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="h-4 w-4" />
                      {item.label}
                    </span>
                    {item.badge && <span className="text-[10px] font-mono">{item.badge}</span>}
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex-1 flex flex-col min-w-0 relative z-10">
        {killSwitchEnabled && (
          <div
            role="alert"
            className="bg-red-500/15 border-b border-red-500/40 px-4 py-2 text-xs text-red-200 flex items-center justify-center gap-2"
          >
            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
            <span>
              <strong>Global Emergency Kill Switch Active:</strong> Automated signal publishing is
              temporarily paused by administration. Historical signals remain readable.
            </span>
          </div>
        )}

        {/* Top Bar */}
        <header className="h-14 border-b border-border bg-card/45 backdrop-blur-md px-4 lg:px-6 flex items-center justify-between gap-3 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-border hover:bg-muted"
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" />
            </button>

            {!sidebarPinned && (
              <button
                type="button"
                onMouseEnter={openSidebar}
                onClick={() => setSidebarOpen((v) => !v)}
                className="hidden lg:inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border border-border/80 bg-background/40 hover:border-accent/50 transition-colors"
                title="Hover or click to open navigation sidebar"
              >
                <img
                  src="/moneywell-logo.jpg"
                  alt="MoneyWell AI Dashboard"
                  className="h-6 w-6 rounded-full object-cover ring-1 ring-amber-500/40"
                />
                <span className="text-xs font-semibold tracking-tight">MoneyWell AI</span>
                <ChevronRight className="h-3.5 w-3.5 text-accent" />
              </button>
            )}

            {/* Persistent Market Switcher */}
            {ENABLE_US_MARKET ? (
              <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
                {(["ALL", "IN", "US"] as const).map((scope) => (
                  <button
                    key={scope}
                    type="button"
                    onClick={() => onMarketScopeChange(scope)}
                    className={cn(
                      "px-2.5 sm:px-3 py-1.5 rounded-md font-medium transition-colors",
                      marketScope === scope
                        ? "bg-card text-foreground shadow-sm border border-border"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {scope === "ALL" ? "All Markets" : scope === "IN" ? "India" : "US"}
                  </button>
                ))}
              </div>
            ) : (
              <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card/85 text-xs font-medium text-foreground shadow-sm">
                <TrendingUp className="h-3.5 w-3.5 text-accent" />
                <span>India Market (NSE/BSE)</span>
              </div>
            )}

            {user && onInspectSymbol && (
              <button
                type="button"
                onClick={() => setQuickSearchOpen(true)}
                className="hidden sm:inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border bg-muted/40 text-xs text-muted-foreground hover:text-foreground hover:border-accent/50 transition-colors"
              >
                <Search className="h-3.5 w-3.5 text-accent" />
                <span>Quick Jump Stock...</span>
                <span className="px-1.5 py-0.5 rounded border border-border bg-card text-[10px] font-mono">
                  Ctrl+K
                </span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {/* Market Clock Pills */}
            <div className="hidden xl:flex items-center gap-2 text-xs font-mono tabular-nums">
              <div className="px-2.5 py-1 rounded-md bg-muted/60 border border-border flex items-center gap-1.5">
                <span className="text-muted-foreground">IST</span>
                <span className="text-foreground">{clocks.ist}</span>
              </div>
              {ENABLE_US_MARKET && (
                <div className="px-2.5 py-1 rounded-md bg-muted/60 border border-border flex items-center gap-1.5">
                  <span className="text-muted-foreground">ET</span>
                  <span className="text-foreground">{clocks.et}</span>
                </div>
              )}
            </div>

            {/* Stream Status Pill */}
            {user && (
              <div
                title={`Real-time stream: ${streamState}`}
                className={cn(
                  "hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-mono",
                  streamState === "connected"
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                    : "border-border bg-muted/40 text-muted-foreground"
                )}
              >
                {streamState === "connected" ? (
                  <Wifi className="h-3.5 w-3.5" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5" />
                )}
                <span className="uppercase">{streamState}</span>
              </div>
            )}

            {/* Notifications Bell */}
            {user && (
              <button
                type="button"
                onClick={() => onNavChange("notifications")}
                className="relative p-2 rounded-lg border border-border hover:bg-muted transition-colors"
                aria-label="Open notifications"
              >
                <Bell className="h-4 w-4" />
                {unreadNotifications > 0 && (
                  <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 rounded-full bg-accent text-accent-foreground text-[10px] font-mono flex items-center justify-center">
                    {unreadNotifications}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-lg border border-border hover:bg-muted transition-colors"
              aria-label="Toggle theme"
              title="Toggle Dark / Light Theme"
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {user ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleNavSelect("settings")}
                  className={cn(
                    "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs transition-colors",
                    activeNav === "settings"
                      ? "border-accent bg-accent/15 text-accent font-semibold"
                      : "border-border hover:bg-muted text-foreground"
                  )}
                  title={`Account Details & Change Password (${user.full_name} • ${user.email})`}
                >
                  <UserCircle className="h-3.5 w-3.5 text-accent" />
                  <span className="hidden md:inline max-w-[110px] truncate">{user.full_name || "Account"}</span>
                  <span className="md:hidden">Account</span>
                </button>
                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border text-xs hover:bg-muted transition-colors"
                  title={`Sign out (${user.email})`}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden md:inline">Sign Out</span>
                </button>
              </div>
            ) : (
              <Link
                href="/login"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Sign In</span>
              </Link>
            )}
          </div>
        </header>

        <main className="mw-page-enter flex-1 p-4 lg:p-6 max-w-7xl w-full mx-auto">
          {children}
        </main>
      </div>
      </div>

      {user && (
        <MoneyWellQuickDock
          activeNav={activeNav}
          onNavigate={handleNavSelect}
          onOpenSearch={onInspectSymbol ? () => setQuickSearchOpen(true) : undefined}
          restrictedNav={user.role === "subscriber" ? (user.restricted_nav ?? []) : []}
        />
      )}

      {onInspectSymbol && (
        <CommandQuickSearchModal
          isOpen={quickSearchOpen}
          onClose={() => setQuickSearchOpen(false)}
          onSelectSymbol={onInspectSymbol}
        />
      )}

      <ComplianceModal
        isOpen={complianceModalOpen}
        onClose={() => setComplianceModalOpen(false)}
      />
    </div>
  );
}
