/**
 * Minimal shapes of the Jira Cloud REST API v3 responses we consume.
 * Only fields the integration reads are typed.
 */

export type JiraStatusCategoryKey = "new" | "indeterminate" | "done" | "undefined";

export interface JiraUser {
  accountId: string;
  displayName?: string;
  emailAddress?: string;
  active?: boolean;
  accountType?: string;
}

export interface JiraStatus {
  id?: string;
  name: string;
  statusCategory?: { key: JiraStatusCategoryKey; name?: string };
}

export interface JiraIssueType {
  id: string;
  name: string;
  subtask?: boolean;
  hierarchyLevel?: number;
}

/** Atlassian Document Format node (rich text). */
export interface AdfNode {
  type: string;
  text?: string;
  content?: AdfNode[];
  attrs?: Record<string, unknown>;
  marks?: unknown[];
  version?: number;
}

export interface JiraIssueFields {
  summary?: string;
  description?: AdfNode | null;
  status?: JiraStatus;
  priority?: { id?: string; name: string } | null;
  assignee?: JiraUser | null;
  duedate?: string | null;
  issuetype?: JiraIssueType;
  labels?: string[];
  created?: string;
  updated?: string;
  resolutiondate?: string | null;
  statuscategorychangedate?: string | null;
  project?: { id: string; key: string; name?: string };
}

export interface JiraIssue {
  id: string;
  key: string;
  self?: string;
  fields: JiraIssueFields;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
  description?: string;
  projectTypeKey?: string;
  style?: string; // "classic" (company-managed) | "next-gen" (team-managed)
  lead?: JiraUser;
  issueTypes?: JiraIssueType[];
  self?: string;
}

export interface JiraTransition {
  id: string;
  name: string;
  to: JiraStatus;
}

export interface JiraSearchResponse {
  issues: JiraIssue[];
  nextPageToken?: string;
  isLast?: boolean;
}

export interface JiraWebhookPayload {
  timestamp?: number;
  webhookEvent?: string;
  issue_event_type_name?: string;
  user?: JiraUser;
  issue?: JiraIssue;
}

/** Fields we request on every issue read. */
export const JIRA_ISSUE_FIELDS = [
  "summary",
  "description",
  "status",
  "priority",
  "assignee",
  "duedate",
  "issuetype",
  "labels",
  "created",
  "updated",
  "resolutiondate",
  "statuscategorychangedate",
  "project",
] as const;
