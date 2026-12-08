"""Backend Signals & Workflow Orchestration Hub bridging FastAPI, DB/Redis Kill Switch, and DAG Engine."""

from __future__ import annotations

import logging
import threading
import time
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession

from adapters.registry import get_market_adapter
from ai_analyst.service import AIAnalystService
from app.core.audit import record_audit_event
from app.core.redis import KILL_SWITCH_REDIS_KEY
from data_providers.base import MarketDataProvider
from domain.models import MarketCode, SignalStatus, SignalType
from signal_engine.outcome_tracker import compute_signal_outcome, summarize_performance
from workflows.dag_engine import WorkflowEngine, WorkflowExecutionReport

logger = logging.getLogger("trade_intelligence.signals")

KILL_SWITCH_SETTING_KEY = "kill_switch_enabled"


def read_kill_switch(db: DbSession | None, redis_client: Any | None) -> bool:
    """Authoritatively read the Global Emergency Kill Switch (Redis mirror backed by DB system_settings)."""
    if redis_client is not None:
        try:
            val = redis_client.get(KILL_SWITCH_REDIS_KEY)
            if val is not None:
                return val == "1"
        except Exception:
            pass

    if db is not None:
        try:
            from database.models.signals import SystemSetting

            row = db.execute(
                select(SystemSetting).where(SystemSetting.key == KILL_SWITCH_SETTING_KEY)
            ).scalar_one_or_none()
            if row is not None and isinstance(row.value, dict):
                return bool(row.value.get("enabled", False))
        except Exception:
            pass
    return False


def update_kill_switch(
    db: DbSession,
    *,
    redis_client: Any | None,
    enabled: bool,
    actor_user_id: uuid.UUID,
    reason: str,
    ip_address: str | None = None,
) -> bool:
    """Persist kill-switch toggle to PostgreSQL system_settings, mirror to Redis, and write audit_logs."""
    from database.models.signals import SystemSetting

    row = db.execute(
        select(SystemSetting).where(SystemSetting.key == KILL_SWITCH_SETTING_KEY)
    ).scalar_one_or_none()
    payload = {
        "enabled": enabled,
        "reason": reason,
        "updated_at_utc": datetime.now(timezone.utc).isoformat(),
    }
    if row is None:
        db.add(
            SystemSetting(
                key=KILL_SWITCH_SETTING_KEY,
                value=payload,
                updated_by_user_id=actor_user_id,
            )
        )
    else:
        row.value = payload
        row.updated_by_user_id = actor_user_id

    record_audit_event(
        db,
        actor_user_id=actor_user_id,
        action="KILL_SWITCH_ENABLED" if enabled else "KILL_SWITCH_DISABLED",
        resource_type="system_setting",
        resource_id=KILL_SWITCH_SETTING_KEY,
        metadata={"enabled": enabled, "reason": reason},
        ip_address=ip_address,
    )
    db.commit()

    if redis_client is not None:
        try:
            redis_client.setex(KILL_SWITCH_REDIS_KEY, 86400 * 30, "1" if enabled else "0")
        except Exception:
            pass
    return enabled


