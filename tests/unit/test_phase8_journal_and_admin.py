"""Phase 8 unit tests: Journal realized P&L calculations, emotion metrics, and static integrity."""

from __future__ import annotations

import ast
import sys
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for p in (str(ROOT), str(ROOT / "backend"), str(ROOT / "trading-engine")):
    if p not in sys.path:
        sys.path.insert(0, p)


def test_all_phase8_files_compile_cleanly() -> None:
    targets: list[Path] = []
    for folder in ("backend/app/journal", "backend/app/admin"):
        for py_file in (ROOT / folder).rglob("*.py"):
            targets.append(py_file)
    assert len(targets) >= 6
    for py_file in targets:
        ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))


def test_realized_pnl_calculation_buy_and_sell() -> None:
    from app.journal.math import calculate_realized_pnl

    # 1. Open trade (no exit price) -> None
    assert calculate_realized_pnl("BUY", Decimal("100.00"), None, Decimal("10")) is None

    # 2. Profitable Long (BUY): entry 2940, exit 2970, qty 10 -> (2970 - 2940) * 10 = +300.00
    pnl_long_win = calculate_realized_pnl("BUY", Decimal("2940.00"), Decimal("2970.00"), Decimal("10"))
    assert pnl_long_win == Decimal("300.0000")

    # 3. Losing Long (BUY): entry 2940, exit 2910, qty 10 -> (2910 - 2940) * 10 = -300.00
    pnl_long_loss = calculate_realized_pnl("BUY", Decimal("2940.00"), Decimal("2910.00"), Decimal("10"))
    assert pnl_long_loss == Decimal("-300.0000")

    # 4. Profitable Short (SELL): entry 360.00, exit 350.00, qty 5 -> (360 - 350) * 5 = +50.00
    pnl_short_win = calculate_realized_pnl("SELL", Decimal("360.00"), Decimal("350.00"), Decimal("5"))
    assert pnl_short_win == Decimal("50.0000")

    # 5. Losing Short (SELL): entry 360.00, exit 370.00, qty 5 -> (360 - 370) * 5 = -50.00
    pnl_short_loss = calculate_realized_pnl("SELL", Decimal("360.00"), Decimal("370.00"), Decimal("5"))
    assert pnl_short_loss == Decimal("-50.0000")


def test_broker_csv_and_xlsx_parsing_and_fifo() -> None:
    import io
    import zipfile
    from app.journal.importer import (
        _fifo_match_fills,
        _find_header_index,
        _parse_csv_rows,
        _parse_xlsx_rows,
        _FillRow,
        _parse_datetime,
    )

    csv_payload = (
        "Zerodha Tradebook Export\n"
        "Client ID: ZW0001\n"
        "\n"
        "symbol,trade_type,quantity,price,order_execution_time,exchange\n"
        "RELIANCE-EQ,buy,10,1300.00,2026-12-05 09:45:00,NSE\n"
        "RELIANCE-EQ,sell,10,1345.00,2026-12-05 14:20:00,NSE\n"
        "TCS,buy,5,4100.00,2026-12-06 10:00:00,NSE\n"
    ).encode("utf-8")

    csv_rows = _parse_csv_rows(csv_payload)
    hdr_idx, col_map = _find_header_index(csv_rows)
    assert hdr_idx == 2
    assert "symbol" in col_map and "trade_type" in col_map

    fills = [
        _FillRow(
            row_num=4,
            symbol="RELIANCE",
            side="BUY",
            quantity=Decimal("10"),
            price=Decimal("1300.00"),
            currency="INR",
            timestamp=_parse_datetime("2026-12-05 09:45:00"),
            notes="Zerodha",
        ),
        _FillRow(
            row_num=5,
            symbol="RELIANCE",
            side="SELL",
            quantity=Decimal("10"),
            price=Decimal("1345.00"),
            currency="INR",
            timestamp=_parse_datetime("2026-12-05 14:20:00"),
            notes="Zerodha",
        ),
        _FillRow(
            row_num=6,
            symbol="TCS",
            side="BUY",
            quantity=Decimal("5"),
            price=Decimal("4100.00"),
            currency="INR",
            timestamp=_parse_datetime("2026-12-06 10:00:00"),
            notes="Zerodha",
        ),
    ]
    prepared = _fifo_match_fills(fills, "Zerodha")
    assert len(prepared) == 2
    assert prepared[0].symbol == "RELIANCE"
    assert prepared[0].entry_price == Decimal("1300.00")
    assert prepared[0].exit_price == Decimal("1345.00")
    assert prepared[1].symbol == "TCS"
    assert prepared[1].exit_price is None

    # Minimal XLSX ZIP+XML parsing test
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "xl/sharedStrings.xml",
            '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<si><t>Scrip Name</t></si><si><t>Buy/Sell</t></si>"
            "<si><t>Qty</t></si><si><t>Rate</t></si>"
            "<si><t>INFY</t></si><si><t>BUY</t></si>"
            "</sst>",
        )
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c>'
            '<c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>'
            '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="s"><v>5</v></c>'
            '<c r="C2"><v>8</v></c><c r="D2"><v>1850.5</v></c></row>'
            "</sheetData></worksheet>",
        )
    xlsx_rows = _parse_xlsx_rows(buf.getvalue())
    assert xlsx_rows == [
        ["Scrip Name", "Buy/Sell", "Qty", "Rate"],
        ["INFY", "BUY", "8", "1850.5"],
    ]


