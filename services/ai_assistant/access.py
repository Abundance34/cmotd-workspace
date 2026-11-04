"""Server-owned configuration and live session authorization; never model arguments."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import os
import re

from core import db
from core.db_backend import is_postgres
from core.permissions import safe_role_permissions


class AssistantUnavailable(RuntimeError):
    """A deliberately safe, user-facing failure message."""


@dataclass(frozen=True)
class Settings:
    enabled: bool
    owner_id: int
    workspace: str
    model: str
    api_key: str = field(repr=False)
    daily_runs: int = 20
    timeout_seconds: int = 45
    max_turns: int = 6
    max_tool_calls: int = 5
    max_output_tokens: int = 1800

    @classmethod
    def load(cls):
        def number(name, default, low, high):
            try:
                return max(
                    low, min(high, int(os.getenv(name, str(default)) or default))
                )
            except ValueError:
                raise AssistantUnavailable(
                    "An assistant server setting is invalid."
                ) from None

        return cls(
            os.getenv("PROCUREFLOW_AI_ENABLED", "0") == "1",
            number("PROCUREFLOW_AI_OWNER_USER_ID", 0, 0, 2**31 - 1),
            os.getenv("PROCUREFLOW_AI_WORKSPACE_ID", "").strip(),
            os.getenv("PROCUREFLOW_AI_MODEL", "").strip(),
            os.getenv("OPENAI_API_KEY", "").strip(),
            number("PROCUREFLOW_AI_DAILY_RUNS", 20, 1, 100),
            number("PROCUREFLOW_AI_TIMEOUT_SECONDS", 45, 5, 90),
        )


@dataclass(frozen=True)
class Identity:
    user_id: int
    workspace: str
    token_hash: str = field(repr=False)

    @property
    def scope(self):
        # Also separates two sessions for the same user.
        return (self.workspace, self.user_id, self.token_hash)


def utc_now():
    return datetime.now(timezone.utc)


def _datetime(value):
    try:
        result = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return result.replace(tzinfo=timezone.utc) if result.tzinfo is None else result
    except (ValueError, TypeError):
        raise PermissionError("Please sign in again to use the assistant.") from None


read_connection = db.read_only_connection


def authorize(token: str, settings: Settings, conn=None) -> Identity:
    if not settings.enabled:
        raise AssistantUnavailable("The AI Assistant is switched off.")
    if not settings.owner_id or not re.fullmatch(
        r"[A-Za-z0-9_-]{1,64}", settings.workspace
    ):
        raise AssistantUnavailable(
            "Configure the assistant owner and workspace on the server."
        )
    if not token:
        raise PermissionError("Please sign in again to use the assistant.")
    if conn is None:
        with read_connection() as connection:
            return authorize(token, settings, connection)
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    row = conn.execute(
        """SELECT u.id, u.role, u.is_active, u.account_locked, u.must_change_password,
                  s.expires_at, s.last_seen_at
           FROM user_sessions s JOIN users u ON u.id=s.user_id
           WHERE s.session_token=? AND s.status='Active' AND s.logout_at IS NULL""",
        (token_hash,),
    ).fetchone()
    if not row or int(row["id"]) != settings.owner_id or row["role"] != "Admin":
        raise PermissionError(
            "This assistant is restricted to its configured Admin account."
        )
    if not row["is_active"] or row["account_locked"] or row["must_change_password"]:
        raise PermissionError("Your account cannot access the assistant.")
    if (
        "admin" not in safe_role_permissions(row["role"])
        or not row["expires_at"]
        or _datetime(row["expires_at"]) <= utc_now()
    ):
        raise PermissionError("Please sign in again to use the assistant.")
    # This revision has no tenant model. Never silently read across a future tenant migration.
    tables = (
        "users",
        "purchase_requests",
        "payments",
        "purchase_orders",
        "vendors",
        "workflow_events",
        "approval_history",
        "receipt_records",
    )
    if is_postgres():
        columns = conn.execute(
            "SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() "
            "AND table_name IN ('users','purchase_requests','payments','purchase_orders','vendors',"
            "'workflow_events','approval_history','receipt_records')"
        ).fetchall()
        names = {str(r[0]) for r in columns}
    else:
        names = {
            name for table in tables for name in db.read_only_table_columns(conn, table)
        }
    if names & {"company_id", "tenant_id", "organization_id", "organisation_id"}:
        raise AssistantUnavailable(
            "Company-scoped data requires an assistant access adapter before use."
        )
    return Identity(int(row["id"]), settings.workspace, token_hash)


def can_open(session_state) -> bool:
    try:
        authorize(str(session_state.get("pf_session_token") or ""), Settings.load())
        return True
    except Exception:
        return False
