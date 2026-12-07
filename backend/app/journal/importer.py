"""Broker tradebook CSV & XLSX parser and FIFO journal importer (zero external deps)."""

from __future__ import annotations

import csv
import io
import re
import uuid
import zipfile
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any
from xml.etree import ElementTree as ET

from sqlalchemy.orm import Session as DbSession

from app.core.errors import APIError
from app.journal.math import calculate_realized_pnl
from app.markets.service import resolve_or_provision_sql_instrument
from database.models.workspace import UserTradingJournal

SUPPORTED_BROKERS: dict[str, dict[str, Any]] = {
    "zerodha": {
        "label": "Zerodha",
        "formats": ["CSV", "XLSX"],
        "notes": "Console -> Reports -> Tradebook (CSV or XLSX)",
    },
    "groww": {
        "label": "Groww",
        "formats": ["XLSX", "CSV"],
        "notes": "Reports -> Orders / Tradebook or P&L Statement (XLSX / CSV)",
    },
    "upstox": {
        "label": "Upstox",
        "formats": ["XLSX", "CSV"],
        "notes": "Account -> Reports -> Tradebook (XLSX)",
    },
    "angel_one": {
        "label": "Angel One",
        "formats": ["XLSX", "CSV"],
        "notes": "Portfolio / Reports -> Tradebook or P&L (XLSX)",
    },
    "dhan": {
        "label": "Dhan",
        "formats": ["CSV", "XLSX"],
        "notes": "Dhan HQ -> Statements -> Tradebook (CSV)",
    },
    "other": {
        "label": "Other Broker",
        "formats": ["CSV", "XLSX"],
        "notes": "Select CSV or XLSX with columns: Symbol, Side (BUY/SELL), Qty, Price",
    },
}

_SYMBOL_ALIASES = (
    "symbol",
    "tradingsymbol",
    "trading_symbol",
    "scrip_name",
    "scripname",
    "scrip",
    "stock_name",
    "stockname",
    "stock",
    "security_name",
    "instrument",
    "ticker",
    "company_name",
    "company",
)
_SIDE_ALIASES = (
    "trade_type",
    "transaction_type",
    "txn_type",
    "buy_sell",
    "buysell",
    "buy/sell",
    "side",
    "type",
    "order_type",
    "action",
)
_QTY_ALIASES = (
    "quantity",
    "qty",
    "traded_qty",
    "filled_qty",
    "shares",
    "units",
    "buy_qty",
    "sell_qty",
)
_PRICE_ALIASES = (
    "price",
    "trade_price",
    "avg_price",
    "average_price",
    "execution_price",
    "rate",
    "net_rate",
    "entry_price",
    "traded_price",
)
_BUY_PRICE_ALIASES = ("buy_price", "buy_rate", "avg_buy_price", "buy_avg", "entry_price")
_SELL_PRICE_ALIASES = ("sell_price", "sell_rate", "avg_sell_price", "sell_avg", "exit_price")
_TIME_ALIASES = (
    "order_execution_time",
    "execution_date_and_time",
    "trade_time",
    "trade_date",
    "order_date",
    "date",
    "datetime",
    "timestamp",
    "entered_at",
    "time",
)
_EXCHANGE_ALIASES = ("exchange", "segment", "market")
_CURRENCY_ALIASES = ("currency", "ccy")
_NOTES_ALIASES = ("notes", "remark", "remarks", "order_id", "trade_id")

_DATE_FORMATS = (
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%dT%H:%M:%S",
    "%Y-%m-%d %H:%M",
    "%Y-%m-%d",
    "%d-%m-%Y %H:%M:%S",
    "%d-%m-%Y %H:%M",
    "%d-%m-%Y",
    "%d/%m/%Y %H:%M:%S",
    "%d/%m/%Y %H:%M",
    "%d/%m/%Y",
    "%d-%b-%Y %H:%M:%S",
    "%d-%b-%Y %H:%M",
    "%d-%b-%Y",
    "%d %b %Y %H:%M:%S",
    "%d %b %Y",
    "%m/%d/%Y %H:%M:%S",
    "%m/%d/%Y",
)

_EXCEL_EPOCH = datetime(1899, 12, 30, tzinfo=timezone.utc)


