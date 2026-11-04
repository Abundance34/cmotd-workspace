import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifyActiveAuditSigningKey } from "@/lib/procureflow/security-check";
import { database, audit } from "@/lib/assistant/postgres";
import { authorize, sessionHash, scope } from "@/lib/assistant/access";
import { AssistantError, settings } from "@/lib/assistant/contracts";
import { submit } from "@/lib/assistant/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "Cache-Control": "no-store, private", "Vary": "Cookie" };
function failure(error: unknown) {
  return NextResponse.json({ error: error instanceof AssistantError ? error.message : error instanceof ZodError ? "Check the question, filters and request ID." : "The assistant is unavailable. Procurement remains available." },
    { status: error instanceof AssistantError ? error.status : error instanceof ZodError ? 400 : 503, headers });
}
async function hash() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? sessionHash(token) : "";
}
export async function GET() {
  try {
    const config = settings();
    const tokenHash = await hash();
    if (!config.enabled) throw new AssistantError("The assistant is switched off.", 404);
    if (!tokenHash) throw new AssistantError("Please sign in to use the assistant.", 401);
    const identity = await database.transaction(true, tx => authorize(tx, tokenHash, config));
    return NextResponse.json({ available: true, aiReady: Boolean(config.apiKey && config.model), scope: scope(identity), dailyLimit: config.dailyRuns }, { headers });
  } catch (e) { return failure(e); }
}
export async function POST(request: Request) {
  try {
    if (request.headers.get("origin") !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") throw new AssistantError("This request must come from your ProcureFlow page.", 403);
    if (!request.headers.get("content-type")?.startsWith("application/json")) throw new AssistantError("Use a JSON request.", 415);
    const config = settings(); const tokenHash = await hash();
    if (!config.enabled) throw new AssistantError("The assistant is switched off.", 404);
    if (!tokenHash) throw new AssistantError("Please sign in to use the assistant.", 401);
    await database.transaction(true, tx => authorize(tx, tokenHash, config));
    const reader = request.body?.getReader(); if (!reader) throw new AssistantError("A question or record view is required.", 400);
    let bytes = 0; const chunks: Uint8Array[] = [];
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      bytes += value.byteLength;
      if (bytes > 12000) { await reader.cancel(); throw new AssistantError("The request is too large.", 413); }
      chunks.push(value);
    }
    let input: unknown;
    try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new AssistantError("Invalid JSON request.", 400); }
    if (!await verifyActiveAuditSigningKey().catch(() => false)) throw new AssistantError("The assistant is unavailable while audit signing is unverified.");
    const result = await submit(database, tokenHash, config, input, audit);
    return NextResponse.json(result, { headers });
  } catch (e) { return failure(e); }
}
