import "server-only";

import { env } from "@/lib/env";

export interface JiraConfig {
  baseUrl: string;
  email: string;
  apiToken: string;
  defaultProjectKey: string;
}

export class JiraNotConfiguredError extends Error {
  constructor() {
    super(
      `Jira is not configured. Set ${getMissingJiraVars().join(", ")} in the server environment.`,
    );
    this.name = "JiraNotConfiguredError";
  }
}

export function getMissingJiraVars(): string[] {
  const missing: string[] = [];
  if (!env.JIRA_BASE_URL) missing.push("JIRA_BASE_URL");
  if (!env.JIRA_EMAIL) missing.push("JIRA_EMAIL");
  if (!env.JIRA_API_TOKEN) missing.push("JIRA_API_TOKEN");
  return missing;
}

export function getJiraConfig(): JiraConfig | null {
  if (!env.JIRA_BASE_URL || !env.JIRA_EMAIL || !env.JIRA_API_TOKEN) return null;
  return {
    baseUrl: env.JIRA_BASE_URL.replace(/\/+$/, ""),
    email: env.JIRA_EMAIL,
    apiToken: env.JIRA_API_TOKEN,
    defaultProjectKey: env.JIRA_PROJECT_KEY,
  };
}

export function requireJiraConfig(): JiraConfig {
  const config = getJiraConfig();
  if (!config) throw new JiraNotConfiguredError();
  return config;
}

export function isJiraConfigured(): boolean {
  return getJiraConfig() !== null;
}

/** Browser link to an issue (safe to expose: contains no credentials). */
export function jiraIssueUrl(issueKey: string): string | null {
  const config = getJiraConfig();
  return config ? `${config.baseUrl}/browse/${issueKey}` : null;
}

/** Jira project keys: uppercase letter followed by uppercase letters/digits/_ */
export const JIRA_PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,9}$/;