@dataclass
class _FillRow:
    row_num: int
    symbol: str
    side: str  # "BUY" | "SELL"
    quantity: Decimal
    price: Decimal
    currency: str
    timestamp: datetime
    notes: str | None


@dataclass
class _PreparedTrade:
    symbol: str
    side: str
    entry_price: Decimal
    exit_price: Decimal | None
    quantity: Decimal
    currency: str
    entered_at_utc: datetime
    exited_at_utc: datetime | None
    notes: str | None


def _norm_header(raw: Any) -> str:
    txt = str(raw or "").strip().lower()
    txt = re.sub(r"[^a-z0-9/]+", "_", txt).strip("_")
    return txt


def _clean_decimal(raw: Any) -> Decimal | None:
    if raw is None:
        return None
    s = str(raw).strip()
    if not s or s in ("-", "--", "N/A", "nan", "None"):
        return None
    s = s.replace(",", "").replace("₹", "").replace("$", "").strip()
    try:
        val = Decimal(s)
        return val if val > Decimal("0") else None
    except InvalidOperation:
        return None


def _normalize_symbol(raw: Any) -> str:
    s = str(raw or "").strip().upper()
    if not s:
        return ""
    # Strip exchange prefix if present (e.g. NSE:RELIANCE -> RELIANCE)
    if ":" in s:
        s = s.split(":", 1)[1].strip()
    # Strip trailing Yahoo / broker equity series suffixes (.NS, .BO, -EQ, -BE, -BZ)
    for suffix in (".NS", ".BO", "-EQ", "-BE", "-BZ", "-SM"):
        if s.endswith(suffix) and len(s) > len(suffix):
            s = s[: -len(suffix)]
            break
    # Remove spaces if e.g. Groww company name contains extra details after dash
    s = re.sub(r"\s+", " ", s).strip()
    if s == "TATAMOTORS":
        s = "TMPV"
    return s


def _parse_side(raw: Any) -> str | None:
    s = str(raw or "").strip().upper()
    if s in ("BUY", "B", "LONG", "BOUGHT"):
        return "BUY"
    if s in ("SELL", "S", "SHORT", "SOLD"):
        return "SELL"
    return None


def _parse_datetime(raw: Any) -> datetime:
    if raw is None:
        return datetime.now(timezone.utc)
    s = str(raw).strip()
    if not s:
        return datetime.now(timezone.utc)

    # Excel serial date number (approx 2000-01-01 to 2099-12-31)
    if re.fullmatch(r"\d{5}(\.\d+)?", s):
        try:
            serial = float(s)
            if 36500 <= serial <= 73050:
                return _EXCEL_EPOCH + timedelta(days=serial)
        except ValueError:
            pass

    s_clean = s.replace("IST", "").replace("UTC", "").strip()
    if s_clean.endswith("Z"):
        s_clean = s_clean[:-1]
    try:
        dt = datetime.fromisoformat(s_clean)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        pass

    for fmt in _DATE_FORMATS:
        try:
            dt = datetime.strptime(s_clean, fmt)
            return dt.replace(tzinfo=timezone.utc)
        except ValueError:
            continue

    return datetime.now(timezone.utc)


