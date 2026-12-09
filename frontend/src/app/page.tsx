"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Lock, RefreshCw, ShieldCheck } from "lucide-react";
import dynamic from "next/dynamic";
import { AppShell, type MarketScope, type NavSectionId } from "@/components/layout/AppShell";
import { SignalDetailPanel } from "@/components/signals/SignalDetailPanel";
import { OverviewView } from "@/components/views/OverviewView";

const ViewLoader = () => (
  <div className="p-8 text-center text-xs font-mono text-muted-foreground animate-pulse">
    Loading view...
  </div>
);

const AIAnalystView = dynamic(
  () => import("@/components/views/AIAnalystView").then((m) => m.AIAnalystView),
  { ssr: false, loading: ViewLoader }
);
const JournalView = dynamic(
  () => import("@/components/views/JournalView").then((m) => m.JournalView),
  { ssr: false, loading: ViewLoader }
);
const NewsAndDisclosuresView = dynamic(
  () => import("@/components/views/NewsAndDisclosuresView").then((m) => m.NewsAndDisclosuresView),
  { ssr: false, loading: ViewLoader }
);
const NotificationsView = dynamic(
  () => import("@/components/views/NotificationsAndSettingsView").then((m) => m.NotificationsView),
  { ssr: false, loading: ViewLoader }
);
const AccountSettingsView = dynamic(
  () => import("@/components/views/NotificationsAndSettingsView").then((m) => m.AccountSettingsView),
  { ssr: false, loading: ViewLoader }
);
const MarketOverviewView = dynamic(
  () => import("@/components/views/MarketOverviewView").then((m) => m.MarketOverviewView),
  { ssr: false, loading: ViewLoader }
);
const OrderBlockFlowView = dynamic(
  () => import("@/components/views/OrderBlockFlowView").then((m) => m.OrderBlockFlowView),
  { ssr: false, loading: ViewLoader }
);
const ProZoneDeskView = dynamic(
  () => import("@/components/views/ProZoneDeskView").then((m) => m.ProZoneDeskView),
  { ssr: false, loading: ViewLoader }
);
const PerformanceView = dynamic(
  () => import("@/components/views/PerformanceView").then((m) => m.PerformanceView),
  { ssr: false, loading: ViewLoader }
);
const ScannerAndSignalsView = dynamic(
  () => import("@/components/views/ScannerAndSignalsView").then((m) => m.ScannerAndSignalsView),
  { ssr: false, loading: ViewLoader }
);
const StockAnalysisView = dynamic(
  () => import("@/components/views/StockAnalysisView").then((m) => m.StockAnalysisView),
  { ssr: false, loading: ViewLoader }
);
const SubscriptionBillingView = dynamic(
  () => import("@/components/views/SubscriptionBillingView").then((m) => m.SubscriptionBillingView),
  { ssr: false, loading: ViewLoader }
);
const WatchlistView = dynamic(
  () => import("@/components/views/WatchlistView").then((m) => m.WatchlistView),
  { ssr: false, loading: ViewLoader }
);
const SuperAdminView = dynamic(
  () => import("@/components/views/SuperAdminView").then((m) => m.SuperAdminView),
  {
    ssr: false,
    loading: () => (
      <div className="p-8 text-center text-sm text-muted-foreground animate-pulse">
        Loading Super Admin Control Plane...
      </div>
    ),
  }
);
import {
  getApiBaseUrl,
  fetchCongressDisclosures,
  fetchCurrentUser,
  fetchMarketIndices,
  fetchMarketNews,
  fetchMarketOrderBlocks,
  fetchMarketsStatus,
  fetchNotificationPreferences,
  fetchNotifications,
  fetchPerformanceSummary,
  fetchScannerResults,
  fetchSignals,
  fetchUserPreferences,
  fetchWatchlists,
  logoutAccount,
  type CongressDisclosureItem,
  type IndexSnapshot,
  type MarketNewsItem,
  type MarketStatusItem,
  type NotificationItem,
  type NotificationPreferences,
  type PerformanceSummary,
  type ScannerHit,
  type TradingSignalItem,
  type UserPreferences,
  type UserProfile,
  type Watchlist,
} from "@/lib/api";
import { useRealtimeStream } from "@/lib/useRealtimeStream";
import { ENABLE_US_MARKET } from "@/lib/marketConfig";
import { fetchSwrDeduped } from "@/lib/swrCache";

