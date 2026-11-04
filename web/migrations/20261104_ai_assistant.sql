-- Assistant-owned metadata only. No prompts, source records or procurement changes.
CREATE TABLE IF NOT EXISTS assistant_usage (
  workspace TEXT NOT NULL, user_id BIGINT NOT NULL, usage_day DATE NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(workspace,user_id,usage_day)
);
CREATE TABLE IF NOT EXISTS assistant_runs (
  workspace TEXT NOT NULL, user_id BIGINT NOT NULL, run_id UUID NOT NULL,
  session_hash TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ,
  tool_calls INTEGER NOT NULL DEFAULT 0, model_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(workspace,user_id,run_id)
);
CREATE INDEX IF NOT EXISTS assistant_runs_active ON assistant_runs(workspace,user_id,status,started_at);
