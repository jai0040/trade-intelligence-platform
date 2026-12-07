"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface MoneyWellSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

function useFloatingMenu(itemCount: number) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUpward: boolean;
  }>({ top: 0, left: 0, width: 180, openUpward: false });

  useEffect(() => {
    setMounted(true);
  }, []);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedMenuHeight = Math.min(280, itemCount * 36 + 44);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < estimatedMenuHeight && rect.top > spaceBelow;
    const minW = Math.max(rect.width, 210);
    setCoords({
      top: openUpward ? rect.top - 6 : rect.bottom + 6,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - minW - 8)),
      width: minW,
      openUpward,
    });
  }, [itemCount]);

  useEffect(() => {
    if (!open) return;
    updatePosition();

    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleReposition = () => updatePosition();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener("mousedown", handleOutsideClick);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);
    window.addEventListener("keydown", handleKey);

    return () => {
      window.removeEventListener("mousedown", handleOutsideClick);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
      window.removeEventListener("keydown", handleKey);
    };
  }, [open, updatePosition]);

  return { triggerRef, menuRef, mounted, open, setOpen, coords };
}

interface MoneyWellSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: MoneyWellSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  menuClassName?: string;
  ariaLabel?: string;
}

/**
 * Custom MoneyWell Obsidian Charcoal & Metallic Gold single-select dropdown.
 */
export function MoneyWellSelect({
  value,
  onChange,
  options,
  placeholder = "Select...",
  disabled = false,
  className,
  menuClassName,
  ariaLabel,
}: MoneyWellSelectProps) {
  const listboxId = useId();
  const { triggerRef, menuRef, mounted, open, setOpen, coords } = useFloatingMenu(options.length);
  const [highlightedIdx, setHighlightedIdx] = useState(0);

  const selectedOption = options.find((opt) => opt.value === value);

  useEffect(() => {
    if (!open) return;
    const selectedIdx = options.findIndex((opt) => opt.value === value && !opt.disabled);
    const firstEnabled = options.findIndex((opt) => !opt.disabled);
    setHighlightedIdx(selectedIdx >= 0 ? selectedIdx : Math.max(0, firstEnabled));
  }, [open, options, value]);

  const moveHighlight = (delta: 1 | -1) => {
    if (options.length === 0) return;
    let next = highlightedIdx;
    for (let step = 0; step < options.length; step++) {
      next = (next + delta + options.length) % options.length;
      if (!options[next]?.disabled) {
        setHighlightedIdx(next);
        const optEl = menuRef.current?.querySelector<HTMLElement>(`[data-idx="${next}"]`);
        optEl?.scrollIntoView({ block: "nearest" });
        return;
      }
    }
  };

  const commitOption = (opt: MoneyWellSelectOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      else moveHighlight(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) setOpen(true);
      else moveHighlight(-1);
    } else if (e.key === "Enter" || e.key === " ") {
      if (open) {
        e.preventDefault();
        const opt = options[highlightedIdx];
        if (opt) commitOption(opt);
      }
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={handleTriggerKeyDown}
        className={cn(
          "inline-flex items-center justify-between gap-2 rounded-lg border border-border bg-card/90 px-3 py-1.5 text-xs text-foreground shadow-sm transition-colors",
          "hover:border-accent/45 focus:outline-none focus:border-accent/70 focus:ring-1 focus:ring-accent/30",
          open && "border-accent/70 ring-1 ring-accent/25",
          disabled && "opacity-50 cursor-not-allowed",
          className
        )}
      >
        <span className="truncate text-left">
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
            open && "rotate-180 text-accent"
          )}
        />
      </button>

      {open &&
        mounted &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              minWidth: coords.width,
              transform: coords.openUpward ? "translateY(-100%)" : undefined,
            }}
            className={cn(
              "z-[140] max-h-64 overflow-y-auto rounded-xl border border-amber-500/30 bg-card/95 backdrop-blur-xl p-1 shadow-[0_12px_36px_-8px_rgba(0,0,0,0.75),0_0_24px_-10px_rgba(212,175,55,0.28)]",
              menuClassName
            )}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === highlightedIdx;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  data-idx={idx}
                  onMouseEnter={() => !opt.disabled && setHighlightedIdx(idx)}
                  onClick={() => commitOption(opt)}
                  className={cn(
                    "w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs text-left transition-colors",
                    isSelected
                      ? "bg-accent/15 text-accent font-semibold"
                      : isHighlighted
                        ? "bg-muted/80 text-foreground"
                        : "text-foreground/90 hover:bg-muted/60",
                    opt.disabled && "opacity-45 cursor-not-allowed"
                  )}
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}

