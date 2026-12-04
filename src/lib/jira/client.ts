import "server-only";

import { requireJiraConfig } from "./config";
import {
  computeBackoffMs,
  isRetryableStatus,
  parseRetryAfterMs,
} from "./sync-policy";

/**
 * Low-level Jira Cloud REST v3 client.
 *
 * - Credentials never leave the server (Basic auth with email + API token).
 * - Retries 429 / 5xx / network errors with exponential backoff and honours
 *   `Retry-After`. A 429 pauses *all* outgoing requests from this process.
 * - Caps concurrent requests to stay well inside Jira's rate limits.
 * - Times out each attempt.
 */

export class JiraApiError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  readonly messages: string[];
  readonly fieldErrors: Record<string, string>;
  readonly retryAfterMs: number | null;

  constructor(init: {
    status: number;
    method: string;
    path: string;
    messages?: string[];
    fieldErrors?: Record<string, string>;
    retryAfterMs?: number | null;
    cause?: unknown;
  }) {
    const detail = [
      ...(init.messages ?? []),
      ...Object.entries(init.fieldErrors ?? {}).map(([k, v]) => `${k}: ${v}`),
    ].join("; ");
    super(
      `Jira ${init.method} ${init.path} failed (${init.status === 0 ? "network error" : init.status})${detail ? `: ${detail}` : ""}`,
      { cause: init.cause },
    );
    this.name = "JiraApiError";
    this.status = init.status;
    this.retryable = isRetryableStatus(init.status);
    this.messages = init.messages ?? [];
    this.fieldErrors = init.fieldErrors ?? {};
    this.retryAfterMs = init.retryAfterMs ?? null;
  }
}

class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active += 1;
  }

  release(): void {
    this.active -= 1;
    this.queue.shift()?.();
  }
}

const MAX_CONCURRENT_REQUESTS = 4;
const MAX_RETRY_WAIT_MS = 60_000;

const globalForJira = globalThis as unknown as {
  jiraLimiter?: Semaphore;
  jiraPausedUntil?: number;
};
const limiter = (globalForJira.jiraLimiter ??= new Semaphore(MAX_CONCURRENT_REQUESTS));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface JiraRequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** Retries after the first attempt (default 3). */
  maxRetries?: number;
  timeoutMs?: number;
}

function parseErrorBody(text: string): {
  messages: string[];
  fieldErrors: Record<string, string>;
} {
  try {
    const json = JSON.parse(text) as {
      errorMessages?: string[];
      errors?: Record<string, string>;
      message?: string;
    };
    const messages = [...(json.errorMessages ?? [])];
    if (json.message) messages.push(json.message);
    return { messages, fieldErrors: json.errors ?? {} };
  } catch {
    return { messages: text ? [text.slice(0, 300)] : [], fieldErrors: {} };
  }
}

export async function jiraRequest<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  { query, body, maxRetries = 3, timeoutMs = 15_000 }: JiraRequestOptions = {},
): Promise<T> {
  const config = requireJiraConfig();

  const url = new URL(`/rest/api/3${path}`, config.baseUrl);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }

  const headers: Record<string, string> = {
    Authorization: `Basic ${Buffer.from(`${config.email}:${config.apiToken}`).toString("base64")}`,
    Accept: "application/json",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  for (let attempt = 0; ; attempt += 1) {
    // Respect a global pause set by a previous 429
    const pausedFor = (globalForJira.jiraPausedUntil ?? 0) - Date.now();
    if (pausedFor > 0) await sleep(pausedFor);

    let response: Response | null = null;
    let networkError: unknown = null;

    await limiter.acquire();
    try {
      response = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
    } catch (error) {
      networkError = error;
    } finally {
      limiter.release();
    }

    if (response?.ok) {
      if (response.status === 204) return undefined as T;
      const text = await response.text();
      return (text ? JSON.parse(text) : undefined) as T;
    }

    const status = response?.status ?? 0;
    const retryAfterMs = parseRetryAfterMs(response?.headers.get("retry-after"));
    const { messages, fieldErrors } = response
      ? parseErrorBody(await response.text().catch(() => ""))
      : {
          messages: [networkError instanceof Error ? networkError.message : "Request failed"],
          fieldErrors: {},
        };

    if (status === 429) {
      const pause = Math.min(retryAfterMs ?? computeBackoffMs(attempt + 1), MAX_RETRY_WAIT_MS);
      globalForJira.jiraPausedUntil = Date.now() + pause;
    }

    if (isRetryableStatus(status) && attempt < maxRetries) {
      const wait = Math.min(
        retryAfterMs ?? computeBackoffMs(attempt + 1),
        MAX_RETRY_WAIT_MS,
      );
      await sleep(wait);
      continue;
    }

    throw new JiraApiError({
      status,
      method,
      path,
      messages,
      fieldErrors,
      retryAfterMs,
      cause: networkError ?? undefined,
    });
  }
}
