-- Assistant metadata only; no procurement data changes.
BEGIN;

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

COMMIT;
