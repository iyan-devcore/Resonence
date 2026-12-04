/**
 * Pure mapping between application tasks and Jira issues.
 * No I/O here, so everything in this file is unit-tested.
 */
import type {
  TaskPriority,
  TaskStatus,
  TaskType,
} from "@/generated/prisma/client";

import type {
  AdfNode,
  JiraIssue,
  JiraIssueType,
  JiraStatus,
  JiraTransition,
} from "./types";

/** Task fields that are synchronised with Jira. */
export const SYNCABLE_FIELDS = [
  "title",
  "description",
  "status",
  "priority",
  "assigneeId",
  "dueDate",
] as const;

export type SyncableField = (typeof SYNCABLE_FIELDS)[number];

export function isSyncableField(value: string): value is SyncableField {
  return (SYNCABLE_FIELDS as readonly string[]).includes(value);
}

/** Label used for Jira-side "blocked" flag (Jira has no default Blocked status). */
export const BLOCKED_LABEL = "blocked";

/**
 * Label stamped on issues created by this app. It is the idempotency key that
 * prevents a duplicate issue when a create succeeded in Jira but the response
 * was lost before we could store the issue key.
 */
export function idempotencyLabel(taskId: string): string {
  return `resonance-${taskId}`;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** Parses Jira timestamps such as `2026-11-21T10:15:30.123+0530`. */
export function parseJiraDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  // Jira omits the colon in the offset (+0530); ECMAScript requires +05:30.
  const normalised = value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const date = new Date(normalised);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Jira `duedate` (YYYY-MM-DD) -> Date at 00:00 UTC. */
export function parseJiraDueDate(value: string | null | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return new Date(`${value}T00:00:00.000Z`);
}

/** Date -> Jira `duedate` (YYYY-MM-DD, using the UTC calendar day). */
export function toJiraDueDate(date: Date | null | undefined): string | null {
  if (!date) return null;
  return date.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Atlassian Document Format (descriptions)
// ---------------------------------------------------------------------------

/** Plain text -> ADF document. Blank lines split paragraphs. */
export function textToAdf(text: string | null | undefined): AdfNode | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;

  const paragraphs = trimmed.split(/\n\s*\n/);

  return {
    type: "doc",
    version: 1,
    content: paragraphs.map((paragraph) => {
      const lines = paragraph.split("\n");
      const content: AdfNode[] = [];
      lines.forEach((line, index) => {
        if (index > 0) content.push({ type: "hardBreak" });
        // ADF rejects empty text nodes
        if (line.length > 0) content.push({ type: "text", text: line });
      });
      return { type: "paragraph", content };
    }),
  };
}

const BLOCK_NODES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "listItem",
  "panel",
  "rule",
  "tableRow",
  "mediaSingle",
]);

