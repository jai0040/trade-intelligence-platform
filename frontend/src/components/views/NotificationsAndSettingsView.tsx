"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Bell,
  BellRing,
  CheckCheck,
  Eye,
  EyeOff,
  KeyRound,
  LineChart,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import {
  changeUserPassword,
  clearNotifications,
  createPriceAlert,
  deleteNotification,
  deletePriceAlert,
  evaluatePriceAlerts,
  fetchInstrumentQuote,
  fetchNotificationPreferences,
  fetchPriceAlerts,
  markAllNotificationsRead,
  markNotificationRead,
  searchInstruments,
  sendTestNotification,
  updateNotificationPreferences,
  updateUserPreferences,
  updateUserProfile,
  type InstrumentSummary,
  type LiveQuoteSnapshot,
  type NotificationItem,
  type NotificationPreferences,
  type PriceAlertItem,
  type UserPreferences,
  type UserProfile,
} from "@/lib/api";
import { cn, formatCurrencyPrice, formatUtcTimestamp } from "@/lib/utils";
import { ENABLE_US_MARKET } from "@/lib/marketConfig";
import { fetchSwrDeduped, getSwrCached, invalidateSwrPrefix } from "@/lib/swrCache";
import { MoneyWellSelect } from "@/components/ui/MoneyWellSelect";

interface NotificationsViewProps {
  notifications: NotificationItem[];
  unreadCount: number;
  prefs: NotificationPreferences | null;
  onRefresh: () => Promise<void>;
  onPrefsUpdated?: (next: NotificationPreferences) => void;
  onInspectSymbol?: (symbolOrCode: string) => void;
}

const PREF_BOOLEAN_KEYS: Array<keyof Pick<
  NotificationPreferences,
  | "in_app_enabled"
  | "browser_push_enabled"
  | "email_enabled"
  | "notify_new_signals"
  | "notify_entry_hit"
  | "notify_target_hit"
  | "notify_stop_hit"
  | "notify_signal_expiry"
  | "notify_market_news"
  | "notify_market_reports"
>> = [
  "in_app_enabled",
  "browser_push_enabled",
  "email_enabled",
  "notify_new_signals",
  "notify_entry_hit",
  "notify_target_hit",
  "notify_stop_hit",
  "notify_signal_expiry",
  "notify_market_news",
  "notify_market_reports",
];

function extractPrefBooleans(p: NotificationPreferences): Partial<NotificationPreferences> {
  const payload: Partial<NotificationPreferences> = {};
  for (const k of PREF_BOOLEAN_KEYS) {
    payload[k] = Boolean(p[k]);
  }
  return payload;
}

const CATEGORIES = ["ALL", "NEW_SIGNAL", "PRICE_ALERT", "TARGET_HIT", "STOP_HIT", "SYSTEM"] as const;