class SignalsEngineHub:
    """Holds live DAG workflow execution results and exposes read/filter APIs for Phase 6 & 7."""

    def __init__(self, *, llm_provider: str = "mock") -> None:
        self.ai_analyst = AIAnalystService(llm_provider=llm_provider)
        self.workflow_reports: list[WorkflowExecutionReport] = []
        self.scanner_hits: list[dict[str, Any]] = []
        self.signals_by_id: dict[str, dict[str, Any]] = {}
        self.rejected_signals: list[dict[str, Any]] = []
        self.news_items: list[dict[str, Any]] = []
        self.fundamentals_by_symbol: dict[str, dict[str, Any]] = {}
        self.congress_disclosures: list[dict[str, Any]] = []
        self.outcomes: list[dict[str, Any]] = []
        self._engine = WorkflowEngine(ai_analyst=self.ai_analyst)
        self._seed_lock = threading.Lock()
        self._sync_lock = threading.Lock()
        self._full_expansion_started = False
        self._rescan_running = False
        self._last_quote_sync_ts: float = 0.0
        self._last_intraday_rescan_ts: float = 0.0
        self._recorded_outcome_ids: set[str] = set()

    def run_market_workflow(
        self,
        *,
        market_code: MarketCode,
        provider: MarketDataProvider,
        mode: str = "orb",
        triggered_by: str = "api",
        kill_switch_active: bool = False,
        as_of_utc: datetime | None = None,
        force_duplicate: bool = False,
        max_scan_instruments: int | None = None,
        replace_open_signals: bool = False,
    ) -> WorkflowExecutionReport:
        self._engine._kill_switch_checker = lambda: kill_switch_active
        cfg: dict[str, Any] = {
            "target_rr": "1.5",
            "min_risk_reward": "1.00",
            "max_1day_target_pct": "0.018",
        }
        if max_scan_instruments is not None and max_scan_instruments > 0:
            cfg["max_scan_instruments"] = max_scan_instruments
        report = self._engine.execute_market_workflow(
            market_code=market_code,
            workflow_type=f"{market_code.value.lower()}_{mode}_scan",
            data_provider=provider,
            as_of_utc=as_of_utc,
            triggered_by=triggered_by,
            mode=mode,
            existing_active_signals=list(self.signals_by_id.values()),
            force_duplicate=force_duplicate,
            config=cfg,
        )
        self.workflow_reports.insert(0, report)
        self.workflow_reports = self.workflow_reports[:100]

        if report.status == "SUCCEEDED":
            # Replace latest scanner hits for this market/mode (keeping partial if broader hits already exist when limited)
            if max_scan_instruments is None:
                self.scanner_hits = [
                    h
                    for h in self.scanner_hits
                    if not (h["market_code"] == market_code.value and h["mode"] == mode)
                ] + list(report.scanner_hits)
            else:
                existing_keys = {(h["instrument_id"], h["mode"]) for h in self.scanner_hits}
                for h in report.scanner_hits:
                    if (h["instrument_id"], h["mode"]) not in existing_keys:
                        self.scanner_hits.append(h)

            if replace_open_signals:
                existing_by_key: dict[tuple[str, str], str] = {
                    (str(s["instrument_id"]), str(s["strategy"])): str(sid)
                    for sid, s in self.signals_by_id.items()
                }
                for sig in report.published_signals:
                    k = (str(sig["instrument_id"]), str(sig["strategy"]))
                    prev_id = existing_by_key.get(k)
                    if prev_id and prev_id in self.signals_by_id:
                        prev_sig = self.signals_by_id[prev_id]
                        if prev_sig.get("current_status") == SignalStatus.ACTIVE.value:
                            sig_copy = dict(sig)
                            sig_copy["id"] = prev_id
                            self.signals_by_id[prev_id] = sig_copy
                        else:
                            # Keep existing Triggered/Closed levels, only refresh LTP metadata
                            prev_sig["last_price"] = sig.get("last_price", prev_sig.get("last_price"))
                            prev_sig["prev_close"] = sig.get("prev_close", prev_sig.get("prev_close"))
                            prev_sig["change"] = sig.get("change", prev_sig.get("change"))
                            prev_sig["change_pct"] = sig.get("change_pct", prev_sig.get("change_pct"))
                            prev_sig["last_updated_at_utc"] = sig["last_updated_at_utc"]
                    else:
                        self.signals_by_id[sig["id"]] = sig
            else:
                for sig in report.published_signals:
                    self.signals_by_id[sig["id"]] = sig
            self.rejected_signals.extend(report.rejected_signals)

            existing_hashes = {n["dedupe_hash"] for n in self.news_items}
            for item in report.news_items:
                if item["dedupe_hash"] not in existing_hashes:
                    self.news_items.insert(0, item)
                    existing_hashes.add(item["dedupe_hash"])

            self.fundamentals_by_symbol.update(report.fundamentals)

            if report.congress_disclosures:
                existing_docs = {d["doc_id"] for d in self.congress_disclosures}
                for disc in report.congress_disclosures:
                    if disc["doc_id"] not in existing_docs:
                        self.congress_disclosures.insert(0, disc)
                        existing_docs.add(disc["doc_id"])

            self.outcomes.extend(report.signal_outcomes)

        return report

    def load_scanner_watchlist_from_disk(self, watchlist_path: Any = None) -> int:
        """Ingest live technical scanner hits generated by trader-scanner/scan.py into the platform."""
        import json
        from pathlib import Path
        path = Path(watchlist_path) if watchlist_path else Path("trader/watchlist.json")
        if not path.is_file():
            return 0
        try:
            with open(path, "r", encoding="utf-8") as f:
                doc = json.load(f)
        except Exception:
            return 0

        names_map: dict[str, str] = {
            "RELIANCE": "Reliance Industries Ltd.",
            "TCS": "Tata Consultancy Services Ltd.",
            "INFY": "Infosys Ltd.",
            "HDFCBANK": "HDFC Bank Ltd.",
            "ICICIBANK": "ICICI Bank Ltd.",
            "TATAMOTORS": "Tata Motors Ltd.",
            "SBIN": "State Bank of India",
        }
        univ_path = Path("trader/universe.txt")
        if univ_path.is_file():
            try:
                with open(univ_path, "r", encoding="utf-8") as uf:
                    for line in uf:
                        parts = line.strip().split("|", 1)
                        if len(parts) == 2:
                            names_map[parts[0].strip()] = parts[1].strip()
            except Exception:
                pass

        hits = doc.get("hits") or []
        created_at = doc.get("created_at") or datetime.now(timezone.utc).isoformat()
        loaded_hits: list[dict[str, Any]] = []

        for h in hits:
            sym = str(h.get("symbol", "")).strip().upper()
            if not sym:
                continue
            is_india = sym.endswith(".NS") or sym.endswith(".BO") or sym in {
                "RELIANCE", "TCS", "INFY", "HDFCBANK", "ICICIBANK", "TATAMOTORS", "SBIN"
            }
            clean_sym = sym.replace(".NS", "").replace(".BO", "")
            mkt_code = "IN" if is_india else "US"
            exch_code = "NSE" if is_india else ("NYSE" if len(clean_sym) <= 3 else "NASDAQ")
            currency = "INR" if is_india else "USD"
            price = Decimal(str(h.get("price", 0)))
            setups = h.get("setups") or ["daily_setup"]
            setup_str = ", ".join(setups)
            bias = "BUY" if any(s in setup_str for s in ("breakout", "bounce", "oversold", "reclaimed")) else "WATCH"
            company_name = names_map.get(clean_sym) or f"{clean_sym} Inc."

            loaded_hits.append({
                "instrument_id": f"{mkt_code.lower()}_{clean_sym.lower()}",
                "market_code": mkt_code,
                "exchange_code": exch_code,
                "symbol": clean_sym,
                "canonical_code": f"{exch_code}:{clean_sym}",
                "company_name": company_name,
                "currency": currency,
                "mode": doc.get("mode", "daily"),
                "setup_type": setup_str,
                "signal_bias": bias,
                "level_price": price,
                "last_price": price,
                "atr_14": Decimal("0"),
                "sma_20": Decimal("0"),
                "rsi_14": Decimal(str(h.get("rsi", "30.0"))),
                "volume_ratio": Decimal(str(round(h.get("volume", 1000000) / 1000000, 2))),
                "quote_timestamp_utc": created_at,
                "source_provider": "yahoo_scanner",
            })

        if loaded_hits:
            existing_syms = {item["symbol"] for item in self.scanner_hits}
            new_hits = [h for h in loaded_hits if h["symbol"] not in existing_syms]
            self.scanner_hits = new_hits + self.scanner_hits
        return len(loaded_hits)

    def ensure_seeded_from_providers(
        self,
        *,
        providers: dict[MarketCode, MarketDataProvider],
        kill_switch_active: bool = False,
    ) -> None:
        """Bootstrap India & US signals fast (~18 flagships first), then expand to full 85+ NSE market in background."""
        if self.workflow_reports or kill_switch_active:
            self.load_scanner_watchlist_from_disk()
            return
        with self._seed_lock:
            if self.workflow_reports or kill_switch_active:
                self.load_scanner_watchlist_from_disk()
                return
            for mkt in (MarketCode.IN, MarketCode.US):
                prov = providers.get(mkt)
                if prov is None:
                    continue
                self.run_market_workflow(
                    market_code=mkt,
                    provider=prov,
                    mode="daily",
                    triggered_by="bootstrap",
                    kill_switch_active=kill_switch_active,
                    max_scan_instruments=18 if mkt == MarketCode.IN else None,
                )
            self.load_scanner_watchlist_from_disk()

            if not self._full_expansion_started:
                self._full_expansion_started = True

                def _expand_bg() -> None:
                    try:
                        for mkt in (MarketCode.IN, MarketCode.US):
                            prov = providers.get(mkt)
                            if prov is None:
                                continue
                            self.run_market_workflow(
                                market_code=mkt,
                                provider=prov,
                                mode="daily",
                                triggered_by="full_universe_sync",
                                kill_switch_active=kill_switch_active,
                                force_duplicate=True,
                                replace_open_signals=True,
                            )
                            self.run_market_workflow(
                                market_code=mkt,
                                provider=prov,
                                mode="orb",
                                triggered_by="intraday_sync",
                                kill_switch_active=kill_switch_active,
                                force_duplicate=True,
                                replace_open_signals=True,
                            )
                        self.sync_live_market_state(
                            providers=providers,
                            kill_switch_active=kill_switch_active,
                            min_quote_interval=0.0,
                            trigger_intraday_rescan=False,
                        )
                    except Exception as exc:
                        logger.debug("Full universe background scan partial: %s", exc)

                threading.Thread(target=_expand_bg, name="signals-full-universe", daemon=True).start()

    def sync_live_market_state(
        self,
        *,
        providers: dict[MarketCode, MarketDataProvider],
        kill_switch_active: bool = False,
        min_quote_interval: float = 3.0,
        trigger_intraday_rescan: bool = True,
    ) -> int:
        """Refresh Live LTP, % change, and evaluate Active -> Triggered -> Target/SL transitions cleanly."""
        now_ts = time.time()
        if (now_ts - self._last_quote_sync_ts) < min_quote_interval:
            return 0
        if not self._sync_lock.acquire(blocking=False):
            return 0

        updated = 0
        try:
            self._last_quote_sync_ts = time.time()
            now_utc = datetime.now(timezone.utc)
            any_market_open = False

            for mkt in (MarketCode.IN, MarketCode.US):
                prov = providers.get(mkt)
                if prov is None:
                    continue
                adapter = get_market_adapter(mkt)
                is_open = bool(adapter.get_live_session_phase(adapter.supported_exchanges[0], now_utc)[0])
                any_market_open = any_market_open or is_open

                univ_by_id = {inst.instrument_id: inst for inst in prov.get_universe(mkt)}
                needed_ids = {
                    str(s["instrument_id"])
                    for s in self.signals_by_id.values()
                    if s.get("market_code") == mkt.value
                } | {
                    str(h["instrument_id"])
                    for h in self.scanner_hits
                    if h.get("market_code") == mkt.value
                }
                inst_list = []
                for iid in needed_ids:
                    obj = univ_by_id.get(iid)
                    if obj is None and hasattr(prov, "resolve_instrument"):
                        obj = prov.resolve_instrument(iid)
                    if obj is not None:
                        inst_list.append(obj)
                if not inst_list:
                    continue
                try:
                    quotes = prov.get_quotes(inst_list, as_of_utc=now_utc)
                except Exception:
                    continue

                for hit in self.scanner_hits:
                    if hit.get("market_code") != mkt.value:
                        continue
                    q = quotes.get(str(hit["instrument_id"]))
                    if q is not None and q.last_price > Decimal("0"):
                        hit["last_price"] = str(q.last_price)
                        hit["quote_timestamp_utc"] = q.quote_timestamp_utc.isoformat()

                for sid, sig in list(self.signals_by_id.items()):
                    if sig.get("market_code") != mkt.value:
                        continue
                    q = quotes.get(str(sig["instrument_id"]))
                    if q is None or q.last_price <= Decimal("0"):
                        continue

                    chg = q.last_price - q.prev_close
                    chg_pct = (
                        ((chg / q.prev_close) * Decimal("100")).quantize(Decimal("0.01"))
                        if q.prev_close > Decimal("0")
                        else Decimal("0.00")
                    )
                    sig["last_price"] = str(q.last_price)
                    sig["prev_close"] = str(q.prev_close)
                    sig["change"] = str(chg)
                    sig["change_pct"] = str(chg_pct)
                    sig["data_as_of_utc"] = q.quote_timestamp_utc.isoformat()
                    updated += 1

                    # Evaluate real-time lifecycle state transitions against current LTP
                    cur_status = str(sig.get("current_status") or "")
                    sig_type = str(sig.get("signal_type") or "").upper()
                    if sig_type not in {"BUY", "SELL"}:
                        continue
                    entry = Decimal(str(sig["entry_price"]))
                    stop = Decimal(str(sig["stop_loss"]))
                    target = Decimal(str(sig["target_price"]))

                    if cur_status == SignalStatus.ACTIVE.value:
                        if (sig_type == SignalType.BUY.value and q.last_price >= entry) or (
                            sig_type == SignalType.SELL.value and q.last_price <= entry
                        ):
                            sig["current_status"] = SignalStatus.TRIGGERED.value
                            sig["last_updated_at_utc"] = now_utc.isoformat()
                    elif cur_status == SignalStatus.TRIGGERED.value:
                        new_closed: str | None = None
                        if (sig_type == SignalType.BUY.value and q.last_price <= stop) or (
                            sig_type == SignalType.SELL.value and q.last_price >= stop
                        ):
                            new_closed = SignalStatus.STOP_LOSS_HIT.value
                        elif (sig_type == SignalType.BUY.value and q.last_price >= target) or (
                            sig_type == SignalType.SELL.value and q.last_price <= target
                        ):
                            new_closed = SignalStatus.TARGET_HIT.value
                        if new_closed is not None:
                            sig["current_status"] = new_closed
                            sig["last_updated_at_utc"] = now_utc.isoformat()
                            if sid not in self._recorded_outcome_ids:
                                self._recorded_outcome_ids.add(sid)
                                self.outcomes.append(
                                    compute_signal_outcome(
                                        signal_id=sid,
                                        signal_type=sig_type,
                                        final_status=new_closed,
                                        entry_price=entry,
                                        stop_loss=stop,
                                        assumed_exit_price=q.last_price,
                                        market_adapter=adapter,
                                        triggered_at_utc=now_utc,
                                        closed_at_utc=now_utc,
                                    )
                                )

            # Periodically refresh live intraday ORB + EMA momentum levels during open market
            if (
                trigger_intraday_rescan
                and any_market_open
                and not kill_switch_active
                and not self._rescan_running
                and (time.time() - self._last_intraday_rescan_ts) >= 60.0
            ):
                self._rescan_running = True
                self._last_intraday_rescan_ts = time.time()

                def _rescan_intraday() -> None:
                    try:
                        for mkt in (MarketCode.IN, MarketCode.US):
                            prov = providers.get(mkt)
                            if prov is None:
                                continue
                            adp = get_market_adapter(mkt)
                            if not bool(adp.get_live_session_phase(adp.supported_exchanges[0], datetime.now(timezone.utc))[0]):
                                continue
                            self.run_market_workflow(
                                market_code=mkt,
                                provider=prov,
                                mode="orb",
                                triggered_by="live_intraday_loop",
                                kill_switch_active=kill_switch_active,
                                force_duplicate=True,
                                replace_open_signals=True,
                            )
                    except Exception as exc:
                        logger.debug("Intraday background rescan partial: %s", exc)
                    finally:
                        self._rescan_running = False

                threading.Thread(target=_rescan_intraday, name="intraday-live-rescan", daemon=True).start()
        finally:
            self._sync_lock.release()
        return updated

    def list_published_signals(
        self,
        *,
        market: str = "ALL",
        signal_type: str | None = None,
        status: str | None = None,
        strategy: str | None = None,
        search: str | None = None,
    ) -> list[dict[str, Any]]:
        """Return strictly risk-PASSED signals filtered by market, side, status, strategy, and query."""
        items = [
            s
            for s in self.signals_by_id.values()
            if s.get("risk_validation_status") == "PASSED"
        ]
        if market.upper() != "ALL":
            items = [s for s in items if s["market_code"] == market.upper()]
        if signal_type:
            items = [s for s in items if s["signal_type"] == signal_type.upper()]
        if status:
            items = [s for s in items if s["current_status"].lower() == status.lower()]
        if strategy:
            items = [s for s in items if s["strategy"].lower() == strategy.lower()]
        if search:
            needle = search.strip().upper()
            items = [
                s
                for s in items
                if needle in s["symbol"].upper() or needle in s["company_name"].upper()
            ]
        items.sort(key=lambda s: s["generated_at_utc"], reverse=True)
        return items

    def performance_summary(self, *, market: str = "ALL") -> dict[str, Any]:
        filtered = self.outcomes
        if market.upper() != "ALL":
            mkt_ids = {
                sid
                for sid, s in self.signals_by_id.items()
                if s["market_code"] == market.upper()
            }
            filtered = [o for o in filtered if o["signal_id"] in mkt_ids]
        return summarize_performance(filtered)
