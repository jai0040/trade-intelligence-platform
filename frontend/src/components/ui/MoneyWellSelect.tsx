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
 * Custom MoneyWell Obsidian Charcoal & Metallic Gold dropdown replacing native OS <select> menus.
 * Portals to document.body so parent overflow-hidden cards never clip options, with full keyboard
 * ArrowUp / ArrowDown / Enter / Escape support.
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
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUpward: boolean;
  }>({ top: 0, left: 0, width: 180, openUpward: false });

  useEffect(() => {
    setMounted(true);
  }, []);

  const selectedOption = options.find((opt) => opt.value === value);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedMenuHeight = Math.min(260, options.length * 36 + 12);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < estimatedMenuHeight && rect.top > spaceBelow;
    setCoords({
      top: openUpward ? rect.top - 6 : rect.bottom + 6,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - Math.max(rect.width, 180) - 8)),
      width: Math.max(rect.width, 160),
      openUpward,
    });
  }, [options.length]);

  useEffect(() => {
    if (!open) return;
    updatePosition();

    const selectedIdx = options.findIndex((opt) => opt.value === value && !opt.disabled);
    const firstEnabled = options.findIndex((opt) => !opt.disabled);
    setHighlightedIdx(selectedIdx >= 0 ? selectedIdx : Math.max(0, firstEnabled));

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
  }, [open, options, value, updatePosition]);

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
              "z-[140] max-h-60 overflow-y-auto rounded-xl border border-amber-500/30 bg-card/95 backdrop-blur-xl p-1 shadow-[0_12px_36px_-8px_rgba(0,0,0,0.75),0_0_24px_-10px_rgba(212,175,55,0.28)]",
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