def _col_letters_to_index(cell_ref: str) -> int:
    letters = "".join(ch for ch in cell_ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


def _parse_xlsx_rows(raw_bytes: bytes) -> list[list[str]]:
    if not zipfile.is_zipfile(io.BytesIO(raw_bytes)):
        raise APIError(
            status_code=422,
            code="INVALID_XLSX",
            message="Uploaded file is not a valid .xlsx workbook. Export as .xlsx or .csv and retry.",
        )

    with zipfile.ZipFile(io.BytesIO(raw_bytes), "r") as zf:
        names = set(zf.namelist())

        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in ss_root.iter():
                if si.tag.endswith("}si") or si.tag == "si":
                    parts = [
                        t.text or ""
                        for t in si.iter()
                        if t.tag.endswith("}t") or t.tag == "t"
                    ]
                    shared_strings.append("".join(parts))

        sheet_paths = sorted(
            n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")
        )
        if not sheet_paths:
            raise APIError(
                status_code=422,
                code="EMPTY_WORKBOOK",
                message="No worksheet found inside the .xlsx workbook.",
            )

        best_rows: list[list[str]] = []
        for sheet_path in sheet_paths:
            root = ET.fromstring(zf.read(sheet_path))
            rows: list[list[str]] = []
            for row_el in root.iter():
                if not (row_el.tag.endswith("}row") or row_el.tag == "row"):
                    continue
                row_map: dict[int, str] = {}
                max_col = -1
                seq_col = 0
                for cell in row_el:
                    if not (cell.tag.endswith("}c") or cell.tag == "c"):
                        continue
                    ref = cell.attrib.get("r", "")
                    col_idx = _col_letters_to_index(ref) if ref else seq_col
                    seq_col = col_idx + 1
                    max_col = max(max_col, col_idx)
                    cell_type = cell.attrib.get("t", "")

                    val_text = ""
                    if cell_type == "inlineStr":
                        val_text = "".join(
                            t.text or ""
                            for t in cell.iter()
                            if t.tag.endswith("}t") or t.tag == "t"
                        )
                    else:
                        v_el = next(
                            (ch for ch in cell if ch.tag.endswith("}v") or ch.tag == "v"),
                            None,
                        )
                        if v_el is not None and v_el.text is not None:
                            raw_val = v_el.text
                            if cell_type == "s":
                                try:
                                    val_text = shared_strings[int(raw_val)]
                                except (ValueError, IndexError):
                                    val_text = raw_val
                            else:
                                val_text = raw_val

                    row_map[col_idx] = val_text.strip()

                if max_col >= 0:
                    row_vals = [row_map.get(i, "") for i in range(max_col + 1)]
                    if any(cell != "" for cell in row_vals):
                        rows.append(row_vals)

            if len(rows) > len(best_rows):
                best_rows = rows

        return best_rows


def _parse_csv_rows(raw_bytes: bytes) -> list[list[str]]:
    text: str | None = None
    for enc in ("utf-8-sig", "utf-8", "latin-1"):
        try:
            text = raw_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        raise APIError(
            status_code=422,
            code="INVALID_CSV_ENCODING",
            message="Could not decode CSV file text. Save as UTF-8 CSV and retry.",
        )

    reader = csv.reader(io.StringIO(text))
    return [[col.strip() for col in row] for row in reader if any(col.strip() for col in row)]


def _find_header_index(rows: list[list[str]]) -> tuple[int, dict[str, int]]:
    for idx, row in enumerate(rows[:40]):
        norm_cols = [_norm_header(c) for c in row]
        col_map = {col: pos for pos, col in enumerate(norm_cols) if col}
        has_symbol = any(a in col_map for a in _SYMBOL_ALIASES)
        has_qty = any(a in col_map for a in _QTY_ALIASES)
        has_price = any(
            a in col_map for a in (_PRICE_ALIASES + _BUY_PRICE_ALIASES + _SELL_PRICE_ALIASES)
        )
        if has_symbol and (has_qty or has_price):
            return idx, col_map

    raise APIError(
        status_code=422,
        code="MISSING_COLUMNS",
        message=(
            "Could not detect tradebook columns. Expected columns like Symbol/Scrip, "
            "Side (BUY/SELL), Quantity, and Price."
        ),
    )


def _get_col(row: list[str], col_map: dict[str, int], aliases: tuple[str, ...]) -> str:
    for alias in aliases:
        pos = col_map.get(alias)
        if pos is not None and pos < len(row):
            val = row[pos].strip()
            if val:
                return val
    return ""


def _infer_currency(exchange_val: str, currency_val: str) -> str:
    c = currency_val.strip().upper()
    if c in ("INR", "USD"):
        return c
    ex = exchange_val.strip().upper()
    if ex in ("NASDAQ", "NYSE", "US", "ARCA"):
        return "USD"
    return "INR"


def _fifo_match_fills(fills: list[_FillRow], broker_label: str) -> list[_PreparedTrade]:
    # Sort chronologically (preserving file order on equal timestamps)
    ordered = sorted(enumerate(fills), key=lambda pair: (pair[1].timestamp, pair[0]))
    open_queues: dict[tuple[str, str], deque[_FillRow]] = {}
    trades: list[_PreparedTrade] = []

    for _, fill in ordered:
        key = (fill.symbol, fill.currency)
        q = open_queues.setdefault(key, deque())
        remaining = fill.quantity

        while remaining > Decimal("0") and q and q[0].side != fill.side:
            head = q[0]
            matched_qty = min(remaining, head.quantity)
            trades.append(
                _PreparedTrade(
                    symbol=fill.symbol,
                    side=head.side,
                    entry_price=head.price,
                    exit_price=fill.price,
                    quantity=matched_qty,
                    currency=fill.currency,
                    entered_at_utc=head.timestamp,
                    exited_at_utc=fill.timestamp,
                    notes=head.notes or fill.notes or f"Imported from {broker_label}",
                )
            )
            remaining -= matched_qty
            head.quantity -= matched_qty
            if head.quantity <= Decimal("0"):
                q.popleft()

        if remaining > Decimal("0"):
            q.append(
                _FillRow(
                    row_num=fill.row_num,
                    symbol=fill.symbol,
                    side=fill.side,
                    quantity=remaining,
                    price=fill.price,
                    currency=fill.currency,
                    timestamp=fill.timestamp,
                    notes=fill.notes,
                )
            )

    for q in open_queues.values():
        for rem in q:
            trades.append(
                _PreparedTrade(
                    symbol=rem.symbol,
                    side=rem.side,
                    entry_price=rem.price,
                    exit_price=None,
                    quantity=rem.quantity,
                    currency=rem.currency,
                    entered_at_utc=rem.timestamp,
                    exited_at_utc=None,
                    notes=rem.notes or f"Imported from {broker_label}",
                )
            )

    trades.sort(key=lambda t: t.entered_at_utc)
    return trades


def import_broker_trades(
    db: DbSession,
    *,
    user_id: uuid.UUID,
    broker: str,
    file_format: str,
    filename: str,
    raw_bytes: bytes,
    providers: Any | None = None,
) -> dict[str, Any]:
    broker_key = broker.strip().lower().replace(" ", "_")
    if broker_key not in SUPPORTED_BROKERS:
        raise APIError(
            status_code=422,
            code="UNSUPPORTED_BROKER",
            message=f"Unsupported broker '{broker}'. Choose Zerodha, Groww, Upstox, Angel One, Dhan, or Other.",
        )

    fmt = file_format.strip().upper()
    if fmt not in ("CSV", "XLSX"):
        ext = filename.rsplit(".", 1)[-1].upper() if "." in filename else ""
        fmt = ext if ext in ("CSV", "XLSX") else "CSV"

    if len(raw_bytes) == 0:
        raise APIError(status_code=422, code="EMPTY_FILE", message="Uploaded file is empty.")
    if len(raw_bytes) > 5 * 1024 * 1024:
        raise APIError(
            status_code=422,
            code="FILE_TOO_LARGE",
            message="Tradebook file exceeds the 5 MB upload limit.",
        )

    if fmt == "XLSX":
        rows = _parse_xlsx_rows(raw_bytes)
    else:
        # Handle accidentally uploaded XLSX under CSV selection or standard CSV
        if zipfile.is_zipfile(io.BytesIO(raw_bytes)):
            rows = _parse_xlsx_rows(raw_bytes)
        else:
            rows = _parse_csv_rows(raw_bytes)

    if not rows:
        raise APIError(status_code=422, code="EMPTY_DATA", message="No rows found in uploaded file.")

    header_idx, col_map = _find_header_index(rows)
    data_rows = rows[header_idx + 1 :]
    if len(data_rows) > 500:
        data_rows = data_rows[:500]

    broker_label = SUPPORTED_BROKERS[broker_key]["label"]
    fills: list[_FillRow] = []
    paired_trades: list[_PreparedTrade] = []
    errors: list[str] = []
    skipped = 0

    for offset, row in enumerate(data_rows):
        row_num = header_idx + 2 + offset
        raw_symbol = _get_col(row, col_map, _SYMBOL_ALIASES)
        if not raw_symbol or raw_symbol.lower() in ("total", "grand total", "summary"):
            skipped += 1
            continue

        symbol = _normalize_symbol(raw_symbol)
        if not symbol:
            skipped += 1
            continue

        qty = _clean_decimal(_get_col(row, col_map, _QTY_ALIASES))
        if qty is None:
            skipped += 1
            errors.append(f"Row {row_num} ({symbol}): missing or invalid quantity")
            continue

        exchange_val = _get_col(row, col_map, _EXCHANGE_ALIASES)
        currency_val = _get_col(row, col_map, _CURRENCY_ALIASES)
        currency = _infer_currency(exchange_val, currency_val)
        ts = _parse_datetime(_get_col(row, col_map, _TIME_ALIASES))
        note_txt = _get_col(row, col_map, _NOTES_ALIASES) or f"Imported ({broker_label})"

        # Check paired closed-trade columns first (e.g. P&L statements)
        buy_p = _clean_decimal(_get_col(row, col_map, _BUY_PRICE_ALIASES))
        sell_p = _clean_decimal(_get_col(row, col_map, _SELL_PRICE_ALIASES))
        if buy_p is not None and sell_p is not None:
            side_raw = _parse_side(_get_col(row, col_map, _SIDE_ALIASES)) or "BUY"
            entry_p = buy_p if side_raw == "BUY" else sell_p
            exit_p = sell_p if side_raw == "BUY" else buy_p
            paired_trades.append(
                _PreparedTrade(
                    symbol=symbol,
                    side=side_raw,
                    entry_price=entry_p,
                    exit_price=exit_p,
                    quantity=qty,
                    currency=currency,
                    entered_at_utc=ts,
                    exited_at_utc=ts,
                    notes=note_txt,
                )
            )
            continue

        # Standard single-fill tradebook row
        side = _parse_side(_get_col(row, col_map, _SIDE_ALIASES))
        price = _clean_decimal(_get_col(row, col_map, _PRICE_ALIASES))
        if side is None:
            skipped += 1
            errors.append(f"Row {row_num} ({symbol}): missing BUY/SELL side")
            continue
        if price is None:
            skipped += 1
            errors.append(f"Row {row_num} ({symbol}): missing or invalid price")
            continue

        fills.append(
            _FillRow(
                row_num=row_num,
                symbol=symbol,
                side=side,
                quantity=qty,
                price=price,
                currency=currency,
                timestamp=ts,
                notes=note_txt,
            )
        )

    prepared = paired_trades + _fifo_match_fills(fills, broker_label)
    if not prepared:
        detail = f" Details: {'; '.join(errors[:3])}" if errors else ""
        raise APIError(
            status_code=422,
            code="NO_VALID_TRADES",
            message=f"No valid trades found in uploaded {broker_label} {fmt} file.{detail}",
        )

    created_entries: list[UserTradingJournal] = []
    for item in prepared:
        try:
            inst = resolve_or_provision_sql_instrument(
                db, raw_identifier=item.symbol, providers=providers
            )
        except Exception as exc:
            skipped += 1
            errors.append(f"{item.symbol}: {exc}")
            continue

        pnl = calculate_realized_pnl(item.side, item.entry_price, item.exit_price, item.quantity)
        entry = UserTradingJournal(
            user_id=user_id,
            instrument_id=inst.id,
            market_id=inst.market_id,
            signal_id=None,
            side=item.side,
            entry_price=item.entry_price,
            exit_price=item.exit_price,
            quantity=item.quantity,
            planned_stop=None,
            planned_target=None,
            realized_pnl=pnl,
            currency=item.currency,
            emotions_tags=[f"IMPORT_{broker_key.upper()}"],
            notes=item.notes[:2000] if item.notes else None,
            entered_at_utc=item.entered_at_utc,
            exited_at_utc=item.exited_at_utc,
        )
        db.add(entry)
        created_entries.append(entry)

    if not created_entries:
        raise APIError(
            status_code=422,
            code="IMPORT_FAILED",
            message="Could not match any instruments from the uploaded tradebook.",
        )

    db.commit()
    for e in created_entries:
        db.refresh(e)

    return {
        "broker": broker_key,
        "file_format": fmt,
        "imported_count": len(created_entries),
        "skipped_count": skipped,
        "errors": errors[:15],
        "entries": created_entries,
    }
