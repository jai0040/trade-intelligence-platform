"use client";

import React, { useEffect, useState } from "react";

/**
 * Tracks a container element with IntersectionObserver (via callback ref so portaled
 * modals attach cleanly after mount) and drives a synchronized 0 -> 1 eased animation
 * progress via requestAnimationFrame once visible.
 */
export function useAnimatedProgress(resetKey?: string | number, durationMs = 900) {
  const [containerEl, setContainerEl] = useState<HTMLElement | null>(null);
  const [inView, setInView] = useState(false);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    setInView(false);
    setProgress(0);

    if (!containerEl) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        if (entry.isIntersecting) {
          setInView(true);
        } else {
          // Reset cleanly when scrolled out of view so scrolling back down replays 0 -> target
          setInView(false);
          setProgress(0);
        }
      },
      { threshold: 0.08 }
    );

    observer.observe(containerEl);
    return () => observer.disconnect();
  }, [containerEl, resetKey]);

  useEffect(() => {
    if (!inView) return;

    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      setProgress(1);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      // Cubic ease-out for smooth launch and crisp settle on the target number
      const eased = 1 - Math.pow(1 - t, 3);
      setProgress(eased);
      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [inView, durationMs, resetKey]);

  return { containerRef: setContainerEl, progress };
}

function getDecimalPlaces(raw: string | number): number {
  const str = String(raw).trim();
  const dotIdx = str.indexOf(".");
  if (dotIdx === -1) return 0;
  return str.length - dotIdx - 1;
}

interface AnimatedMetricValueProps {
  value: number | string;
  progress: number;
  decimals?: number;
}

/**
 * Renders a metric counting smoothly from 0 to `value` in lockstep with `progress` (0 -> 1),
 * preserving exact decimal precision on completion.
 */
export function AnimatedMetricValue({ value, progress, decimals }: AnimatedMetricValueProps) {
  const numericTarget = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numericTarget)) {
    return <>{value}</>;
  }

  if (progress >= 1) {
    return <>{typeof decimals === "number" ? numericTarget.toFixed(decimals) : value}</>;
  }

  const precision = typeof decimals === "number" ? decimals : getDecimalPlaces(value);
  const current = numericTarget * Math.max(0, progress);
  return <>{current.toFixed(precision)}</>;
}
