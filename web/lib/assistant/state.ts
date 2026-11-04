import { authorize } from "./access";
import { AssistantError, type Database, type Query, type Settings, type Identity } from "./contracts";
export type Audit = (tx: Query, identity: Identity, runId: string, event: string, metadata: Record<string, any>) => Promise<void>;

export async function reserve(database: Database, identity: Identity, config: Settings, runId: string, mode: string, audit: Audit) {
  await database.transaction(false, async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`pf:assistant:${identity.workspace}:${identity.userId}`]);
    await authorize(tx, identity.sessionHash, config);
    const duplicate = await tx.query("SELECT 1 FROM assistant_runs WHERE workspace=$1 AND user_id=$2 AND run_id=$3", [identity.workspace, identity.userId, runId]);
    if (duplicate.length) throw new AssistantError("This submission was already accepted and will not run again. Submit a new question to refresh.", 409);
    const active = await tx.query("SELECT 1 FROM assistant_runs WHERE workspace=$1 AND user_id=$2 AND status='Running' AND started_at>NOW()-INTERVAL '90 seconds'", [identity.workspace, identity.userId]);
    if (active.length) throw new AssistantError("An assistant request is already running. Wait for it to finish.", 429);
    await tx.query("INSERT INTO assistant_usage(workspace,user_id,usage_day,runs) VALUES($1,$2,(NOW() AT TIME ZONE 'UTC')::date,0) ON CONFLICT DO NOTHING", [identity.workspace, identity.userId]);
    const [usage] = await tx.query("SELECT runs FROM assistant_usage WHERE workspace=$1 AND user_id=$2 AND usage_day=(NOW() AT TIME ZONE 'UTC')::date", [identity.workspace, identity.userId]);
    if (usage.runs >= config.dailyRuns) throw new AssistantError("Daily assistant limit reached. It resets at midnight UTC.", 429);
    await tx.query("UPDATE assistant_usage SET runs=runs+1 WHERE workspace=$1 AND user_id=$2 AND usage_day=(NOW() AT TIME ZONE 'UTC')::date", [identity.workspace, identity.userId]);
    await tx.query("INSERT INTO assistant_runs(workspace,user_id,run_id,session_hash,mode,status) VALUES($1,$2,$3,$4,$5,'Running')", [identity.workspace, identity.userId, runId, identity.sessionHash, mode]);
    await audit(tx, identity, runId, "AI_ASSISTANT_STARTED", { mode });
  });
}
export async function finish(database: Database, identity: Identity, runId: string, status: "Completed" | "Failed", calls: number, tokens: number, audit: Audit) {
  await database.transaction(false, async tx => {
    const [row] = await tx.query("SELECT status FROM assistant_runs WHERE workspace=$1 AND user_id=$2 AND run_id=$3 AND session_hash=$4 FOR UPDATE", [identity.workspace, identity.userId, runId, identity.sessionHash]);
    if (!row || row.status !== "Running") return;
    await tx.query("UPDATE assistant_runs SET status=$1,finished_at=NOW(),tool_calls=$2,model_tokens=$3 WHERE workspace=$4 AND user_id=$5 AND run_id=$6", [status, calls, tokens, identity.workspace, identity.userId, runId]);
    await audit(tx, identity, runId, "AI_ASSISTANT_FINISHED", { result: status, toolCalls: calls, modelTokens: tokens });
  });
}
