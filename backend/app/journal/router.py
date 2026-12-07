"""User-isolated Trading Journal REST router."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, File, Form, Query, Request, Response, UploadFile
from sqlalchemy.orm import Session as DbSession

from app.authentication.dependencies import (
    AuthContext,
    get_current_auth,
    get_db,
    require_csrf,
)
from app.journal.importer import import_broker_trades
from app.journal.schemas import (
    JournalEntryCreateRequest,
    JournalEntryResponse,
    JournalEntryUpdateRequest,
    JournalImportResponse,
    JournalListResponse,
)
from app.journal.service import (
    create_entry,
    delete_entry,
    get_entry_or_404,
    list_entries,
    load_journal_instruments_map,
    serialize_journal_entry,
    update_entry,
)

router = APIRouter(prefix="/journal", tags=["journal"])


@router.get("", response_model=JournalListResponse)
def get_user_journal(
    side: str | None = Query(default=None),
    currency: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> JournalListResponse:
    """List current user's journal entries and overall trading performance statistics."""
    entries, stats, total = list_entries(
        db,
        user_id=auth.user.id,
        side=side,
        currency=currency,
        limit=limit,
        offset=offset,
    )
    inst_map = load_journal_instruments_map(db, entries)
    return JournalListResponse(
        total=total,
        stats=stats,
        items=[serialize_journal_entry(e, inst_map) for e in entries],
    )


@router.post(
    "",
    response_model=JournalEntryResponse,
    status_code=201,
    dependencies=[Depends(require_csrf)],
)
def create_journal_entry(
    payload: JournalEntryCreateRequest,
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> JournalEntryResponse:
    """Create a personal trading journal entry."""
    providers = getattr(request.app.state, "market_providers", None)
    entry = create_entry(db, user_id=auth.user.id, payload=payload, providers=providers)
    inst_map = load_journal_instruments_map(db, [entry])
    return serialize_journal_entry(entry, inst_map)


@router.post(
    "/import",
    response_model=JournalImportResponse,
    status_code=201,
    dependencies=[Depends(require_csrf)],
)
async def import_broker_tradebook(
    request: Request,
    broker: str = Form(...),
    file_format: str = Form("CSV"),
    file: UploadFile = File(...),
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> JournalImportResponse:
    """Import broker tradebook (CSV or XLSX) for Zerodha, Groww, Upstox, Angel One, Dhan, or Other."""
    raw_bytes = await file.read()
    providers = getattr(request.app.state, "market_providers", None)
    result = import_broker_trades(
        db,
        user_id=auth.user.id,
        broker=broker,
        file_format=file_format,
        filename=file.filename or f"tradebook.{file_format.lower()}",
        raw_bytes=raw_bytes,
        providers=providers,
    )
    entries = result["entries"]
    inst_map = load_journal_instruments_map(db, entries)
    return JournalImportResponse(
        broker=result["broker"],
        file_format=result["file_format"],
        imported_count=result["imported_count"],
        skipped_count=result["skipped_count"],
        errors=result["errors"],
        items=[serialize_journal_entry(e, inst_map) for e in entries],
    )


@router.get("/{journal_id}", response_model=JournalEntryResponse)
def get_single_journal_entry(
    journal_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> JournalEntryResponse:
    """Fetch a single journal entry strictly scoped to the authenticated user."""
    entry = get_entry_or_404(db, user_id=auth.user.id, entry_id=journal_id)
    inst_map = load_journal_instruments_map(db, [entry])
    return serialize_journal_entry(entry, inst_map)


@router.patch(
    "/{journal_id}",
    response_model=JournalEntryResponse,
    dependencies=[Depends(require_csrf)],
)
def update_single_journal_entry(
    journal_id: uuid.UUID,
    payload: JournalEntryUpdateRequest,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> JournalEntryResponse:
    """Update a journal entry (e.g. record exit price, tags, or notes)."""
    entry = update_entry(db, user_id=auth.user.id, entry_id=journal_id, payload=payload)
    inst_map = load_journal_instruments_map(db, [entry])
    return serialize_journal_entry(entry, inst_map)


@router.delete(
    "/{journal_id}",
    status_code=204,
    dependencies=[Depends(require_csrf)],
)
def delete_single_journal_entry(
    journal_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> Response:
    """Delete a journal entry owned by the authenticated user."""
    delete_entry(db, user_id=auth.user.id, entry_id=journal_id)
    return Response(status_code=204)
