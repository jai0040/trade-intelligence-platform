"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Database,
  DollarSign,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  Wand2,
  XCircle,
} from "lucide-react";
import {
  assignAdminUserSubscription,
  createAdminPlan,
  createAdminUser,
  deleteAdminUser,
  fetchAdminActiveSessions,
  fetchAdminAuditLogs,
  fetchAdminOverview,
  fetchAdminProviderStatus,
  fetchAdminUserPassword,
  fetchAdminUsers,
  fetchAdminWorkflows,
  fetchSubscriptionPlans,
  revokeAdminUserSession,
  toggleAdminKillSwitch,
  triggerAdminWorkflow,
  updateAdminUser,
  updateAdminUserStatus,
  type ActiveSessionItem,
  type AdminActiveSessionsResponse,
  type AdminOverview,
  type AdminUserItem,
  type AuditLogItem,
  type SubscriptionPlanItem,
  type UserProfile,
  type WorkflowRunItem,
} from "@/lib/api";
import { cn, formatCurrencyPrice, formatUtcTimestamp } from "@/lib/utils";
import { ENABLE_US_MARKET } from "@/lib/marketConfig";
import { MoneyWellSelect } from "@/components/ui/MoneyWellSelect";

type AdminTab = "overview" | "users" | "sessions" | "workflows" | "providers" | "plans" | "audit" | "killswitch";

