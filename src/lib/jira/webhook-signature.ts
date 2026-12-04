import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verifies a Jira Cloud webhook delivery.
 *
 * Jira admin webhooks configured with a secret send
 *   X-Hub-Signature: sha256=<hex HMAC-SHA256 of the raw body>
 *
 * The HMAC is computed over the exact raw request body, so callers must pass
 * the body text before any JSON parsing.
 */
export function computeWebhookSignature(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
}

export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  if (!signatureHeader) return false;

  const [algorithm, provided] = signatureHeader.trim().split("=", 2);
  if (algorithm?.toLowerCase() !== "sha256" || !provided) return false;

  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();

  let providedBuffer: Buffer;
  try {
    providedBuffer = Buffer.from(provided, "hex");
  } catch {
    return false;
  }

  if (providedBuffer.length !== expected.length) return false;
  return timingSafeEqual(providedBuffer, expected);
}

/** Constant-time string comparison for shared-secret tokens. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
