import { createHash } from "node:crypto";

import { env } from "@/lib/env";
import { handleJiraWebhook } from "@/lib/jira/sync";
import { safeEqual, verifyWebhookSignature } from "@/lib/jira/webhook-signature";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1_000_000;

/**
 * Receives Jira Cloud webhooks (issue created / updated / deleted).
 *
 * Authentication (one of):
 *  1. X-Hub-Signature: sha256=<HMAC of body with JIRA_WEBHOOK_SECRET>  (preferred;
 *     set the same value as the webhook "Secret" in Jira)
 *  2. ?secret=<JIRA_WEBHOOK_SECRET> in the webhook URL (fallback for setups
 *     that cannot send a signature; the secret then appears in URLs/logs)
 */
export async function POST(request: Request) {
  const secret = env.JIRA_WEBHOOK_SECRET;
  if (!secret) {
    return Response.json({ error: "Webhook secret is not configured" }, { status: 503 });
  }

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) {
    return Response.json({ error: "Payload too large" }, { status: 413 });
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return Response.json({ error: "Payload too large" }, { status: 413 });
  }

  const signature = request.headers.get("x-hub-signature");
  const token = new URL(request.url).searchParams.get("secret");
  const authenticated = signature
    ? verifyWebhookSignature(raw, signature, secret)
    : token
      ? safeEqual(token, secret)
      : false;

  if (!authenticated) {
    console.warn("[jira] rejected webhook with missing/invalid signature");
    return Response.json({ error: "Invalid signature" }, { status: 401 });
  }

  let payload: Parameters<typeof handleJiraWebhook>[1];
  try {
    payload = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Jira reuses this identifier when it retries a delivery
  const deliveryId =
    request.headers.get("x-atlassian-webhook-identifier") ??
    createHash("sha256").update(raw).digest("hex");

  try {
    const outcome = await handleJiraWebhook(deliveryId, payload);
    return Response.json({ ok: true, outcome });
  } catch (error) {
    console.error("[jira] webhook processing failed", error);
    // 5xx so Jira retries; the scheduled reconcile is the further fallback
    return Response.json({ error: "Processing failed" }, { status: 503 });
  }
}
