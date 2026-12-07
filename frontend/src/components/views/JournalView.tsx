"use client";

import React, { useEffect, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  createJournalEntry,
  deleteJournalEntry,
  fetchInstrumentQuote,
  fetchJournal,
  importJournalTrades,
  searchInstruments,
  updateJournalEntry,
  type InstrumentSummary,
  type JournalEntry,
  type JournalImportResult,
  type JournalStats,
  type LiveQuoteSnapshot,
} from "@/lib/api";
import { cn, formatCurrencyPrice, formatUtcTimestamp } from "@/lib/utils";
import { ENABLE_US_MARKET } from "@/lib/marketConfig";
import { fetchSwrDeduped, getSwrCached, invalidateSwrPrefix } from "@/lib/swrCache";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { MoneyWellSelect } from "@/components/ui/MoneyWellSelect";

type BrokerId = "zerodha" | "groww" | "upstox" | "angel_one" | "dhan" | "other";

interface BrokerPreset {
  id: BrokerId;
  name: string;
  formats: Array<"CSV" | "XLSX">;
  defaultFormat: "CSV" | "XLSX";
  badge: string;
  instructions: string;
}

const BROKER_PRESETS: BrokerPreset[] = [
  {
    id: "zerodha",
    name: "Zerodha",
    formats: ["CSV", "XLSX"],
    defaultFormat: "CSV",
    badge: "CSV, XLSX",
    instructions: "Console → Reports → Tradebook → Export Equity trades as CSV or XLSX.",
  },
  {
    id: "groww",
    name: "Groww",
    formats: ["XLSX", "CSV"],
    defaultFormat: "XLSX",
    badge: "XLSX, CSV",
    instructions: "Groww Reports → Order History / P&L Statement → Download XLSX or CSV.",
  },
  {
    id: "upstox",
    name: "Upstox",
    formats: ["XLSX"],
    defaultFormat: "XLSX",
    badge: "XLSX",
    instructions: "Upstox Account → Reports → Tradebook → Export XLSX.",
  },
  {
    id: "angel_one",
    name: "Angel One",
    formats: ["XLSX"],
    defaultFormat: "XLSX",
    badge: "XLSX",
    instructions: "Angel One Portfolio → Reports → Tradebook or P&L Statement (XLSX).",
  },
  {
    id: "dhan",
    name: "Dhan",
    formats: ["CSV"],
    defaultFormat: "CSV",
    badge: "CSV",
    instructions: "Dhan HQ → Statements → Tradebook → Export CSV.",
  },
  {
    id: "other",
    name: "Other Broker",
    formats: ["CSV", "XLSX"],
    defaultFormat: "CSV",
    badge: "Choose File Type",
    instructions: "Choose CSV or XLSX below with Symbol, Side (BUY/SELL), Quantity, and Price columns.",
  },
];

const PRESET_EMOTIONS = [
  "FOLLOWED_PLAN",
  "PATIENT",
  "FOMO",
  "EARLY_EXIT",
  "REVENGE",
  "OVERCONFIDENT",
  "HESITANT",
  "DISCIPLINED",
];