/** ADF document -> plain text (lossy: formatting is dropped). */
export function adfToText(node: AdfNode | null | undefined): string {
  if (!node) return "";

  const parts: string[] = [];

  const walk = (current: AdfNode) => {
    switch (current.type) {
      case "text":
        parts.push(current.text ?? "");
        return;
      case "hardBreak":
        parts.push("\n");
        return;
      case "mention":
        parts.push(String(current.attrs?.text ?? "@user"));
        return;
      case "emoji":
        parts.push(String(current.attrs?.text ?? current.attrs?.shortName ?? ""));
        return;
      case "inlineCard":
      case "blockCard":
        parts.push(String(current.attrs?.url ?? ""));
        return;
      case "listItem":
        parts.push("- ");
        break;
    }

    current.content?.forEach(walk);

    if (BLOCK_NODES.has(current.type)) {
      parts.push(current.type === "listItem" ? "\n" : "\n\n");
    }
  };

  walk(node);

  return parts
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

const REVIEW_PATTERN = /review|qa|test|verif/i;
const BLOCKED_PATTERN = /block|imped|on hold/i;

export function mapJiraStatusToTask(
  status: JiraStatus | undefined,
  labels: string[] = [],
): TaskStatus {
  const category = status?.statusCategory?.key;
  const name = status?.name ?? "";

  if (category === "done") return "DONE";

  if (
    BLOCKED_PATTERN.test(name) ||
    labels.some((l) => l.toLowerCase() === BLOCKED_LABEL)
  ) {
    return "BLOCKED";
  }

  if (category === "indeterminate") {
    return REVIEW_PATTERN.test(name) ? "IN_REVIEW" : "IN_PROGRESS";
  }

  return "TODO";
}

/** The Jira status category a task status belongs to. */
export function taskStatusCategory(
  status: TaskStatus,
): "new" | "indeterminate" | "done" {
  switch (status) {
    case "TODO":
      return "new";
    case "DONE":
      return "done";
    default:
      return "indeterminate";
  }
}

/**
 * Picks the workflow transition that moves an issue to the target status.
 * Prefers a transition whose destination name matches (e.g. "In Review",
 * "Blocked"), then any transition into the right status category.
 */
export function pickTransition(
  transitions: JiraTransition[],
  target: TaskStatus,
): JiraTransition | null {
  const category = taskStatusCategory(target);
  const inCategory = transitions.filter(
    (t) => t.to.statusCategory?.key === category,
  );

  const namePattern =
    target === "IN_REVIEW"
      ? REVIEW_PATTERN
      : target === "BLOCKED"
        ? BLOCKED_PATTERN
        : null;

  if (namePattern) {
    const named = inCategory.find((t) => namePattern.test(t.to.name));
    if (named) return named;
  }

  if (target === "IN_PROGRESS" || target === "BLOCKED") {
    // Avoid landing in a review/blocked column when a plain one exists
    const plain = inCategory.find(
      (t) => !REVIEW_PATTERN.test(t.to.name) && !BLOCKED_PATTERN.test(t.to.name),
    );
    if (plain) return plain;
  }

  return inCategory[0] ?? null;
}

/** Whether the Jira status already corresponds to the target task status. */
export function jiraStatusMatches(
  status: JiraStatus | undefined,
  labels: string[],
  target: TaskStatus,
): boolean {
  return mapJiraStatusToTask(status, labels) === target;
}

// ---------------------------------------------------------------------------
// Priority & type
// ---------------------------------------------------------------------------

const PRIORITY_TO_JIRA: Record<TaskPriority, string> = {
  HIGHEST: "Highest",
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
  LOWEST: "Lowest",
};

export function mapTaskPriorityToJira(priority: TaskPriority): string {
  return PRIORITY_TO_JIRA[priority];
}

export function mapJiraPriorityToTask(
  name: string | null | undefined,
): TaskPriority {
  const value = (name ?? "").toLowerCase();
  if (value.includes("highest") || value.includes("blocker") || value.includes("critical")) {
    return "HIGHEST";
  }
  if (value.includes("high") || value.includes("major")) return "HIGH";
  if (value.includes("lowest") || value.includes("trivial")) return "LOWEST";
  if (value.includes("low") || value.includes("minor")) return "LOW";
  return "MEDIUM";
}

export function mapJiraIssueTypeToTask(name: string | null | undefined): TaskType {
  const value = (name ?? "").toLowerCase();
  if (value === "bug" || value.includes("defect")) return "BUG";
  if (value === "story" || value.includes("user story")) return "STORY";
  if (value === "epic") return "EPIC";
  return "TASK";
}

/**
 * Finds the Jira issue type for an app task type. Falls back to "Task", then
 * to the first standard (non-subtask, non-epic) type the project offers.
 */
export function resolveIssueType(
  issueTypes: JiraIssueType[],
  type: TaskType,
): JiraIssueType | null {
  const wanted: Record<TaskType, string> = {
    TASK: "task",
    STORY: "story",
    BUG: "bug",
    EPIC: "epic",
  };
  const byName = (name: string) =>
    issueTypes.find((t) => t.name.toLowerCase() === name && !t.subtask);

  return (
    byName(wanted[type]) ??
    byName("task") ??
    issueTypes.find((t) => !t.subtask && t.name.toLowerCase() !== "epic") ??
    null
  );
}

// ---------------------------------------------------------------------------
// Issue -> task
// ---------------------------------------------------------------------------

export interface InboundTaskFields {
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  type: TaskType;
  dueDate: Date | null;
  jiraStatusName: string | null;
  /** When the issue reached a done status, if it has. */
  completedAt: Date | null;
  jiraUpdatedAt: Date | null;
  createdAt: Date | null;
}

export function jiraIssueToTaskFields(issue: JiraIssue): InboundTaskFields {
  const f = issue.fields;
  const labels = f.labels ?? [];
  const status = mapJiraStatusToTask(f.status, labels);
  const description = adfToText(f.description ?? null);

  return {
    title: (f.summary ?? issue.key).slice(0, 255),
    description: description.length > 0 ? description : null,
    status,
    priority: mapJiraPriorityToTask(f.priority?.name),
    type: mapJiraIssueTypeToTask(f.issuetype?.name),
    dueDate: parseJiraDueDate(f.duedate),
    jiraStatusName: f.status?.name ?? null,
    completedAt:
      status === "DONE"
        ? (parseJiraDate(f.resolutiondate) ??
          parseJiraDate(f.statuscategorychangedate) ??
          parseJiraDate(f.updated))
        : null,
    jiraUpdatedAt: parseJiraDate(f.updated),
    createdAt: parseJiraDate(f.created),
  };
}
