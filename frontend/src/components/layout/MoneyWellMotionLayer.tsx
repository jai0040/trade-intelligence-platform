"use client";

import React, { useEffect, useRef, useState } from "react";

export function triggerGoldSweepBeam(): void {
  if (typeof document === "undefined") return;
  const beam = document.createElement("div");
  beam.className = "mw-top-gold-beam";
  document.body.appendChild(beam);
  window.setTimeout(() => beam.remove(), 550);
}

export function MoneyWellMotionLayer() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.documentElement.classList.contains("dark") : true
  );

  // Keep background canvas synced dynamically with Light / Dark mode
  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => setIsDark(document.documentElement.classList.contains("dark"));
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);

  // Global Gold Click Ripple + Card Spotlight Glow
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPointerDown = (e: PointerEvent) => {
      const outer = document.createElement("span");
      outer.className = "mw-click-ripple-outer";
      outer.style.left = `${e.clientX}px`;
      outer.style.top = `${e.clientY}px`;
      const inner = document.createElement("span");
      inner.className = "mw-click-ripple-inner";
      inner.style.left = `${e.clientX}px`;
      inner.style.top = `${e.clientY}px`;
      document.body.appendChild(outer);
      document.body.appendChild(inner);
      window.setTimeout(() => {
        outer.remove();
        inner.remove();
      }, 560);
    };

    const onPointerMove = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      const card = target?.closest?.(
        ".rounded-xl.border, .rounded-2xl.border, section.rounded-xl, .mw-spotlight-target"
      ) as HTMLElement | null;
      if (card) {
        const rect = card.getBoundingClientRect();
        card.classList.add("mw-spotlight-card");
        card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
        card.style.setProperty("--my", `${e.clientY - rect.top}px`);
      }
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, []);

  // Living Canvas: subtle gold dust, translucent candlestick silhouettes & drifting market waves
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let mouseX = 0.5;
    let mouseY = 0.5;
    let rafId = 0;

    const resize = () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    };
    resize();

    const onMouseMove = (e: PointerEvent) => {
      mouseX = e.clientX / Math.max(1, width);
      mouseY = e.clientY / Math.max(1, height);
    };

    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onMouseMove, { passive: true });

    const particles = Array.from({ length: 38 }, (_, i) => ({
      x: (i * 0.073) % 1,
      y: (i * 0.137) % 1,
      r: 1.3 + (i % 3) * 0.85,
      vy: 0.00014 + (i % 5) * 0.00004,
      vx: ((i % 2 === 0 ? 1 : -1) * 0.00004),
      isCandle: i % 4 === 0,
      up: i % 2 === 0,
      bodyH: 9 + (i % 4) * 5,
    }));

    let tick = 0;
    const draw = () => {
      tick += 0.01;
      ctx.clearRect(0, 0, width, height);

      // Gold drifting equity wave
      ctx.beginPath();
      for (let x = 0; x <= width; x += 28) {
        const wy = height * 0.8 + Math.sin(x * 0.0055 + tick) * 24 + (mouseY - 0.5) * 16;
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.strokeStyle = isDark ? "rgba(245, 196, 81, 0.19)" : "rgba(184, 134, 11, 0.12)";
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Emerald counterbalance wave
      ctx.beginPath();
      for (let x = 0; x <= width; x += 28) {
        const wy = height * 0.32 + Math.cos(x * 0.0045 - tick * 0.8) * 20 + (mouseX - 0.5) * 12;
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.strokeStyle = isDark ? "rgba(16, 185, 129, 0.13)" : "rgba(5, 150, 105, 0.08)";
      ctx.lineWidth = 1.1;
      ctx.stroke();

      particles.forEach((p, idx) => {
        p.y -= p.vy;
        p.x += p.vx;
        if (p.y < -0.05) p.y = 1.05;
        if (p.x < -0.05) p.x = 1.05;
        if (p.x > 1.05) p.x = -0.05;

        const px = p.x * width + (mouseX - 0.5) * (idx % 5) * 6;
        const py = p.y * height + (mouseY - 0.5) * (idx % 5) * 4;

        if (p.isCandle) {
          const col = p.up
            ? isDark
              ? "rgba(16, 185, 129, 0.21)"
              : "rgba(5, 150, 105, 0.12)"
            : isDark
              ? "rgba(239, 68, 68, 0.19)"
              : "rgba(200, 30, 30, 0.11)";
          ctx.strokeStyle = col;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.moveTo(px, py - 8);
          ctx.lineTo(px, py + p.bodyH + 8);
          ctx.stroke();
          ctx.fillRect(px - 2.5, py, 5, p.bodyH);
        } else {
          ctx.beginPath();
          ctx.arc(px, py, p.r, 0, Math.PI * 2);
          ctx.fillStyle = isDark ? "rgba(245, 196, 81, 0.34)" : "rgba(184, 134, 11, 0.22)";
          ctx.fill();
        }
      });

      rafId = window.requestAnimationFrame(draw);
    };
    rafId = window.requestAnimationFrame(draw);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onMouseMove);
    };
  }, [isDark]);

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-0 overflow-hidden"
    >
      <div className="mw-ambient-grid absolute inset-0" />
      <div
        className="mw-ambient-orb absolute -top-24 -left-24 w-[26rem] h-[26rem] rounded-full blur-2xl"
        style={{
          background: isDark
            ? "radial-gradient(circle, rgba(245, 196, 81, 0.24) 0%, rgba(212, 175, 55, 0.10) 50%, transparent 75%)"
            : "radial-gradient(circle, rgba(212, 175, 55, 0.22) 0%, rgba(184, 134, 11, 0.08) 50%, transparent 75%)",
        }}
      />
      <div
        className="mw-ambient-orb absolute bottom-2 right-4 w-[28rem] h-[28rem] rounded-full blur-2xl"
        style={{
          animationDelay: "-7s",
          background: isDark
            ? "radial-gradient(circle, rgba(200, 30, 30, 0.28) 0%, rgba(185, 28, 28, 0.12) 48%, transparent 74%)"
            : "radial-gradient(circle, rgba(200, 30, 30, 0.14) 0%, rgba(185, 28, 28, 0.06) 48%, transparent 74%)",
        }}
      />
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />
    </div>
  );
}