export function NotificationsView({
  notifications,
  unreadCount,
  prefs,
  onRefresh,
  onPrefsUpdated,
  onInspectSymbol,
}: NotificationsViewProps) {
  const [pushStatus, setPushStatus] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localPrefs, setLocalPrefs] = useState<NotificationPreferences | null>(prefs);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefSavedMsg, setPrefSavedMsg] = useState<string | null>(null);
  const latestPrefsRef = useRef<NotificationPreferences | null>(prefs);
  const prefSaveSeqRef = useRef(0);

  // Filters
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");

  // Price Alerts state
  const [alerts, setAlerts] = useState<PriceAlertItem[]>(
    () => getSwrCached<PriceAlertItem[]>("price-alerts") ?? []
  );
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [showCreateAlert, setShowCreateAlert] = useState(false);
  const [stockQuery, setStockQuery] = useState("");
  const [stockMatches, setStockMatches] = useState<InstrumentSummary[]>([]);
  const [stockMatchIdx, setStockMatchIdx] = useState(0);
  const [selectedInst, setSelectedInst] = useState<InstrumentSummary | null>(null);
  const [selectedLiveQuote, setSelectedLiveQuote] = useState<LiveQuoteSnapshot | null>(null);
  const [selectedQuoteLoading, setSelectedQuoteLoading] = useState(false);

  const pickAlertInstrument = (inst: InstrumentSummary) => {
    setSelectedInst(inst);
    setStockMatches([]);
    setSelectedLiveQuote(null);
    setSelectedQuoteLoading(true);
    void fetchInstrumentQuote(inst.canonical_code)
      .then((res) => {
        const q = res.live_quote ?? null;
        setSelectedLiveQuote(q);
        if (q?.last_price) {
          setThresholdPrice(String(q.last_price));
        }
      })
      .catch(() => setSelectedLiveQuote(null))
      .finally(() => setSelectedQuoteLoading(false));
  };
  const [ruleType, setRuleType] = useState<"PRICE_ABOVE" | "PRICE_BELOW">("PRICE_ABOVE");
  const [thresholdPrice, setThresholdPrice] = useState("");
  const [rearm, setRearm] = useState(false);
  const [creatingAlert, setCreatingAlert] = useState(false);

  const loadAlerts = async (force = false) => {
    const cached = getSwrCached<PriceAlertItem[]>("price-alerts");
    if (cached && !force) {
      setAlerts(cached);
      setAlertsLoading(false);
    } else if (!cached) {
      setAlertsLoading(true);
    }
    try {
      if (force) invalidateSwrPrefix("price-alerts");
      const list = await fetchSwrDeduped("price-alerts", () => fetchPriceAlerts(), force ? 0 : 15_000);
      setAlerts(list);
    } catch {
      if (!cached) setAlerts([]);
    } finally {
      setAlertsLoading(false);
    }
  };

  useEffect(() => {
    void loadAlerts(false);
  }, []);

  useEffect(() => {
    if (!prefs) return;
    if (prefSaveSeqRef.current === 0) {
      setLocalPrefs(prefs);
      latestPrefsRef.current = prefs;
    }
  }, [prefs]);

  useEffect(() => {
    let active = true;
    const seqAtStart = prefSaveSeqRef.current;
    void fetchNotificationPreferences()
      .then((fresh) => {
        if (!active || prefSaveSeqRef.current !== seqAtStart) return;
        setLocalPrefs(fresh);
        latestPrefsRef.current = fresh;
        onPrefsUpdated?.(fresh);
      })
      .catch(() => {
        // Keep prop fallback silently
      });
    return () => {
      active = false;
    };
  }, [onPrefsUpdated]);

  useEffect(() => {
    if (!actionMessage) return;
    const t = window.setTimeout(() => setActionMessage(null), 5000);
    return () => window.clearTimeout(t);
  }, [actionMessage]);

  useEffect(() => {
    if (!pushStatus) return;
    const t = window.setTimeout(() => setPushStatus(null), 5000);
    return () => window.clearTimeout(t);
  }, [pushStatus]);

  useEffect(() => {
    if (!prefSavedMsg) return;
    const t = window.setTimeout(() => setPrefSavedMsg(null), 3500);
    return () => window.clearTimeout(t);
  }, [prefSavedMsg]);

  const persistPreferences = async (nextDraft: NotificationPreferences, prevSnapshot: NotificationPreferences) => {
    const seq = ++prefSaveSeqRef.current;
    setSavingPrefs(true);
    setPrefSavedMsg(null);
    setError(null);
    try {
      const updated = await updateNotificationPreferences(extractPrefBooleans(nextDraft));
      if (seq === prefSaveSeqRef.current) {
        setLocalPrefs(updated);
        latestPrefsRef.current = updated;
        onPrefsUpdated?.(updated);
        setPrefSavedMsg("Preferences saved");
      }
    } catch (err: unknown) {
      if (seq === prefSaveSeqRef.current) {
        setLocalPrefs(prevSnapshot);
        latestPrefsRef.current = prevSnapshot;
        setError(err instanceof Error ? err.message : "Failed to update preference");
      }
    } finally {
      if (seq === prefSaveSeqRef.current) {
        setSavingPrefs(false);
      }
    }
  };

  const handleTogglePref = async (key: keyof NotificationPreferences, value: boolean) => {
    const base = latestPrefsRef.current ?? localPrefs ?? prefs;
    if (!base) return;
    setError(null);
    setPrefSavedMsg(null);
    if (key === "browser_push_enabled" && value && typeof window !== "undefined" && "Notification" in window) {
      const perm = await window.Notification.requestPermission();
      setPushStatus(`Browser notification permission: ${perm}`);
      if (perm !== "granted") {
        const reverted = { ...base, browser_push_enabled: false };
        setLocalPrefs(reverted);
        latestPrefsRef.current = reverted;
        return;
      }
    }
    const nextDraft: NotificationPreferences = { ...base, [key]: value };
    setLocalPrefs(nextDraft);
    latestPrefsRef.current = nextDraft;
    await persistPreferences(nextDraft, base);
  };

  const handleSavePrefsClick = async () => {
    const current = latestPrefsRef.current ?? localPrefs ?? prefs;
    if (!current) return;
    await persistPreferences(current, prefs ?? current);
  };

  const handleSearchStocks = async (q: string) => {
    setStockQuery(q);
    if (!q.trim()) {
      setStockMatches([]);
      return;
    }
    try {
      const res = await searchInstruments(q.trim(), ENABLE_US_MARKET ? "ALL" : "IN");
      setStockMatches(res.slice(0, 6));
    } catch {
      setStockMatches([]);
    }
  };

  const handleCreateAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInst) {
      setError("Please select a stock from the dropdown.");
      return;
    }
    setCreatingAlert(true);
    setError(null);
    setActionMessage(null);
    try {
      const created = await createPriceAlert({
        instrument_id: selectedInst.canonical_code,
        rule_type: ruleType,
        threshold_value: thresholdPrice,
        rearm,
      });
      setActionMessage(
        `Price alert set: notify when ${created.canonical_code} goes ${
          created.rule_type === "PRICE_ABOVE" ? "above" : "below"
        } ${formatCurrencyPrice(created.threshold_value, created.currency)}.`
      );
      setShowCreateAlert(false);
      setSelectedInst(null);
      setSelectedLiveQuote(null);
      setStockQuery("");
      setThresholdPrice("");
      setRearm(false);
      await loadAlerts(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create price alert");
    } finally {
      setCreatingAlert(false);
    }
  };

  const handleEvaluateNow = async () => {
    setEvaluating(true);
    setError(null);
    setActionMessage(null);
    try {
      const res = await evaluatePriceAlerts();
      await Promise.all([onRefresh(), loadAlerts(true)]);
      setActionMessage(
        `Checked live prices & signals: ${res.alerts_triggered} price alert(s) triggered, ${res.signals_synced} new signal notification(s).`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to evaluate alerts");
    } finally {
      setEvaluating(false);
    }
  };

  const handleSendTest = async () => {
    setError(null);
    setActionMessage(null);
    try {
      const n = await sendTestNotification();
      if (
        prefs?.browser_push_enabled &&
        typeof window !== "undefined" &&
        "Notification" in window &&
        window.Notification.permission === "granted"
      ) {
        new window.Notification(n.title, { body: n.body });
      }
      setActionMessage("Test notification delivered to your inbox (and browser push if enabled).");
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to send test alert");
    }
  };

  const visibleNotifications = notifications.filter((n) => {
    if (unreadOnly && n.is_read) return false;
    if (categoryFilter !== "ALL" && n.category !== categoryFilter) return false;
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Header & Global Controls */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2">
            <Bell className="h-5 w-5 text-accent" />
            Notifications Center ({unreadCount} unread)
          </h1>
          <p className="text-xs text-muted-foreground">
            Real-time signal alerts, custom NSE stock price triggers, and opt-in browser desktop push
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleEvaluateNow()}
            disabled={evaluating}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card text-xs hover:bg-muted disabled:opacity-50"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", evaluating && "animate-spin text-accent")} />
            <span>{evaluating ? "Checking..." : "Check Alerts Now"}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSendTest()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-accent/40 bg-accent/10 text-accent text-xs font-medium hover:bg-accent/20"
          >
            <BellRing className="h-3.5 w-3.5" />
            <span>Send Test Alert</span>
          </button>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={async () => {
                await markAllNotificationsRead();
                await onRefresh();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card text-xs hover:bg-muted"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              <span>Mark All Read</span>
            </button>
          )}
          {notifications.some((n) => n.is_read) && (
            <button
              type="button"
              onClick={async () => {
                await clearNotifications(true);
                await onRefresh();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card text-xs text-muted-foreground hover:text-red-400 hover:bg-muted"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear Read</span>
            </button>
          )}
        </div>
      </div>

      {actionMessage && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300 flex items-center justify-between">
          <span>{actionMessage}</span>
          <button type="button" onClick={() => setActionMessage(null)} className="text-muted-foreground hover:text-foreground">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-muted-foreground hover:text-foreground">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Custom NSE Stock Price Alerts */}
      <section className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <BellRing className="h-4 w-4 text-accent" />
              Custom Stock Price Alerts
            </h2>
            <p className="text-[11px] text-muted-foreground">
              Get alerted when any NSE stock crosses above or drops below your target price (checked every 30s or via Check Alerts Now).
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreateAlert((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90"
          >
            {showCreateAlert ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            <span>{showCreateAlert ? "Cancel" : "Add Price Alert"}</span>
          </button>
        </div>

        {showCreateAlert && (
          <form
            onSubmit={handleCreateAlert}
            className="rounded-lg border border-accent/40 bg-background/70 p-4 space-y-3 text-xs"
          >
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="relative sm:col-span-2">
                <label className="text-[11px] text-muted-foreground block mb-1">Stock Symbol / Company</label>
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
                  <input
                    type="text"
                    value={selectedInst ? `${selectedInst.canonical_code} (${selectedInst.company_name})` : stockQuery}
                    onChange={(e) => {
                      setSelectedInst(null);
                      setSelectedLiveQuote(null);
                      setStockMatchIdx(0);
                      void handleSearchStocks(e.target.value);
                    }}
                    onKeyDown={(e) => {
                      if (stockMatches.length === 0 || selectedInst) return;
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setStockMatchIdx((prev) => (prev + 1) % stockMatches.length);
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setStockMatchIdx((prev) => (prev - 1 + stockMatches.length) % stockMatches.length);
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        const inst = stockMatches[stockMatchIdx];
                        if (inst) pickAlertInstrument(inst);
                      } else if (e.key === "Escape") {
                        setStockMatches([]);
                      }
                    }}
                    placeholder="e.g. RELIANCE, TMPV, TMCV, TATASTEEL, HAL..."
                    required
                    className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-border bg-card font-mono outline-none focus:border-accent"
                  />
                </div>
                {selectedInst && (
                  <div className="mt-1.5 flex items-center gap-2 text-[11px] font-mono">
                    {selectedQuoteLoading ? (
                      <span className="text-muted-foreground animate-pulse">Fetching live price...</span>
                    ) : selectedLiveQuote ? (
                      <>
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 font-semibold">
                          Live LTP: {formatCurrencyPrice(selectedLiveQuote.last_price, selectedInst.currency)}
                        </span>
                        <span
                          className={
                            Number(selectedLiveQuote.change_pct) >= 0
                              ? "text-emerald-400"
                              : "text-red-400"
                          }
                        >
                          ({Number(selectedLiveQuote.change_pct) >= 0 ? "+" : ""}
                          {selectedLiveQuote.change_pct}%)
                        </span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">Live price unavailable</span>
                    )}
                  </div>
                )}
                {stockMatches.length > 0 && !selectedInst && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-20 rounded-xl border border-amber-500/30 bg-card/95 backdrop-blur-xl shadow-2xl max-h-48 overflow-y-auto p-1">
                    {stockMatches.map((inst, idx) => (
                      <button
                        key={inst.instrument_id}
                        type="button"
                        onMouseEnter={() => setStockMatchIdx(idx)}
                        onClick={() => pickAlertInstrument(inst)}
                        className={cn(
                          "w-full text-left px-3 py-2 rounded-lg flex items-center justify-between gap-2 transition-colors",
                          idx === stockMatchIdx ? "bg-accent/15 text-accent font-semibold" : "hover:bg-muted/70"
                        )}
                      >
                        <span className="font-mono font-semibold">{inst.canonical_code}</span>
                        <span className="text-[11px] text-muted-foreground truncate">{inst.company_name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">Condition</label>
                <MoneyWellSelect
                  value={ruleType}
                  onChange={(val) => setRuleType(val as "PRICE_ABOVE" | "PRICE_BELOW")}
                  className="w-full font-mono"
                  ariaLabel="Price alert condition"
                  options={[
                    { value: "PRICE_ABOVE", label: "Price Above >=" },
                    { value: "PRICE_BELOW", label: "Price Below <=" },
                  ]}
                />
              </div>

              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">
                  Target Price ({selectedInst?.currency ?? "INR"})
                </label>
                <input
                  type="number"
                  step="any"
                  required
                  value={thresholdPrice}
                  onChange={(e) => setThresholdPrice(e.target.value)}
                  placeholder={selectedLiveQuote ? String(selectedLiveQuote.last_price) : "Enter target"}
                  className="w-full rounded-lg border border-border bg-card px-3 py-1.5 font-mono"
                />
              </div>
            </div>

            <div className="flex items-center justify-between flex-wrap gap-2">
              <label className="flex items-center gap-2 text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={rearm}
                  onChange={(e) => setRearm(e.target.checked)}
                  className="accent-sky-400"
                />
                <span>Repeat alert (re-arm automatically after 5-min cooldown)</span>
              </label>
              <button
                type="submit"
                disabled={creatingAlert}
                className="px-4 py-1.5 rounded-lg bg-accent text-accent-foreground font-semibold hover:opacity-90 disabled:opacity-50"
              >
                {creatingAlert ? "Saving..." : "Save Price Alert"}
              </button>
            </div>
          </form>
        )}

        {alertsLoading ? (
          <p className="text-xs text-muted-foreground">Loading price alerts...</p>
        ) : alerts.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No custom stock price alerts configured yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono tabular-nums">
              <thead className="bg-muted/40 text-muted-foreground text-[11px]">
                <tr>
                  <th className="px-3 py-2">Stock</th>
                  <th className="px-3 py-2">Condition</th>
                  <th className="px-3 py-2 text-right">Target</th>
                  <th className="px-3 py-2 text-right">Live LTP</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {alerts.map((al) => (
                  <tr key={al.id} className="hover:bg-muted/30">
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-foreground">{al.canonical_code || "—"}</div>
                      <div className="font-sans text-[10px] text-muted-foreground">{al.company_name}</div>
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      {al.rule_type === "PRICE_ABOVE" ? "Crosses Above >=" : "Drops Below <="}
                    </td>
                    <td className="px-3 py-2.5 text-right text-sky-400 font-semibold">
                      {formatCurrencyPrice(al.threshold_value, al.currency)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold">
                      {al.last_price ? formatCurrencyPrice(al.last_price, al.currency) : "—"}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={cn(
                          "px-2 py-0.5 rounded text-[10px] font-semibold",
                          al.is_active
                            ? "bg-emerald-500/15 text-emerald-400"
                            : "bg-muted text-muted-foreground"
                        )}
                      >
                        {al.is_active ? (al.rearm ? "ACTIVE (REPEAT)" : "WATCHING") : "TRIGGERED"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={async () => {
                          await deletePriceAlert(al.id);
                          await loadAlerts(true);
                        }}
                        className="p-1 rounded text-muted-foreground hover:text-red-400"
                        title="Delete price alert"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Channel & Event Preferences */}
      {localPrefs && (
        <section className="rounded-xl border border-border bg-card p-5 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h2 className="text-sm font-semibold">Alert Channels &amp; Event Preferences</h2>
              <span className="text-[10px] text-muted-foreground font-mono">
                In-App WebSocket &amp; Browser Push are active • Changes save automatically or via Save Preferences
              </span>
            </div>
            <div className="flex items-center gap-2">
              {prefSavedMsg && (
                <span className="text-[11px] font-mono text-emerald-400">
                  ✓ {prefSavedMsg}
                </span>
              )}
              <button
                type="button"
                onClick={() => void handleSavePrefsClick()}
                disabled={savingPrefs}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{savingPrefs ? "Saving..." : "Save Preferences"}</span>
              </button>
            </div>
          </div>
          {pushStatus && <p className="text-xs text-accent">{pushStatus}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            {(
              [
                ["in_app_enabled", "In-App Real-Time Alerts"],
                ["browser_push_enabled", "Browser Desktop Push (Opt-In)"],
                ["email_enabled", "Email Notifications (SMTP)"],
                ["notify_new_signals", "New Risk-Passed Signals"],
                ["notify_entry_hit", "Entry Triggered Alerts"],
                ["notify_target_hit", "Target Reached Alerts"],
                ["notify_stop_hit", "Stop-Loss Alerts"],
                ["notify_signal_expiry", "Signal Expiry Notices"],
                ["notify_market_news", "Important News & Filings"],
                ["notify_market_reports", "Scheduled Market Reports"],
              ] as Array<[keyof NotificationPreferences, string]>
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-3 py-2 cursor-pointer hover:border-accent/40 transition-colors"
              >
                <span>{label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(localPrefs[key])}
                  onChange={(e) => void handleTogglePref(key, e.target.checked)}
                  className="accent-sky-400 h-4 w-4 cursor-pointer"
                />
              </label>
            ))}
          </div>
        </section>
      )}

      {/* Notification Inbox Filters & List */}
      <section className="space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center flex-wrap gap-1.5 text-xs font-mono">
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={cn(
                  "px-2.5 py-1 rounded-md border transition-colors",
                  categoryFilter === cat
                    ? "border-accent bg-accent/15 text-accent font-semibold"
                    : "border-border bg-card text-muted-foreground hover:text-foreground"
                )}
              >
                {cat.replaceAll("_", " ")}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={unreadOnly}
              onChange={(e) => setUnreadOnly(e.target.checked)}
              className="accent-sky-400"
            />
            <span>Unread Only</span>
          </label>
        </div>

        <div className="space-y-2">
          {visibleNotifications.length === 0 ? (
            <div className="rounded-xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
              {notifications.length === 0
                ? 'No notifications yet. Click "Check Alerts Now" or "Send Test Alert" above, or set a Custom Price Alert.'
                : "No notifications match your current filter."}
            </div>
          ) : (
            visibleNotifications.map((n) => {
              const sym = typeof n.payload?.symbol === "string" ? n.payload.symbol : null;
              return (
                <div
                  key={n.id}
                  className={cn(
                    "rounded-xl border p-4 flex items-start justify-between gap-4",
                    n.is_read
                      ? "border-border bg-card/60 text-muted-foreground"
                      : "border-accent/40 bg-card"
                  )}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 text-[11px] font-mono flex-wrap">
                      {!n.is_read && <span className="h-2 w-2 rounded-full bg-accent" />}
                      <span className="px-2 py-0.5 rounded bg-accent/15 text-accent font-semibold">
                        {n.category}
                      </span>
                      <span>{formatUtcTimestamp(n.created_at_utc)}</span>
                    </div>
                    <div className="text-sm font-medium text-foreground">{n.title}</div>
                    <p className="text-xs">{n.body}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {sym && onInspectSymbol && (
                      <button
                        type="button"
                        onClick={() => onInspectSymbol(sym)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-background text-[11px] font-mono text-muted-foreground hover:text-foreground"
                        title="Open stock chart & news"
                      >
                        <LineChart className="h-3 w-3 text-accent" />
                        <span>Chart</span>
                      </button>
                    )}
                    {!n.is_read && (
                      <button
                        type="button"
                        onClick={async () => {
                          await markNotificationRead(n.id);
                          await onRefresh();
                        }}
                        className="text-xs text-accent hover:underline"
                      >
                        Mark Read
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        await deleteNotification(n.id);
                        await onRefresh();
                      }}
                      className="p-1 rounded text-muted-foreground hover:text-red-400"
                      title="Delete notification"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}

interface AccountSettingsViewProps {
  user: UserProfile;
  userPrefs: UserPreferences | null;
  onRefresh: () => Promise<void>;
}

export function AccountSettingsView({ user, userPrefs, onRefresh }: AccountSettingsViewProps) {
  const [fullName, setFullName] = useState(user.full_name);
  const [email, setEmail] = useState(user.email);
  const [budgetInr, setBudgetInr] = useState(userPrefs?.default_budget_inr ?? "200000.00");
  const [maxLossInr, setMaxLossInr] = useState(userPrefs?.default_max_loss_inr ?? "2000.00");
  const [budgetUsd, setBudgetUsd] = useState(userPrefs?.default_budget_usd ?? "5000.00");
  const [maxLossUsd, setMaxLossUsd] = useState(userPrefs?.default_max_loss_usd ?? "50.00");
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);
  const [savingPw, setSavingPw] = useState(false);
  const savingProfileLock = useRef(false);
  const savingPwLock = useRef(false);

  useEffect(() => {
    setFullName(user.full_name);
    setEmail(user.email);
  }, [user.full_name, user.email]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingProfileLock.current) return;
    setSavedMsg(null);
    setProfileErr(null);

    const nextName = fullName.trim();
    const nextEmail = email.trim().toLowerCase();
    const profileChanged =
      nextName !== user.full_name || nextEmail !== user.email.toLowerCase();
    const prefsChanged =
      budgetInr !== (userPrefs?.default_budget_inr ?? "200000.00") ||
      maxLossInr !== (userPrefs?.default_max_loss_inr ?? "2000.00") ||
      budgetUsd !== (userPrefs?.default_budget_usd ?? "5000.00") ||
      maxLossUsd !== (userPrefs?.default_max_loss_usd ?? "50.00");

    if (!profileChanged && !prefsChanged) {
      setSavedMsg("No changes detected.");
      return;
    }

    savingProfileLock.current = true;
    setSavingProfile(true);
    try {
      if (profileChanged) {
        await updateUserProfile({
          full_name: nextName !== user.full_name ? nextName : undefined,
          email: nextEmail !== user.email.toLowerCase() ? nextEmail : undefined,
        });
      }
      if (prefsChanged) {
        await updateUserPreferences({
          default_budget_inr: budgetInr,
          default_max_loss_inr: maxLossInr,
          default_budget_usd: budgetUsd,
          default_max_loss_usd: maxLossUsd,
        });
      }
      await onRefresh();
      setSavedMsg("Account details saved cleanly.");
    } catch (err: unknown) {
      setProfileErr(err instanceof Error ? err.message : "Failed to save account profile");
    } finally {
      savingProfileLock.current = false;
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingPwLock.current) return;
    setPwMsg(null);
    setPwErr(null);
    if (newPassword !== confirmPassword) {
      setPwErr("New password and confirmation do not match.");
      return;
    }
    savingPwLock.current = true;
    setSavingPw(true);
    try {
      const res = await changeUserPassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setPwMsg(res.message);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err: unknown) {
      setPwErr(err instanceof Error ? err.message : "Failed to change password");
    } finally {
      savingPwLock.current = false;
      setSavingPw(false);
    }
  };

  return (
    <div className="space-y-5 max-w-2xl">
      <div>
        <h1 className="text-xl font-semibold flex items-center gap-2">
          <Settings className="h-5 w-5 text-accent" />
          Account &amp; Risk Preferences
        </h1>
        <p className="text-xs text-muted-foreground">
          {user.email} • Role: {user.role} • Subscription: {user.subscription_status}
        </p>
      </div>

      <form onSubmit={handleSave} className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium">Full Name</label>
            <input
              type="text"
              required
              minLength={2}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium">Email ID</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 font-mono">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Default India Budget (INR)</label>
            <input
              type="number"
              step="0.01"
              value={budgetInr}
              onChange={(e) => setBudgetInr(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Default India Max Loss (INR)</label>
            <input
              type="number"
              step="0.01"
              value={maxLossInr}
              onChange={(e) => setMaxLossInr(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
            />
          </div>
          {ENABLE_US_MARKET && (
            <>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Default US Budget (USD)</label>
                <input
                  type="number"
                  step="0.01"
                  value={budgetUsd}
                  onChange={(e) => setBudgetUsd(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Default US Max Loss (USD)</label>
                <input
                  type="number"
                  step="0.01"
                  value={maxLossUsd}
                  onChange={(e) => setMaxLossUsd(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
                />
              </div>
            </>
          )}
        </div>

        {profileErr && <p className="text-xs text-red-400">{profileErr}</p>}
        {savedMsg && <p className="text-xs text-emerald-400">{savedMsg}</p>}

        <button
          type="submit"
          disabled={savingProfile}
          className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" />
          <span>{savingProfile ? "Saving..." : "Save Profile & Preferences"}</span>
        </button>
      </form>

      {/* Change Password Card */}
      <form onSubmit={handleChangePassword} className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-accent" />
            Change Password
          </h2>
          <button
            type="button"
            onClick={() => setShowPasswords((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {showPasswords ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span>{showPasswords ? "Hide" : "Show"}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="space-y-1">
            <label className="text-muted-foreground block">Current Password</label>
            <input
              type={showPasswords ? "text" : "password"}
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono"
            />
          </div>
          <div className="space-y-1">
            <label className="text-muted-foreground block">New Password</label>
            <input
              type={showPasswords ? "text" : "password"}
              required
              minLength={10}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Min 10 chars (A-z, 0-9, !@#)"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono"
            />
          </div>
          <div className="space-y-1">
            <label className="text-muted-foreground block">Confirm New Password</label>
            <input
              type={showPasswords ? "text" : "password"}
              required
              minLength={10}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
          {[
            { ok: newPassword.length >= 10, label: "10+ chars" },
            { ok: /[A-Z]/.test(newPassword), label: "Uppercase (A-Z)" },
            { ok: /[a-z]/.test(newPassword), label: "Lowercase (a-z)" },
            { ok: /\d/.test(newPassword), label: "Number (0-9)" },
            { ok: /[^A-Za-z0-9]/.test(newPassword), label: "Symbol (@#$)" },
          ].map((rule) => (
            <span
              key={rule.label}
              className={cn(
                "px-2 py-0.5 rounded border",
                rule.ok
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                  : "border-border bg-muted/30 text-muted-foreground"
              )}
            >
              {rule.ok ? "✓" : "•"} {rule.label}
            </span>
          ))}
        </div>

        {pwErr && <p className="text-xs text-red-400">{pwErr}</p>}
        {pwMsg && <p className="text-xs text-emerald-400">{pwMsg}</p>}

        <button
          type="submit"
          disabled={savingPw}
          className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-50"
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span>{savingPw ? "Updating Password..." : "Update Password"}</span>
        </button>
      </form>
    </div>
  );
}