def test_admin_target_permission_and_active_sessions_schema() -> None:
    import types
    import uuid
    from app.admin.router import _enforce_admin_target_permission
    from app.admin.schemas import AdminActiveSessionsResponse, AdminOverviewResponse
    from app.core.errors import APIError

    sa_id = uuid.uuid4()
    adm_id = uuid.uuid4()
    other_adm_id = uuid.uuid4()
    sub_id = uuid.uuid4()

    auth_admin = types.SimpleNamespace(role_code="admin", user=types.SimpleNamespace(id=adm_id))
    auth_super = types.SimpleNamespace(role_code="super_admin", user=types.SimpleNamespace(id=sa_id))

    target_sa = types.SimpleNamespace(id=sa_id, role=types.SimpleNamespace(code="super_admin"))
    target_other_admin = types.SimpleNamespace(id=other_adm_id, role=types.SimpleNamespace(code="admin"))
    target_self = types.SimpleNamespace(id=adm_id, role=types.SimpleNamespace(code="admin"))
    target_sub = types.SimpleNamespace(id=sub_id, role=types.SimpleNamespace(code="subscriber"))

    # Admin can act on subscriber and self
    _enforce_admin_target_permission(auth_admin, target_sub)
    _enforce_admin_target_permission(auth_admin, target_self)

    # Admin is blocked from acting on super_admin or other admin accounts
    for forbidden_target in (target_sa, target_other_admin):
        raised = False
        try:
            _enforce_admin_target_permission(auth_admin, forbidden_target)
        except APIError as exc:
            assert exc.status_code == 403
            raised = True
        assert raised

    # Super Admin can act on all
    for target in (target_sa, target_other_admin, target_self, target_sub):
        _enforce_admin_target_permission(auth_super, target)

    ov = AdminOverviewResponse(
        total_users=3,
        active_users=3,
        inactive_users=0,
        subscriptions_by_status={"active": 3},
        mrr_inr=Decimal("2997.00"),
        mrr_usd=Decimal("0.00"),
        active_sessions_count=2,
        active_session_users_count=2,
        kill_switch={"enabled": False, "source": "redis_db"},
        trading_mode="SIGNALS_ONLY",
    )
    assert ov.active_session_users_count == 2
    sess_resp = AdminActiveSessionsResponse(total_active_session_users=2, total_active_sessions=2, items=[])
    assert sess_resp.total_active_session_users == 2
