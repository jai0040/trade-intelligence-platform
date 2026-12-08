"""Pydantic v2 schemas matching docs/api/openapi.yaml MarketStatus & Instrument endpoints."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel


class DataFreshnessResponse(BaseModel):
    provider: str
    status: Literal["HEALTHY", "DEGRADED", "DOWN"]
    last_quote_utc: datetime | None
    delay_seconds: int
    is_stale: bool
    stale_reason: str | None = None


class MarketStatusResponse(BaseModel):
    market_code: Literal["IN", "US"]
    exchange_code: Literal["NSE", "BSE", "NFO", "MCX", "NASDAQ", "NYSE"]
    is_open: bool
    session_phase: Literal["PRE_OPEN", "REGULAR", "EARLY_CLOSE", "CLOSED", "HOLIDAY"]
    timezone: str
    local_time: str
    next_open_utc: datetime | None
    session_reason: str
    session_5m_bars: int
    data_freshness: DataFreshnessResponse


class IndexSnapshotResponse(BaseModel):
    instrument_id: str
    market_code: Literal["IN", "US"]
    exchange_code: Literal["NSE", "BSE", "NFO", "MCX", "NASDAQ", "NYSE"]
    symbol: str
    canonical_code: str
    company_name: str
    currency: Literal["INR", "USD"]
    last_price: Decimal
    prev_close: Decimal
    change: Decimal
    change_pct: Decimal
    quote_timestamp_utc: datetime
    source_provider: str
    is_delayed: bool
    delay_seconds: int
    is_stale: bool


class InstrumentSummaryResponse(BaseModel):
    instrument_id: str
    market_code: Literal["IN", "US"]
    exchange_code: Literal["NSE", "BSE", "NFO", "MCX", "GLOBAL", "NASDAQ", "NYSE"]
    symbol: str
    canonical_code: str
    company_name: str
    asset_type: str
    currency: Literal["INR", "USD"]
    tick_size: Decimal
    lot_size: int
    sector: str | None = None


class OHLCVBarResponse(BaseModel):
    bar_start_utc: datetime
    bar_end_utc: datetime
    open: Decimal
    high: Decimal
    low: Decimal
    close: Decimal
    volume: int
    is_complete: bool


class LiveQuoteResponse(BaseModel):
    last_price: Decimal
    prev_close: Decimal
    change: Decimal
    change_pct: Decimal
    volume: int
    quote_timestamp_utc: datetime


class InstrumentBarsResponse(BaseModel):
    instrument: InstrumentSummaryResponse
    timeframe: Literal["1m", "5m", "10m", "15m", "30m", "1h", "1d"]
    source_provider: str
    bar_count: int
    data_freshness: DataFreshnessResponse
    live_quote: LiveQuoteResponse | None = None
    bars: list[OHLCVBarResponse]


class InstrumentPerformanceMetrics(BaseModel):
    perf_1w_pct: Decimal | None = None
    perf_1m_pct: Decimal | None = None
    perf_3m_pct: Decimal | None = None
    perf_6m_pct: Decimal | None = None
    perf_1y_pct: Decimal | None = None
    day_high: Decimal | None = None
    day_low: Decimal | None = None
    fifty_two_week_high: Decimal | None = None
    fifty_two_week_low: Decimal | None = None
    pct_from_52w_high: Decimal | None = None
    pct_from_52w_low: Decimal | None = None
    sma_20: Decimal | None = None
    sma_50: Decimal | None = None
    sma_200: Decimal | None = None
    ema_10: Decimal | None = None
    ema_20: Decimal | None = None
    ema_50: Decimal | None = None
    ema_200: Decimal | None = None
    pct_from_ema200: Decimal | None = None
    ema_alignment: str | None = None
    rsi_14: Decimal | None = None
    rsi_ma_14: Decimal | None = None
    trend_label: str = "Neutral"


class StockNewsHeadlineResponse(BaseModel):
    title: str
    source: str
    published_at: str
    url: str


class InstrumentQuoteResponse(BaseModel):
    instrument: InstrumentSummaryResponse
    source_provider: str
    data_freshness: DataFreshnessResponse
    live_quote: LiveQuoteResponse | None = None


class InstrumentDossierResponse(BaseModel):
    instrument: InstrumentSummaryResponse
    overview_summary: str
    source_provider: str
    data_sources: list[str]
    live_quote: LiveQuoteResponse | None = None
    performance: InstrumentPerformanceMetrics
    news: list[StockNewsHeadlineResponse]
    active_signal_count: int = 0
    latest_signal_summary: dict[str, Any] | None = None
