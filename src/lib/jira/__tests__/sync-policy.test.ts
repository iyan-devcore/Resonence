import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  computeBackoffMs,
  decideInbound,
  isRetryableStatus,
  jobRetryDelayMs,
  parseRetryAfterMs,
} from "../sync-policy";

const at = (iso: string) => new Date(iso);

describe("decideInbound (conflict policy)", () => {
  const base = {
    jiraUpdatedAt: at("2026-11-21T10:00:00Z"),
    localUpdatedAt: at("2026-11-21T09:00:00Z"),
    dirtyFields: [] as string[],
  };

  it("skips a Jira version we have already seen (echo of our own push)", () => {
    assert.deepEqual(decideInbound(at("2026-11-21T10:00:00Z"), base), {
      action: "skip",
      reason: "already_seen",
    });
  });

  it("skips an older out-of-order delivery", () => {
    assert.equal(decideInbound(at("2026-11-21T09:59:00Z"), base).action, "skip");
  });

  it("applies everything when there are no local edits", () => {
    assert.deepEqual(decideInbound(at("2026-11-21T11:00:00Z"), base), {
      action: "apply_all",
      discardedLocalFields: [],
    });
  });

  it("Jira wins when its change is newer than the unpushed local edit", () => {
    const decision = decideInbound(at("2026-11-21T12:00:00Z"), {
      ...base,
      localUpdatedAt: at("2026-11-21T11:00:00Z"),
      dirtyFields: ["status"],
    });
    assert.deepEqual(decision, { action: "apply_all", discardedLocalFields: ["status"] });
  });

  it("keeps newer local edits and applies the other Jira fields", () => {
    const decision = decideInbound(at("2026-11-21T11:00:00Z"), {
      ...base,
      localUpdatedAt: at("2026-11-21T11:30:00Z"),
      dirtyFields: ["title", "priority"],
    });
    assert.deepEqual(decision, {
      action: "apply_non_dirty",
      keptLocalFields: ["title", "priority"],
    });
  });

  it("applies when we have never seen the issue", () => {
    assert.equal(
      decideInbound(at("2026-11-21T08:00:00Z"), { ...base, jiraUpdatedAt: null }).action,
      "apply_all",
    );
  });
});

describe("retry helpers", () => {
  it("classifies retryable statuses", () => {
    for (const s of [0, 408, 429, 500, 502, 503, 504]) assert.ok(isRetryableStatus(s), String(s));
    for (const s of [400, 401, 403, 404, 409, 422]) assert.ok(!isRetryableStatus(s), String(s));
  });

  it("grows exponentially, with bounded jitter, up to the cap", () => {
    const mid = () => 0.5; // zero jitter
    assert.equal(computeBackoffMs(1, { random: mid }), 1_000);
    assert.equal(computeBackoffMs(2, { random: mid }), 2_000);
    assert.equal(computeBackoffMs(3, { random: mid }), 4_000);
    assert.equal(computeBackoffMs(20, { random: mid }), 30_000);
    assert.equal(computeBackoffMs(1, { random: () => 0 }), 800);
    assert.equal(computeBackoffMs(1, { random: () => 0.9999999 }), 1_200);
  });

  it("spaces outbox retries from 30s to 30min", () => {
    assert.equal(jobRetryDelayMs(1, () => 0.5), 30_000);
    assert.equal(jobRetryDelayMs(2, () => 0.5), 60_000);
    assert.equal(jobRetryDelayMs(50, () => 0.5), 30 * 60_000);
  });

  it("parses Retry-After in seconds or as an HTTP date", () => {
    assert.equal(parseRetryAfterMs("5"), 5_000);
    assert.equal(parseRetryAfterMs(null), null);
    assert.equal(parseRetryAfterMs("soon"), null);
    const now = new Date("2026-11-21T10:00:00Z");
    assert.equal(parseRetryAfterMs("Sat, 21 Nov 2026 10:00:10 GMT", now), 10_000);
  });
});