export default function TradingIntelligenceDashboardPage() {
  const [activeNav, setActiveNav] = useState<NavSectionId>("overview");
  const [marketScope, setMarketScope] = useState<MarketScope>(ENABLE_US_MARKET ? "ALL" : "IN");
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [killSwitchEnabled, setKillSwitchEnabled] = useState(false);

  const [marketStatuses, setMarketStatuses] = useState<MarketStatusItem[]>([]);
  const [indices, setIndices] = useState<IndexSnapshot[]>([]);
  const [scannerHits, setScannerHits] = useState<ScannerHit[]>([]);
  const [signals, setSignals] = useState<TradingSignalItem[]>([]);
  const [news, setNews] = useState<MarketNewsItem[]>([]);
  const [disclosures, setDisclosures] = useState<CongressDisclosureItem[]>([]);
  const [stockActNotice, setStockActNotice] = useState(
    "US House Clerk PTR filings may carry up to a 45-day statutory disclosure lag."
  );
  const [performance, setPerformance] = useState<PerformanceSummary | null>(null);
  const [watchlists, setWatchlists] = useState<Watchlist[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences | null>(null);
  const [userPrefs, setUserPrefs] = useState<UserPreferences | null>(null);
  const [selectedSignal, setSelectedSignal] = useState<TradingSignalItem | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string | undefined>(undefined);
  const [liveToast, setLiveToast] = useState<{ id: number; title: string; body: string } | null>(null);
  const [toastPaused, setToastPaused] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const loadDashboardData = useCallback(async () => {
    setRefreshing(true);
    const defaultMarket = ENABLE_US_MARKET ? "ALL" : "IN";
    try {
      const [
        statusRes,
        inIdx,
        usIdx,
        scanRes,
        sigRes,
        newsRes,
        congressRes,
        perfRes,
        wlRes,
        notifRes,
        nPrefRes,
        uPrefRes,
      ] = await Promise.allSettled([
        fetchMarketsStatus(),
        fetchMarketIndices("IN"),
        ENABLE_US_MARKET ? fetchMarketIndices("US") : Promise.resolve([] as IndexSnapshot[]),
        fetchScannerResults({ market: defaultMarket, page_size: 100 }),
        fetchSignals({ market: defaultMarket, page_size: 100 }),
        fetchMarketNews(defaultMarket),
        ENABLE_US_MARKET
          ? fetchCongressDisclosures()
          : Promise.resolve({ market_code: "US", stock_act_notice: "", total: 0, items: [] }),
        fetchPerformanceSummary(defaultMarket),
        fetchWatchlists(),
        fetchNotifications(),
        fetchNotificationPreferences(),
        fetchUserPreferences(),
      ]);

      if (statusRes.status === "fulfilled") {
        setMarketStatuses(
          ENABLE_US_MARKET
            ? statusRes.value
            : statusRes.value.filter((m) => m.market_code === "IN")
        );
      }
      const mergedIndices: IndexSnapshot[] = [];
      if (inIdx.status === "fulfilled") mergedIndices.push(...inIdx.value);
      if (ENABLE_US_MARKET && usIdx.status === "fulfilled") mergedIndices.push(...usIdx.value);
      setIndices(mergedIndices);
      if (scanRes.status === "fulfilled") setScannerHits(scanRes.value.items);
      if (sigRes.status === "fulfilled") setSignals(sigRes.value.items);
      if (newsRes.status === "fulfilled") setNews(newsRes.value.items);
      if (congressRes.status === "fulfilled") {
        setDisclosures(congressRes.value.items);
        setStockActNotice(congressRes.value.stock_act_notice);
      }
      if (perfRes.status === "fulfilled") setPerformance(perfRes.value);
      if (wlRes.status === "fulfilled") setWatchlists(wlRes.value);
      if (notifRes.status === "fulfilled") {
        setNotifications(notifRes.value.items);
        setUnreadCount(notifRes.value.unread_count);
      }
      if (nPrefRes.status === "fulfilled") setNotifPrefs(nPrefRes.value);
      if (uPrefRes.status === "fulfilled") setUserPrefs(uPrefRes.value);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetch(`${getApiBaseUrl()}/api/v1/health`, { credentials: "include" })
      .then((r) => r.json())
      .then((data) => {
        if (data?.kill_switch?.enabled) setKillSwitchEnabled(true);
      })
      .catch(() => {});

    fetchCurrentUser()
      .then((u) => {
        setUser(u);
        setAuthChecked(true);
        void loadDashboardData();
        // Jittered idle pre-warm of Order Flow & Zones + secondary chunks when plan allows it
        const prewarmDelay = 600 + Math.floor(Math.random() * 900);
        const blocked = new Set(u.role === "subscriber" ? (u.restricted_nav ?? []) : []);
        window.setTimeout(() => {
          if (!blocked.has("order-block")) {
            void fetchSwrDeduped("order-blocks:IN:5m", () => fetchMarketOrderBlocks("IN", "5m"), 20_000).catch(() => {});
            void import("@/components/views/OrderBlockFlowView");
          }
          void import("@/components/views/StockAnalysisView");
        }, prewarmDelay);
      })
      .catch(() => {
        setUser(null);
        setAuthChecked(true);
      });
  }, [loadDashboardData]);

  const wsSyncTimerRef = useRef<number | null>(null);
  const refreshSelectiveSnapshot = useCallback((kind: "signals" | "market" | "notifications" | "all") => {
    if (wsSyncTimerRef.current !== null) return;
    // Random jitter (350ms - 2150ms) prevents 1,000+ simultaneous REST storms on WS broadcasts
    const jitterMs = 350 + Math.floor(Math.random() * 1800);
    wsSyncTimerRef.current = window.setTimeout(() => {
      wsSyncTimerRef.current = null;
      const defaultMarket = ENABLE_US_MARKET ? "ALL" : "IN";
      if (kind === "all") {
        void loadDashboardData();
      } else if (kind === "notifications") {
        void fetchNotifications()
          .then((res) => {
            setNotifications(res.items);
            setUnreadCount(res.unread_count);
          })
          .catch(() => {});
      } else if (kind === "market") {
        void Promise.allSettled([
          fetchMarketsStatus(),
          fetchMarketIndices("IN"),
        ]).then(([statusRes, inIdx]) => {
          if (statusRes.status === "fulfilled") {
            setMarketStatuses(
              ENABLE_US_MARKET
                ? statusRes.value
                : statusRes.value.filter((m) => m.market_code === "IN")
            );
          }
          if (inIdx.status === "fulfilled") setIndices(inIdx.value);
        });
      } else if (kind === "signals") {
        void Promise.allSettled([
          fetchSignals({ market: defaultMarket, page_size: 100 }),
          fetchScannerResults({ market: defaultMarket, page_size: 100 }),
          fetchPerformanceSummary(defaultMarket),
        ]).then(([sigRes, scanRes, perfRes]) => {
          if (sigRes.status === "fulfilled") setSignals(sigRes.value.items);
          if (scanRes.status === "fulfilled") setScannerHits(scanRes.value.items);
          if (perfRes.status === "fulfilled") setPerformance(perfRes.value);
        });
      }
    }, jitterMs);
  }, [loadDashboardData]);

  useEffect(() => {
    return () => {
      if (wsSyncTimerRef.current !== null) {
        window.clearTimeout(wsSyncTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!liveToast || toastPaused) return;
    const timer = window.setTimeout(() => {
      setLiveToast(null);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [liveToast, toastPaused]);

  const streamState = useRealtimeStream({
    enabled: Boolean(user),
    onEvent: (env) => {
      if (env.type === "notification.created") {
        const p = env.payload ?? {};
        const title = String(p.title ?? "New Alert");
        const body = String(p.body ?? "");
        if (notifPrefs?.in_app_enabled !== false) {
          setLiveToast({ id: Date.now(), title, body });
          setToastPaused(false);
        }
        if (
          notifPrefs?.browser_push_enabled &&
          typeof window !== "undefined" &&
          "Notification" in window &&
          window.Notification.permission === "granted"
        ) {
          try {
            new window.Notification(title, { body });
          } catch {
            // Ignore browser push errors
          }
        }
        refreshSelectiveSnapshot("notifications");
        return;
      }
      if (env.type === "signal.created" || env.type === "signal.updated") {
        refreshSelectiveSnapshot("signals");
      } else if (env.type === "market.status") {
        refreshSelectiveSnapshot("market");
      }
    },
    onResyncRequired: () => {
      refreshSelectiveSnapshot("all");
    },
  });

  useEffect(() => {
    if (!user) return;
    const intervalMs = 45000 + Math.floor(Math.random() * 15000);
    const timer = setInterval(() => {
      void fetchNotifications()
        .then((res) => {
          setNotifications(res.items);
          setUnreadCount(res.unread_count);
        })
        .catch(() => {});
    }, intervalMs);
    return () => clearInterval(timer);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const defaultMarket = ENABLE_US_MARKET ? "ALL" : "IN";
    const liveTimer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void Promise.allSettled([
        fetchSignals({ market: defaultMarket, page_size: 100 }),
        fetchScannerResults({ market: defaultMarket, page_size: 100 }),
        fetchMarketIndices("IN"),
        fetchMarketsStatus(),
      ]).then(([sigRes, scanRes, inIdx, statusRes]) => {
        if (sigRes.status === "fulfilled") setSignals(sigRes.value.items);
        if (scanRes.status === "fulfilled") setScannerHits(scanRes.value.items);
        if (inIdx.status === "fulfilled") setIndices(inIdx.value);
        if (statusRes.status === "fulfilled") {
          setMarketStatuses(
            ENABLE_US_MARKET
              ? statusRes.value
              : statusRes.value.filter((m) => m.market_code === "IN")
          );
        }
      });
    }, 10_000);
    return () => clearInterval(liveTimer);
  }, [user]);

  const handleLogout = async () => {
    try {
      await logoutAccount();
    } finally {
      setUser(null);
      window.location.assign("/login");
    }
  };

  return (
    <AppShell
      activeNav={activeNav}
      onNavChange={setActiveNav}
      marketScope={marketScope}
      onMarketScopeChange={setMarketScope}
      user={user}
      onLogout={handleLogout}
      unreadNotifications={unreadCount}
      streamState={streamState}
      killSwitchEnabled={killSwitchEnabled}
      indices={indices}
      scannerHits={scannerHits}
      onInspectSymbol={(sym) => {
        setSelectedSymbol(sym);
        setActiveNav("stock-analysis");
      }}
    >
      {!authChecked ? (
        <div className="py-24 text-center text-sm text-muted-foreground">
          Verifying secure session...
        </div>
      ) : !user ? (
        <section className="max-w-xl mx-auto my-12 rounded-2xl border border-border bg-card p-8 text-center space-y-5">
          <img
            src="/moneywell-logo.jpg"
            alt="MoneyWell AI Dashboard"
            className="mx-auto h-16 w-16 rounded-full object-cover shadow-md ring-2 ring-amber-500/40"
          />
          <div className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              MoneyWell AI Dashboard
            </h1>
            <p className="text-xs font-medium text-amber-600 dark:text-amber-400">
              Your trusted Investment Partner
            </p>
            <p className="text-sm text-muted-foreground">
              {ENABLE_US_MARKET
                ? "Sign in with your subscriber account to access real-time India (NSE/BSE) & US (NASDAQ/NYSE) stock scans, Order Flow & Zones, risk-validated signals, and live charts."
                : "Sign in with your subscriber account to access real-time India (NSE/BSE) stock scans, Order Flow & Zones, risk-validated signals, and live charts."}
            </p>
          </div>
          <div className="flex items-center justify-center gap-3">
            <Link
              href="/login"
              className="px-5 py-2.5 rounded-lg bg-accent text-accent-foreground text-sm font-semibold hover:opacity-90"
            >
              Sign In
            </Link>
            <Link
              href="/register"
              className="px-5 py-2.5 rounded-lg border border-border text-sm font-medium hover:bg-muted"
            >
              Create Account
            </Link>
          </div>
          <div className="inline-flex items-center gap-2 text-xs text-emerald-400 font-mono pt-2">
            <ShieldCheck className="h-4 w-4" />
            <span>SIGNALS-ONLY • SINGLE ACTIVE SESSION ENFORCED</span>
          </div>
        </section>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={() => void loadDashboardData()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-border bg-card text-xs text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span>{refreshing ? "Syncing..." : "Refresh Data"}</span>
            </button>
          </div>

          {(() => {
            const isRestrictedForSubscriber =
              user.role === "subscriber" && (user.restricted_nav ?? []).includes(activeNav);
            if (isRestrictedForSubscriber) {
              const requiredPlanLabel =
                activeNav === "opportunities"
                  ? "PLUS (Most Popular) ₹499/mo or PRO (Premium) ₹699/mo"
                  : "PRO (Premium) ₹699/mo";
              return (
                <section className="max-w-xl mx-auto my-10 rounded-2xl border border-amber-500/35 bg-card p-7 text-center space-y-4">
                  <div className="mx-auto h-12 w-12 rounded-full bg-amber-500/15 border border-amber-500/35 flex items-center justify-center">
                    <Lock className="h-5 w-5 text-amber-400" />
                  </div>
                  <div className="space-y-1.5">
                    <h2 className="text-lg font-semibold">Plan Upgrade Required</h2>
                    <p className="text-xs text-muted-foreground">
                      Your current plan (
                      <span className="font-semibold text-foreground">
                        {user.plan_name || "REGULAR (Beginner) ₹199"}
                      </span>
                      ) does not include this module. Upgrade to{" "}
                      <span className="font-semibold text-accent">{requiredPlanLabel}</span> to unlock it.
                    </p>
                  </div>
                  <div className="flex items-center justify-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => setActiveNav("subscription")}
                      className="px-4 py-2 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90"
                    >
                      Upgrade Plan in Subscription &amp; Billing →
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveNav("overview")}
                      className="px-3.5 py-2 rounded-lg border border-border text-xs hover:bg-muted"
                    >
                      Back to Dashboard
                    </button>
                  </div>
                </section>
              );
            }
            return null;
          })() ?? (
          activeNav === "overview" ? (
            <OverviewView
              marketScope={marketScope}
              marketStatuses={marketStatuses}
              indices={indices}
              signals={signals}
              news={news}
              performance={performance}
              onSelectSignal={setSelectedSignal}
              onOpenScanner={() =>
                setActiveNav(
                  user.role === "subscriber" && (user.restricted_nav ?? []).includes("opportunities")
                    ? "scanner"
                    : "opportunities"
                )
              }
            />
          ) : activeNav === "market-overview" ? (
            <MarketOverviewView
              marketScope={marketScope}
              marketStatuses={marketStatuses}
              indices={indices}
              scannerHits={scannerHits}
              signals={signals}
              onSelectSignal={setSelectedSignal}
              onOpenStockAnalysis={() => setActiveNav("stock-analysis")}
            />
          ) : activeNav === "scanner" ? (
            <ScannerAndSignalsView
              mode="scanner"
              title="Multi-Market Stock Scanner"
              marketScope={marketScope}
              scannerHits={scannerHits}
              signals={signals}
              onSelectSignal={setSelectedSignal}
              onInspectSymbol={(sym) => {
                setSelectedSymbol(sym);
                setActiveNav("stock-analysis");
              }}
            />
          ) : activeNav === "opportunities" ||
            activeNav === "india-market" ||
            activeNav === "us-market" ? (
            <ScannerAndSignalsView
              mode="opportunities"
              title={
                activeNav === "india-market"
                  ? "India Market (NSE/BSE) Signals"
                  : activeNav === "us-market"
                    ? "US Market (NASDAQ/NYSE) Signals"
                    : "Trading Opportunities"
              }
              marketScope={marketScope}
              scannerHits={scannerHits}
              signals={signals}
              onSelectSignal={setSelectedSignal}
            />
          ) : activeNav === "order-block" ? (
            <OrderBlockFlowView
              marketScope={marketScope}
              onInspectSymbol={(sym) => {
                setSelectedSymbol(sym);
                setActiveNav("stock-analysis");
              }}
            />
          ) : activeNav === "pro-desk" ? (
            <ProZoneDeskView marketScope={marketScope} />
          ) : activeNav === "stock-analysis" ? (
            <StockAnalysisView marketScope={marketScope} initialSymbol={selectedSymbol} />
          ) : activeNav === "news" ? (
            <NewsAndDisclosuresView
              marketScope={marketScope}
              news={news}
              disclosures={disclosures}
              stockActNotice={stockActNotice}
            />
          ) : activeNav === "ai-analyst" && user.role === "super_admin" ? (
            <AIAnalystView marketScope={marketScope} />
          ) : activeNav === "watchlist" ? (
            <WatchlistView
              watchlists={watchlists}
              onRefresh={loadDashboardData}
              onInspectSymbol={(sym) => {
                setSelectedSymbol(sym);
                setActiveNav("stock-analysis");
              }}
            />
          ) : activeNav === "notifications" ? (
            <NotificationsView
              notifications={notifications}
              unreadCount={unreadCount}
              prefs={notifPrefs}
              onRefresh={loadDashboardData}
              onPrefsUpdated={setNotifPrefs}
              onInspectSymbol={(sym) => {
                setSelectedSymbol(sym);
                setActiveNav("stock-analysis");
              }}
            />
          ) : activeNav === "settings" ? (
            <AccountSettingsView
              user={user}
              userPrefs={userPrefs}
              onRefresh={loadDashboardData}
            />
          ) : activeNav === "journal" ? (
            <JournalView />
          ) : activeNav === "performance" ? (
            <PerformanceView marketScope={marketScope} />
          ) : activeNav === "admin" && (user.role === "super_admin" || user.role === "admin") ? (
            <SuperAdminView currentUser={user} />
          ) : activeNav === "subscription" ? (
            <SubscriptionBillingView user={user} onRefresh={loadDashboardData} />
          ) : null
          )}
        </div>
      )}

      {selectedSignal && (
        <SignalDetailPanel
          signal={signals.find((s) => s.id === selectedSignal.id) ?? selectedSignal}
          onClose={() => setSelectedSignal(null)}
        />
      )}

      {liveToast && (
        <div
          onMouseEnter={() => setToastPaused(true)}
          onMouseLeave={() => setToastPaused(false)}
          className="fixed bottom-4 right-4 z-50 max-w-sm rounded-xl border border-accent/50 bg-card/95 backdrop-blur-md p-4 shadow-2xl space-y-1.5 animate-in fade-in slide-in-from-bottom-4"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-accent">{liveToast.title}</span>
            <button
              type="button"
              onClick={() => setLiveToast(null)}
              aria-label="Close notification"
              className="text-[11px] text-muted-foreground hover:text-foreground"
            >
              ✕
            </button>
          </div>
          <p className="text-xs text-muted-foreground">{liveToast.body}</p>
          <div className="flex items-center justify-between gap-3 pt-0.5">
            <button
              type="button"
              onClick={() => {
                setLiveToast(null);
                setActiveNav("notifications");
              }}
              className="text-[11px] font-medium text-accent hover:underline"
            >
              Open Notifications Center →
            </button>
            <span className="text-[10px] font-mono text-muted-foreground">
              {toastPaused ? "Paused" : "Auto-hides in 5s"}
            </span>
          </div>
        </div>
      )}
    </AppShell>
  );
}
