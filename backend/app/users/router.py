"""Strictly user_id-isolated profile, preferences, and watchlist endpoints."""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as DbSession

from app.authentication.dependencies import (
    AuthContext,
    get_current_auth,
    get_db,
    require_csrf,
)
from app.authentication.schemas import UserProfileResponse
from app.core.audit import record_audit_event
from app.core.errors import APIError
from app.core.rate_limit import extract_client_ip
from app.markets.service import _resolve_target_instrument
from app.users.schemas import (
    ProfileUpdateRequest,
    UserPreferencesResponse,
    UserPreferencesUpdateRequest,
    WatchlistCreateRequest,
    WatchlistItemCreateRequest,
    WatchlistItemResponse,
    WatchlistResponse,
    WatchlistUpdateRequest,
)
from database.models.markets import Exchange, Instrument, Market
from database.models.workspace import UserPreference, Watchlist, WatchlistItem
from domain.errors import ProviderUnavailableError
from domain.models import (
    AssetType,
    ExchangeCode,
    Instrument as DomainInstrument,
    MarketCode,
)

router = APIRouter(tags=["user-workspace"])


def _fetch_watchlist_quotes(
    request: Request | None, sql_instruments: dict[uuid.UUID, Instrument]
) -> dict[uuid.UUID, tuple[Decimal, Decimal]]:
    """Best-effort live LTP & % change lookup keyed by SQL Instrument.id."""
    if request is None or not sql_instruments:
        return {}
    providers = getattr(request.app.state, "market_providers", None)
    if not providers:
        return {}

    quotes_by_sql_id: dict[uuid.UUID, tuple[Decimal, Decimal]] = {}
    by_mkt: dict[MarketCode, list[tuple[uuid.UUID, DomainInstrument]]] = {}
    for sql_id, row in sql_instruments.items():
        try:
            mkt = MarketCode.IN if row.currency == "INR" else MarketCode.US
            ex = ExchangeCode.NSE if row.canonical_code.startswith("NSE:") else (
                ExchangeCode.BSE if row.canonical_code.startswith("BSE:") else (
                    ExchangeCode.NASDAQ if mkt == MarketCode.US else ExchangeCode.NSE
                )
            )
            provider = providers.get(mkt)
            if provider is None:
                continue
            domain_inst: DomainInstrument | None = None
            resolve_fn = getattr(provider, "resolve_instrument", None)
            if callable(resolve_fn):
                domain_inst = resolve_fn(row.canonical_code)
            if domain_inst is None:
                domain_inst = DomainInstrument(
                    instrument_id=f"{mkt.value.lower()}_{row.symbol.lower()}",
                    market_code=mkt,
                    exchange_code=ex,
                    symbol=row.symbol,
                    canonical_code=row.canonical_code,
                    company_name=row.company_name,
                    asset_type=row.asset_type or AssetType.EQUITY.value,
                    currency=row.currency,
                    tick_size=row.tick_size,
                    lot_size=row.lot_size,
                    provider_symbols=dict(row.provider_symbols or {}),
                )
            by_mkt.setdefault(mkt, []).append((sql_id, domain_inst))
        except Exception:
            continue

    for mkt, pairs in by_mkt.items():
        provider = providers.get(mkt)
        if provider is None:
            continue
        try:
            snaps = provider.get_quotes([d for _, d in pairs])
            for sql_id, d in pairs:
                snap = snaps.get(d.instrument_id)
                if snap is not None and snap.last_price > Decimal("0"):
                    quotes_by_sql_id[sql_id] = (
                        snap.last_price,
                        snap.change_pct.quantize(Decimal("0.01")),
                    )
        except ProviderUnavailableError:
            continue
        except Exception:
            continue
    return quotes_by_sql_id


def _serialize_watchlist(
    wl: Watchlist,
    items: list[WatchlistItem] | None = None,
    sql_instruments: dict[uuid.UUID, Instrument] | None = None,
    live_quotes: dict[uuid.UUID, tuple[Decimal, Decimal]] | None = None,
) -> WatchlistResponse:
    inst_map = sql_instruments or {}
    q_map = live_quotes or {}
    serialized_items: list[WatchlistItemResponse] = []
    for item in items or []:
        inst = inst_map.get(item.instrument_id)
        q_vals = q_map.get(item.instrument_id)
        serialized_items.append(
            WatchlistItemResponse(
                id=item.id,
                watchlist_id=item.watchlist_id,
                instrument_id=item.instrument_id,
                symbol=inst.symbol if inst else None,
                canonical_code=inst.canonical_code if inst else None,
                company_name=inst.company_name if inst else None,
                currency=inst.currency if inst else "INR",
                last_price=q_vals[0] if q_vals else None,
                change_pct=q_vals[1] if q_vals else None,
                notes=item.notes,
                created_at=item.created_at,
            )
        )
    return WatchlistResponse(
        id=wl.id,
        name=wl.name,
        market_scope=wl.market_scope,
        is_default=wl.is_default,
        created_at=wl.created_at,
        updated_at=wl.updated_at,
        items=serialized_items,
    )


