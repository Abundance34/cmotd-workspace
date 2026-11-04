import { authorize, scope } from "./access";
import { Records, dates } from "./records";
import { reserve, finish, type Audit } from "./state";
import { AssistantError, mask, submissionSchema, validateAnswer, type Database, type Settings, type Result } from "./contracts";

export type ModelRunner = (input: string, records: Records, config: Settings, signal: AbortSignal) => Promise<{ answer: unknown; tokens: number }>;
export async function submit(database: Database, hash: string, config: Settings, input: unknown, audit: Audit, modelRunner?: ModelRunner): Promise<Result> {
  const request = submissionSchema.parse(input);
  const identity = await database.transaction(true, tx => authorize(tx, hash, config));
  if (request.mode === "ai" && (!request.question || !config.apiKey)) throw new AssistantError("AI answers need a server-side OPENAI_API_KEY. Verified record views are available below.");
  if (request.mode === "history" && !request.requestId) throw new AssistantError("Enter a request ID.", 400);
  if (request.mode === "spending") {
    if (!request.spending) throw new AssistantError("Enter a reporting period.", 400);
    dates(request.spending.startDate, request.spending.endDate);
  }
  await reserve(database, identity, config, request.runId, request.mode, audit);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  const records = new Records(database, hash, config, controller.signal);
  const result: Result = { evidence: [], mode: request.mode, scope: scope(identity) };
  let tokens = 0; let outcome: "Completed" | "Failed" = "Failed";
  try {
    if (request.mode === "ai") {
      const run = modelRunner ?? (await import("./model")).runModel;
      const modelInput = JSON.stringify({ currentDate: new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date()), timezone: "Africa/Lagos",
        question: mask(request.question), previousUserQuestionsForReferenceOnly: (request.previousQuestions ?? []).map(q => mask(q)) });
      const output = await run(modelInput, records, config, controller.signal);
      tokens = Math.max(0, Math.trunc(output.tokens || 0));
      result.answer = validateAnswer(output.answer, records.evidence);
    } else if (request.mode === "attention") { await records.pending(); await records.receipts(); }
    else if (request.mode === "history") await records.history(request.requestId!);
    else if (request.mode === "spending") await records.spending(request.spending!);
    else await records.receipts();
    await database.transaction(true, tx => authorize(tx, hash, config));
    controller.signal.throwIfAborted();
    result.evidence = records.evidence;
    outcome = "Completed";
  } catch {
    result.answer = undefined;
    result.evidence = [];
    result.error = "The assistant could not finish. Procurement remains available. Submit a new request to retry.";
  } finally {
    clearTimeout(timeout);
    try { await finish(database, identity, request.runId, outcome, records.calls, tokens, audit); }
    catch { result.answer = undefined; result.evidence = []; result.error = "The audit could not be finalized. This submission will not be retried automatically."; }
  }
  // Never return even cached evidence to a revoked account.
  await database.transaction(true, tx => authorize(tx, hash, config));
  return result;
}