interface MoneyWellMultiSelectProps {
  values: string[];
  onChange: (nextValues: string[]) => void;
  options: MoneyWellSelectOption[];
  allLabel?: string;
  multiLabelPrefix?: string;
  disabled?: boolean;
  className?: string;
  menuClassName?: string;
  ariaLabel?: string;
}

/**
 * Custom MoneyWell multi-select checkbox dropdown keeping the menu open across toggles
 * with "All Setups" / "Select All" controls and Obsidian Gold styling.
 */
export function MoneyWellMultiSelect({
  values,
  onChange,
  options,
  allLabel = "Strategy: All Setups",
  multiLabelPrefix = "Strategies",
  disabled = false,
  className,
  menuClassName,
  ariaLabel,
}: MoneyWellMultiSelectProps) {
  const listboxId = useId();
  const { triggerRef, menuRef, mounted, open, setOpen, coords } = useFloatingMenu(options.length);

  const selectedLabels = options.filter((o) => values.includes(o.value)).map((o) => o.label);
  const triggerText =
    selectedLabels.length === 0
      ? allLabel
      : selectedLabels.length === 1
        ? selectedLabels[0]
        : `${multiLabelPrefix}: ${selectedLabels.length} Selected`;

  const toggleValue = (val: string) => {
    if (values.includes(val)) {
      onChange(values.filter((v) => v !== val));
    } else {
      onChange([...values, val]);
    }
  };

  const selectAll = () => {
    onChange(options.filter((o) => !o.disabled).map((o) => o.value));
  };

  const clearAll = () => {
    onChange([]);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={cn(
          "inline-flex items-center justify-between gap-2 rounded-lg border border-border bg-card/90 px-3 py-1.5 text-xs text-foreground shadow-sm transition-colors",
          "hover:border-accent/45 focus:outline-none focus:border-accent/70 focus:ring-1 focus:ring-accent/30",
          values.length > 0 && "border-accent/55 bg-accent/10 text-accent font-semibold",
          open && "border-accent/70 ring-1 ring-accent/25",
          disabled && "opacity-50 cursor-not-allowed",
          className
        )}
      >
        <span className="truncate text-left">{triggerText}</span>
        {values.length > 1 && (
          <span className="px-1.5 py-0.5 rounded-full bg-accent text-accent-foreground text-[10px] font-mono leading-none">
            {values.length}
          </span>
        )}
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
            open && "rotate-180 text-accent"
          )}
        />
      </button>

      {open &&
        mounted &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-multiselectable="true"
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              minWidth: Math.max(coords.width, 240),
              transform: coords.openUpward ? "translateY(-100%)" : undefined,
            }}
            className={cn(
              "z-[140] max-h-72 overflow-y-auto rounded-xl border border-amber-500/30 bg-card/95 backdrop-blur-xl p-1.5 shadow-[0_12px_36px_-8px_rgba(0,0,0,0.75),0_0_24px_-10px_rgba(212,175,55,0.28)] space-y-1",
              menuClassName
            )}
          >
            <div className="flex items-center justify-between gap-2 px-2 py-1 border-b border-border/70 text-[10px] font-mono">
              <button
                type="button"
                onClick={clearAll}
                className={cn(
                  "px-1.5 py-0.5 rounded transition-colors",
                  values.length === 0
                    ? "text-accent font-semibold bg-accent/10"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                All Setups
              </button>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={selectAll}
                  className="text-muted-foreground hover:text-accent transition-colors"
                >
                  Select All
                </button>
                {values.length > 0 && (
                  <button
                    type="button"
                    onClick={clearAll}
                    className="text-muted-foreground hover:text-red-400 transition-colors"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            {options.map((opt) => {
              const isSelected = values.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  onClick={() => !opt.disabled && toggleValue(opt.value)}
                  className={cn(
                    "w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-xs text-left transition-colors",
                    isSelected
                      ? "bg-accent/15 text-accent font-semibold"
                      : "text-foreground/90 hover:bg-muted/70",
                    opt.disabled && "opacity-45 cursor-not-allowed"
                  )}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className={cn(
                        "h-4 w-4 rounded border flex items-center justify-center shrink-0 transition-colors",
                        isSelected
                          ? "bg-accent border-accent text-accent-foreground"
                          : "border-border bg-background/70"
                      )}
                    >
                      {isSelected && <Check className="h-3 w-3" />}
                    </span>
                    <span className="truncate">{opt.label}</span>
                  </span>
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