export function SuperAdminView({ currentUser }: { currentUser?: UserProfile | null }) {
  const isSuperAdmin = currentUser?.role === "super_admin";
  const [activeTab, setActiveTab] = useState<AdminTab>("overview");
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [activeSessions, setActiveSessions] = useState<AdminActiveSessionsResponse | null>(null);
  const [userSearch, setUserSearch] = useState("");
  const [userRoleFilter, setUserRoleFilter] = useState("");
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowRunItem[]>([]);
  const [providerTelemetry, setProviderTelemetry] = useState<Array<Record<string, unknown>>>([]);
  const [plans, setPlans] = useState<SubscriptionPlanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create Account form
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [newUserFullName, setNewUserFullName] = useState("");
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [newUserRole, setNewUserRole] = useState<"subscriber" | "admin" | "super_admin">("subscriber");
  const [newUserCountry, setNewUserCountry] = useState<"IN" | "US" | "GB" | "SG" | "AE" | "CA" | "AU">("IN");
  const [newUserPlanCode, setNewUserPlanCode] = useState("regular_beginner_inr");
  const [newUserDays, setNewUserDays] = useState("30");
  const [creatingUser, setCreatingUser] = useState(false);

  // Assign Plan drawer for existing user
  const [assigningUser, setAssigningUser] = useState<AdminUserItem | null>(null);
  const [assignPlanCode, setAssignPlanCode] = useState("regular_beginner_inr");
  const [assignDays, setAssignDays] = useState("30");
  const [assignSubmitting, setAssignSubmitting] = useState(false);

  // Edit User drawer (Name, Email, Password, Role, Country, Subscription Plan)
  const [editingUser, setEditingUser] = useState<AdminUserItem | null>(null);
  const [editFullName, setEditFullName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [showEditPassword, setShowEditPassword] = useState(false);
  const [recoveredPassword, setRecoveredPassword] = useState<string | null>(null);
  const [loadingRecoveredPw, setLoadingRecoveredPw] = useState(false);
  const [showRecoveredPw, setShowRecoveredPw] = useState(false);
  const [copiedPw, setCopiedPw] = useState(false);
  const [editRole, setEditRole] = useState<"subscriber" | "admin" | "super_admin">("subscriber");
  const [editCountry, setEditCountry] = useState<"IN" | "US" | "GB" | "SG" | "AE" | "CA" | "AU" | "OTHER">("IN");
  const [editPlanCode, setEditPlanCode] = useState("");
  const [editPlanDays, setEditPlanDays] = useState("30");
  const [savingUserEdit, setSavingUserEdit] = useState(false);
  const [userStatusFilter, setUserStatusFilter] = useState<"ALL" | "ONLINE" | "PENDING" | "ACTIVE">("ALL");
  const [deletingUser, setDeletingUser] = useState<AdminUserItem | null>(null);
  const [deletingSubmitting, setDeletingSubmitting] = useState(false);
  const savingEditLock = useRef(false);
  const savingCreateLock = useRef(false);
  const savingPlanLock = useRef(false);
  const deletingUserLock = useRef(false);

  // Plan creation form
  const [newPlanCode, setNewPlanCode] = useState("");
  const [newPlanName, setNewPlanName] = useState("");
  const [newPlanCurrency, setNewPlanCurrency] = useState<"INR" | "USD">("INR");
  const [newPlanPrice, setNewPlanPrice] = useState("2999.00");
  const [newPlanMarkets, setNewPlanMarkets] = useState<Array<"IN" | "US">>(["IN"]);

  // Kill Switch state
  const [killReason, setKillReason] = useState("Administrative emergency halt");

  const loadAll = async () => {
    setLoading(true);
    try {
      const [ovRes, uRes, sessRes, wRes, pRes, aRes, plansRes] = await Promise.allSettled([
        fetchAdminOverview(),
        fetchAdminUsers({ search: userSearch || undefined, role: userRoleFilter || undefined, limit: 100 }),
        fetchAdminActiveSessions(),
        fetchAdminWorkflows(),
        fetchAdminProviderStatus(),
        fetchAdminAuditLogs({ limit: 50 }),
        fetchSubscriptionPlans(),
      ]);

      if (ovRes.status === "fulfilled") setOverview(ovRes.value);
      if (uRes.status === "fulfilled") setUsers(uRes.value.items);
      if (sessRes.status === "fulfilled") setActiveSessions(sessRes.value);
      if (wRes.status === "fulfilled") setWorkflows(wRes.value.workflows);
      if (pRes.status === "fulfilled") setProviderTelemetry(pRes.value.telemetry);
      if (aRes.status === "fulfilled") setAuditLogs(aRes.value);
      if (plansRes.status === "fulfilled") {
        const filteredPlans = ENABLE_US_MARKET
          ? plansRes.value
          : plansRes.value.filter((pl) => pl.entitled_markets.includes("IN"));
        setPlans(filteredPlans);
        if (filteredPlans.length > 0) {
          setNewUserPlanCode((prev) =>
            prev && filteredPlans.some((p) => p.code === prev) ? prev : filteredPlans[0].code
          );
          setAssignPlanCode((prev) =>
            prev && filteredPlans.some((p) => p.code === prev) ? prev : filteredPlans[0].code
          );
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load admin data");
    } finally {
      setLoading(false);
    }
  };

  const refreshLiveSessions = async () => {
    try {
      const [ov, u, sess] = await Promise.all([
        fetchAdminOverview(),
        fetchAdminUsers({ search: userSearch || undefined, role: userRoleFilter || undefined, limit: 100 }),
        fetchAdminActiveSessions(),
      ]);
      setOverview(ov);
      setUsers(u.items);
      setActiveSessions(sess);
    } catch {
      // Ignore silent background session poll failures
    }
  };

  const buildStrongPassword = () => {
    const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    const lower = "abcdefghijkmnopqrstuvwxyz";
    const digits = "23456789";
    const symbols = "!@#$%&*";
    const pick = (pool: string) => pool[Math.floor(Math.random() * pool.length)];
    const chars = [
      pick(upper), pick(upper),
      pick(lower), pick(lower), pick(lower), pick(lower),
      pick(digits), pick(digits),
      pick(symbols), pick(symbols),
      pick(upper + lower + digits), pick(upper + lower + digits),
      pick(lower + digits), pick(upper + symbols),
    ];
    for (let i = chars.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join("");
  };

  const generateStrongPassword = () => {
    setNewUserPassword(buildStrongPassword());
    setShowNewPassword(true);
  };

  const openEditUserDrawer = (u: AdminUserItem) => {
    setAssigningUser(null);
    setDeletingUser(null);
    setEditingUser(u);
    setEditFullName(u.full_name);
    setEditEmail(u.email);
    setEditPassword("");
    setShowEditPassword(false);
    setRecoveredPassword(null);
    setShowRecoveredPw(false);
    setCopiedPw(false);
    setLoadingRecoveredPw(true);
    void fetchAdminUserPassword(u.id)
      .then((res) => {
        setRecoveredPassword(res.has_password ? res.password : null);
      })
      .catch(() => {
        setRecoveredPassword(null);
      })
      .finally(() => {
        setLoadingRecoveredPw(false);
      });
    setEditRole(
      (u.role === "super_admin" || u.role === "admin" ? u.role : "subscriber") as
        | "subscriber"
        | "admin"
        | "super_admin"
    );
    const validCountries = ["IN", "US", "GB", "SG", "AE", "CA", "AU", "OTHER"];
    setEditCountry(
      (validCountries.includes(u.country_code) ? u.country_code : "IN") as
        | "IN"
        | "US"
        | "GB"
        | "SG"
        | "AE"
        | "CA"
        | "AU"
        | "OTHER"
    );
    setEditPlanCode(u.subscription?.plan_code || "");
    setEditPlanDays("30");
  };

  const handleCopyRecoveredPassword = async (textToCopy: string) => {
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopiedPw(true);
      window.setTimeout(() => setCopiedPw(false), 1800);
    } catch {
      // Ignore clipboard failures on non-HTTPS origins
    }
  };

  const handleDeleteUserConfirm = async () => {
    if (!deletingUser || deletingUserLock.current) return;
    setError(null);
    setMessage(null);
    deletingUserLock.current = true;
    setDeletingSubmitting(true);
    try {
      const res = await deleteAdminUser(deletingUser.id);
      setUsers((prev) => prev.filter((row) => row.id !== deletingUser.id));
      if (editingUser?.id === deletingUser.id) setEditingUser(null);
      if (assigningUser?.id === deletingUser.id) setAssigningUser(null);
      setDeletingUser(null);
      setMessage(res.message);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to delete user");
    } finally {
      deletingUserLock.current = false;
      setDeletingSubmitting(false);
    }
  };

  const handleSaveUserEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser || savingEditLock.current) return;
    setError(null);
    setMessage(null);

    const nextName = editFullName.trim();
    const nextEmail = editEmail.trim().toLowerCase();
    const patch: Parameters<typeof updateAdminUser>[1] = {};
    if (nextName !== editingUser.full_name) patch.full_name = nextName;
    if (nextEmail !== editingUser.email.toLowerCase()) patch.email = nextEmail;
    if (editPassword) patch.new_password = editPassword;
    if (editRole !== editingUser.role) patch.role = editRole;
    if (editCountry !== editingUser.country_code) patch.country_code = editCountry;
    if (
      editPlanCode &&
      editPlanCode !== (editingUser.subscription?.plan_code || "")
    ) {
      patch.plan_code = editPlanCode;
      patch.subscription_days = Math.max(1, parseInt(editPlanDays, 10) || 30);
    }

    if (Object.keys(patch).length === 0) {
      setMessage("No changes detected.");
      setEditingUser(null);
      return;
    }

    savingEditLock.current = true;
    setSavingUserEdit(true);
    try {
      const updated = await updateAdminUser(editingUser.id, patch);
      setUsers((prev) => prev.map((row) => (row.id === updated.id ? updated : row)));
      setMessage(
        `Updated user ${updated.full_name} (${updated.email})${
          patch.new_password ? " — password changed & active sessions reset" : ""
        }.`
      );
      setEditingUser(null);
      setEditPassword("");
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to update user account");
    } finally {
      savingEditLock.current = false;
      setSavingUserEdit(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingCreateLock.current) return;
    setError(null);
    setMessage(null);
    savingCreateLock.current = true;
    setCreatingUser(true);
    try {
      const created = await createAdminUser({
        full_name: newUserFullName.trim(),
        email: newUserEmail.trim(),
        password: newUserPassword,
        role: newUserRole,
        country_code: newUserCountry,
        plan_code: newUserPlanCode || null,
        subscription_days: Math.max(1, parseInt(newUserDays, 10) || 30),
      });
      setMessage(
        `Account created for ${created.email} (${created.role})${
          created.subscription ? ` with active ${created.subscription.plan_name}` : ""
        }. Share the email & password with the user to sign in.`
      );
      setNewUserFullName("");
      setNewUserEmail("");
      setNewUserPassword("");
      setShowCreateUser(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create user account");
    } finally {
      savingCreateLock.current = false;
      setCreatingUser(false);
    }
  };

  const handleAssignPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assigningUser || savingPlanLock.current) return;
    setError(null);
    setMessage(null);
    savingPlanLock.current = true;
    setAssignSubmitting(true);
    try {
      const updated = await assignAdminUserSubscription(assigningUser.id, {
        plan_code: assignPlanCode,
        duration_days: Math.max(1, parseInt(assignDays, 10) || 30),
        status: "active",
      });
      setMessage(
        `Assigned '${updated.subscription?.plan_name ?? assignPlanCode}' for ${assignDays} days to ${assigningUser.email}.`
      );
      setAssigningUser(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to assign subscription plan");
    } finally {
      savingPlanLock.current = false;
      setAssignSubmitting(false);
    }
  };

  useEffect(() => {
    void loadAll();
    const poll = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshLiveSessions();
    }, 10_000);
    return () => window.clearInterval(poll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userSearch, userRoleFilter]);

  const handleRevokeSession = async (userId: string) => {
    try {
      await revokeAdminUserSession(userId, "Session revoked from Super Admin control plane");
      setMessage("User session revoked immediately across DB, Redis, and WebSocket.");
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to revoke session");
    }
  };

  const handleToggleUserStatus = async (userId: string, currentStatus: boolean) => {
    try {
      await updateAdminUserStatus(userId, !currentStatus, "Administrative status toggle");
      setMessage(`User ${!currentStatus ? "activated" : "deactivated"} successfully.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to update user status");
    }
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await createAdminPlan({
        code: newPlanCode.trim().toLowerCase(),
        name: newPlanName.trim(),
        currency: newPlanCurrency,
        price_amount: newPlanPrice,
        entitled_markets: newPlanMarkets,
      });
      setMessage(`Plan '${newPlanCode}' created and persisted.`);
      setNewPlanCode("");
      setNewPlanName("");
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create plan");
    }
  };

  const handleToggleKillSwitch = async (targetEnabled: boolean) => {
    try {
      const res = await toggleAdminKillSwitch(targetEnabled, killReason);
      setMessage(res.message);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Kill switch toggle failed");
    }
  };

  const handleTriggerWorkflow = async (mkt: "IN" | "US", mode: "daily" | "orb") => {
    try {
      const res = await triggerAdminWorkflow(mkt, mode);
      setMessage(`Workflow triggered manually for ${mkt}: ${JSON.stringify(res)}`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Workflow trigger failed");
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-accent" />
            {isSuperAdmin ? "Super Admin Control Plane" : "Admin Control Panel"}
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {isSuperAdmin
              ? "Central administration: multi-tenant users, live active session users, kill-switch, provider telemetry, plan pricing, and audit logs."
              : "Operations panel: manage Subscriber accounts, monitor live Active Session users, check workflows & providers (Super Admin & other Admin accounts are protected)."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card text-xs hover:bg-muted self-start sm:self-auto"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          <span>Refresh</span>
        </button>
      </div>

      {message && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300 flex items-center justify-between">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="text-muted-foreground hover:text-foreground">
            ×
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-muted-foreground hover:text-foreground">
            ×
          </button>
        </div>
      )}

      {/* Admin Navigation Tabs */}
      <div className="border-b border-border flex gap-2 overflow-x-auto text-xs font-mono">
        {[
          ["overview", "Overview KPIs"],
          ["users", `User Directory (${users.length})`],
          ["sessions", `Active Sessions (${activeSessions?.total_active_session_users ?? overview?.active_session_users_count ?? overview?.active_sessions_count ?? 0})`],
          ["workflows", "Workflow Engine"],
          ["providers", "Provider Telemetry"],
          ...(isSuperAdmin ? [["plans", "Plan Configurator"]] : []),
          ["audit", "Audit Logs"],
          ["killswitch", "Emergency Kill Switch"],
        ].map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key as AdminTab)}
            className={cn(
              "px-3 py-2 border-b-2 font-medium whitespace-nowrap transition-colors",
              activeTab === key
                ? "border-accent text-accent"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Overview KPIs */}
      {activeTab === "overview" && overview && (
        <div className="space-y-4">
          <section className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
            <div className="rounded-xl border border-border bg-card p-4 space-y-1">
              <div className="text-[11px] text-muted-foreground">Total Users</div>
              <div className="text-2xl font-bold">{overview.total_users}</div>
              <div className="text-[10px] text-emerald-400">{overview.active_users} active • {overview.inactive_users} disabled</div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab("sessions")}
              className="text-left rounded-xl border border-border hover:border-accent/50 bg-card p-4 space-y-1 transition-colors"
            >
              <div className="text-[11px] text-muted-foreground flex items-center justify-between">
                <span>Active Session Users</span>
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              </div>
              <div className="text-2xl font-bold text-accent">
                {overview.active_session_users_count ?? activeSessions?.total_active_session_users ?? overview.active_sessions_count}
              </div>
              <div className="text-[10px] text-emerald-400">
                {overview.active_sessions_count} live sessions • Click to inspect →
              </div>
            </button>
            <div className="rounded-xl border border-border bg-card p-4 space-y-1">
              <div className="text-[11px] text-muted-foreground">Estimated MRR (INR)</div>
              <div className="text-2xl font-bold text-emerald-400">
                {formatCurrencyPrice(overview.mrr_inr, "INR")}
              </div>
              <div className="text-[10px] text-muted-foreground">All active INR user plans</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-4 space-y-1">
              <div className="text-[11px] text-muted-foreground">Estimated MRR (USD)</div>
              <div className="text-2xl font-bold text-emerald-400">
                {formatCurrencyPrice(overview.mrr_usd, "USD")}
              </div>
              <div className="text-[10px] text-muted-foreground">All active USD user plans</div>
            </div>
          </section>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-border bg-card p-5 space-y-3">
              <h3 className="text-sm font-semibold">Subscription Status Breakdown</h3>
              <div className="space-y-2 text-xs font-mono">
                {Object.entries(overview.subscriptions_by_status).map(([st, cnt]) => (
                  <div key={st} className="flex justify-between p-2 rounded bg-background/60 border border-border">
                    <span className="uppercase text-muted-foreground">{st}</span>
                    <span className="font-semibold">{cnt}</span>
                  </div>
                ))}
                {Object.keys(overview.subscriptions_by_status).length === 0 && (
                  <p className="text-xs text-muted-foreground">No subscriber records yet.</p>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card p-5 space-y-3">
              <h3 className="text-sm font-semibold">Security &amp; Operating Mode</h3>
              <div className="space-y-2 text-xs font-mono">
                <div className="flex justify-between p-2 rounded bg-background/60 border border-border">
                  <span className="text-muted-foreground">Operating Mode</span>
                  <span className="text-emerald-400 font-semibold">{overview.trading_mode}</span>
                </div>
                <div className="flex justify-between p-2 rounded bg-background/60 border border-border">
                  <span className="text-muted-foreground">Kill Switch State</span>
                  <span className={overview.kill_switch.enabled ? "text-red-400 font-semibold" : "text-emerald-400 font-semibold"}>
                    {overview.kill_switch.enabled ? "ACTIVE (PAUSED)" : "DISABLED (NORMAL)"}
                  </span>
                </div>
                <div className="flex justify-between p-2 rounded bg-background/60 border border-border">
                  <span className="text-muted-foreground">Single Active Session</span>
                  <span className="text-accent font-semibold">ENFORCED (DB + Redis + WS)</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: User Directory */}
      {activeTab === "users" && (
        <div className="space-y-4">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search user email or name..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-border bg-card text-xs outline-none focus:border-accent"
              />
            </div>
            <MoneyWellSelect
              value={userRoleFilter}
              onChange={setUserRoleFilter}
              className="font-mono"
              ariaLabel="Filter users by role"
              options={[
                { value: "", label: "All Roles" },
                { value: "super_admin", label: "Super Admin" },
                { value: "admin", label: "Admin" },
                { value: "subscriber", label: "Subscriber" },
              ]}
            />
            <div className="inline-flex rounded-lg border border-border bg-card p-0.5 text-[11px] font-mono">
              {(
                [
                  ["ALL", `All (${users.length})`],
                  ["ONLINE", `Online (${users.filter((u) => Boolean(u.active_session)).length})`],
                  ["PENDING", `Pending Approval (${users.filter((u) => !u.is_active).length})`],
                  ["ACTIVE", `Active (${users.filter((u) => u.is_active).length})`],
                ] as const
              ).map(([st, lbl]) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setUserStatusFilter(st)}
                  className={cn(
                    "px-2.5 py-1 rounded-md transition-colors",
                    userStatusFilter === st
                      ? "bg-accent/15 text-accent font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setShowCreateUser((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90 transition-opacity"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>{showCreateUser ? "Cancel" : "Add Account"}</span>
            </button>
          </div>

          {/* Admin Create Account Form */}
          {showCreateUser && (
            <form
              onSubmit={handleCreateUser}
              className="rounded-xl border border-accent/40 bg-card p-5 space-y-4 shadow-sm"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold flex items-center gap-2">
                    <UserPlus className="h-4 w-4 text-accent" />
                    Create New User Account
                  </h3>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Creates an active, verified account with an isolated watchlist &amp; optional subscription plan.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="text-muted-foreground block mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={newUserFullName}
                    onChange={(e) => setNewUserFullName(e.target.value)}
                    placeholder="Rahul Sharma"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="text-muted-foreground block mb-1">Email Address</label>
                  <input
                    type="email"
                    required
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    placeholder="rahul@example.com"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="text-muted-foreground block mb-1">Password</label>
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <input
                        type={showNewPassword ? "text" : "password"}
                        required
                        minLength={10}
                        value={newUserPassword}
                        onChange={(e) => setNewUserPassword(e.target.value)}
                        placeholder="Min 10 chars (A-z, 0-9, !@#)"
                        className="w-full rounded-lg border border-border bg-background pl-3 pr-8 py-2 font-mono outline-none focus:border-accent"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword((v) => !v)}
                        className="absolute right-2 top-2 text-muted-foreground hover:text-foreground"
                        title={showNewPassword ? "Hide password" : "Show password"}
                      >
                        {showNewPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={generateStrongPassword}
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/40 px-2.5 py-2 text-[11px] font-mono hover:bg-muted"
                      title="Generate compliant strong password"
                    >
                      <Wand2 className="h-3.5 w-3.5 text-accent" />
                      <span>Gen</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label className="text-muted-foreground block mb-1">Role</label>
                  <MoneyWellSelect
                    value={newUserRole}
                    onChange={(val) => {
                      const nextRole = val as "subscriber" | "admin" | "super_admin";
                      setNewUserRole(nextRole);
                      if (nextRole === "subscriber" && !newUserPlanCode && plans.length > 0) {
                        setNewUserPlanCode(plans[0].code);
                      }
                    }}
                    className="w-full py-2 font-mono"
                    ariaLabel="New user role"
                    options={[
                      { value: "subscriber", label: "Subscriber (Signals User)" },
                      ...(isSuperAdmin
                        ? [
                            { value: "admin", label: "Admin" },
                            { value: "super_admin", label: "Super Admin" },
                          ]
                        : []),
                    ]}
                  />
                </div>

                <div>
                  <label className="text-muted-foreground block mb-1">
                    Subscription Plan
                  </label>
                  <MoneyWellSelect
                    value={newUserPlanCode}
                    onChange={setNewUserPlanCode}
                    className="w-full py-2 font-mono"
                    ariaLabel="Initial subscription plan"
                    options={[
                      ...(plans.length > 0
                        ? plans.map((pl) => ({
                            value: pl.code,
                            label: `${pl.name} — ₹${Number(pl.price_amount)}`,
                          }))
                        : [
                            { value: "regular_beginner_inr", label: "REGULAR (Beginner) — ₹199" },
                            { value: "plus_popular_inr", label: "PLUS (Most Popular) — ₹499" },
                            { value: "pro_premium_inr", label: "PRO (Premium) — ₹699" },
                          ]),
                      { value: "", label: "No plan (assign later)" },
                    ]}
                  />
                  {newUserRole !== "subscriber" && (
                    <div className="text-[10px] text-emerald-400 font-mono mt-1">
                      Admin / Super Admin keeps full access; plan tracks billing &amp; MRR.
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-muted-foreground block mb-1">Region</label>
                    <MoneyWellSelect
                      value={newUserCountry}
                      onChange={(val) =>
                        setNewUserCountry(
                          val as "IN" | "US" | "GB" | "SG" | "AE" | "CA" | "AU"
                        )
                      }
                      className="w-full py-2 font-mono"
                      ariaLabel="New user region"
                      options={[
                        { value: "IN", label: "IN (India)" },
                        ...(ENABLE_US_MARKET ? [{ value: "US", label: "US" }] : []),
                        { value: "GB", label: "GB" },
                        { value: "SG", label: "SG" },
                        { value: "AE", label: "AE" },
                      ]}
                    />
                  </div>
                  <div>
                    <label className="text-muted-foreground block mb-1">Access Days</label>
                    <input
                      type="number"
                      min={1}
                      max={3650}
                      disabled={!newUserPlanCode}
                      value={newUserDays}
                      onChange={(e) => setNewUserDays(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-2 font-mono outline-none focus:border-accent disabled:opacity-40"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between flex-wrap gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                  {[
                    { ok: newUserPassword.length >= 10, label: "10+ chars" },
                    { ok: /[A-Z]/.test(newUserPassword), label: "Uppercase (A-Z)" },
                    { ok: /[a-z]/.test(newUserPassword), label: "Lowercase (a-z)" },
                    { ok: /\d/.test(newUserPassword), label: "Number (0-9)" },
                    { ok: /[^A-Za-z0-9]/.test(newUserPassword), label: "Symbol (@#$)" },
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
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateUser(false)}
                    className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={creatingUser}
                    className="px-4 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    {creatingUser ? "Creating..." : "Create Account"}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Edit Existing User Drawer */}
          {editingUser && (
            <form
              onSubmit={handleSaveUserEdit}
              className="rounded-xl border border-accent/40 bg-card p-5 space-y-4 shadow-sm"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold flex items-center gap-2">
                    <Pencil className="h-4 w-4 text-accent" />
                    Edit User Account — {editingUser.email}
                  </h3>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Update Name, Email ID, Role, Region, or set a New Password (leave password blank to keep current).
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="text-muted-foreground block mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={editFullName}
                    onChange={(e) => setEditFullName(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="text-muted-foreground block mb-1">Email ID</label>
                  <input
                    type="email"
                    required
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="text-muted-foreground block mb-1">New Password (Optional)</label>
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <input
                        type={showEditPassword ? "text" : "password"}
                        minLength={10}
                        value={editPassword}
                        onChange={(e) => setEditPassword(e.target.value)}
                        placeholder="Leave blank to keep existing"
                        className="w-full rounded-lg border border-border bg-background pl-3 pr-8 py-2 font-mono outline-none focus:border-accent"
                      />
                      <button
                        type="button"
                        onClick={() => setShowEditPassword((v) => !v)}
                        className="absolute right-2 top-2 text-muted-foreground hover:text-foreground"
                        title={showEditPassword ? "Hide password" : "Show password"}
                      >
                        {showEditPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEditPassword(buildStrongPassword());
                        setShowEditPassword(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/40 px-2.5 py-2 text-[11px] font-mono hover:bg-muted"
                      title="Generate compliant strong password"
                    >
                      <Wand2 className="h-3.5 w-3.5 text-accent" />
                      <span>Gen</span>
                    </button>
                  </div>
                </div>
                <div>
                  <label className="text-muted-foreground block mb-1">Role</label>
                  {isSuperAdmin ? (
                    <MoneyWellSelect
                      value={editRole}
                      onChange={(val) =>
                        setEditRole(val as "subscriber" | "admin" | "super_admin")
                      }
                      className="w-full py-2 font-mono"
                      ariaLabel="Edit user role"
                      options={[
                        { value: "subscriber", label: "Subscriber (Signals User)" },
                        { value: "admin", label: "Admin" },
                        { value: "super_admin", label: "Super Admin" },
                      ]}
                    />
                  ) : (
                    <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono uppercase text-muted-foreground">
                      {editRole} (Locked)
                    </div>
                  )}
                </div>
                <div>
                  <label className="text-muted-foreground block mb-1">Region</label>
                  <MoneyWellSelect
                    value={editCountry}
                    onChange={(val) =>
                      setEditCountry(
                        val as "IN" | "US" | "GB" | "SG" | "AE" | "CA" | "AU" | "OTHER"
                      )
                    }
                    className="w-full py-2 font-mono"
                    ariaLabel="Edit user region"
                    options={[
                      { value: "IN", label: "IN (India)" },
                      ...(ENABLE_US_MARKET ? [{ value: "US", label: "US" }] : []),
                      { value: "GB", label: "GB" },
                      { value: "SG", label: "SG" },
                      { value: "AE", label: "AE" },
                      { value: "CA", label: "CA" },
                      { value: "AU", label: "AU" },
                      { value: "OTHER", label: "OTHER" },
                    ]}
                  />
                </div>
                <div className="sm:col-span-2 lg:col-span-3 grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 border-t border-border/50">
                  <div className="sm:col-span-2">
                    <label className="text-muted-foreground block mb-1">
                      Subscription Plan {editRole !== "subscriber" ? "(Billing / MRR Assignment)" : "(Subscriber Tier Access)"}
                    </label>
                    <MoneyWellSelect
                      value={editPlanCode}
                      onChange={setEditPlanCode}
                      className="w-full py-2 font-mono"
                      ariaLabel="Edit user subscription plan"
                      options={[
                        { value: "", label: "Keep current / Unchanged" },
                        ...(plans.length > 0
                          ? plans.map((pl) => ({
                              value: pl.code,
                              label: `${pl.name} — ₹${Number(pl.price_amount)}`,
                            }))
                          : [
                              { value: "regular_beginner_inr", label: "REGULAR (Beginner) — ₹199" },
                              { value: "plus_popular_inr", label: "PLUS (Most Popular) — ₹499" },
                              { value: "pro_premium_inr", label: "PRO (Premium) — ₹699" },
                            ]),
                      ]}
                    />
                  </div>
                  <div>
                    <label className="text-muted-foreground block mb-1">Plan Duration (Days)</label>
                    <input
                      type="number"
                      min={1}
                      max={3650}
                      disabled={!editPlanCode || editPlanCode === (editingUser?.subscription?.plan_code || "")}
                      value={editPlanDays}
                      onChange={(e) => setEditPlanDays(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-2 font-mono outline-none focus:border-accent disabled:opacity-40"
                    />
                  </div>
                </div>
              </div>

              {editPassword && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                  {[
                    { ok: editPassword.length >= 10, label: "10+ chars" },
                    { ok: /[A-Z]/.test(editPassword), label: "Uppercase (A-Z)" },
                    { ok: /[a-z]/.test(editPassword), label: "Lowercase (a-z)" },
                    { ok: /\d/.test(editPassword), label: "Number (0-9)" },
                    { ok: /[^A-Za-z0-9]/.test(editPassword), label: "Symbol (@#$)" },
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
              )}

              <div className="rounded-lg border border-border bg-muted/25 p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5 text-accent" />
                    Current Saved Password (Admin Recovery)
                  </span>
                  {loadingRecoveredPw ? (
                    <span className="text-[11px] font-mono text-muted-foreground">Decrypting...</span>
                  ) : recoveredPassword ? (
                    <div className="flex items-center gap-2 font-mono">
                      <code className="px-2 py-0.5 rounded bg-background border border-border text-accent">
                        {showRecoveredPw ? recoveredPassword : "•".repeat(Math.min(14, recoveredPassword.length))}
                      </code>
                      <button
                        type="button"
                        onClick={() => setShowRecoveredPw((v) => !v)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-background hover:bg-muted text-[11px]"
                      >
                        {showRecoveredPw ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                        <span>{showRecoveredPw ? "Hide" : "Show"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyRecoveredPassword(recoveredPassword)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-accent/40 text-accent hover:bg-accent/10 text-[11px]"
                      >
                        <Copy className="h-3 w-3" />
                        <span>{copiedPw ? "Copied!" : "Copy"}</span>
                      </button>
                    </div>
                  ) : (
                    <span className="text-[11px] text-amber-400">
                      Not stored yet (legacy account). Set &amp; save a New Password below to store &amp; share it.
                    </span>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingUser(null);
                    setEditPassword("");
                  }}
                  className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingUserEdit}
                  className="px-4 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  {savingUserEdit ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          )}

          {/* Delete User Confirmation Drawer */}
          {deletingUser && (
            <div className="rounded-xl border border-red-500/50 bg-red-500/10 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div>
                <div className="font-semibold text-red-300 flex items-center gap-1.5">
                  <Trash2 className="h-4 w-4" />
                  Confirm Permanent Delete: {deletingUser.full_name} ({deletingUser.email})
                </div>
                <p className="text-[11px] text-red-200/80 mt-0.5">
                  This permanently deletes the user account, sessions, watchlists, journal entries, and subscription history.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDeletingUser(null)}
                  className="px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingSubmitting}
                  onClick={() => void handleDeleteUserConfirm()}
                  className="px-3.5 py-1.5 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50"
                >
                  {deletingSubmitting ? "Deleting..." : "Delete Permanently"}
                </button>
              </div>
            </div>
          )}

          {/* Assign Subscription Plan Drawer */}
          {assigningUser && (
            <form
              onSubmit={handleAssignPlan}
              className="rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-4 flex flex-wrap items-end gap-3 text-xs"
            >
              <div className="flex-1 min-w-[200px]">
                <div className="text-[11px] text-emerald-400 font-semibold uppercase mb-1">
                  Grant / Renew Plan for {assigningUser.email}
                </div>
                <MoneyWellSelect
                  value={assignPlanCode}
                  onChange={setAssignPlanCode}
                  className="w-full font-mono"
                  ariaLabel="Assign subscription plan"
                  options={plans.map((pl) => ({
                    value: pl.code,
                    label: `${pl.name} (${pl.currency} ${pl.price_amount})`,
                  }))}
                />
              </div>
              <div className="w-28">
                <label className="text-[11px] text-muted-foreground block mb-1">Days</label>
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={assignDays}
                  onChange={(e) => setAssignDays(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setAssigningUser(null)}
                  className="px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={assignSubmitting || plans.length === 0}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-50"
                >
                  {assignSubmitting ? "Saving..." : "Activate Plan"}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="bg-muted/40 text-muted-foreground text-[11px]">
                  <tr>
                    <th className="px-4 py-2.5">User</th>
                    <th className="px-4 py-2.5">Role</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Subscription</th>
                    <th className="px-4 py-2.5">Active Session</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {users
                    .filter((u) =>
                      userStatusFilter === "ONLINE"
                        ? Boolean(u.active_session)
                        : userStatusFilter === "PENDING"
                          ? !u.is_active
                          : userStatusFilter === "ACTIVE"
                            ? u.is_active
                            : true
                    )
                    .map((u) => {
                      const isSelf = currentUser?.id === u.id;
                      const isSubscriber = u.role === "subscriber";
                      const canManageUser = isSuperAdmin || isSubscriber || isSelf;
                      const canAdminDestructiveOrPlan = isSuperAdmin
                        ? !isSelf
                        : isSubscriber;
                      const canRevoke = isSuperAdmin || isSubscriber;
                      const canAssignPlan = isSuperAdmin || isSubscriber;
                      return (
                    <tr key={u.id} className="hover:bg-muted/30">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-foreground font-sans flex items-center gap-1.5">
                          <span>{u.full_name}</span>
                          {isSelf && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/15 text-accent font-mono">
                              YOU
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-muted-foreground">{u.email}</div>
                      </td>
                      <td className="px-4 py-3 font-semibold uppercase">{u.role}</td>
                      <td className="px-4 py-3">
                        <span
                          className={cn(
                            "px-2 py-0.5 rounded text-[10px] font-semibold",
                            u.is_active
                              ? "bg-emerald-500/15 text-emerald-400"
                              : "bg-amber-500/15 text-amber-400 border border-amber-500/30"
                          )}
                        >
                          {u.is_active ? "ACTIVE" : "PENDING APPROVAL"}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {u.subscription ? (
                          <div>
                            <span className="font-semibold">{u.subscription.plan_name}</span>
                            <div className="text-[10px] text-muted-foreground uppercase">{u.subscription.status}</div>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-[11px]">
                        {u.active_session ? (
                          <div>
                            <span className="text-emerald-400 font-semibold inline-flex items-center gap-1">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                              {u.active_session.ip_address || "Local"}
                              {(u.active_sessions_count ?? 1) > 1 ? ` (${u.active_sessions_count})` : ""}
                            </span>
                            <div className="text-[10px] text-muted-foreground">
                              Seen {formatUtcTimestamp(u.active_session.last_seen_at)}
                            </div>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">Offline</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {!canManageUser ? (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-muted/40 text-muted-foreground text-[10px]">
                            <Lock className="h-3 w-3" />
                            <span>Protected</span>
                          </span>
                        ) : (
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditUserDrawer(u)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-accent/40 text-accent hover:bg-accent/10 text-[10px]"
                            title="Edit user name, email ID, or password"
                          >
                            <Pencil className="h-3 w-3" />
                            <span>Edit</span>
                          </button>
                          {canAssignPlan && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingUser(null);
                                setAssigningUser(u);
                                if (u.subscription?.plan_code) {
                                  setAssignPlanCode(u.subscription.plan_code);
                                } else if (plans[0]?.code) {
                                  setAssignPlanCode(plans[0].code);
                                }
                              }}
                              className="px-2 py-1 rounded border border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/10 text-[10px]"
                              title="Assign or extend subscription plan"
                            >
                              Plan
                            </button>
                          )}
                          {u.active_session && canRevoke && !isSelf && (
                            <button
                              type="button"
                              onClick={() => handleRevokeSession(u.id)}
                              className="px-2 py-1 rounded border border-border hover:bg-muted text-[10px]"
                              title="Evict active session immediately"
                            >
                              Revoke
                            </button>
                          )}
                          {canAdminDestructiveOrPlan && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleUserStatus(u.id, u.is_active)}
                                className={cn(
                                  "px-2 py-1 rounded text-[10px] font-semibold",
                                  u.is_active
                                    ? "bg-amber-500/15 text-amber-400 hover:bg-amber-500/25"
                                    : "bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30 border border-emerald-500/35"
                                )}
                              >
                                {u.is_active ? "Deactivate" : "Approve"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingUser(null);
                                  setAssigningUser(null);
                                  setDeletingUser(u);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-500/35 text-red-400 hover:bg-red-500/15 text-[10px]"
                                title="Delete user permanently"
                              >
                                <Trash2 className="h-3 w-3" />
                                <span>Delete</span>
                              </button>
                            </>
                          )}
                        </div>
                        )}
                      </td>
                    </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2B: Live Active Session Users Monitor (Auto-refreshed every 10s) */}
      {activeTab === "sessions" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 flex-wrap">
              <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-xs font-mono">
                Total Active Session Users:{" "}
                <strong className="text-emerald-400">
                  {activeSessions?.total_active_session_users ?? overview?.active_session_users_count ?? 0}
                </strong>
              </div>
              <div className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-mono">
                Total Active Sessions:{" "}
                <strong className="text-accent">
                  {activeSessions?.total_active_sessions ?? overview?.active_sessions_count ?? 0}
                </strong>
              </div>
              <span className="text-[11px] font-mono text-muted-foreground flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                Live Auto-Sync (10s)
              </span>
            </div>
            <button
              type="button"
              onClick={() => void refreshLiveSessions()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card text-xs hover:bg-muted"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Sync Sessions</span>
            </button>
          </div>

          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="bg-muted/40 text-muted-foreground text-[11px]">
                  <tr>
                    <th className="px-4 py-2.5">User</th>
                    <th className="px-4 py-2.5">Role</th>
                    <th className="px-4 py-2.5">IP / Client</th>
                    <th className="px-4 py-2.5">Signed In</th>
                    <th className="px-4 py-2.5">Last Seen</th>
                    <th className="px-4 py-2.5">Expires</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(activeSessions?.items ?? []).map((sess: ActiveSessionItem) => {
                    const isSelf = currentUser?.id === sess.user_id;
                    const canRevokeRow = (isSuperAdmin || sess.role === "subscriber") && !isSelf;
                    return (
                      <tr key={sess.session_id} className="hover:bg-muted/30">
                        <td className="px-4 py-3">
                          <div className="font-semibold font-sans text-foreground flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                            <span>{sess.full_name}</span>
                            {isSelf && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/15 text-accent font-mono">
                                YOU
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground">{sess.email}</div>
                        </td>
                        <td className="px-4 py-3 uppercase font-semibold">{sess.role}</td>
                        <td className="px-4 py-3">
                          <div className="text-accent font-semibold">{sess.ip_address || "127.0.0.1"}</div>
                          <div className="text-[10px] text-muted-foreground truncate max-w-[220px]">
                            {sess.user_agent || "Browser Session"}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-[11px]">{formatUtcTimestamp(sess.created_at)}</td>
                        <td className="px-4 py-3 text-[11px] text-emerald-400">{formatUtcTimestamp(sess.last_seen_at)}</td>
                        <td className="px-4 py-3 text-[11px] text-muted-foreground">{formatUtcTimestamp(sess.expires_at)}</td>
                        <td className="px-4 py-3 text-right">
                          {canRevokeRow ? (
                            <button
                              type="button"
                              onClick={() => void handleRevokeSession(sess.user_id)}
                              className="px-2.5 py-1 rounded border border-red-500/35 text-red-400 hover:bg-red-500/15 text-[10px]"
                            >
                              Revoke
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-muted/40 text-muted-foreground text-[10px]">
                              <Lock className="h-3 w-3" />
                              <span>{isSelf ? "Current" : "Protected"}</span>
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {(activeSessions?.items ?? []).length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center font-sans text-muted-foreground">
                        No active non-expired user sessions found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Workflow Engine & Telemetry */}
      {activeTab === "workflows" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h2 className="text-sm font-semibold">Celery DAG Workflow Invocations</h2>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleTriggerWorkflow("IN", "orb")}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Trigger India Intraday (ORB + EMA 5m)</span>
              </button>
              <button
                type="button"
                onClick={() => handleTriggerWorkflow("IN", "daily")}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-accent/50 bg-accent/10 text-accent text-xs font-semibold hover:bg-accent/20"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Trigger India Daily Swing (EMA 1d)</span>
              </button>
              {ENABLE_US_MARKET && (
                <button
                  type="button"
                  onClick={() => handleTriggerWorkflow("US", "orb")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card text-xs font-semibold hover:bg-muted"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Trigger US ORB</span>
                </button>
              )}
            </div>
          </div>

          <div className="space-y-3">
            {workflows.map((wf) => (
              <div key={wf.workflow_run_id} className="rounded-xl border border-border bg-card p-4 space-y-2">
                <div className="flex items-center justify-between font-mono text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{wf.workflow_type}</span>
                    <span className="px-1.5 py-0.5 rounded bg-muted text-[10px]">{wf.market_code}</span>
                  </div>
                  <span
                    className={cn(
                      "px-2 py-0.5 rounded text-[10px] font-semibold",
                      wf.status === "SUCCEEDED"
                        ? "bg-emerald-500/15 text-emerald-400"
                        : wf.status === "ABORTED_KILL_SWITCH"
                          ? "bg-red-500/15 text-red-400"
                          : "bg-muted text-muted-foreground"
                    )}
                  >
                    {wf.status}
                  </span>
                </div>
                <div className="text-[11px] text-muted-foreground font-mono">
                  Triggered by: {wf.triggered_by} • {formatUtcTimestamp(wf.started_at_utc)}
                </div>
                {wf.skill_runs && wf.skill_runs.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {wf.skill_runs.map((sr) => (
                      <span
                        key={sr.id}
                        className={cn(
                          "px-2 py-0.5 rounded text-[10px] font-mono",
                          sr.status === "SUCCEEDED"
                            ? "bg-background border border-border text-foreground"
                            : sr.status === "SKIPPED"
                              ? "bg-muted/40 text-muted-foreground"
                              : "bg-red-500/15 text-red-400"
                        )}
                      >
                        {sr.skill_name} ({sr.duration_ms}ms)
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 4: Provider Telemetry */}
      {activeTab === "providers" && (
        <div className="space-y-4">
          <h2 className="text-sm font-semibold">Market Data Providers Health &amp; Daily API Calls</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {providerTelemetry.map((pt, i) => (
              <div key={i} className="rounded-xl border border-border bg-card p-4 space-y-2 font-mono text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-foreground">{String(pt.provider_code)}</span>
                  <span
                    className={cn(
                      "px-2 py-0.5 rounded text-[10px]",
                      pt.status === "HEALTHY"
                        ? "bg-emerald-500/15 text-emerald-400"
                        : "bg-red-500/15 text-red-400"
                    )}
                  >
                    {String(pt.status)}
                  </span>
                </div>
                <div className="text-muted-foreground">Market: {String(pt.market_code)}</div>
                <div className="text-muted-foreground">Daily API Calls: {String(pt.daily_api_calls)}</div>
                <div className="text-muted-foreground">Avg Latency: {String(pt.avg_latency_ms)}ms</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 5: Plan Configurator */}
      {activeTab === "plans" && (
        <div className="space-y-6 max-w-3xl">
          <div className="rounded-xl border border-border bg-card p-5 space-y-3">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-accent" />
              Active Subscriber Plans ({plans.length})
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              {plans.map((pl) => (
                <div key={pl.id} className="rounded-lg border border-border bg-background/60 p-3 space-y-1">
                  <div className="font-bold text-foreground">{pl.name}</div>
                  <div className="font-mono text-accent font-semibold">
                    {formatCurrencyPrice(pl.price_amount, pl.currency as "INR" | "USD")} / {pl.billing_interval}
                  </div>
                  <div className="text-[10px] font-mono text-muted-foreground">{pl.code}</div>
                  <p className="text-[11px] text-muted-foreground leading-snug pt-1">{pl.description}</p>
                </div>
              ))}
            </div>
          </div>

          <form onSubmit={handleCreatePlan} className="rounded-xl border border-border bg-card p-5 space-y-4">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Plus className="h-4 w-4 text-accent" />
              Create Subscription Plan Pricing
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">Plan Code</label>
                <input
                  type="text"
                  required
                  value={newPlanCode}
                  onChange={(e) => setNewPlanCode(e.target.value)}
                  placeholder="india_annual_inr"
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">Plan Display Name</label>
                <input
                  type="text"
                  required
                  value={newPlanName}
                  onChange={(e) => setNewPlanName(e.target.value)}
                  placeholder="India Market Annual"
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">Currency</label>
                <MoneyWellSelect
                  value={newPlanCurrency}
                  onChange={(val) => setNewPlanCurrency(val as "INR" | "USD")}
                  className="w-full font-mono"
                  ariaLabel="New plan currency"
                  options={[
                    { value: "INR", label: "INR (₹)" },
                    { value: "USD", label: "USD ($)" },
                  ]}
                />
              </div>
              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">Price Amount</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={newPlanPrice}
                  onChange={(e) => setNewPlanPrice(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-mono"
                />
              </div>
            </div>

            <div>
              <label className="text-[11px] text-muted-foreground block mb-1">Entitled Markets</label>
              <div className="flex gap-4 text-xs font-mono">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={newPlanMarkets.includes("IN")}
                    onChange={(e) =>
                      setNewPlanMarkets((prev) =>
                        e.target.checked ? [...prev, "IN"] : prev.filter((m) => m !== "IN")
                      )
                    }
                    className="accent-sky-400"
                  />
                  <span>India (NSE/BSE)</span>
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={newPlanMarkets.includes("US")}
                    onChange={(e) =>
                      setNewPlanMarkets((prev) =>
                        e.target.checked ? [...prev, "US"] : prev.filter((m) => m !== "US")
                      )
                    }
                    className="accent-sky-400"
                  />
                  <span>US (NASDAQ/NYSE)</span>
                </label>
              </div>
            </div>

            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90"
            >
              Create Subscription Plan
            </button>
          </form>
        </div>
      )}

      {/* Tab 6: Audit Logs */}
      {activeTab === "audit" && (
        <div className="space-y-4">
          <h2 className="text-sm font-semibold">Immutable Security &amp; Admin Audit Trail</h2>
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="bg-muted/40 text-muted-foreground text-[11px]">
                  <tr>
                    <th className="px-4 py-2.5">Timestamp</th>
                    <th className="px-4 py-2.5">Action</th>
                    <th className="px-4 py-2.5">Resource</th>
                    <th className="px-4 py-2.5">Actor User</th>
                    <th className="px-4 py-2.5">IP Address</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {auditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-muted/30">
                      <td className="px-4 py-2.5 font-sans text-muted-foreground">
                        {formatUtcTimestamp(log.created_at)}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-accent">{log.action}</td>
                      <td className="px-4 py-2.5 text-muted-foreground">
                        {log.resource_type}:{log.resource_id || "—"}
                      </td>
                      <td className="px-4 py-2.5 text-muted-foreground">
                        {log.actor_user_id ? log.actor_user_id.slice(0, 8) : "System"}
                      </td>
                      <td className="px-4 py-2.5 text-muted-foreground">{log.ip_address || "Local"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 7: Emergency Kill Switch */}
      {activeTab === "killswitch" && overview && (
        <div className="space-y-6 max-w-2xl">
          <div className="rounded-xl border border-red-500/40 bg-red-500/5 p-6 space-y-4">
            <div className="flex items-center gap-3 text-red-400">
              <AlertOctagon className="h-6 w-6" />
              <div>
                <h2 className="text-base font-semibold">Global Emergency Kill Switch</h2>
                <p className="text-xs text-muted-foreground">
                  Immediately halts all automated market scanning, Celery workflows, and signal publication.
                </p>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <label className="text-muted-foreground block">Reason for emergency toggle (audited):</label>
              <input
                type="text"
                value={killReason}
                onChange={(e) => setKillReason(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
              />
            </div>

            <div className="flex items-center gap-3 pt-2">
              {overview.kill_switch.enabled ? (
                <button
                  type="button"
                  onClick={() => handleToggleKillSwitch(false)}
                  className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                >
                  Deactivate Kill Switch (Resume Normal Operations)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleToggleKillSwitch(true)}
                  className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700"
                >
                  ACTIVATE EMERGENCY KILL SWITCH
                </button>
              )}
            </div>

            <p className="text-[11px] text-muted-foreground">
              Zero historical signals or subscriber data is deleted. Existing signals and user journals remain accessible.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
