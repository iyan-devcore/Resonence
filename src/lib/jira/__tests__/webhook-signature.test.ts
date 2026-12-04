import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  computeWebhookSignature,
  safeEqual,
  verifyWebhookSignature,
} from "../webhook-signature";

const secret = "test-secret-0123456789";
const body = JSON.stringify({ webhookEvent: "jira:issue_updated", issue: { id: "1", key: "KAN-1" } });

describe("webhook signature", () => {
  it("accepts a correct HMAC-SHA256 signature", () => {
    assert.ok(verifyWebhookSignature(body, computeWebhookSignature(body, secret), secret));
  });

  it("accepts an upper-case algorithm prefix", () => {
    const sig = computeWebhookSignature(body, secret).replace("sha256=", "SHA256=");
    assert.ok(verifyWebhookSignature(body, sig, secret));
  });

  it("rejects a tampered body", () => {
    const sig = computeWebhookSignature(body, secret);
    assert.ok(!verifyWebhookSignature(body.replace("KAN-1", "KAN-2"), sig, secret));
  });

  it("rejects a signature made with another secret", () => {
    assert.ok(!verifyWebhookSignature(body, computeWebhookSignature(body, "other-secret-xyz"), secret));
  });

  it("rejects missing or malformed headers", () => {
    assert.ok(!verifyWebhookSignature(body, null, secret));
    assert.ok(!verifyWebhookSignature(body, "", secret));
    assert.ok(!verifyWebhookSignature(body, "sha1=abcdef", secret));
    assert.ok(!verifyWebhookSignature(body, "sha256=nothex", secret));
    assert.ok(!verifyWebhookSignature(body, "sha256=", secret));
  });

  it("compares tokens safely", () => {
    assert.ok(safeEqual("abc", "abc"));
    assert.ok(!safeEqual("abc", "abd"));
    assert.ok(!safeEqual("abc", "abcd"));
  });
});
