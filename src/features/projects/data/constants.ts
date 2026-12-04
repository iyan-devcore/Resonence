import type {
  ApprovalRole,
  JiraSyncStatus,
  ProjectStatus,
  TaskPriority,
  TaskStatus,
  TaskType,
} from "@/generated/prisma/client";

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  TODO: "To do",
  IN_PROGRESS: "In progress",
  IN_REVIEW: "In review",
  BLOCKED: "Blocked",
  DONE: "Done",
};

export const TASK_STATUSES = Object.keys(TASK_STATUS_LABELS) as TaskStatus[];

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  HIGHEST: "Highest",
  HIGH: "High",
  MEDIUM: "Medium",
  LOW: "Low",
  LOWEST: "Lowest",
};

export const TASK_PRIORITIES = Object.keys(
  TASK_PRIORITY_LABELS,
) as TaskPriority[];

/** Higher number = more urgent. Used for sorting. */
export const PRIORITY_RANK: Record<TaskPriority, number> = {
  LOWEST: 1,
  LOW: 2,
  MEDIUM: 3,
  HIGH: 4,
  HIGHEST: 5,
};

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  TASK: "Task",
  STORY: "Story",
  BUG: "Bug",
  EPIC: "Epic",
};

export const TASK_TYPES = Object.keys(TASK_TYPE_LABELS) as TaskType[];

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  ACTIVE: "Active",
  ON_HOLD: "On hold",
  CLOSURE_PENDING: "Closure pending",
  CLOSED: "Closed",
};

export const SYNC_STATUS_LABELS: Record<JiraSyncStatus, string> = {
  LOCAL_ONLY: "Not linked",
  PENDING: "Sync pending",
  SYNCED: "Synced",
  FAILED: "Sync failed",
  DETACHED: "Deleted in Jira",
};

export const APPROVAL_ROLE_LABELS: Record<ApprovalRole, string> = {
  PROJECT_MANAGER: "Project manager",
  CLIENT: "Client",
};

export const HEALTH_LABELS = {
  ON_TRACK: "On track",
  AT_RISK: "At risk",
  OFF_TRACK: "Off track",
  NOT_STARTED: "Not started",
} as const;
