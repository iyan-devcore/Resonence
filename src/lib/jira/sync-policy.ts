/**
 * Pure decision rules for synchronisation. Kept free of I/O so the conflict
 * policy can be unit-tested exhaustively.
 *
 * Model: every task remembers
 *   - jiraUpdatedAt  : Jira's `updated` timestamp the last time we read/wrote it
 *   - localUpdatedAt : when a user last edited the task in this app
 *   - dirtyFields    : fields edited locally that have not been pushed yet
 *
 * Conflict rule: last writer wins, per field. A Jira change only overwrites a
 * locally-edited field when the Jira change is newer than the local edit.
 */

export interface SyncSnapshot {
  jiraUpdatedAt: Date | null;
  localUpdatedAt: Date;
  dirtyFields: string[];
}

export type InboundDecision =
  /** We have already seen this (or a newer) Jira version - ignore it. */
  | { action: "skip"; reason: "already_seen" }
  /** Apply every Jira field; local unpushed edits (if any) are older and dropped. */
  | { action: "apply_all"; discardedLocalFields: string[] }
  /** Apply Jira fields except the ones edited locally more recently. */
  | { action: "apply_non_dirty"; keptLocalFields: string[] };

export function decideInbound(
  remoteUpdatedAt: Date | null,
  task: SyncSnapshot,
): InboundDecision {
  if (
    remoteUpdatedAt &&
    task.jiraUpdatedAt &&
    remoteUpdatedAt.getTime() <= task.jiraUpdatedAt.getTime()
  ) {
    return { action: "skip", reason: "already_seen" };
  }

  if (task.dirtyFields.length === 0) {
    return { action: "apply_all", discardedLocalFields: [] };
  }

  // Unknown remote time is treated as "now" (i.e. newer than local edits).
  const remoteTime = remoteUpdatedAt?.getTime() ?? Number.POSITIVE_INFINITY;

  if (remoteTime > task.localUpdatedAt.getTime()) {
    return { action: "apply_all", discardedLocalFields: [...task.dirtyFields] };
  }

  return { action: "apply_non_dirty", keptLocalFields: [...task.dirtyFields] };
}

// ---------------------------------------------------------------------------
// Retries
// ---------------------------------------------------------------------------

/** HTTP statuses worth retrying (0 = network failure / timeout). */
export function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

/**
 * Exponential backoff with +/-20% jitter.
 * attempt is 1-based: attempt 1 -> ~baseMs, attempt 2 -> ~2*baseMs, ...
 */
export function computeBackoffMs(
  attempt: number,
  {
    baseMs = 1_000,
    maxMs = 30_000,
    random = Math.random,
  }: { baseMs?: number; maxMs?: number; random?: () => number } = {},
): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jitter = exponential * 0.2 * (random() * 2 - 1);
  return Math.max(0, Math.round(exponential + jitter));
}

/** Outbox job retry schedule: 30s, 1m, 2m, 4m, 8m ... capped at 30m. */
export function jobRetryDelayMs(attempt: number, random = Math.random): number {
  return computeBackoffMs(attempt, {
    baseMs: 30_000,
    maxMs: 30 * 60_000,
    random,
  });
}

/**
 * Parses a `Retry-After` header (delta-seconds or HTTP date) into milliseconds.
 * Returns null when absent/unparseable.
 */
export function parseRetryAfterMs(
  header: string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - now.getTime());
}
