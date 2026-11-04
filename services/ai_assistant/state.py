"""Atomic run reservations and content-free audit/usage metadata.

No conversation text or evidence is persisted. The UNIQUE run key and serialized
quota update protect against Streamlit reruns, parallel tabs and Cloud Run workers.
"""

from __future__ import annotations

from datetime import timedelta
import re

from core import db
from .access import Identity, Settings, AssistantUnavailable, utc_now

SCHEMA = """
CREATE TABLE IF NOT EXISTS assistant_usage (
    workspace TEXT NOT NULL, user_id BIGINT NOT NULL, usage_day TEXT NOT NULL,
    runs INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (workspace,user_id,usage_day)
);
CREATE TABLE IF NOT EXISTS assistant_runs (
    workspace TEXT NOT NULL, user_id BIGINT NOT NULL, run_id TEXT NOT NULL,
    status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
    tool_calls INTEGER NOT NULL DEFAULT 0, model_tokens INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (workspace,user_id,run_id)
);
"""


def ensure_schema():
    # Only assistant-owned tables. Invoked after authorization, never on normal pages.
    conn = db.get_conn()
    try:
        for statement in SCHEMA.split(";"):
            if statement.strip():
                conn.execute(statement)
        conn.commit()
    finally:
        conn.close()


def reserve(identity: Identity, settings: Settings, run_id: str) -> bool:
    if not re.fullmatch(r"[a-f0-9]{32}", run_id):
        raise ValueError("Invalid assistant run identifier.")
    now = utc_now()
    day = now.date().isoformat()
    conn = db.get_conn()
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "INSERT INTO assistant_usage(workspace,user_id,usage_day,runs) VALUES(?,?,?,0) ON CONFLICT DO NOTHING",
            (identity.workspace, identity.user_id, day),
        )
        # Locks the per-user/day row on PostgreSQL as well as SQLite.
        conn.execute(
            "UPDATE assistant_usage SET runs=runs WHERE workspace=? AND user_id=? AND usage_day=?",
            (identity.workspace, identity.user_id, day),
        )
        existing = conn.execute(
            "SELECT status FROM assistant_runs WHERE workspace=? AND user_id=? AND run_id=?",
            (identity.workspace, identity.user_id, run_id),
        ).fetchone()
        if existing:
            conn.rollback()
            return False
        usage = conn.execute(
            "SELECT runs FROM assistant_usage WHERE workspace=? AND user_id=? AND usage_day=?",
            (identity.workspace, identity.user_id, day),
        ).fetchone()[0]
        if usage >= settings.daily_runs:
            raise AssistantUnavailable(
                "Daily assistant usage limit reached. Try again tomorrow (UTC quota reset)."
            )
        active = conn.execute(
            "SELECT 1 FROM assistant_runs WHERE workspace=? AND user_id=? AND status='Running' AND started_at>?",
            (
                identity.workspace,
                identity.user_id,
                (now - timedelta(seconds=settings.timeout_seconds + 30)).isoformat(
                    timespec="seconds"
                ),
            ),
        ).fetchone()
        if active:
            raise AssistantUnavailable(
                "An assistant response is already running. Wait for it to finish."
            )
        conn.execute(
            "UPDATE assistant_usage SET runs=runs+1 WHERE workspace=? AND user_id=? AND usage_day=?",
            (identity.workspace, identity.user_id, day),
        )
        conn.execute(
            "INSERT INTO assistant_runs(workspace,user_id,run_id,status,started_at) VALUES(?,?,?,'Running',?)",
            (
                identity.workspace,
                identity.user_id,
                run_id,
                now.isoformat(timespec="seconds"),
            ),
        )
        db._append_audit_event_to_conn(
            conn,
            action="AI_ASSISTANT_STARTED",
            entity_type="AI Assistant",
            entity_id=run_id,
            user_id=identity.user_id,
            role="Admin",
            details={"workspace": identity.workspace},
            correlation_id=run_id,
            source="ai_assistant",
        )
        conn.commit()
        return True
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def finish(
    identity: Identity, run_id: str, outcome: str, tool_calls: int, model_tokens: int
):
    if outcome not in {"Completed", "Failed"}:
        raise ValueError("Invalid outcome.")
    conn = db.get_conn()
    try:
        conn.execute("BEGIN IMMEDIATE")
        # PostgreSQL row lock via UPDATE; one completion audit even if called twice.
        conn.execute(
            "UPDATE assistant_runs SET status=status WHERE workspace=? AND user_id=? AND run_id=?",
            (identity.workspace, identity.user_id, run_id),
        )
        row = conn.execute(
            "SELECT status FROM assistant_runs WHERE workspace=? AND user_id=? AND run_id=?",
            (identity.workspace, identity.user_id, run_id),
        ).fetchone()
        if not row or row["status"] != "Running":
            conn.rollback()
            return
        conn.execute(
            "UPDATE assistant_runs SET status=?,finished_at=?,tool_calls=?,model_tokens=? WHERE workspace=? AND user_id=? AND run_id=?",
            (
                outcome,
                utc_now().isoformat(timespec="seconds"),
                tool_calls,
                model_tokens,
                identity.workspace,
                identity.user_id,
                run_id,
            ),
        )
        db._append_audit_event_to_conn(
            conn,
            action="AI_ASSISTANT_FINISHED",
            entity_type="AI Assistant",
            entity_id=run_id,
            user_id=identity.user_id,
            role="Admin",
            details={
                "workspace": identity.workspace,
                "tool_calls": tool_calls,
                "model_tokens": model_tokens,
                "result": outcome,
            },
            correlation_id=run_id,
            outcome="Success" if outcome == "Completed" else "Failed",
            source="ai_assistant",
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