def _resolve_or_provision_sql_instrument(
    db: DbSession,
    *,
    raw_identifier: str,
    request: Request | None,
) -> Instrument:
    """Resolve an SQL Instrument by UUID, canonical code, or dynamic market catalog (provisioning if needed)."""
    cleaned = raw_identifier.strip()
    try:
        parsed_uuid = uuid.UUID(cleaned)
    except ValueError:
        parsed_uuid = None

    if parsed_uuid is not None:
        existing = db.execute(select(Instrument).where(Instrument.id == parsed_uuid)).scalar_one_or_none()
        if existing is not None:
            return existing

    upper = cleaned.upper()
    sym_guess = cleaned[3:].upper() if cleaned.lower().startswith("in_") else (
        cleaned[3:].upper() if cleaned.lower().startswith("us_") else (
            upper.split(":", 1)[1] if ":" in upper else upper
        )
    )
    existing_by_sym = db.execute(
        select(Instrument).where(
            (Instrument.canonical_code == upper) | (Instrument.symbol == sym_guess)
        )
    ).scalar_one_or_none()
    if existing_by_sym is not None:
        return existing_by_sym

    providers = getattr(request.app.state, "market_providers", None) if request else None
    if not providers:
        raise APIError(status_code=404, code="NOT_FOUND", message="Instrument not found.")

    domain_inst, _prov = _resolve_target_instrument(cleaned, providers)
    existing_canonical = db.execute(
        select(Instrument).where(Instrument.canonical_code == domain_inst.canonical_code)
    ).scalar_one_or_none()
    if existing_canonical is not None:
        return existing_canonical

    mkt_row = db.execute(
        select(Market).where(Market.code == domain_inst.market_code.value)
    ).scalar_one_or_none()
    ex_row = db.execute(
        select(Exchange).where(Exchange.code == domain_inst.exchange_code.value)
    ).scalar_one_or_none()
    if mkt_row is None or ex_row is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="Market or exchange is not seeded.")

    sql_inst = Instrument(
        market_id=mkt_row.id,
        exchange_id=ex_row.id,
        symbol=domain_inst.symbol,
        canonical_code=domain_inst.canonical_code,
        company_name=domain_inst.company_name,
        asset_type=domain_inst.asset_type,
        sector=domain_inst.sector,
        currency=domain_inst.currency,
        tick_size=domain_inst.tick_size,
        lot_size=domain_inst.lot_size,
        provider_symbols=dict(domain_inst.provider_symbols or {}),
        is_active=True,
    )
    db.add(sql_inst)
    db.flush()
    return sql_inst


def _get_owned_watchlist_or_404(
    db: DbSession, *, user_id: uuid.UUID, watchlist_id: uuid.UUID
) -> Watchlist:
    """Fetch a watchlist strictly scoped to the authenticated user_id (never leaks other tenants)."""
    wl = db.execute(
        select(Watchlist).where(Watchlist.id == watchlist_id, Watchlist.user_id == user_id)
    ).scalar_one_or_none()
    if wl is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="Watchlist not found.")
    return wl


@router.get("/users/me/profile", response_model=UserProfileResponse)
def get_my_profile(auth: AuthContext = Depends(get_current_auth)) -> UserProfileResponse:
    return UserProfileResponse(
        id=auth.user.id,
        email=auth.user.email,
        full_name=auth.user.full_name,
        role=auth.role_code,
        country_code=auth.user.country_code,
        is_active=auth.user.is_active,
        is_email_verified=auth.user.is_email_verified,
        subscription_status=auth.subscription_status,
        entitled_markets=auth.entitled_markets,
        last_login_at=auth.user.last_login_at,
    )


