import { z } from "zod";

export class AssistantError extends Error {
  constructor(message: string, public status = 503) { super(message); }
}
export type Row = Record<string, any>;
export interface Query { query(text: string, params?: unknown[]): Promise<Row[]> }
export interface Database extends Query {
  transaction<T>(readOnly: boolean, action: (tx: Query) => Promise<T>): Promise<T>;
}
export type Settings = { enabled: boolean; ownerId: number; workspace: string; model: string; apiKey: string; dailyRuns: number };
export type Identity = { userId: number; username: string; sessionHash: string; workspace: string };
export type Evidence = { id: string; tool: string; period: string; retrievedAt: string; facts: Row };
const item = z.object({ text: z.string().max(3000), evidenceIds: z.array(z.string()).max(5) });
export const answerSchema = z.object({
  summary: z.array(item).max(8), interpretations: z.array(item).max(5),
  drafts: z.array(item).max(3), limitations: z.array(z.string().max(1000)).max(8),
});
export type Answer = z.infer<typeof answerSchema>;
export const spendingSchema = z.object({
  startDate: z.string().max(10), endDate: z.string().max(10),
  department: z.string().trim().min(1).max(100).nullable(),
  vendorId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  requestStatus: z.string().max(80).nullable(),
});
export type SpendingInput = z.infer<typeof spendingSchema>;
export const submissionSchema = z.object({
  runId: z.string().uuid(), mode: z.enum(["ai", "attention", "history", "spending", "receipts"]),
  question: z.string().trim().max(2000).optional(), requestId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  spending: spendingSchema.optional(), previousQuestions: z.array(z.string().max(2000)).max(2).optional(),
}).strict();
export type Submission = z.infer<typeof submissionSchema>;
export type Result = { evidence: Evidence[]; answer?: Answer; error?: string; mode: string; scope: string };

export function settings(env = process.env): Settings {
  return {
    enabled: env.PROCUREFLOW_AI_ENABLED === "1", ownerId: Number(env.PROCUREFLOW_AI_OWNER_USER_ID || 0),
    workspace: env.PROCUREFLOW_AI_WORKSPACE_ID || "", model: env.PROCUREFLOW_AI_MODEL || "gpt-4.1-mini",
    apiKey: env.OPENAI_API_KEY || "", dailyRuns: Math.min(100, Math.max(1, Number(env.PROCUREFLOW_AI_DAILY_RUNS || 20) || 20)),
  };
}
export function mask(value: unknown, limit = 2000) {
  return String(value ?? "").slice(0, limit)
    .replace(/\b(?:sk-|sess-)[\w-]{8,}/gi, "[credential removed]")
    .replace(/\b(?:password|api[_ -]?key|secret|authorization|token)\s*[:=]\s*\S+/gi, "[credential removed]")
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[email removed]")
    .replace(/(?<!\w)\+?\d[\d ()-]{8,}\d(?!\w)/g, (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "[number removed]")
    .replace(/https?:\/\/\S+/gi, "[link removed]")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
}
export function providerEvidence(value: any): any {
  if (Array.isArray(value)) return value.map(providerEvidence);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k,
    ["department", "vendor", "recordReference", "event", "action"].includes(k) && typeof v !== "object"
      ? "[label available in local evidence]" : providerEvidence(v)]));
  return value;
}
export function validateAnswer(value: unknown, evidence: Evidence[]): Answer {
  const answer = answerSchema.parse(value);
  const ids = new Set(evidence.map(e => e.id));
  for (const item of [...answer.summary, ...answer.interpretations, ...answer.drafts]) {
    if (!item.evidenceIds.length || item.evidenceIds.some(id => !ids.has(id))) throw new AssistantError("The answer could not be linked to retrieved records. Try a narrower question.");
    item.text = mask(item.text, 3000);
  }
  answer.limitations = answer.limitations.map(t => mask(t, 1000));
  return answer;
}