export function JournalView() {
  // Filter state
  const [sideFilter, setSideFilter] = useState<string>("");
  const [currencyFilter, setCurrencyFilter] = useState<string>("");
  const journalKey = `journal:${sideFilter}:${currencyFilter}`;
  const [entries, setEntries] = useState<JournalEntry[]>(
    () => getSwrCached<{ items: JournalEntry[]; stats: JournalStats }>(journalKey)?.items ?? []
  );
  const [stats, setStats] = useState<JournalStats | null>(
    () => getSwrCached<{ items: JournalEntry[]; stats: JournalStats }>(journalKey)?.stats ?? null
  );
  const [loading, setLoading] = useState(() => !getSwrCached(journalKey));
  const [error, setError] = useState<string | null>(null);

  // New trade entry form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [instrumentQuery, setInstrumentQuery] = useState("");
  const [instrumentMatches, setInstrumentMatches] = useState<InstrumentSummary[]>([]);
  const [instrumentMatchIdx, setInstrumentMatchIdx] = useState(0);
  const [selectedInstrument, setSelectedInstrument] = useState<InstrumentSummary | null>(null);
  const [selectedQuote, setSelectedQuote] = useState<LiveQuoteSnapshot | null>(null);
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [entryPrice, setEntryPrice] = useState("");
  const [quantity, setQuantity] = useState("10");
  const [currency, setCurrency] = useState<"INR" | "USD">("INR");
  const [plannedStop, setPlannedStop] = useState("");
  const [plannedTarget, setPlannedTarget] = useState("");
  const [notes, setNotes] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>(["FOLLOWED_PLAN"]);
  const [submitting, setSubmitting] = useState(false);

  // Close trade modal state
  const [closingEntry, setClosingEntry] = useState<JournalEntry | null>(null);
  const [exitPriceInput, setExitPriceInput] = useState("");
  const [closingTags, setClosingTags] = useState<string[]>([]);
  const [closingNotes, setClosingNotes] = useState("");

  // Edit trade modal state
  const [editingEntry, setEditingEntry] = useState<JournalEntry | null>(null);
  const [editSide, setEditSide] = useState<"BUY" | "SELL">("BUY");
  const [editCurrency, setEditCurrency] = useState<"INR" | "USD">("INR");
  const [editEntryPrice, setEditEntryPrice] = useState("");
  const [editExitPrice, setEditExitPrice] = useState("");
  const [editQuantity, setEditQuantity] = useState("");
  const [editPlannedStop, setEditPlannedStop] = useState("");
  const [editPlannedTarget, setEditPlannedTarget] = useState("");
  const [editTags, setEditTags] = useState<string[]>([]);
  const [editNotes, setEditNotes] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  // Import Broker File modal state
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [selectedBroker, setSelectedBroker] = useState<BrokerId | null>(null);
  const [importFormat, setImportFormat] = useState<"CSV" | "XLSX">("CSV");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<JournalImportResult | null>(null);

  const loadData = async (forceRefresh = false) => {
    const cached = getSwrCached<{ items: JournalEntry[]; stats: JournalStats }>(journalKey);
    if (cached) {
      setEntries(cached.items);
      setStats(cached.stats);
      setLoading(false);
    } else {
      setLoading(true);
    }
    try {
      if (forceRefresh) invalidateSwrPrefix("journal:");
      const res = await fetchSwrDeduped(
        journalKey,
        () =>
          fetchJournal({
            side: sideFilter || undefined,
            currency: currencyFilter || undefined,
            limit: 100,
          }),
        forceRefresh ? 0 : 10_000
      );
      setEntries(res.items);
      setStats(res.stats);
      setError(null);
    } catch (err: unknown) {
      if (!cached) setError(err instanceof Error ? err.message : "Failed to load journal");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideFilter, currencyFilter]);

  const handleInstrumentSearch = async (val: string) => {
    setInstrumentQuery(val);
    setInstrumentMatchIdx(0);
    if (val.trim().length >= 1) {
      try {
        const matches = await searchInstruments(val.trim(), ENABLE_US_MARKET ? "ALL" : "IN");
        setInstrumentMatches(matches.slice(0, 8));
      } catch {
        setInstrumentMatches([]);
      }
    } else {
      setInstrumentMatches([]);
    }
  };

  const selectInstrumentMatch = (inst: InstrumentSummary) => {
    setSelectedInstrument(inst);
    setCurrency(inst.currency);
    setInstrumentMatches([]);
    setSelectedQuote(null);
    void fetchInstrumentQuote(inst.canonical_code)
      .then((res) => {
        const q = res.live_quote ?? null;
        setSelectedQuote(q);
        if (q?.last_price && !entryPrice) {
          setEntryPrice(String(q.last_price));
        }
      })
      .catch(() => setSelectedQuote(null));
  };

  const toggleTag = (tag: string, list: string[], setter: (v: string[]) => void) => {
    if (list.includes(tag)) {
      setter(list.filter((t) => t !== tag));
    } else {
      setter([...list, tag]);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInstrument) {
      setError("Please search and select an instrument.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await createJournalEntry({
        instrument_id: selectedInstrument.canonical_code,
        side,
        entry_price: entryPrice,
        quantity,
        currency,
        planned_stop: plannedStop || null,
        planned_target: plannedTarget || null,
        emotions_tags: selectedTags,
        notes: notes || null,
      });
      setShowAddForm(false);
      setSelectedInstrument(null);
      setInstrumentQuery("");
      setEntryPrice("");
      setPlannedStop("");
      setPlannedTarget("");
      setNotes("");
      await loadData(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create entry");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseTrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!closingEntry || !exitPriceInput) return;
    try {
      await updateJournalEntry(closingEntry.id, {
        exit_price: exitPriceInput,
        emotions_tags: closingTags,
        notes: closingNotes || closingEntry.notes,
      });
      setClosingEntry(null);
      setExitPriceInput("");
      await loadData(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to close trade");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteJournalEntry(id);
      await loadData(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to delete entry");
    }
  };

  const openEditModal = (entry: JournalEntry) => {
    setEditingEntry(entry);
    setEditSide(entry.side);
    setEditCurrency(entry.currency);
    setEditEntryPrice(entry.entry_price ?? "");
    setEditExitPrice(entry.exit_price ?? "");
    setEditQuantity(entry.quantity ?? "");
    setEditPlannedStop(entry.planned_stop ?? "");
    setEditPlannedTarget(entry.planned_target ?? "");
    setEditTags([...entry.emotions_tags]);
    setEditNotes(entry.notes ?? "");
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEntry) return;
    setEditSaving(true);
    setError(null);
    try {
      const trimmedExit = editExitPrice.trim();
      await updateJournalEntry(editingEntry.id, {
        side: editSide,
        currency: editCurrency,
        entry_price: editEntryPrice,
        quantity: editQuantity,
        exit_price: trimmedExit ? trimmedExit : null,
        clear_exit: trimmedExit === "" && editingEntry.exit_price !== null,
        planned_stop: editPlannedStop.trim() || null,
        planned_target: editPlannedTarget.trim() || null,
        emotions_tags: editTags,
        notes: editNotes.trim() || null,
      });
      setEditingEntry(null);
      await loadData(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save edited trade");
    } finally {
      setEditSaving(false);
    }
  };

  const activeBrokerPreset = BROKER_PRESETS.find((b) => b.id === selectedBroker) ?? null;

  const handleSelectBroker = (preset: BrokerPreset) => {
    setSelectedBroker(preset.id);
    setImportFormat(preset.defaultFormat);
    setImportFile(null);
    setImportError(null);
    setImportResult(null);
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBroker || !importFile) {
      setImportError("Please select a broker and upload a tradebook file.");
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const res = await importJournalTrades({
        broker: selectedBroker,
        fileFormat: importFormat,
        file: importFile,
      });
      setImportResult(res);
      setImportFile(null);
      await loadData(true);
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : "Failed to import broker file");
    } finally {
      setImporting(false);
    }
  };

  const handleDownloadSampleCsv = () => {
    const sampleCsv = [
      "symbol,trade_type,quantity,price,order_execution_time,exchange",
      "RELIANCE,BUY,10,1320.50,2026-12-05 09:45:00,NSE",
      "RELIANCE,SELL,10,1348.00,2026-12-05 14:20:00,NSE",
      "TCS,BUY,5,4125.00,2026-12-07 10:15:00,NSE",
    ].join("\n");
    const blob = new Blob([sampleCsv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${selectedBroker || "moneywell"}_sample_tradebook.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2">
            <BookOpen className="h-5 w-5 text-accent" />
            Personal Trading Journal
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Strictly isolated to your account. Track your executed trades, emotions, and net realized P&amp;L.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => {
              setImportModalOpen(true);
              setImportError(null);
              setImportResult(null);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-accent/40 bg-card text-xs font-semibold text-accent hover:bg-accent/10 transition-colors"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Import Broker File</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm(!showAddForm)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90 transition-opacity"
          >
            <Plus className="h-4 w-4" />
            <span>{showAddForm ? "Cancel" : "Log Trade"}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
          {error}
        </div>
      )}

      {/* KPI Cards */}
      {stats && (
        <section className="grid grid-cols-2 lg:grid-cols-5 gap-3 font-mono tabular-nums">
          <div className="rounded-xl border border-border bg-card p-4 space-y-1">
            <div className="text-[11px] text-muted-foreground">Total / Open</div>
            <div className="text-xl font-bold">
              {stats.total_trades} <span className="text-xs text-muted-foreground font-normal">({stats.open_trades} open)</span>
            </div>
            <div className="text-[10px] text-muted-foreground">Recorded trades</div>
          </div>
          <div className="rounded-xl border border-border bg-card p-4 space-y-1">
            <div className="text-[11px] text-muted-foreground">Win Rate</div>
            <div className="text-xl font-bold text-accent">{stats.win_rate_pct}%</div>
            <div className="text-[10px] text-muted-foreground">
              {stats.winning_trades}W / {stats.losing_trades}L
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-4 space-y-1">
            <div className="text-[11px] text-muted-foreground">Realized P&amp;L (INR)</div>
            <div className={cn("text-xl font-bold", Number(stats.total_realized_pnl_inr) >= 0 ? "text-emerald-400" : "text-red-400")}>
              {formatCurrencyPrice(stats.total_realized_pnl_inr, "INR")}
            </div>
            <div className="text-[10px] text-muted-foreground">Closed NSE/BSE</div>
          </div>
          {ENABLE_US_MARKET && (
            <div className="rounded-xl border border-border bg-card p-4 space-y-1">
              <div className="text-[11px] text-muted-foreground">Realized P&amp;L (USD)</div>
              <div className={cn("text-xl font-bold", Number(stats.total_realized_pnl_usd) >= 0 ? "text-emerald-400" : "text-red-400")}>
                {formatCurrencyPrice(stats.total_realized_pnl_usd, "USD")}
              </div>
              <div className="text-[10px] text-muted-foreground">Closed US</div>
            </div>
          )}
          <div className="rounded-xl border border-border bg-card p-4 space-y-1">
            <div className="text-[11px] text-muted-foreground">Profit Factor</div>
            <div className="text-xl font-bold">
              {stats.profit_factor ? `${stats.profit_factor}x` : "—"}
            </div>
            <div className="text-[10px] text-muted-foreground">Gains / Losses ratio</div>
          </div>
        </section>
      )}

      {/* Log Trade Form */}
      {showAddForm && (
        <form onSubmit={handleCreate} className="rounded-xl border border-accent/40 bg-card p-5 space-y-4">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Plus className="h-4 w-4 text-accent" />
            Log New Trade Entry
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="relative">
              <label className="text-[11px] text-muted-foreground block mb-1">Search Instrument</label>
              <input
                type="text"
                value={selectedInstrument ? selectedInstrument.canonical_code : instrumentQuery}
                onChange={(e) => {
                  setSelectedInstrument(null);
                  void handleInstrumentSearch(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (instrumentMatches.length === 0 || selectedInstrument) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setInstrumentMatchIdx((prev) => (prev + 1) % instrumentMatches.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setInstrumentMatchIdx(
                      (prev) => (prev - 1 + instrumentMatches.length) % instrumentMatches.length
                    );
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const chosen = instrumentMatches[instrumentMatchIdx];
                    if (chosen) selectInstrumentMatch(chosen);
                  } else if (e.key === "Escape") {
                    setInstrumentMatches([]);
                  }
                }}
                placeholder={ENABLE_US_MARKET ? "e.g. RELIANCE, TSLA, NVDA" : "e.g. RELIANCE, TATASTEEL, HAL (↑/↓ & Enter)"}
                required
                className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-mono outline-none focus:border-accent"
              />
              {instrumentMatches.length > 0 && !selectedInstrument && (
                <div className="absolute left-0 right-0 top-full mt-1 z-30 max-h-56 overflow-y-auto rounded-xl border border-amber-500/30 bg-card/95 backdrop-blur-xl shadow-2xl p-1">
                  {instrumentMatches.map((inst, idx) => (
                    <button
                      key={inst.instrument_id}
                      type="button"
                      onMouseEnter={() => setInstrumentMatchIdx(idx)}
                      onClick={() => selectInstrumentMatch(inst)}
                      className={cn(
                        "w-full text-left px-3 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors",
                        idx === instrumentMatchIdx
                          ? "bg-accent/15 text-accent font-semibold"
                          : "hover:bg-muted/70 text-foreground"
                      )}
                    >
                      <span className="font-mono font-semibold shrink-0">{inst.canonical_code}</span>
                      <span className="text-[10px] text-muted-foreground truncate">{inst.company_name}</span>
                    </button>
                  ))}
                </div>
              )}
              {selectedInstrument && selectedQuote && (
                <div className="mt-1 text-[11px] font-mono text-emerald-400">
                  Live LTP: {formatCurrencyPrice(selectedQuote.last_price, selectedInstrument.currency)}
                </div>
              )}
            </div>

            <div>
              <label className="text-[11px] text-muted-foreground block mb-1">Side</label>
              <MoneyWellSelect
                value={side}
                onChange={(val) => setSide(val as "BUY" | "SELL")}
                className="w-full font-mono"
                ariaLabel="Trade side"
                options={[
                  { value: "BUY", label: "BUY (Long)" },
                  { value: "SELL", label: "SELL (Short)" },
                ]}
              />
            </div>

            <div>
              <label className="text-[11px] text-muted-foreground block mb-1">Currency</label>
              <MoneyWellSelect
                value={currency}
                onChange={(val) => setCurrency(val as "INR" | "USD")}
                className="w-full font-mono"
                ariaLabel="Trade currency"
                options={[
                  { value: "INR", label: "INR (₹)" },
                  ...(ENABLE_US_MARKET ? [{ value: "USD", label: "USD ($)" }] : []),
                ]}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono">
            <div>
              <label className="text-[11px] text-muted-foreground block mb-1">Entry Price</label>
              <input
                type="number"
                step="any"
                required
                value={entryPrice}
                onChange={(e) => setEntryPrice(e.target.value)}
                placeholder={selectedQuote ? String(selectedQuote.last_price) : "Entry price"}
                className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="text-[11px] text-muted-foreground block mb-1">Quantity</label>
              <input
                type="number"
                step="any"
                required
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                placeholder="10"
                className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="text-[11px] text-muted-foreground block mb-1">Planned Stop (optional)</label>
              <input
                type="number"
                step="any"
                value={plannedStop}
                onChange={(e) => setPlannedStop(e.target.value)}
                placeholder="2900.00"
                className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="text-[11px] text-muted-foreground block mb-1">Planned Target (optional)</label>
              <input
                type="number"
                step="any"
                value={plannedTarget}
                onChange={(e) => setPlannedTarget(e.target.value)}
                placeholder="3020.00"
                className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] text-muted-foreground block mb-1.5">Trade Psychology &amp; Emotion Tags</label>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_EMOTIONS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(tag, selectedTags, setSelectedTags)}
                  className={cn(
                    "px-2.5 py-1 rounded-md text-[11px] font-mono transition-colors",
                    selectedTags.includes(tag)
                      ? "bg-accent text-accent-foreground font-semibold"
                      : "border border-border bg-background text-muted-foreground hover:text-foreground"
                  )}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="text-[11px] text-muted-foreground block mb-1">Trade Notes / Execution Review</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Thesis, catalyst, setup reasoning, or market conditions..."
              rows={2}
              className="w-full rounded-lg border border-border bg-background p-2.5 text-xs outline-none focus:border-accent"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? "Saving..." : "Save Trade Entry"}
            </button>
          </div>
        </form>
      )}

      {/* Filters Strip */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <MoneyWellSelect
            value={sideFilter}
            onChange={setSideFilter}
            className="font-mono min-w-[130px]"
            ariaLabel="Filter by side"
            options={[
              { value: "", label: "All Sides" },
              { value: "BUY", label: "BUY Only" },
              { value: "SELL", label: "SELL Only" },
            ]}
          />
          {ENABLE_US_MARKET && (
            <MoneyWellSelect
              value={currencyFilter}
              onChange={setCurrencyFilter}
              className="font-mono min-w-[140px]"
              ariaLabel="Filter by currency"
              options={[
                { value: "", label: "All Currencies" },
                { value: "INR", label: "INR (₹)" },
                { value: "USD", label: "USD ($)" },
              ]}
            />
          )}
        </div>
        <span className="text-xs text-muted-foreground font-mono">
          Showing {entries.length} trade record(s)
        </span>
      </div>

      {/* Trade Log Table */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono tabular-nums">
            <thead className="bg-muted/40 text-muted-foreground text-[11px]">
              <tr>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">Stock</th>
                <th className="px-4 py-2.5">Side</th>
                <th className="px-4 py-2.5 text-right">Entry</th>
                <th className="px-4 py-2.5 text-right">Exit</th>
                <th className="px-4 py-2.5 text-right">Qty</th>
                <th className="px-4 py-2.5 text-right">Realized P&amp;L</th>
                <th className="px-4 py-2.5">Emotions</th>
                <th className="px-4 py-2.5">Notes</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {entries.map((entry) => {
                const isOpen = entry.exit_price === null;
                const pnl = Number(entry.realized_pnl ?? 0);
                const isProfitable = pnl > 0;
                return (
                  <tr key={entry.id} className="hover:bg-muted/30">
                    <td className="px-4 py-3 font-sans text-muted-foreground">
                      {formatUtcTimestamp(entry.entered_at_utc)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-foreground">
                        {entry.canonical_code || entry.symbol || entry.instrument_id.slice(0, 8)}
                      </div>
                      {entry.company_name && (
                        <div className="font-sans text-[10px] text-muted-foreground truncate max-w-[140px]">
                          {entry.company_name}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "px-2 py-0.5 rounded text-[11px] font-semibold",
                          entry.side === "BUY"
                            ? "bg-emerald-500/15 text-emerald-400"
                            : "bg-red-500/15 text-red-400"
                        )}
                      >
                        {entry.side}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {formatCurrencyPrice(entry.entry_price, entry.currency)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {isOpen ? (
                        <span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 text-[10px]">
                          OPEN
                        </span>
                      ) : (
                        formatCurrencyPrice(entry.exit_price!, entry.currency)
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">{entry.quantity}</td>
                    <td className="px-4 py-3 text-right font-semibold">
                      {isOpen ? (
                        <span className="text-muted-foreground font-normal">—</span>
                      ) : (
                        <span className={isProfitable ? "text-emerald-400" : "text-red-400"}>
                          {isProfitable ? "+" : ""}
                          {formatCurrencyPrice(entry.realized_pnl!, entry.currency)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {entry.emotions_tags.map((tag) => (
                          <span
                            key={tag}
                            className="px-1.5 py-0.5 rounded bg-muted text-[10px] text-muted-foreground"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-sans text-muted-foreground max-w-[200px] truncate">
                      {entry.notes || "—"}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        {isOpen ? (
                          <button
                            type="button"
                            onClick={() => {
                              setClosingEntry(entry);
                              setClosingTags(entry.emotions_tags);
                              setClosingNotes(entry.notes || "");
                            }}
                            className="px-2 py-1 rounded bg-accent/15 text-accent hover:bg-accent/25 text-[11px]"
                          >
                            Close
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => openEditModal(entry)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border hover:border-accent/45 hover:text-accent text-muted-foreground text-[11px] transition-colors"
                          title="Edit trade entry"
                        >
                          <Pencil className="h-3 w-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(entry.id)}
                          className="p-1 rounded text-muted-foreground hover:text-red-400"
                          title="Delete trade entry"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {entries.length === 0 && !loading && (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-muted-foreground font-sans">
                    No trading journal entries found. Log your first trade above to start building your personal performance audit trail.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Close Trade Modal */}
      {closingEntry && (
        <ModalPortal isOpen={!!closingEntry} onClose={() => setClosingEntry(null)}>
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-md p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setClosingEntry(null);
            }}
          >
            <form
              onSubmit={handleCloseTrade}
              className="w-full max-w-md rounded-2xl border border-amber-500/25 bg-card/95 backdrop-blur-xl p-6 space-y-4 shadow-2xl mw-modal-enter"
            >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">Record Trade Exit</h3>
              <button
                type="button"
                onClick={() => setClosingEntry(null)}
                className="p-1 rounded hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-muted-foreground font-mono">
              Entry: {formatCurrencyPrice(closingEntry.entry_price, closingEntry.currency)} ({closingEntry.side} {closingEntry.quantity} qty)
            </p>
            <div>
              <label className="text-xs text-muted-foreground block mb-1">Exit Price</label>
              <input
                type="number"
                step="any"
                required
                value={exitPriceInput}
                onChange={(e) => setExitPriceInput(e.target.value)}
                placeholder="2965.50"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs font-mono"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground block mb-1">Emotions / Post-Trade Tags</label>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_EMOTIONS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleTag(tag, closingTags, setClosingTags)}
                    className={cn(
                      "px-2 py-0.5 rounded text-[10px] font-mono",
                      closingTags.includes(tag) ? "bg-accent text-accent-foreground font-semibold" : "bg-muted text-muted-foreground"
                    )}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="text-xs text-muted-foreground block mb-1">Exit Reflection Notes</label>
              <textarea
                value={closingNotes}
                onChange={(e) => setClosingNotes(e.target.value)}
                rows={2}
                placeholder="What went well? Did you exit per plan?"
                className="w-full rounded-lg border border-border bg-background p-2 text-xs"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setClosingEntry(null)}
                className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90"
              >
                Save &amp; Calculate P&amp;L
              </button>
            </div>
          </form>
          </div>
        </ModalPortal>
      )}

      {/* Edit Trade Modal */}
      {editingEntry && (
        <ModalPortal isOpen={!!editingEntry} onClose={() => setEditingEntry(null)}>
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-md p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setEditingEntry(null);
            }}
          >
            <form
              onSubmit={handleSaveEdit}
              className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-amber-500/25 bg-card/95 backdrop-blur-xl p-6 space-y-4 shadow-2xl mw-modal-enter"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-semibold flex items-center gap-2">
                    <Pencil className="h-4 w-4 text-accent" />
                    Edit Trade Entry —{" "}
                    <span className="font-mono text-accent">
                      {editingEntry.canonical_code || editingEntry.symbol || "Trade"}
                    </span>
                  </h3>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Update entry/exit prices, quantity, tags, or notes. Realized P&amp;L recalculates automatically.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingEntry(null)}
                  className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] text-muted-foreground block mb-1">Side</label>
                  <MoneyWellSelect
                    value={editSide}
                    onChange={(val) => setEditSide(val as "BUY" | "SELL")}
                    className="w-full font-mono"
                    ariaLabel="Edit trade side"
                    options={[
                      { value: "BUY", label: "BUY (Long)" },
                      { value: "SELL", label: "SELL (Short)" },
                    ]}
                  />
                </div>
                <div>
                  <label className="text-[11px] text-muted-foreground block mb-1">Currency</label>
                  <MoneyWellSelect
                    value={editCurrency}
                    onChange={(val) => setEditCurrency(val as "INR" | "USD")}
                    className="w-full font-mono"
                    ariaLabel="Edit trade currency"
                    options={[
                      { value: "INR", label: "INR (₹)" },
                      ...(ENABLE_US_MARKET ? [{ value: "USD", label: "USD ($)" }] : []),
                    ]}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 font-mono">
                <div>
                  <label className="text-[11px] text-muted-foreground block mb-1">Entry Price</label>
                  <input
                    type="number"
                    step="any"
                    required
                    value={editEntryPrice}
                    onChange={(e) => setEditEntryPrice(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-muted-foreground block mb-1">
                    Exit Price <span className="text-muted-foreground/70">(blank = OPEN)</span>
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={editExitPrice}
                    onChange={(e) => setEditExitPrice(e.target.value)}
                    placeholder="Still Open"
                    className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-muted-foreground block mb-1">Quantity</label>
                  <input
                    type="number"
                    step="any"
                    required
                    value={editQuantity}
                    onChange={(e) => setEditQuantity(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs outline-none focus:border-accent"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 font-mono">
                <div>
                  <label className="text-[11px] text-muted-foreground block mb-1">Planned Stop</label>
                  <input
                    type="number"
                    step="any"
                    value={editPlannedStop}
                    onChange={(e) => setEditPlannedStop(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-muted-foreground block mb-1">Planned Target</label>
                  <input
                    type="number"
                    step="any"
                    value={editPlannedTarget}
                    onChange={(e) => setEditPlannedTarget(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs outline-none focus:border-accent"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] text-muted-foreground block mb-1.5">Emotions / Tags</label>
                <div className="flex flex-wrap gap-1.5">
                  {PRESET_EMOTIONS.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleTag(tag, editTags, setEditTags)}
                      className={cn(
                        "px-2.5 py-1 rounded-md text-[10px] font-mono transition-colors",
                        editTags.includes(tag)
                          ? "bg-accent text-accent-foreground font-semibold"
                          : "border border-border bg-background text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-[11px] text-muted-foreground block mb-1">Notes</label>
                <textarea
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  rows={2}
                  className="w-full rounded-lg border border-border bg-background p-2.5 text-xs outline-none focus:border-accent"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingEntry(null)}
                  className="px-3.5 py-1.5 rounded-lg border border-border text-xs hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="px-4 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  {editSaving ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </ModalPortal>
      )}

      {/* Import Broker File Modal */}
      {importModalOpen && (
        <ModalPortal isOpen={importModalOpen} onClose={() => setImportModalOpen(false)}>
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-md p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setImportModalOpen(false);
            }}
          >
            <form
              onSubmit={handleImportSubmit}
              className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-amber-500/25 bg-card/95 backdrop-blur-xl p-6 space-y-5 shadow-2xl mw-modal-enter"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold flex items-center gap-2">
                    <FileSpreadsheet className="h-4 w-4 text-accent" />
                    Import Broker Tradebook
                  </h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Select your broker below to see supported formats and auto-match fills via FIFO into your Personal Trading Journal.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setImportModalOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Step 1: Select Broker */}
              <div className="space-y-2">
                <label className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground block">
                  1. Select Your Broker
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {BROKER_PRESETS.map((preset) => {
                    const isSelected = selectedBroker === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleSelectBroker(preset)}
                        className={cn(
                          "rounded-xl border p-3 text-left transition-all",
                          isSelected
                            ? "border-accent bg-accent/15 shadow-[0_0_16px_-6px_rgba(212,175,55,0.45)]"
                            : "border-border bg-background/60 hover:border-accent/40 hover:bg-muted/40"
                        )}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className={cn("text-xs font-semibold", isSelected ? "text-accent" : "text-foreground")}>
                            {preset.name}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-muted-foreground mt-1">
                          Format: {preset.badge}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 2: Broker-specific options & File Upload */}
              {activeBrokerPreset && (
                <div className="rounded-xl border border-border bg-background/60 p-4 space-y-4">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div>
                      <div className="text-xs font-semibold text-foreground">
                        2. {activeBrokerPreset.name} Import Options
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        {activeBrokerPreset.instructions}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleDownloadSampleCsv}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-border bg-card text-[11px] font-mono text-accent hover:bg-muted shrink-0"
                    >
                      <Download className="h-3 w-3" />
                      <span>Sample CSV</span>
                    </button>
                  </div>

                  {/* Format selection: tailored per broker, or explicit CSV/XLSX picker for Other */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] text-muted-foreground block mb-1">
                        {activeBrokerPreset.id === "other"
                          ? "Select Import File Type"
                          : "Import File Format"}
                      </label>
                      {activeBrokerPreset.formats.length > 1 ? (
                        <MoneyWellSelect
                          value={importFormat}
                          onChange={(val) => {
                            setImportFormat(val as "CSV" | "XLSX");
                            setImportFile(null);
                          }}
                          className="w-full font-mono"
                          ariaLabel="Select import file type"
                          options={activeBrokerPreset.formats.map((fmt) => ({
                            value: fmt,
                            label: `${fmt} (.${fmt.toLowerCase()})`,
                          }))}
                        />
                      ) : (
                        <div className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-mono text-foreground">
                          {activeBrokerPreset.formats[0]} (.{activeBrokerPreset.formats[0].toLowerCase()})
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="text-[11px] text-muted-foreground block mb-1">
                        Upload {importFormat} File
                      </label>
                      <label className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-accent/45 bg-card/80 px-3 py-1.5 text-xs cursor-pointer hover:border-accent transition-colors">
                        <span className="truncate font-mono text-muted-foreground">
                          {importFile ? importFile.name : `Choose .${importFormat.toLowerCase()} file...`}
                        </span>
                        <Upload className="h-3.5 w-3.5 text-accent shrink-0" />
                        <input
                          type="file"
                          accept={importFormat === "XLSX" ? ".xlsx" : ".csv"}
                          onChange={(e) => {
                            setImportFile(e.target.files?.[0] ?? null);
                            setImportError(null);
                          }}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>
                </div>
              )}

              {importError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
                  {importError}
                </div>
              )}

              {importResult && (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs space-y-1">
                  <div className="flex items-center gap-1.5 text-emerald-400 font-semibold">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>
                      Imported {importResult.imported_count} trade(s) from{" "}
                      {BROKER_PRESETS.find((b) => b.id === importResult.broker)?.name ?? importResult.broker} (
                      {importResult.file_format})
                    </span>
                  </div>
                  {importResult.skipped_count > 0 && (
                    <div className="text-[11px] text-muted-foreground">
                      Skipped rows: {importResult.skipped_count}
                    </div>
                  )}
                  {importResult.errors.length > 0 && (
                    <ul className="list-disc pl-4 text-[11px] text-amber-300">
                      {importResult.errors.slice(0, 4).map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setImportModalOpen(false)}
                  className="px-3.5 py-1.5 rounded-lg border border-border text-xs hover:bg-muted"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={!activeBrokerPreset || !importFile || importing}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-accent text-accent-foreground text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>{importing ? "Importing..." : "Import Trades"}</span>
                </button>
              </div>
            </form>
          </div>
        </ModalPortal>
      )}
    </div>
  );
}