@router.patch(
    "/users/me/profile",
    response_model=UserProfileResponse,
    dependencies=[Depends(require_csrf)],
)
def update_my_profile(
    payload: ProfileUpdateRequest,
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> UserProfileResponse:
    """Update only safe editable profile fields for the authenticated user."""
    user = auth.user
    changed_fields: list[str] = []
    if payload.full_name is not None:
        user.full_name = payload.full_name
        changed_fields.append("full_name")
    if payload.country_code is not None:
        user.country_code = payload.country_code
        changed_fields.append("country_code")

    if changed_fields:
        record_audit_event(
            db,
            actor_user_id=user.id,
            action="USER_PROFILE_UPDATED",
            resource_type="user",
            resource_id=user.id,
            metadata={"fields": changed_fields},
            ip_address=extract_client_ip(request),
        )
        db.commit()
        db.refresh(user)

    return UserProfileResponse(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        role=auth.role_code,
        country_code=user.country_code,
        is_active=user.is_active,
        is_email_verified=user.is_email_verified,
        subscription_status=auth.subscription_status,
        entitled_markets=auth.entitled_markets,
        last_login_at=user.last_login_at,
    )


@router.get("/users/me/preferences", response_model=UserPreferencesResponse)
def get_my_preferences(
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> UserPreferencesResponse:
    pref = db.execute(
        select(UserPreference).where(UserPreference.user_id == auth.user.id)
    ).scalar_one_or_none()
    if pref is None:
        pref = UserPreference(user_id=auth.user.id)
        db.add(pref)
        db.commit()
        db.refresh(pref)

    return UserPreferencesResponse(
        default_market=pref.default_market,
        theme=pref.theme,
        display_timezone=pref.display_timezone,
        default_budget_inr=pref.default_budget_inr,
        default_max_loss_inr=pref.default_max_loss_inr,
        default_budget_usd=pref.default_budget_usd,
        default_max_loss_usd=pref.default_max_loss_usd,
        updated_at=pref.updated_at,
    )


@router.patch(
    "/users/me/preferences",
    response_model=UserPreferencesResponse,
    dependencies=[Depends(require_csrf)],
)
def update_my_preferences(
    payload: UserPreferencesUpdateRequest,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> UserPreferencesResponse:
    pref = db.execute(
        select(UserPreference).where(UserPreference.user_id == auth.user.id)
    ).scalar_one_or_none()
    if pref is None:
        pref = UserPreference(user_id=auth.user.id)
        db.add(pref)

    updates = payload.model_dump(exclude_unset=True)
    for field_name, field_value in updates.items():
        if field_value is not None:
            setattr(pref, field_name, field_value)

    db.commit()
    db.refresh(pref)
    return UserPreferencesResponse(
        default_market=pref.default_market,
        theme=pref.theme,
        display_timezone=pref.display_timezone,
        default_budget_inr=pref.default_budget_inr,
        default_max_loss_inr=pref.default_max_loss_inr,
        default_budget_usd=pref.default_budget_usd,
        default_max_loss_usd=pref.default_max_loss_usd,
        updated_at=pref.updated_at,
    )


@router.get("/watchlists", response_model=list[WatchlistResponse])
def list_my_watchlists(
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> list[WatchlistResponse]:
    watchlists = list(
        db.execute(
            select(Watchlist)
            .where(Watchlist.user_id == auth.user.id)
            .order_by(Watchlist.is_default.desc(), Watchlist.created_at.asc())
        )
        .scalars()
        .all()
    )
    if not watchlists:
        default_wl = Watchlist(
            user_id=auth.user.id,
            name="My Watchlist",
            market_scope="IN",
            is_default=True,
        )
        db.add(default_wl)
        db.commit()
        db.refresh(default_wl)
        watchlists = [default_wl]

    items = list(
        db.execute(
            select(WatchlistItem)
            .where(WatchlistItem.user_id == auth.user.id)
            .order_by(WatchlistItem.created_at.asc())
        )
        .scalars()
        .all()
    )
    inst_ids = list({it.instrument_id for it in items})
    sql_instruments = {
        row.id: row
        for row in (
            db.execute(select(Instrument).where(Instrument.id.in_(inst_ids))).scalars().all()
            if inst_ids
            else []
        )
    }
    live_quotes = _fetch_watchlist_quotes(request, sql_instruments)

    items_by_wl: dict[uuid.UUID, list[WatchlistItem]] = {}
    for item in items:
        items_by_wl.setdefault(item.watchlist_id, []).append(item)

    return [
        _serialize_watchlist(wl, items_by_wl.get(wl.id, []), sql_instruments, live_quotes)
        for wl in watchlists
    ]


@router.post(
    "/watchlists",
    response_model=WatchlistResponse,
    status_code=201,
    dependencies=[Depends(require_csrf)],
)
def create_watchlist(
    payload: WatchlistCreateRequest,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> WatchlistResponse:
    wl = Watchlist(
        user_id=auth.user.id,
        name=payload.name,
        market_scope=payload.market_scope,
        is_default=False,
    )
    db.add(wl)
    db.commit()
    db.refresh(wl)
    return _serialize_watchlist(wl, [])


@router.get("/watchlists/{watchlist_id}", response_model=WatchlistResponse)
def get_watchlist(
    watchlist_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> WatchlistResponse:
    wl = _get_owned_watchlist_or_404(db, user_id=auth.user.id, watchlist_id=watchlist_id)
    items = list(
        db.execute(
            select(WatchlistItem)
            .where(
                WatchlistItem.watchlist_id == wl.id,
                WatchlistItem.user_id == auth.user.id,
            )
            .order_by(WatchlistItem.created_at.asc())
        )
        .scalars()
        .all()
    )
    inst_ids = list({it.instrument_id for it in items})
    sql_instruments = {
        row.id: row
        for row in (
            db.execute(select(Instrument).where(Instrument.id.in_(inst_ids))).scalars().all()
            if inst_ids
            else []
        )
    }
    live_quotes = _fetch_watchlist_quotes(request, sql_instruments)
    return _serialize_watchlist(wl, items, sql_instruments, live_quotes)


@router.patch(
    "/watchlists/{watchlist_id}",
    response_model=WatchlistResponse,
    dependencies=[Depends(require_csrf)],
)
def update_watchlist(
    watchlist_id: uuid.UUID,
    payload: WatchlistUpdateRequest,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> WatchlistResponse:
    wl = _get_owned_watchlist_or_404(db, user_id=auth.user.id, watchlist_id=watchlist_id)
    if payload.name is not None:
        wl.name = payload.name
    if payload.market_scope is not None:
        wl.market_scope = payload.market_scope
    db.commit()
    db.refresh(wl)

    items = list(
        db.execute(
            select(WatchlistItem).where(
                WatchlistItem.watchlist_id == wl.id,
                WatchlistItem.user_id == auth.user.id,
            )
        )
        .scalars()
        .all()
    )
    return _serialize_watchlist(wl, items)


@router.delete(
    "/watchlists/{watchlist_id}",
    status_code=204,
    dependencies=[Depends(require_csrf)],
)
def delete_watchlist(
    watchlist_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> Response:
    wl = _get_owned_watchlist_or_404(db, user_id=auth.user.id, watchlist_id=watchlist_id)
    db.delete(wl)
    db.commit()
    return Response(status_code=204)


@router.post(
    "/watchlists/{watchlist_id}/items",
    response_model=WatchlistItemResponse,
    status_code=201,
    dependencies=[Depends(require_csrf)],
)
def add_watchlist_item(
    watchlist_id: uuid.UUID,
    payload: WatchlistItemCreateRequest,
    request: Request,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> WatchlistItemResponse:
    wl = _get_owned_watchlist_or_404(db, user_id=auth.user.id, watchlist_id=watchlist_id)
    instrument = _resolve_or_provision_sql_instrument(
        db, raw_identifier=payload.instrument_id, request=request
    )

    item = WatchlistItem(
        watchlist_id=wl.id,
        user_id=auth.user.id,
        instrument_id=instrument.id,
        notes=payload.notes,
    )
    db.add(item)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise APIError(
            status_code=409,
            code="CONFLICT",
            message=f"{instrument.canonical_code} is already in this watchlist.",
        ) from None

    db.refresh(item)
    live_quotes = _fetch_watchlist_quotes(request, {instrument.id: instrument})
    q_vals = live_quotes.get(instrument.id)
    return WatchlistItemResponse(
        id=item.id,
        watchlist_id=item.watchlist_id,
        instrument_id=item.instrument_id,
        symbol=instrument.symbol,
        canonical_code=instrument.canonical_code,
        company_name=instrument.company_name,
        currency=instrument.currency,
        last_price=q_vals[0] if q_vals else None,
        change_pct=q_vals[1] if q_vals else None,
        notes=item.notes,
        created_at=item.created_at,
    )


@router.delete(
    "/watchlists/{watchlist_id}/items/{item_id}",
    status_code=204,
    dependencies=[Depends(require_csrf)],
)
def remove_watchlist_item(
    watchlist_id: uuid.UUID,
    item_id: uuid.UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: DbSession = Depends(get_db),
) -> Response:
    _get_owned_watchlist_or_404(db, user_id=auth.user.id, watchlist_id=watchlist_id)
    item = db.execute(
        select(WatchlistItem).where(
            WatchlistItem.id == item_id,
            WatchlistItem.watchlist_id == watchlist_id,
            WatchlistItem.user_id == auth.user.id,
        )
    ).scalar_one_or_none()
    if item is None:
        raise APIError(status_code=404, code="NOT_FOUND", message="Watchlist item not found.")
    db.delete(item)
    db.commit()
    return Response(status_code=204)
