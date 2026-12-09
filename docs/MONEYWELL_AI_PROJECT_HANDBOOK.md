# MoneyWell AI — Trade Intelligence Platform
## Comprehensive Corporate Product, Strategy, KPI, Architecture & Change-Management Handbook

**Document ID:** MW-DOC-2026-001  
**Edition:** v2.1 Complete Reference (Baseline Commit `13c798d`)  
**Prepared:** December 9, 2026  
**Operating Policy:** Strict `SIGNALS_ONLY` Mode (Educational & Analytical Market Intelligence — Zero Automated Broker Execution)  
**Target Audience:** Executive Leadership, Product & Operations Teams, Compliance Officers, Administrators, and Engineering Teams

---

## Table of Contents

1. [Executive Summary & Business Operating Model](#1-executive-summary--business-operating-model)
2. [System Architecture & Technology Stack](#2-system-architecture--technology-stack)
3. [Market Data Feeds, Instruments & Exchange Coverage](#3-market-data-feeds-instruments--exchange-coverage)
4. [Candle Mechanics, Price Action & Institutional Chart Overlays](#4-candle-mechanics-price-action--institutional-chart-overlays)
5. [Trading Strategies, Indicators & Quantitative Logic](#5-trading-strategies-indicators--quantitative-logic)
6. [All Platform KPIs, Mathematical Formulas & Outcome Lifecycle](#6-all-platform-kpis-mathematical-formulas--outcome-lifecycle)
7. [Mandatory Risk Gate, Quality Scoring & Position Sizing](#7-mandatory-risk-gate-quality-scoring--position-sizing)
8. [Complete Platform Screens & User Workflow Reference](#8-complete-platform-screens--user-workflow-reference)
9. [Role-Based Access Control (RBAC), 3-Tier Subscriptions & Security](#9-role-based-access-control-rbac-3-tier-subscriptions--security)
10. [Project Evolution & Detailed Modification Log](#10-project-evolution--detailed-modification-log)
11. [Deployment, VM Auto-Sync & Operational Runbook](#11-deployment-vm-auto-sync--operational-runbook)
12. [Appendix: Complete Database Tables & API Endpoint Reference](#12-appendix-complete-database-tables--api-endpoint-reference)

---

## 1. Executive Summary & Business Operating Model

**MoneyWell AI** (Trade Intelligence Platform) is an institutional-grade, multi-asset market intelligence, technical scanning, live order-flow, and quantitative backtesting platform built for Indian financial markets (**NSE Equities, BSE, NFO Index & Stock Futures, MCX Commodities**) and selected global spot benchmarks (**XAUUSD, XAGUSD, USOIL, NATGASUSD, USDINR, EURUSD**), with optional US equity support controlled by `ENABLE_US_MARKET`.

### Core Corporate & Technical Principles
* **Hard-Locked `SIGNALS_ONLY` Mode:** `backend/app/core/config.py` validates `TRADING_MODE == "SIGNALS_ONLY"`. The system never executes broker orders or connects to automated order placement APIs.
* **Deterministic Quantitative Logic:** Every technical signal, Entry, Stop-Loss (SL), Target (TG), Exit Plan, Setup Quality Score, Monte Carlo simulation, Historical Win Rate, and Backtest statistic is computed deterministically in Python using `Decimal` exchange tick rounding.
* **AI Isolation Guarantee:** `AIAnalystService` receives only a frozen deep copy of signals that have already passed `validate_signal_risk`. It refuses `REJECTED` signals and can never alter numeric Entry/SL/TG prices.
* **Zero Fabricated Levels ("Don't Force It" Policy):** On charts, scanners, heatmaps, and order-flow screens (`frontend/src/lib/tradeLevels.ts`), Entry/SL/TG/Exit levels are rendered only when valid Signal levels, AI Ensemble levels, or `>=14` bars of ATR(14) exist — otherwise clean dashes (`—`) are shown.

---

## 2. System Architecture & Technology Stack

### 2.1 Technology Stack Breakdown

| Layer | Technologies | Responsibilities |
| :--- | :--- | :--- |
| **Frontend UI** | Next.js 15 (`App Router`), React, TypeScript, Tailwind CSS, `lightweight-charts`, `lucide-react` | Obsidian Gold glassmorphic UI, Light/Dark dynamic theme, multi-pane TradingView-style candlestick charts, drawing overlay, live marquee ticker, SWR client cache (`swrCache.ts`), 5s auto-hiding live toast |
| **API & Streaming** | FastAPI (Python 3), Pydantic v2, SQLAlchemy 2, `WebSocketManager` | Cookie-authenticated REST API (`/api/v1/*`), double-submit CSRF verification (`require_csrf`), GZip compression, real-time WebSocket stream (`/ws/v1/stream`) |
| **Trading Engine** | Modular Python (`trading-engine/`): `signal_engine`, `risk_engine`, `skill_wrappers`, `workflows`, `adapters` | 11 stateless trader skills orchestrated by `WorkflowEngine`, EMA/RSI/ATR indicators, Order Block pressure engine, AI Quant Engine, Time Machine Monte Carlo, Risk Gate, Net-of-Bps Outcome Tracker |
| **Data Providers** | AngelOne SmartAPI (`apiconnect.angelone.in`), Yahoo Finance Spot/Fallback, Google News RSS | Live LTP quotes, 5-level Bid/Ask depth, NFO Futures Open Interest, MCX/NFO Scrip Master, multi-timeframe OHLCV bars (`1m`–`1d`), company news RSS |
| **Persistence & Cache** | PostgreSQL (Prod/VM), SQLite (`trade_intelligence_local.db` Dev), Redis / FakeRedis | 31+ relational tables + `order_block_history_snapshots`, single active session tracking, price alerts, notification preferences, encrypted password vault, kill switch |
| **Workers & Sync** | Celery + Redis Beat (`workflows/tasks.py`) + FastAPI Startup Sync (`main.py`) | Pre-market & 5-minute intraday ORB workflows, live quote/lifecycle tracking, automatic DB schema updates & 3-tier plan synchronization on VM startup |

### 2.2 Startup Self-Healing & VM Parity (`backend/app/main.py`)
Every time the backend boots:
1. Checks and applies non-destructive schema updates (`users.is_approved`, `users.approved_by_user_id`, `users.approved_at`, plus `order_block_history_snapshots`).
2. Executes `sync_default_plans(db)` so the 3 active subscriber tiers (**REGULAR ₹199**, **PLUS ₹499**, **PRO ₹699**) are guaranteed synchronized and legacy plans (`india_pro_monthly_inr`, `us_pro_monthly_usd`, etc.) are deactivated automatically.
3. Launches background cache warmup (`ensure_seeded_from_providers`): bootstraps 18 flagship NSE instruments immediately, then expands across the full 85+ NSE universe and intraday ORB/EMA workflows in the background.

---

## 3. Market Data Feeds, Instruments & Exchange Coverage

### 3.1 Exchanges, Trading Hours & Tick Rules (`IndiaMarketAdapter`)

| Exchange | Coverage | Currency | Regular Session (IST) | Bars / Session (5m) | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **NSE** | Indian Cash Equities & Indices (`NIFTY50`, `BANKNIFTY`) | `INR` | `09:15 – 15:30` IST (`09:00` Pre-Open) | `75` bars | Built-in NSE holiday calendar (2025–2027) + Diwali Muhurat DB overrides |
| **BSE** | Bombay Stock Exchange & `SENSEX` | `INR` | `09:15 – 15:30` IST | `75` bars | Supported via AngelOne BSE scrip tokens |
| **NFO** | Equity Futures & Index Futures (`NIFTY FUT`, `BANKNIFTY FUT`) | `INR` | `09:15 – 15:30` IST | `75` bars | Nearest active contract auto-resolved from AngelOne Scrip Master |
| **MCX** | Commodity Futures (`GOLD`, `SILVER`, `CRUDEOIL`, `NATURALGAS`) | `INR` | `09:00 – 23:30` IST | Extended | Supported across Pro Desk, Charts, Search & Quotes |
| **GLOBAL** | Spot Commodities & FX (`XAUUSD`, `XAGUSD`, `USOIL`, `NATGASUSD`, `USDINR`, `EURUSD`) | `USD` / `INR` | Global Spot Hours | Continuous | Real-time Yahoo Finance COMEX/FX spot feed (`GC=F`, `SI=F`, `CL=F`, `NG=F`, `INR=X`, `EURUSD=X`) |

### 3.2 Universe Segments & Corporate Actions
* **All Flagships:** Quick chips (`XAUUSD`, `NIFTY 50`, `NIFTY FUT`, `BANKNIFTY FUT`, `GOLD MCX`, `CRUDEOIL MCX`, `RELIANCE`, `TCS`, `HAL`).
* **NIFTY 50 (`50` stocks)** & **NIFTY 100 / Next 50 (`113` curated NSE stocks)** across 18 sectors (Energy, Power, IT, Banking, Financials, Capital Markets, Auto, Defence, Railways, PSU Finance, Capital Goods, Metals, FMCG, Consumer, New-Age Tech, Telecom, Pharma, Realty, Cement).
* **Broad NSE & F&O Search (`2,800+` scrips):** Dynamically searched from AngelOne's public Scrip Master JSON.
* **Corporate Action Fixes:** Reliance base price adjusted post 1:1 bonus (`45a9b22`); demerged Tata Motors mapped cleanly to `TMPV` (Passenger Vehicles) and `TMCV` (Commercial Vehicles) (`6960fde`).
* **SEBI Tick Size Rule:** `effective_tick_size` uses `₹0.01` under `₹250` (when configured as `0.05`) and instrument-specific tick (`0.05` / `0.10` / `0.50` / `1.00`) above.

### 3.3 Feed Speed, Priority Queue & Anti-Rate-Limit Design
* **Chart Priority Locking (`_enter_priority_chart` / `_yield_if_chart_active`):** When a user clicks/switches a chart (e.g., `NIFTY` -> `BANKNIFTY`), background warmup threads pause so AngelOne API quota serves the active chart immediately.
* **Stale-Symbol Race Guard (`ProZoneDeskView.tsx` & `StockAnalysisView.tsx`):** `AbortController` + latest `requestSeq` tracking cancels stale requests on rapid symbol changes so an older chart response can never overwrite the newly selected stock.
* **Single-Flight Caching & TOTP Refresh:** Concurrent cache misses share one upstream call (`_single_flight_cached`); JWT expiry refreshes once across threads using RFC 6238 6-digit TOTP; `403` rate-limit responses pace cleanly and fall back without errors.

---

## 4. Candle Mechanics, Price Action & Institutional Chart Overlays

MoneyWell AI analyzes OHLCV bars `(Open, High, Low, Close, Volume)` across **`1m`, `5m`, `10m`, `15m`, `30m`, `1h`, and `1d`** timeframes.

### 4.1 Institutional Candle Patterns (`detect_institutional_candles`)
Evaluated across bars using trailing 50-bar average volume `avg_vol`, candle range `rng = High - Low`, body `body = |Close - Open|`, `body_ratio = body / rng`, `upper_wick = High - max(Open, Close)`, `lower_wick = min(Open, Close) - Low`, and tolerance `tol = max(rng * 0.04, Open * 0.0003)`:

| Candle Tag | Exact Mathematical Condition | Market Meaning |
| :--- | :--- | :--- |
| **`OPEN_HIGH` (Bearish)** | `Close < Open` AND `upper_wick <= tol` AND `body_ratio >= 0.55` | Price opened near the absolute high and sold off immediately with negligible upper wick — institutional distribution footprint. |
| **`OPEN_LOW` (Bullish)** | `Close > Open` AND `lower_wick <= tol` AND `body_ratio >= 0.55` | Price opened near the absolute low and rallied immediately with negligible lower wick — institutional accumulation footprint. |
| **`BULL_MARUBOZU`** | `Close > Open` AND `body_ratio >= 0.78` AND `Volume >= 0.85 * avg_vol` | Dominant full-body green expansion candle with strong participation; signals sustained buying conviction. |
| **`BEAR_MARUBOZU`** | `Close < Open` AND `body_ratio >= 0.78` AND `Volume >= 0.85 * avg_vol` | Dominant full-body red expansion candle with strong participation; signals aggressive selling pressure. |

### 4.2 Supply & Demand Zones and Order Blocks (`detect_supply_demand_zones`, `_detect_order_block`)
Detects institutional origin candles right before an `ATR(14)` displacement move:
* **Bullish Demand Zone / `BULLISH_OB`:** The last red/bearish candle (`Close <= Open`) before an upward thrust where `max(close[i+1], close[i+2]) - high[i] >= 0.85 * ATR` (`0.75 * ATR` in Order Flow screener).
* **Bearish Supply Zone / `BEARISH_OB`:** The last green/bullish candle (`Close >= Open`) before a downward thrust where `low[i] - min(close[i+1], close[i+2]) >= 0.85 * ATR` (`0.75 * ATR` in Order Flow).
* **Zone Status:**
  * `FRESH`: Price has not returned to test the zone (above Demand / below Supply).
  * `IN_ZONE`: Live LTP is currently inside `[zone_low, zone_high]`.
  * `BROKEN`: Price penetrated through the invalidation edge (`LTP < zone_low` for Demand, `LTP > zone_high` for Supply).

### 4.3 Session Delta Tape & Spoof-Resistant Order-Book Flow
* **Close Location Value (CLV):** `buy_ratio = clamp((Close - Low) / (High - Low), 0, 1)`.
  * Signed Bar Delta: `Delta = (2 * buy_ratio - 1) * Volume`.
  * **Intraday Session Reset:** Cumulative Delta and VWAP reset automatically at the start of each new IST trading day on intraday timeframes (`1m`–`1h`).
* **Order Flow Blending (`evaluate_instrument_order_flow`):**
  * During active market hours, AngelOne 5-level Bid/Ask depth (`total_buy_qty` vs `total_sell_qty`) is blended with CLV executed candle pressure: `72%` order-book weight normally, dropping to `45%` if resting depth diverges from candle volume by `>= 18%` (preventing passive limit walls from spoofing bias). When markets are closed, pressure switches cleanly to `SESSION_VOLUME_FLOW`.
  * **Anti-Whiplash Bias Score:** Combines day `% change` (`+-0.15%` deadband), buyer/seller % (`>=54%`/`>=51%`), VWAP gap (`+-0.08%`), and trailing 6-bar move (`+-0.05%`).
  * **4 Build-Up States:** `LONG BUILD-UP`, `SHORT COVERING`, `SHORT BUILD-UP`, `LONG UNWINDING`.
  * **Order Flow Conviction Score (`15–99`):** Weighted sum of Imbalance Strength (`<=35`), VWAP Alignment (`20` or `8`), OB Zone Status (`25` `IN_ZONE`, `18` `FRESH`, `8` `BROKEN`), and R:R Quality (`<=20`).

### 4.4 Chart Overlays & Price Structure
* **Previous Day Levels (`PDH`, `PDL`, `PDO`, `PDC`):** High, Low, Open, and Close from the previous trading day.
* **Auto Trendlines (`SUPPORT` / `RESIST`):** Connects 5-bar fractal swing highs and swing lows over trailing 90 bars and labels touch counts within `0.65 * ATR`.
* **Liquidity Sweeps (`BULL_SWEEP` / `BEAR_SWEEP`):** Marks candles whose wick pierces a 15-bar prior high/low and closes back inside the range.
* **Reversal Levels:** `SELL REV 1 / 2` (`recent_high + 0.35 / 0.90 ATR`) and `BUY REV 1 / 2` (`recent_low - 0.35 / 0.90 ATR`).
* **Classic Pivots (`S1, S2, R1, R2, R3, R4`):** Derived from trailing 20-bar `(Hi + Lo + Cl) / 3`.
* **Client Drawing Toolbar:** Interactive Trendline, Horizontal Line, Rectangle Zone, Freehand Pen, Text Label, Undo, Clear, and Clean Mode.

### 4.5 Complete Visual Chart Color & Reading Guide (`CandlestickSignalChart.tsx`)
When viewing charts on **Pro Zone & AI Desk**, **Stock Analysis & Charts**, or **Signal Detail Dossier**, every candle color, line, box, dot, and lower pane carries an exact algorithmic meaning:

#### A. Candle Body & Border Colors (6 Candle Visual States)

| Candle Color on Chart | Tag / Type | Detection Condition | How Traders Read It |
| :--- | :--- | :--- | :--- |
| **Pink / Fuchsia Body + Yellow Border & Wick** (`#C026D3` / `#FDE047`) | **`OPEN_HIGH` (Bearish Institutional)** | `Close < Open`, upper wick `<= tol`, body `>= 55%` of total range | Sellers dominated from the opening tick with almost zero upper wick — heavy institutional selling/resistance. |
| **Blue / Sky Body + Gold Border & Wick** (`#0284C7` / `#FACC15`) | **`OPEN_LOW` (Bullish Institutional)** | `Close > Open`, lower wick `<= tol`, body `>= 55%` of total range | Buyers dominated from the opening tick with almost zero lower wick — heavy institutional buying/support. |
| **Bright Rose-Red + Yellow Border & Wick** (`#F43F5E` / `#FDE047`) | **`BEAR_MARUBOZU`** | `Close < Open`, body `>= 78%` of range, Volume `>= 0.85 * avg_vol_50` | Full-body bearish expansion candle with strong participation — aggressive downward momentum. |
| **Bright Emerald-Green + Gold Border & Wick** (`#10B981` / `#FACC15`) | **`BULL_MARUBOZU`** | `Close > Open`, body `>= 78%` of range, Volume `>= 0.85 * avg_vol_50` | Full-body bullish expansion candle with strong participation — aggressive upward momentum. |
| **Standard Green** (`#10B981`) | **Normal Bullish Candle** | `Close >= Open` (does not trigger `OPEN_LOW` or `BULL_MARUBOZU`) | Standard upward closing bar. |
| **Standard Red** (`#EF4444`) | **Normal Bearish Candle** | `Close < Open` (does not trigger `OPEN_HIGH` or `BEAR_MARUBOZU`) | Standard downward closing bar. |

*(Toggle **Inst. Candles** off or turn on **CLEAN MODE** anytime to show pure standard Green/Red candlesticks without yellow/gold institutional highlights.)*

#### B. Moving Averages, VWAP & Horizontal Price Lines

| Visual Line Color & Style | Label | Exact Meaning |
| :--- | :--- | :--- |
| **Amber/Yellow Solid (1px)** (`#F59E0B`) | `E10` (EMA 10) | Fast momentum Exponential Moving Average |
| **Sky Blue Solid (1px)** (`#38BDF8`) | `E20` (EMA 20) | Short-term trend EMA (crosses `E10` for `BUY`/`SELL` arrows) |
| **Purple Solid (2px)** (`#A855F7`) | `E50` (EMA 50) | Medium-term institutional swing trendline |
| **Rose-Pink Solid (2px)** (`#F43F5E`) | `E200` (EMA 200) | Long-term primary trend baseline |
| **White/Silver Solid (2px)** (`#E2E8F0`) | `VWAP` | Session Volume-Weighted Average Price (resets daily intraday) |
| **Sky Blue Solid (2px)** (`#38BDF8`) | `ENTRY` | Signal / Ensemble Entry level |
| **Emerald Dashed (2px)** (`#10B981`) | `TARGET` | Signal / Ensemble Profit Target level |
| **Red Dashed (2px)** (`#EF4444`) | `STOP` | Signal / Ensemble Stop-Loss level |
| **Red Solid (1px)** (`#EF4444`) | `PDH` | Previous Day High (key overhead resistance) |
| **Magenta/Pink Dashed (1px)** (`#D946EF`) | `PDL` | Previous Day Low (key downside support) |
| **Yellow Dashed (1px)** (`#FACC15`) | `PDO` | Previous Day Open |
| **Green Dotted (1px)** (`#22C55E`) | `PDC` | Previous Day Close |
| **Pink Dotted (1px)** (`#E879F9`) | `SELL REV 1 / 2` | Exhaustion resistance reversal zones (`+0.35 ATR` / `+0.90 ATR` above 30-bar high) |
| **Green Dotted (1px)** (`#10B981`) | `BUY REV 1 / 2` | Exhaustion support bounce zones (`-0.35 ATR` / `-0.90 ATR` below 30-bar low) |

#### C. Shaded Zones, Trendlines, Markers & Lower Chart Panes
* **Red Shaded Rectangle (`SUPPLY FRESH / IN_ZONE / BROKEN`):** Institutional Supply Order Block where aggressive selling began (`dashed` border if broken).
* **Green Shaded Rectangle (`DEMAND FRESH / IN_ZONE / BROKEN`):** Institutional Demand Order Block where aggressive buying began (`dashed` border if broken).
* **Pink Diagonal Line (`RESIST N touches`):** Auto-detected resistance trendline across swing highs (with touch count).
* **Cyan Diagonal Line (`SUPPORT N touches`):** Auto-detected support trendline across swing lows (with touch count).
* **Yellow Circle (`LIQ SWEEP`):** Candle wick swept above prior 15-bar high (`BEAR_SWEEP`, above bar) or below prior 15-bar low (`BULL_SWEEP`, below bar) and closed back inside — stop-hunt / liquidity grab signal.
* **Blue Up Arrow (`BUY`) / Rose Down Arrow (`SELL`):** EMA 10/20 crossover confirmed by EMA 200 alignment, RSI(`>50` / `<50`), and `>= 1.0x` volume.
* **Volume Bars (Bottom of Main Pane):** Translucent Green (`Close >= Open`) / Red (`Close < Open`).
* **Middle Sub-Chart (`RSI(14) & RSI MA`):** Purple line = `RSI(14)`, Amber line = `RSI MA(14)`, with horizontal dashed `70` (Overbought), dotted `50` (Neutral midline), and dashed `30` (Oversold).
* **Bottom Sub-Chart (`SESSION TAPE DELTA`):** Green/Red histogram bars show per-candle buying vs selling volume delta; **Yellow dashed line** tracks `CUM Δ` (Cumulative Session Delta, resetting each trading day).

---

## 5. Trading Strategies, Indicators & Quantitative Logic

### 5.1 Core Indicators (`signal_engine/indicators.py`)
* **EMA 10 / 20 / 50 / 200:** SMA-seeded Exponential Moving Averages evaluated strictly per timeframe (`1d` vs `5m` never mixed). Alignment classified into `BULLISH_STACK` (`Close > EMA10 > EMA20 > EMA50 > EMA200`), `BULLISH_TREND`, `BEARISH_STACK`, `BEARISH_TREND`, `BULLISH_SHORT_TERM`, `BEARISH_SHORT_TERM`, or `NEUTRAL`.
* **Wilder's RSI (14) + RSI MA (14):** Wilder smoothed RSI paired with a 14-period SMA signal line (`RSI_OVERSOLD` `<=35`, `RSI_BULLISH_CROSS`, `RSI_MOMENTUM` `>=55`, `RSI_OVERBOUGHT` `>=72` below MA).
* **ATR (14) & Volume Ratio:** Trailing 14-bar Average True Range and current volume divided by trailing 20-bar average volume.

### 5.2 Complete Scanner & Signal Strategies (`ScannerSkillWrapper`)

| Strategy / Setup Key | Timeframe | Side | Exact Detection Rule | Reference Level |
| :--- | :--- | :--- | :--- | :--- |
| **`orb_15m_breakout`** | `5m` | `BUY` | Latest 5m close or live LTP breaks above first 3 bars' Opening Range High (`09:15–09:30 IST`) | Opening Range High |
| **`orb_15m_breakdown`** | `5m` | `SELL` | Latest 5m close or live LTP breaks below first 3 bars' Opening Range Low | Opening Range Low |
| **`orb_15m_approaching`** | `5m` | `WATCH` | Latest 5m close is within `0.4%` (`>= 0.996 * OR_High`) below Opening Range High | Opening Range High |
| **`ema_trend_momentum`** | `5m` / `1d` | `BUY` / `SELL` | `BULLISH_10_20_CROSS` or Bullish Stack + `Close > EMA200` + `RSI > 50` + `RSI >= RSI MA` + `Vol >= 1.0x` (mirrored for `SELL` below `EMA200` & `RSI < 50`) | `max(prevHigh, EMA10)` / `EMA10` |
| **`ema_trend_watch`** | `5m` / `1d` | `WATCH` | Bullish EMA stack + `Close > EMA200` + `RSI > 50` awaiting volume expansion | Bar High |
| **`20d_breakout`** | `1d` | `BUY` | Daily close exceeds highest close of trailing 20 sessions | 20D High Close |
| **`20d_breakdown`** | `1d` | `SELL` | Daily close drops below lowest close of trailing 20 sessions | 20D Low Close |
| **`reclaim_20sma`** | `1d` | `BUY` | Previous daily close `<= SMA(20)` and latest close `> SMA(20)` | `SMA(20)` |
| **`oversold_bounce`** | `1d` | `BUY` | `RSI(14) < 38` on a green candle (`Close > Open`) | Bar Low |
| **`rsi_oversold`** | `5m` / `1d` | `BUY` / `WATCH` | `RSI(14) <= 35` | Bar Low / High |
| **`rsi_momentum_cross`** | `5m` / `1d` | `BUY` | RSI crosses above RSI MA with `RSI >= 50` | Bar Close |
| **`rsi_momentum`** | `5m` | `WATCH` | `RSI >= 55` and `RSI >= RSI MA` | Bar High |
| **`bull_flag`** | `1d` | `WATCH` | Close `> SMA(20)` and `Volume Ratio >= 1.10x` | 5-Day High |

### 5.3 Entry, Stop-Loss, Target & Exit Rules (`EntrySkillWrapper`, `ExitSkillWrapper`)
* **Completed-Bar Confirmation:** `trader-entry` evaluates only completed bars with `volume >= 0.80x` average. Confirmed bars enter `TRIGGERED`; unconfirmed setups remain `WAITING` (`WATCH`).
* **Stop-Loss & Target Calibration:**
  * **Intraday (`5m`):** Risk = `1.00 * ATR(14)` (fallback `1.0%`), clamped `[0.5%, 2.5%]`. Target = `1.5x` Risk capped at `min(1.8% move, 1.0 * ATR)` for realistic 1-day intraday horizons.
  * **Swing (`1d`):** Risk = `1.25 * ATR(14)` (fallback `1.5%`), clamped `[0.5%, 4.0%]`. Target = `2.0x` Risk capped at `min(6.0% move, 3.0 * ATR)`.
  * **Conservative Tick Rounding:** Long stops round `down`; short stops round `up`.

### 5.4 AI Quant Engine & Backtest Lab (`ai_quant_engine.py`)
* **Market Regime Detector:** Rolling 20-bar annualized volatility (`std * sqrt(252)`) percentile (`<=33% LOW`, `33–67% MEDIUM`, `>=67% HIGH`) + 50-bar linear regression slope & `R^2` (`trend_strength = sqrt(R^2)`), classifying `BULLISH`/`BEARISH`/`SIDEWAYS` and `BREAKOUT`/`TRENDING`/`REVERSAL`/`RANGING`.
* **6-Voter Ensemble Confluence:** Votes across (1) EMA Stack, (2) RSI Wilder, (3) VWAP Gravity, (4) Session Delta Flow, (5) Regime Trend, (6) Order-Block Zone Proximity. Requires `>=2` lead votes; sets `Stop = 1.35 * ATR` and `Target = 2.70 * ATR` (`2.0R`).
* **Strategy Backtester (`run_strategy_backtest`):** Tests `ensemble`, `ema_trend`, `rsi_momentum`, or `orb_breakout` using `100,000` capital, `1%` risk/trade, `1.4 ATR` stop, `2.8 ATR` target (`2R`), and `0.03%` transaction fee per side (`entry + exit`).
* **Time Machine Monte Carlo (`TimeMachineSkillWrapper`):** Uses 95-day empirical daily log-return `(mu, sigma)` across **1,000–2,000 deterministic SHA-256 seeded GBM paths** over `75` (`IN`) / `78` (`US`) 5-minute steps plus 60-day historical bar replay.

---

## 6. All Platform KPIs, Mathematical Formulas & Outcome Lifecycle

Every KPI card, metric badge, and analytics figure visible across **Dashboard**, **Historical Performance**, **Market Overview**, **Trading Journal**, **Pro Zone**, **Stock Analysis**, and **Admin Panel** is documented below with its exact calculation and data source.

### 6.1 Dashboard & Historical Performance KPIs (`OverviewView.tsx`, `PerformanceView.tsx`, `outcome_tracker.py`)

| KPI Name | Where Shown | Exact Formula & Logic | Why It May Show `0%` / `0` |
| :--- | :--- | :--- | :--- |
| **Risk-Validated Signals** | Dashboard KPI Card 1 | Total count of active signals in scope where `risk_validation_status == "PASSED"` | Increments as soon as startup/scheduled scans validate setups |
| **BUY / SELL / WATCH Breakdown** | Dashboard KPI Card 2 | Counts of `BUY`, `SELL`, and `WATCH` among risk-validated signals | Reflects live bias of active setups (`Signals-Only • Never auto-traded`) |
| **Historical Win Rate** / **Net Win Rate** | Dashboard KPI Card 3 & Historical Performance KPI Card 2 | `(target_hits / closed_trades) * 100`, where `closed_trades = target_hits + stop_loss_hits`. Untriggered `EXPIRED` / `CANCELLED` signals are excluded from the denominator. | Shows **`0%` (`0 closed outcomes`)** until at least one `TRIGGERED` live signal actually reaches its `Target` (`TARGET_HIT`) or `Stop-Loss` (`STOP_LOSS_HIT`). No synthetic backtest curve-fitting is injected! |
| **Closed Outcomes** | Historical Performance KPI Card 1 | `target_hits + stop_loss_hits` out of `total_outcomes` | Grows strictly as live signals complete `ACTIVE -> TRIGGERED -> TARGET_HIT / STOP_LOSS_HIT` |
| **Target Hits / Stop Hits** | Historical Performance Cards 3 & 4 | Count of closed signals with `final_status == TARGET_HIT` vs `STOP_LOSS_HIT` | Tracked automatically in real time by `sync_live_market_state` |
| **Avg Net Return (%)** | Historical Performance Card 5 | `Sum(net_return_pct across all outcomes) / total_outcomes`, where `net_return_pct = gross_return_pct - cost_pct` (`0.15%` India / `0.08%` US) | Deducts realistic STT, SEBI, exchange fees & slippage |
| **Avg Realized R** | Dashboard KPI Card 4 & Historical Performance Card 6 | `Sum(realized_r_multiple across closed trades) / closed_trades`, where `realized_r = (pnl_per_share - entry * (cost_bps / 10000)) / |entry - stop|` | Shows `0R` until `closed_trades > 0`; uses **15 bps** India (`0.15%`) / **8 bps** US (`0.08%`) cost model |

### 6.2 Signal Lifecycle Transitions (`signals/service.py` `sync_live_market_state`)
Every live market quote refresh (`min 3s` interval) checks each `BUY`/`SELL` signal:
1. **`ACTIVE` -> `TRIGGERED`:** When `LTP >= Entry` (`BUY`) or `LTP <= Entry` (`SELL`). Once `TRIGGERED`, Entry/SL/Target prices lock and only LTP/change metadata refreshes.
2. **`TRIGGERED` -> `TARGET_HIT`:** When `LTP >= Target` (`BUY`) or `LTP <= Target` (`SELL`). Recorded as an immutable **Win** in `outcomes`.
3. **`TRIGGERED` -> `STOP_LOSS_HIT`:** When `LTP <= Stop-Loss` (`BUY`) or `LTP >= Stop-Loss` (`SELL`). Recorded as an immutable **Loss** in `outcomes`.
4. **`EXPIRED` / `CANCELLED`:** Recorded with `0.0000%` return and `0.000R` (not counted in `closed_trades` Win Rate).

### 6.3 Market Overview Breadth KPIs (`MarketOverviewView.tsx`)
* **Bull / Bear / Watch Breadth:** Count of `BUY`, `SELL`, and `WATCH` setups across `scopedHits`.
* **Above 20-SMA Breadth (%):** `round((count(last_price >= sma_20) / totalScanned) * 100)`.
* **Average RSI (14):** Mean `RSI(14)` across all scanned stocks; flags **Overbought (`RSI >= 70`)** and **Oversold (`RSI <= 30`)** counts.
* **Average Volume Ratio:** Mean `volume / 20-bar_avg_volume` across scanned stocks; **Volume Surge Leaders** sorts top 6 by `volume_ratio`.

### 6.4 Personal Trading Journal KPIs (`JournalView.tsx`, `journal/service.py`)
* **Realized P&L per Trade (`journal/math.py`):**
  * `BUY`: `(Exit - Entry) * Quantity`
  * `SELL`: `(Entry - Exit) * Quantity`
  * Open trades (`exit_price is None`): `Realized P&L = None`.
* **Journal Summary Stats:**
  * `Win Rate % = (winning_trades / closed_trades) * 100` (where `winning_trades` have `realized_pnl > 0`).
  * `Profit Factor = Sum(winning P&L) / |Sum(losing P&L)|`.
  * `Total Realized P&L (INR / USD)`: Sum of closed P&L grouped by currency + Top 5 behavioral emotion tags (`FOLLOWED_PLAN`, `PATIENT`, `FOMO`, `EARLY_EXIT`, `REVENGE`, `OVERCONFIDENT`, `HESITANT`, `DISCIPLINED`).

### 6.5 Pro Zone Backtest Lab KPIs (`ai_quant_engine.py`)
* **Total Return %:** `((Final_Equity - Initial_Capital) / Initial_Capital) * 100`.
* **Win Rate %:** `(winning_trades / total_trades) * 100`.
* **Profit Factor:** `Gross Profit / |Gross Loss|`.
* **Max Drawdown %:** Maximum peak-to-trough percentage equity drop across bars.
* **Sharpe Ratio:** `(mean(trade_returns) / std(trade_returns)) * sqrt(num_trades)`.
* **Expectancy (R):** `Sum(r_multiple per trade) / total_trades` (net of `0.03%` fee per leg).

### 6.6 Stock Analysis Performance Dossier Metrics (`markets/service.py`)
* **Period Returns (`1W`, `1M`, `3M`, `6M`, `1Y`):** Computed as `((live_price - close_N_sessions_ago) / close_N_sessions_ago) * 100` for `N = 5, 21, 63, 126, min(245, len-1)`.
* **Distance from 52W High / Low & EMA-200:** `((live_price - ref) / ref) * 100`.

### 6.7 Admin Overview KPIs (`admin/router.py`)
* **Total Users / Active / Disabled:** Live counts from `users` table.
* **Active Session Users & Live Sessions:** Count of distinct `user_id`s and total rows in `sessions` where `status == "ACTIVE"` and `expires_at > now_utc`.
* **Estimated MRR (INR / USD):** Sums monthly-normalized (`annual / 12`) plan `price_amount` for **every active user** (`is_active == True`, across all roles regardless of online session) using **only their single latest** non-expired, non-cancelled `active` / `trialing` subscription. Deleted users, deactivated users, cancelled/expired subscriptions, and superseded historical upgrades are excluded.

---

## 7. Mandatory Risk Gate, Quality Scoring & Position Sizing

### 7.1 Mandatory 7-Check Risk Gate (`risk_engine/validator.py`)
Every signal must pass **all 7 rules** to receive `PASSED` + an immutable **SHA-256 `risk_fingerprint`**:
1. `signals_only_mode`: `TRADING_MODE == "SIGNALS_ONLY"`.
2. `valid_symbol`: Passes exchange symbol regex validation.
3. `fresh_market_data`: Live quote is within staleness threshold.
4. `positive_prices`: `Entry > 0`, `SL > 0`, `Target > 0`.
5. `directional_geometry`: `SL < Entry < Target` (`BUY`) or `Target < Entry < SL` (`SELL`).
6. `stop_distance_limit`: `|Entry - SL| / Entry <= 8.00%`.
7. `min_risk_reward`: `R:R >= 1.00`.

### 7.2 Composite Setup Quality Score (`0–100`, Explicitly NOT Win Probability)
Transparently adds 5 components (`confidence.py`):
* **Entry Confirmation (max 25 pts):** `24` if `TRIGGERED`, `14` if `WAITING`.
* **Volume Confirmation (max 20 pts):** `clamp(volume_ratio * 10, 4, 20)`.
* **Risk/Reward Geometry (max 20 pts):** `clamp((R:R / 2.5) * 20, 5, 20)`.
* **Time Machine Diagnostics (max 20 pts):** `clamp(8 + 6 * expected_R + mc_hit_pct / 12, 2, 20)`.
* **Catalyst Clarity (max 15 pts):** `14` (`LOW`), `9` (`MEDIUM`), `4` (`HIGH`), minus `6` penalty if overnight earnings gap risk exists.

### 7.3 Deterministic Position Sizing (`budget_wrapper.py`)
`shares = floor(min(max_loss / |Entry - SL|, budget / Entry, (budget * 0.25) / Entry))`, rounded down to exchange `lot_size` (`Default INR: ₹200,000 budget / ₹2,000 max loss`).

---

## 8. Complete Platform Screens & User Workflow Reference

| Screen / Menu | Access | Key Elements, Buttons & Workflows |
| :--- | :--- | :--- |
| **Dashboard** | All Plans | 4 KPI cards (Risk-Validated Signals, BUY/SELL/WATCH, Historical Win Rate, Avg Realized R), Exchange Session Status & Feed Freshness, Benchmark Indices, Top Trading Opportunities table (clickable for Signal Dossier with Entry/SL/TG/Exit Plan). |
| **India Market (NSE/BSE)** | All Plans | Focused Indian indices, market phase indicators, and NSE/BSE/NFO/MCX ticker workflow. |
| **Market Overview** | All Plans | Breadth Pulse (Bull/Bear/Watch %, Above 20-SMA %, Avg RSI, Overbought/Oversold, Avg Vol), Live Index Chart (`1m`–`1d`), Unusual Volume Surge Leaders (with Entry/SL & TG/Exit), Scanned Stocks Technical Heatmap. |
| **Stock Scanner** | All Plans | Multi-strategy checkbox dropdown + active filter pills, Search & Bias filters, Entry/SL & Target/Exit columns, clickable jump to live chart. |
| **Trading Opportunities** | `PLUS`, `PRO`, Admins | Risk-passed setups with Side/Strategy filters, Entry/SL/Target/Exit Plan/R:R/Quality/Status, and 2-column **Signal Detail Workstation Modal** (Live Chart + Setup Quality breakdown + Time Machine Monte Carlo + Personal Sizing Calculator + AI Explanation + Broker Ticket Copy). |
| **Order Flow & Zones (`LIVE`)** | `PRO`, Admins | Segment selector (`NIFTY 50`, `NIFTY 100`, `NFO Future Stocks`, `Broad NSE`), Market Divergence Flow, **Buyers vs Sellers Sector Bubbles**, **4 Bullish + 4 Bearish Flow Leaders**, Screener Table & Matrix (with Entry/SL & Target/Exit), **5-Level Bid/Ask Depth Modal**, **Previous Days History Button**. |
| **Pro Zone & AI Desk (`PRO`)** | `PRO`, Admins | Segment & flagship chips (`XAUUSD`, `NIFTY 50`, `NIFTY FUT`, `BANKNIFTY FUT`, `GOLD MCX`, `CRUDEOIL MCX`, etc.), search 2,800+ symbols, layer toggles (`Inst. Candles`, `S/D Zones`, `PDH/L/O/C`, `VWAP`, `Auto Trendlines`, `Reversals`, `Liq Sweeps`, `Session Delta Tape`, `CLEAN MODE`), Regime & 6-Voter Ensemble badges, compact **ENTRY/SL/TG/EXIT** strip, **Live Desk** vs **Backtest Lab**. |
| **Stock Analysis & Charts** | All Plans | Instant company/symbol search (`NSE`, `NFO`, `MCX`, `XAUUSD`), `1m`–`1d` chart with EMAs + RSI(14)+MA, non-forced Entry/SL/TG/Exit cards, Performance Dossier (`1W/1M/3M/6M/1Y`, `52W High/Low`), Trend Label, and Live News RSS. |
| **Portfolio / Watchlist** | All Plans | Create/delete watchlists, add/remove NSE/MCX/NFO stocks with live LTP quotes & one-click chart navigation. |
| **Trading Journal** | All Plans | Log manual BUY/SELL trades, live LTP quote assist, Close/Edit trade modal, Emotion tags, FIFO **Broker CSV/XLSX Import** (**Zerodha, Groww, Upstox, Angel One, Dhan, Other**), P&L / Win Rate / Profit Factor stats. |
| **Historical Performance** | All Plans | Net-of-cost (`15 bps` / `8 bps`) methodology box, 6 KPI summary cards, Strategy Distribution, Outcome Verification Rules, Published Signals & Outcome Trail table with Exit Plan. |
| **News & Filings** | All Plans | Curated market & company news feed. |
| **AI Analyst** | `super_admin` | Interactive Q&A assistant strictly grounded in risk-PASSED signals. |
| **Notifications** | All Plans | Filterable Inbox (`ALL`, `NEW_SIGNAL`, `PRICE_ALERT`, `TARGET_HIT`, `STOP_HIT`, `SYSTEM`), Custom Price Alerts (`PRICE_ABOVE` / `PRICE_BELOW` + Rearm, 5-min cooldown), **Alert Channels & Event Preferences** (optimistic instant untick + **Save Preferences** button), Send Test Alert, Check Alerts Now, **5s auto-hiding floating Live Toast** (hover to pause). |
| **Subscription & Billing** | All Plans | Active plan card (`Period Start`, `Period End`, `Grace Until`), 3-tier comparison cards (`REGULAR ₹199`, `PLUS ₹499`, `PRO ₹699`), Cancel Plan (auto-deactivates session). Razorpay self-checkout hidden while admin-managed billing is active. |
| **Account Settings** | Beside Sign Out (All) | Edit Full Name, Email ID, Default India Budget / Max Loss, and Change Password with live 5-rule strength meter. |
| **Super Admin Panel** | `super_admin`, `admin` | 8 Tabs: **Overview KPIs** (Active MRR, Sessions, Breakdown), **Users & Subscriptions** (Create with Role + Plan selector, Edit, Grant Plan, Encrypted Password Recovery, Activate/Deactivate, Revoke, Delete), **Active Sessions** (unique users & live devices), **Workflows**, **Providers**, **Plans**, **Audit Logs**, **Kill Switch**. |

---

## 9. Role-Based Access Control (RBAC), 3-Tier Subscriptions & Security

### 9.1 Role Permission Matrix

| Capability | `subscriber` | `admin` | `super_admin` |
| :--- | :--- | :--- | :--- |
| Dashboard, Markets, Scanner, Charts, Watchlist, Journal, Performance, News, Notifications | Plan-dependent | Full Access | Full Access |
| Trading Opportunities (`PLUS`), Order Flow & Pro Desk (`PRO`) | Tier-gated | Full Access | Full Access |
| AI Analyst Screen | Hidden | Hidden | **Allowed** |
| Super Admin Panel (Manage Subscribers & Own Account, View Active Sessions) | Forbidden (`403`) | Allowed (Subscribers & Self only) | **Full Control (All Roles)** |
| Manage Admins / Super Admins, Create/Edit Global Plans, Emergency Kill Switch | Forbidden (`403`) | Forbidden (`403`) | **Allowed** |

### 9.2 Three-Tier Subscriber Plan Architecture

| Plan Tier | Plan Code | Monthly Price | Allowed Modules | Restricted Menus |
| :--- | :--- | :--- | :--- | :--- |
| **REGULAR (Beginner)** | `regular_beginner_inr` | **₹199.00** | Dashboard, India Market, Market Overview, Stock Scanner, Stock Analysis & Charts, Portfolio, Journal, Performance, News, Notifications | Trading Opportunities, Order Flow & Zones, Pro Zone & AI Desk |
| **PLUS (Most Popular)** | `plus_popular_inr` | **₹499.00** | Everything in REGULAR + **Trading Opportunities** | Order Flow & Zones, Pro Zone & AI Desk |
| **PRO (Premium)** | `pro_premium_inr` | **₹699.00** | Everything in PLUS + **Order Flow & Zones** + **Pro Zone & AI Desk & Backtest Lab** | None |

* **Grace Until (`grace_period_days = 3`):** After `current_period_end`, an unpaid `past_due` subscription remains entitled for 3 grace days until `grace_until`, after which status hard-transitions to `expired`.
* **Immediate Cancel Revocation:** Cancelling a subscription immediately sets `status = "cancelled"`, revokes all active user sessions, disconnects WebSockets (`4403`), and clears session/CSRF cookies.

### 9.3 Security & Compliance Architecture
* **Auth & CSRF:** `HttpOnly`, `SameSite=Lax` cookie (`tip_session`) + double-submit `tip_csrf` cookie verified via `X-CSRF-Token` on all mutating endpoints. Zero secrets in `localStorage` or URLs.
* **Single Active Session:** New logins supersede previous active sessions (`SESSION_SUPERSEDED` HTTP `401` / WS `4401`).
* **Encryption & Rate Limiting:** Argon2 / PBKDF2-SHA256 password hashing + Fernet encrypted admin recovery vault (`pw_vault_setting_key`) + login/reset rate limiting.

---

## 10. Project Evolution & Detailed Modification Log

| Milestone / Commit Window | Initial Feature Logic | Modifications, Root Causes & Why Changes Were Made |
| :--- | :--- | :--- |
| **Phases 1–10 (`fe57eaf`–`3bc6380`)** | Vendored 11 day-trader skills; built FastAPI, PostgreSQL/Alembic, Celery DAG, Risk Gate, Next.js UI, Journal, Admin, Billing, Compliance. | Added `scripts/run_local_backend.py` (`d48e63b`) for standalone SQLite/FakeRedis runs; added PBKDF2 fallback (`6a35e57`) and FastAPI 204 logout fix (`87b5f09`). |
| **Live Market & AngelOne (`5fddf55`–`6a19e34`)** | Initially used mock/Yahoo feeds; integrated AngelOne SmartAPI (`apiconnect.angelone.in`). | Fixed 403 candle errors using Web headers, pacing, and single-flight TOTP JWT refresh (`b578489`, `6a19e34`); added NFO Futures, MCX Commodities & XAUUSD (`0d84db4`, `8c4b3ae`, `e0b55ea`); adjusted Reliance 1:1 bonus (`45a9b22`) and Tata Motors `TMPV`/`TMCV` demerger (`6960fde`). |
| **Strategies & Trade Levels (`292552e`–`4a61a8f`)** | Core ORB 15m, 20D Breakout, 20SMA Reclaim, Oversold, Bull Flag + initial R:R targets. | Added **EMA 10/20/50/200 Trend & Momentum** (`292552e`) & **Wilder RSI(14)+RSI MA** (`67b72b4`, `bd0fbd6`); calibrated **1-Day Intraday Targets** (`1.5R` / `1.8%` move cap, `c0a2f59`); synced live LTP/Entry/SL/Target (`e0b55ea`); added non-forced Entry/SL/TG/Exit across all trading screens (`4a61a8f`). |
| **Pro Zone & Chart Speed (`0d84db4`–`4a61a8f`)** | Built self-contained AI Quant Engine, Regime, 6-Voter Ensemble, Institutional Candles, S/D Zones, Trendlines, Sweeps, Delta Tape, Backtest Lab. | Added chart priority queue (`_enter_priority_chart`) and `AbortController` sequence guard (`4a61a8f`) fixing slow chart loading and NIFTY->BANKNIFTY stale overwrite races. |
| **Order Flow & Zones (`9edc7ad`–`8c4b3ae`)** | Initial Buyer/Seller Depth table & OB bands. | Fixed after-hours skew & single-tick `BULL<->BEAR` flips (`6cad670`, `6bd5ddb`) via CLV blending + deadband; redesigned table/matrix + Nifty 50/100/Futures selector (`8c4b3ae`); added Market Divergence Flow, **Sector Bubbles, 4+4 Flow Leaders & Previous Days History**. |
| **MoneyWell UI & Hosting (`6999f3e`–`20a082e`)** | Obsidian Gold glassmorphism, circular coin logo, hover-expand sidebar, animated metrics, portal modals, `MoneyWellSelect`, `ENABLE_US_MARKET` toggle. | Added auto-resolved API/WS host for LAN/VM IP publishing (`93a3d98`), static asset copy in Next Docker image (`ec5dc50`), and unified Account link beside Sign Out (`e9fe046`). |
| **RBAC, Plans, Notifications & MRR (`e9fe046`–`13c798d`)** | Added 3-tier plans (`REGULAR ₹199`, `PLUS ₹499`, `PRO ₹699`), hidden Razorpay checkout, auto session revoke on cancel, Admin delete & Fernet recovery. | Restricted AI Analyst to `super_admin`, blocked `admin` from `super_admin` actions, added Active Session Users tab (`e9fe046`); fixed Notification Preferences untick persistence + Save Preferences button + 5s auto-hiding toast (`4a61a8f`); fixed Admin MRR deduplication across all active user plans (excluding deleted/cancelled/expired/duplicate rows) and unlocked Plan selector when creating/editing any user role (`13c798d`). |

---

## 11. Deployment, VM Auto-Sync & Operational Runbook

* **Local Development:** Run `start.bat` or start backend (`.\.venv\Scripts\python.exe scripts\run_local_backend.py` on `:8000`) and frontend (`npm run dev --prefix frontend` on `:3000`).
* **Docker / Production VM Sync:**
  1. Configure `.env` (`MARKET_DATA_PROVIDER_IN=angelone`, AngelOne credentials, `DATABASE_URL`, `REDIS_URL`, `FIELD_ENCRYPTION_KEY`, `NEXT_PUBLIC_API_BASE_URL=auto`).
  2. Pull latest `main` (`git pull`) and rebuild/restart (`docker compose -f docker/docker-compose.yml up -d --build`). Backend startup auto-migrates minor schema updates and runs `sync_default_plans`.
* **Emergency Kill Switch:** Super Admin toggle writes `system_settings` + Redis `system:kill_switch`, halting all automated Celery & manual scans.

---

## 12. Appendix: Complete Database Tables & API Endpoint Reference

### 12.1 Database Schema Inventory (`31` Core Models + `order_block_history_snapshots`)
* **Identity & Security (`database/models/identity.py`):** `roles`, `users`, `sessions`, `password_reset_tokens`, `audit_logs`.
* **Billing & Subscriptions (`database/models/billing.py`):** `subscription_plans`, `subscriptions`, `payments`, `payment_events`.
* **Markets & Reference Data (`database/models/markets.py`):** `markets`, `exchanges`, `market_calendar_overrides`, `instruments`, `market_data`, `provider_status`, plus runtime-managed `order_block_history_snapshots`.
* **Signals, Workflows & Outcomes (`database/models/signals.py`):** `system_settings`, `workflow_runs`, `skill_runs`, `trading_signals`, `signal_updates`, `signal_outcomes`, `market_news`, `company_fundamentals`, `congress_disclosures`.
* **User Workspace (`database/models/workspace.py`):** `watchlists`, `watchlist_items`, `user_preferences`, `user_trading_journal`, `alerts`, `notification_preferences`, `notifications`.

### 12.2 REST API & WebSocket Endpoints (`/api/v1/*` & `/ws/v1/stream`)
* **Health & Realtime:** `GET /api/v1/health`, `WS /ws/v1/stream`.
* **Auth (`authentication/router.py`):** `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/password-reset/request`, `POST /auth/password-reset/confirm`.
* **Users & Watchlists (`users/router.py`):** `GET/PATCH /users/me/profile`, `POST /users/me/change-password`, `GET/PATCH /users/me/preferences`, `GET/POST /watchlists`, `GET/PATCH/DELETE /watchlists/{id}`, `POST/DELETE /watchlists/{id}/items`.
* **Markets, Order Flow & Pro Quant (`markets/router.py`):** `GET /markets/status`, `GET /markets/{code}/indices`, `GET /instruments/search`, `GET /instruments/catalog`, `GET /instruments/{id}/bars`, `GET /instruments/{id}/quote`, `GET /instruments/{id}/dossier`, `GET /markets/{code}/order-blocks`, `GET /markets/{code}/order-blocks/history`, `GET /markets/{code}/order-blocks/inspect`, `GET /instruments/{id}/pro-analytics`, `POST /instruments/{id}/backtest`.
* **Signals, Scanner, Outcomes & AI (`signals/router.py`):** `GET /scanner/results`, `GET /signals`, `GET /signals/performance/summary`, `GET /signals/{id}`, `GET /news`, `GET /disclosures/congress`, `POST /signals/position-size`, `POST /ai-analyst/query`.
* **Journal (`journal/router.py`):** `GET/POST /journal`, `POST /journal/import`, `GET/PATCH/DELETE /journal/{id}`.
* **Notifications & Price Alerts (`notifications/router.py`):** `GET/DELETE /notifications`, `POST /notifications/{id}/read`, `POST /notifications/read-all`, `DELETE /notifications/{id}`, `POST /notifications/test`, `GET/POST /notifications/alerts`, `DELETE /notifications/alerts/{id}`, `POST /notifications/alerts/evaluate`, `GET/PATCH /notifications/preferences`.
* **Subscriptions & Payments (`subscriptions/router.py`, `payments/router.py`):** `GET /subscriptions/plans`, `GET /subscriptions/me`, `POST /payments/checkout`, `POST /payments/subscriptions/cancel`, `GET /payments/history`, `POST /payments/webhooks/razorpay`, `POST /payments/webhooks/stripe`.
* **Admin Control Plane (`admin/router.py`):** `GET /admin/overview`, `GET /admin/sessions/active`, `GET/POST /admin/users`, `PATCH/DELETE /admin/users/{id}`, `POST /admin/users/{id}/subscription`, `POST /admin/users/{id}/revoke-sessions`, `PATCH /admin/users/{id}/status`, `GET /admin/users/{id}/password`, `POST /admin/plans`, `GET /admin/audit-logs`, `GET /admin/providers/status`, `POST /admin/kill-switch`, `GET /admin/workflows`, `POST /admin/workflows/trigger`.

---
*Disclaimer: MoneyWell AI provides algorithmic market intelligence, technical levels, and analytical diagnostics strictly in `SIGNALS_ONLY` mode. Nothing in this platform or documentation constitutes registered investment advice or guaranteed trading performance.*
