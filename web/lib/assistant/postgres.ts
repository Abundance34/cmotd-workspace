import "server-only";
import { db } from "../db";
import type { Database, Query, Identity } from "./contracts";
import { appendAuditEvent } from "../procureflow/audit";

function adapter(sql: any): Query {
  return { query: (text, params = []) => sql.unsafe(text, params) };
}
export const database: Database = {
  query: (text, params = []) => db().unsafe(text, params as any[]),
  transaction: (readOnly, action) => db().begin(readOnly ? "isolation level repeatable read read only" : "", async tx => {
    await tx`SET LOCAL statement_timeout = '5000ms'`;
    await tx`SET LOCAL lock_timeout = '5000ms'`;
    return action(adapter(tx));
  }) as any,
};
// Uses the application's signed, serialized v2 evidence ledger. No conversation content.
export async function audit(tx: Query, identity: Identity, runId: string, event: string, metadata: Record<string, any>) {
  // Audit implementation needs the existing tagged-template transaction API.
  const tagged: any = (parts: TemplateStringsArray, ...values: any[]) => {
    const params: unknown[] = [];
    const text = parts.reduce((s, part, i) => {
      if (i === 0) return part;
      const value = values[i - 1]; params.push(value?.__assistantJson ? JSON.stringify(value.value) : value);
      return `${s}$${params.length}${part}`;
    }, "");
    return tx.query(text, params);
  };
  tagged.json = (value: unknown) => ({ __assistantJson: true, value });
  await appendAuditEvent(tagged, {
    action: event, entityType: "AI Assistant", entityId: runId, actorUserId: identity.userId,
    actorUsername: identity.username, actorRole: "Admin", source: "nextjs-ai-assistant",
    metadata: { workspace: identity.workspace, ...metadata },
  });
}
