"""Opt-in PostgreSQL integration: creates/drops a NEW database on localhost only.

CI supplies a disposable PostgreSQL 16 service. Never point this at production.
"""

import hashlib
import json
import os
from datetime import timedelta
from uuid import uuid4

import pytest


def test_postgres_assistant_reads_and_audit(monkeypatch):
    dsn = os.getenv("PROCUREFLOW_AI_TEST_POSTGRES_URL")
    if not dsn:
        pytest.skip(
            "Set PROCUREFLOW_AI_TEST_POSTGRES_URL to a disposable localhost PostgreSQL server."
        )
    import psycopg
    from psycopg import sql
    from psycopg.conninfo import conninfo_to_dict, make_conninfo
    from core import db, db_backend
    from core.postgres_schema import apply_postgres_migrations
    from services.ai_assistant.access import (
        Settings,
        authorize,
        utc_now,
        read_connection,
    )
    from services.ai_assistant.data import Records
    from services.ai_assistant import state

    info = conninfo_to_dict(dsn)
    assert info.get("host") in {
        "127.0.0.1",
        "localhost",
        "::1",
    }, "Integration tests require an explicit localhost test server."
    name = "pf_ai_test_" + uuid4().hex
    admin = psycopg.connect(dsn, autocommit=True)
    admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    try:
        db_backend.close_postgres_pool()
        monkeypatch.setenv("PROCUREFLOW_DATABASE_BACKEND", "postgresql")
        monkeypatch.setenv("PROCUREFLOW_DATABASE_URL", make_conninfo(dsn, dbname=name))
        monkeypatch.setenv("PROCUREFLOW_AUDIT_SIGNING_KEY", "isolated-test-signing-key")
        # All existing migrations, plus the assistant metadata migration.
        apply_postgres_migrations()
        db.run_query(
            "INSERT INTO roles(name,description,created_at) VALUES('Admin','Test',CURRENT_TIMESTAMP) ON CONFLICT DO NOTHING"
        )
        uid = db.run_insert(
            "INSERT INTO users(username,full_name,password_hash,role,is_active,must_change_password,created_at) VALUES('assistant-test','Test Admin','not-a-login','Admin',1,0,?)",
            (db.now_iso(),),
        )
        token = "isolated-session"
        ts = db.now_iso()
        db.run_query(
            "INSERT INTO user_sessions(session_token,user_id,login_at,last_seen_at,status,expires_at,created_at,updated_at) VALUES(?,?,?,?,'Active',?,?,?)",
            (
                hashlib.sha256(token.encode()).hexdigest(),
                uid,
                ts,
                ts,
                (utc_now() + timedelta(hours=1)).isoformat(),
                ts,
                ts,
            ),
        )
        rid = db.run_insert(
            "INSERT INTO purchase_requests(request_no,requested_by,request_date,department_project,status,estimated_amount,created_at,updated_at) VALUES('TEST',?,'2026-10-10','Operations','Paid',125,?,?)",
            (uid, ts, ts),
        )
        pid = db.run_insert(
            "INSERT INTO payments(payment_no,request_id,amount,currency,status,payment_date,created_at) VALUES('PAY-TEST',?,125,'NGN','Paid','2026-10-12',?)",
            (rid, ts),
        )
        settings = Settings(True, uid, "pg-test", "simulated", "test-key")
        identity = authorize(token, settings)
        records = Records(token, settings)
        assert (
            json.loads(records.pending_requests())["recorded_facts"][
                "pending_requests_count"
            ]
            == 0
        )
        assert json.loads(records.request_history(rid))["recorded_facts"]["found"]
        assert (
            json.loads(records.spending_summary("2026-10-01", "2026-10-31"))[
                "recorded_facts"
            ]["paid_spending_by_currency"][0]["amount"]
            == "125.00"
        )
        db.run_insert(
            "INSERT INTO payments(payment_no,amount,currency,status,payment_date,created_at) VALUES('STANDALONE',50,'NGN','Paid','2026-10-12',?)",
            (ts,),
        )
        assert (
            json.loads(records.missing_receipts())["recorded_facts"][
                "missing_payment_count"
            ]
            == 2
        )
        with read_connection() as c:
            assert c.execute("SHOW transaction_read_only").fetchone()[0] == "on"
            with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
                c.execute("UPDATE payments SET status='Approved'")
        state.ensure_schema()
        run_id = uuid4().hex
        assert state.reserve(identity, settings, run_id)
        assert not state.reserve(identity, settings, run_id)
        state.finish(identity, run_id, "Completed", records.calls, 0)
        state.finish(identity, run_id, "Completed", records.calls, 0)
        assert (
            db.run_query(
                "SELECT COUNT(*) FROM audit_events WHERE entity_type='AI Assistant'",
                fetch=True,
            )[0][0]
            == 2
        )
        assert (
            db.run_query("SELECT status FROM payments WHERE id=?", (pid,), fetch=True)[
                0
            ][0]
            == "Paid"
        )
        assert db.run_query("SELECT COUNT(*) FROM notifications", fetch=True)[0][0] == 0
    finally:
        db_backend.close_postgres_pool()
        admin.execute(
            sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name))
        )
        admin.close()
