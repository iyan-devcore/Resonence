import "server-only";

import { jiraRequest } from "./client";
import { getJiraConfig, requireJiraConfig } from "./config";
import {
  JIRA_ISSUE_FIELDS,
  type JiraIssue,
  type JiraProject,
  type JiraSearchResponse,
  type JiraTransition,
  type JiraUser,
} from "./types";

/**
 * Typed operations on the Jira Cloud REST API v3.
 */

const META_TTL_MS = 10 * 60_000;
const projectCache = new Map<string, { value: JiraProject; expires: number }>();
const createFieldCache = new Map<string, { value: Set<string>; expires: number }>();

export interface JiraServerInfo {
  baseUrl: string;
  version?: string;
  deploymentType?: string;
  serverTitle?: string;
}

export async function getMyself(): Promise<JiraUser> {
  return jiraRequest<JiraUser>("GET", "/myself");
}

export async function getServerInfo(): Promise<JiraServerInfo> {
  return jiraRequest<JiraServerInfo>("GET", "/serverInfo");
}

export async function getProject(
  projectKey: string,
  { fresh = false }: { fresh?: boolean } = {},
): Promise<JiraProject> {
  const cached = projectCache.get(projectKey);
  if (!fresh && cached && cached.expires > Date.now()) return cached.value;

  const project = await jiraRequest<JiraProject>(
    "GET",
    `/project/${encodeURIComponent(projectKey)}`,
    { query: { expand: "description,lead,issueTypes" } },
  );
  projectCache.set(projectKey, { value: project, expires: Date.now() + META_TTL_MS });
  return project;
}

/** One page of a JQL search (enhanced search endpoint, token paginated). */
export async function searchIssues(
  jql: string,
  {
    maxResults = 100,
    nextPageToken,
    fields = [...JIRA_ISSUE_FIELDS],
  }: { maxResults?: number; nextPageToken?: string; fields?: string[] } = {},
): Promise<JiraSearchResponse> {
  return jiraRequest<JiraSearchResponse>("POST", "/search/jql", {
    body: { jql, maxResults, fields, ...(nextPageToken ? { nextPageToken } : {}) },
  });
}

/** Iterates every page of a JQL search. Stops after `maxIssues` as a safety net. */
export async function* searchAllIssues(
  jql: string,
  { maxIssues = 10_000 }: { maxIssues?: number } = {},
): AsyncGenerator<JiraIssue> {
  let nextPageToken: string | undefined;
  let seen = 0;
  do {
    const page = await searchIssues(jql, { nextPageToken });
    for (const issue of page.issues ?? []) {
      yield issue;
      seen += 1;
      if (seen >= maxIssues) return;
    }
    nextPageToken = page.isLast ? undefined : page.nextPageToken;
  } while (nextPageToken);
}

export async function getIssue(issueIdOrKey: string): Promise<JiraIssue> {
  return jiraRequest<JiraIssue>("GET", `/issue/${encodeURIComponent(issueIdOrKey)}`, {
    query: { fields: JIRA_ISSUE_FIELDS.join(",") },
  });
}

export async function createIssue(
  fields: Record<string, unknown>,
  update?: Record<string, unknown>,
): Promise<{ id: string; key: string }> {
  return jiraRequest<{ id: string; key: string }>("POST", "/issue", {
    body: { fields, ...(update ? { update } : {}) },
    // A retried POST could create a duplicate; the caller handles recovery
    // through the idempotency label instead of blind HTTP retries.
    maxRetries: 0,
  });
}

export async function updateIssue(
  issueIdOrKey: string,
  fields: Record<string, unknown>,
  update?: Record<string, unknown>,
): Promise<void> {
  await jiraRequest<void>("PUT", `/issue/${encodeURIComponent(issueIdOrKey)}`, {
    body: {
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      ...(update && Object.keys(update).length > 0 ? { update } : {}),
    },
  });
}

export async function getTransitions(issueIdOrKey: string): Promise<JiraTransition[]> {
  const res = await jiraRequest<{ transitions: JiraTransition[] }>(
    "GET",
    `/issue/${encodeURIComponent(issueIdOrKey)}/transitions`,
  );
  return res.transitions ?? [];
}

export async function transitionIssue(
  issueIdOrKey: string,
  transitionId: string,
): Promise<void> {
  await jiraRequest<void>(
    "POST",
    `/issue/${encodeURIComponent(issueIdOrKey)}/transitions`,
    { body: { transition: { id: transitionId } } },
  );
}

/** Field ids available on the create screen of an issue type (cached). */
export async function getCreateFieldIds(
  projectKey: string,
  issueTypeId: string,
): Promise<Set<string>> {
  const cacheKey = `${projectKey}:${issueTypeId}`;
  const cached = createFieldCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.value;

  const res = await jiraRequest<{
    fields?: Array<{ fieldId: string }>;
    results?: Array<{ fieldId: string }>;
    values?: Array<{ fieldId: string }>;
  }>(
    "GET",
    `/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes/${encodeURIComponent(issueTypeId)}`,
    { query: { maxResults: 200 } },
  );
  const list = res.fields ?? res.results ?? res.values ?? [];
  const value = new Set(list.map((f) => f.fieldId));
  createFieldCache.set(cacheKey, { value, expires: Date.now() + META_TTL_MS });
  return value;
}

export async function findAssignableUsers(
  projectKey: string,
  query: string,
): Promise<JiraUser[]> {
  return jiraRequest<JiraUser[]>("GET", "/user/assignable/search", {
    query: { project: projectKey, query, maxResults: 50 },
  });
}

export interface ConnectionCheck {
  ok: boolean;
  baseUrl: string | null;
  account: { accountId: string; displayName?: string; emailAddress?: string } | null;
  server: JiraServerInfo | null;
  project: { id: string; key: string; name: string; style?: string } | null;
  error: string | null;
}

/** Verifies credentials, site reachability and access to the project. */
export async function checkConnection(projectKey?: string): Promise<ConnectionCheck> {
  const config = getJiraConfig();
  const result: ConnectionCheck = {
    ok: false,
    baseUrl: config?.baseUrl ?? null,
    account: null,
    server: null,
    project: null,
    error: null,
  };

  try {
    requireJiraConfig();
    const [me, server] = await Promise.all([getMyself(), getServerInfo()]);
    result.account = {
      accountId: me.accountId,
      displayName: me.displayName,
      emailAddress: me.emailAddress,
    };
    result.server = server;

    const key = projectKey ?? config!.defaultProjectKey;
    const project = await getProject(key, { fresh: true });
    result.project = {
      id: project.id,
      key: project.key,
      name: project.name,
      style: project.style,
    };
    result.ok = true;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }

  return result;
}

export function clearJiraMetadataCache(): void {
  projectCache.clear();
  createFieldCache.clear();
}
