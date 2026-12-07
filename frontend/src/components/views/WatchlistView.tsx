"use client";

import React, { useState } from "react";
import { LineChart, Plus, Search, Star, Trash2, X } from "lucide-react";
import {
  addWatchlistItem,
  createWatchlist,
  deleteWatchlist,
  removeWatchlistItem,
  searchInstruments,
  type InstrumentSummary,
  type Watchlist,
} from "@/lib/api";
import { cn, formatCurrencyPrice } from "@/lib/utils";
import { ENABLE_US_MARKET } from "@/lib/marketConfig";
import { MoneyWellSelect } from "@/components/ui/MoneyWellSelect";

interface WatchlistViewProps {
  watchlists: Watchlist[];
  onRefresh: () => Promise<void>;
  onInspectSymbol?: (symbolOrCode: string) => void;
}

export function WatchlistView({ watchlists, onRefresh, onInspectSymbol }: WatchlistViewProps) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"ALL" | "IN" | "US">(ENABLE_US_MARKET ? "ALL" : "IN");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Per-watchlist "Add Stock" state
  const [addingWatchlistId, setAddingWatchlistId] = useState<string | null>(null);
  const [stockQuery, setStockQuery] = useState("");
  const [stockResults, setStockResults] = useState<InstrumentSummary[]>([]);
  const [searchingStock, setSearchingStock] = useState(false);
  const [itemNotes, setItemNotes] = useState("");
  const [addingItem, setAddingItem] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await createWatchlist(name.trim(), scope);
      setMessage(`Watchlist "${name.trim()}" created.`);
      setName("");
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not create watchlist");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    setMessage(null);
    try {
      await deleteWatchlist(id);
      setMessage("Watchlist deleted.");
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not delete watchlist");
    }
  };

  const handleSearchStocks = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) {
      setStockResults([]);
      return;
    }
    setSearchingStock(true);
    try {
      const list = await searchInstruments(trimmed, ENABLE_US_MARKET ? "ALL" : "IN");
      setStockResults(list.slice(0, 8));
    } catch {
      setStockResults([]);
    } finally {
      setSearchingStock(false);
    }
  };

  const handleAddInstrument = async (watchlistId: string, inst: InstrumentSummary) => {
    setError(null);
    setMessage(null);
    setAddingItem(true);
    try {
      await addWatchlistItem(watchlistId, {
        instrument_id: inst.canonical_code,
        notes: itemNotes.trim() || null,
      });
      setMessage(`Added ${inst.canonical_code} (${inst.company_name}) to watchlist.`);
      setItemNotes("");
      setStockQuery("");
      setStockResults([]);
      setAddingWatchlistId(null);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to add stock to watchlist");
    } finally {
      setAddingItem(false);
    }
  };

  const handleRemoveItem = async (watchlistId: string, itemId: string, label: string) => {
    setError(null);
    setMessage(null);
    try {
      await removeWatchlistItem(watchlistId, itemId);
      setMessage(`Removed ${label} from watchlist.`);
      await onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to remove item");
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold flex items-center gap-2">
          <Star className="h-5 w-5 text-accent" />
          Personal Portfolio &amp; Watchlists
        </h1>
        <p className="text-xs text-muted-foreground mt-0.5">
          Pin any NSE stock (from 2,800+ listed equities), add personal notes, track live prices, and keep lists strictly isolated to your account.
        </p>
      </div>

      {/* Create New Watchlist Form */}
      <form
        onSubmit={handleCreate}
        className="rounded-xl border border-border bg-card p-4 flex flex-col sm:flex-row gap-3"
      >
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="New watchlist name (e.g. India ORB Focus)"
          required
          className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-xs outline-none focus:border-accent"
        />
        {ENABLE_US_MARKET ? (
          <MoneyWellSelect
            value={scope}
            onChange={(val) => setScope(val as "ALL" | "IN" | "US")}
            className="py-2"
            ariaLabel="Watchlist market scope"
            options={[
              { value: "ALL", label: "All Markets" },
              { value: "IN", label: "India (NSE/BSE)" },
              { value: "US", label: "US (NASDAQ/NYSE)" },
            ]}
          />
        ) : (
          <div className="rounded-lg border border-border bg-background px-3 py-2 text-xs font-mono text-muted-foreground flex items-center">
            India (NSE/BSE)
          </div>
        )}
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{saving ? "Creating..." : "Create Watchlist"}</span>
        </button>
      </form>

      {message && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300 flex items-center justify-between">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="text-muted-foreground hover:text-foreground">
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

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {watchlists.map((wl) => {
          const isAddingHere = addingWatchlistId === wl.id;
          return (
            <div key={wl.id} className="rounded-xl border border-border bg-card p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold flex items-center gap-2">
                    <span>{wl.name}</span>
                    {wl.is_default && (
                      <span className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[10px] font-mono">
                        DEFAULT
                      </span>
                    )}
                  </h2>
                  <p className="text-[11px] font-mono text-muted-foreground">
                    Market Scope: {wl.market_scope} • {wl.items.length} instrument(s)
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (isAddingHere) {
                        setAddingWatchlistId(null);
                      } else {
                        setAddingWatchlistId(wl.id);
                        setStockQuery("");
                        setStockResults([]);
                        setItemNotes("");
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-accent/40 bg-accent/10 text-accent text-[11px] font-semibold hover:bg-accent/20 transition-colors"
                  >
                    {isAddingHere ? <X className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                    <span>{isAddingHere ? "Close" : "Add Stock"}</span>
                  </button>

                  {!wl.is_default && (
                    <button
                      type="button"
                      onClick={() => handleDelete(wl.id)}
                      className="p-1.5 rounded-md text-muted-foreground hover:text-red-400 hover:bg-muted"
                      aria-label={`Delete ${wl.name}`}
                      title="Delete watchlist"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Inline Add Stock Search & Pin Panel */}
              {isAddingHere && (
                <div className="rounded-lg border border-accent/30 bg-background/80 p-3 space-y-2.5">
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
                      <input
                        type="text"
                        value={stockQuery}
                        onChange={(e) => {
                          setStockQuery(e.target.value);
                          void handleSearchStocks(e.target.value);
                        }}
                        placeholder="Type share or company (e.g. RELIANCE, TATASTEEL, HAL)..."
                        className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-border bg-card text-xs outline-none focus:border-accent"
                      />
                    </div>
                  </div>

                  <input
                    type="text"
                    value={itemNotes}
                    onChange={(e) => setItemNotes(e.target.value)}
                    placeholder="Optional personal note (e.g. Watch breakout above 165)"
                    className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-xs outline-none focus:border-accent"
                  />

                  {searchingStock && (
                    <p className="text-[11px] text-muted-foreground animate-pulse">Searching NSE shares...</p>
                  )}

                  {stockResults.length > 0 && (
                    <div className="max-h-48 overflow-y-auto divide-y divide-border rounded-lg border border-border bg-card">
                      {stockResults.map((inst) => (
                        <div
                          key={inst.instrument_id}
                          className="px-3 py-2 flex items-center justify-between gap-2 text-xs hover:bg-muted/40"
                        >
                          <div className="min-w-0">
                            <div className="font-mono font-semibold text-foreground">
                              {inst.canonical_code}
                            </div>
                            <div className="text-[11px] text-muted-foreground truncate">
                              {inst.company_name}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={addingItem}
                            onClick={() => void handleAddInstrument(wl.id, inst)}
                            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded bg-accent text-accent-foreground text-[11px] font-semibold hover:opacity-90 disabled:opacity-50"
                          >
                            <Plus className="h-3 w-3" />
                            Pin
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Pinned Items List */}
              {wl.items.length === 0 ? (
                <p className="text-xs text-muted-foreground border-t border-border pt-3">
                  No instruments pinned yet. Click <strong>+ Add Stock</strong> above to pin any NSE share.
                </p>
              ) : (
                <ul className="divide-y divide-border border-t border-border text-xs">
                  {wl.items.map((it) => {
                    const displayCode = it.canonical_code || it.symbol || it.instrument_id;
                    const chgPct = it.change_pct !== null && it.change_pct !== undefined
                      ? Number(it.change_pct)
                      : null;
                    const cur = it.currency || "INR";
                    return (
                      <li key={it.id} className="py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 font-mono">
                            <span className="font-semibold text-foreground">{displayCode}</span>
                            {it.last_price && (
                              <span className="font-bold text-foreground">
                                {formatCurrencyPrice(it.last_price, cur)}
                              </span>
                            )}
                            {chgPct !== null && (
                              <span
                                className={cn(
                                  "text-[10px] font-semibold",
                                  chgPct >= 0 ? "text-emerald-400" : "text-red-400"
                                )}
                              >
                                {chgPct >= 0 ? "+" : ""}
                                {chgPct.toFixed(2)}%
                              </span>
                            )}
                          </div>
                          {(it.company_name || it.notes) && (
                            <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                              {it.company_name}
                              {it.company_name && it.notes ? " • " : ""}
                              {it.notes && <span className="text-sky-300">{it.notes}</span>}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {onInspectSymbol && it.symbol && (
                            <button
                              type="button"
                              onClick={() => onInspectSymbol(it.symbol!)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-background text-[11px] font-mono text-muted-foreground hover:text-foreground hover:bg-muted"
                              title="Open chart, performance & news"
                            >
                              <LineChart className="h-3 w-3 text-accent" />
                              <span>Chart</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleRemoveItem(wl.id, it.id, displayCode)}
                            className="p-1.5 rounded text-muted-foreground hover:text-red-400 hover:bg-muted"
                            title="Remove from watchlist"
                            aria-label={`Remove ${displayCode}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
