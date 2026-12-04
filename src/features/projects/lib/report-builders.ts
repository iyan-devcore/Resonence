/**
 * Pure builders that turn tasks into report documents (stored as JSON and
 * rendered both in the UI and as PDF).
 */
import type {
  ApprovalDecision,
  ApprovalRole,
  ProjectStatus,
  TaskPriority,
  TaskStatus,
  TaskType,
} from "@/generated/prisma/client";

import {
  byUrgency,
  computeEmployeeStats,
  computeHealth,
  computeSummary,
  isDone,
  isHighPriority,
  isOverdue,
  type EmployeeStat,
  type MetricEmployee,
  type MetricTask,
  type ProjectHealth,
  type TaskSummary,
} from "./metrics";

const DAY_MS = 24 * 60 * 60 * 1000;
const LIST_LIMIT = 50;

export interface ReportProject {
  id: string;
  name: string;
  code: string | null;
  description: string | null;
  objectives: string | null;
  clientName: string | null;
  managerName: string | null;
  startDate: Date;
  endDate: Date;
  status: ProjectStatus;
  jiraProjectKey: string | null;
  finalOutcome: string | null;
  lessonsLearned: string | null;
  closedAt: Date | null;
}

export interface TaskRef {
  key: string | null;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  type: TaskType;
  assignee: string | null;
  dueDate: string | null;
  completedAt: string | null;
  overdue: boolean;
}

export interface Blocker extends TaskRef {
  reason: string;
}

function toRef(
  t: MetricTask,
  names: Map<string, string>,
  now: Date,
): TaskRef {
  return {
    key: t.jiraIssueKey ?? null,
    title: t.title,
    status: t.status,
    priority: t.priority,
    type: t.type,
    assignee: t.assigneeId ? (names.get(t.assigneeId) ?? null) : null,
    dueDate: t.dueDate ? t.dueDate.toISOString().slice(0, 10) : null,
    completedAt: t.completedAt ? t.completedAt.toISOString() : null,
    overdue: isOverdue(t, now),
  };
}

function projectInfo(p: ReportProject) {
  return {
    id: p.id,
    name: p.name,
    code: p.code,
    description: p.description,
    objectives: p.objectives,
    clientName: p.clientName,
    managerName: p.managerName,
    startDate: p.startDate.toISOString(),
    endDate: p.endDate.toISOString(),
    status: p.status,
    jiraProjectKey: p.jiraProjectKey,
  };
}

/** Major issues: blocked work, overdue high-priority work, open critical bugs. */
export function findBlockers(
  tasks: MetricTask[],
  names: Map<string, string>,
  now: Date,
): Blocker[] {
  const out: Blocker[] = [];
  for (const t of [...tasks].sort(byUrgency)) {
    if (isDone(t)) continue;
    let reason: string | null = null;
    if (t.status === "BLOCKED") reason = "Blocked";
    else if (isHighPriority(t) && isOverdue(t, now)) reason = "High priority and overdue";
    else if (t.type === "BUG" && t.priority === "HIGHEST") reason = "Open critical bug";
    if (reason) out.push({ ...toRef(t, names, now), reason });
  }
  return out.slice(0, LIST_LIMIT);
}

// ---------------------------------------------------------------------------
// Daily / weekly report
// ---------------------------------------------------------------------------

export interface PeriodicReportData {
  version: 1;
  type: "DAILY" | "WEEKLY";
  timezone: string;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  project: ReturnType<typeof projectInfo>;
  summary: TaskSummary;
  health: ProjectHealth;
  progress: {
    completedInPeriod: number;
    createdInPeriod: number;
  };
  completedInPeriod: TaskRef[];
  pending: TaskRef[];
  overdue: TaskRef[];
  employees: EmployeeStat[];
  blockers: Blocker[];
}

export function buildPeriodicReport(input: {
  type: "DAILY" | "WEEKLY";
  project: ReportProject;
  tasks: MetricTask[];
  employees: MetricEmployee[];
  periodStart: Date;
  periodEnd: Date;
  now: Date;
  timezone: string;
}): PeriodicReportData {
  const { tasks, employees, periodStart, periodEnd, now } = input;
  const names = new Map(employees.map((e) => [e.id, e.name]));
  // Evaluate overdue/health as at the end of the period (or now, if earlier)
  const asOf = new Date(Math.min(now.getTime(), periodEnd.getTime()));

  const summary = computeSummary(tasks, asOf);
  const inPeriod = (d: Date | null) => !!d && d >= periodStart && d < periodEnd;

  const completedInPeriod = tasks
    .filter((t) => isDone(t) && inPeriod(t.completedAt))
    .sort((a, b) => (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0));

  const open = tasks.filter((t) => !isDone(t)).sort(byUrgency);

  return {
    version: 1,
    type: input.type,
    timezone: input.timezone,
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    generatedAt: now.toISOString(),
    project: projectInfo(input.project),
    summary,
    health: computeHealth(tasks, input.project, asOf, summary),
    progress: {
      completedInPeriod: completedInPeriod.length,
      createdInPeriod: tasks.filter((t) => inPeriod(t.createdAt)).length,
    },
    completedInPeriod: completedInPeriod
      .slice(0, LIST_LIMIT)
      .map((t) => toRef(t, names, asOf)),
    pending: open.slice(0, LIST_LIMIT).map((t) => toRef(t, names, asOf)),
    overdue: open
      .filter((t) => isOverdue(t, asOf))
      .slice(0, LIST_LIMIT)
      .map((t) => toRef(t, names, asOf)),
    employees: computeEmployeeStats(tasks, employees, asOf, {
      start: periodStart,
      end: periodEnd,
    }),
    blockers: findBlockers(tasks, names, asOf),
  };
}

// ---------------------------------------------------------------------------
// Closure report
// ---------------------------------------------------------------------------

export interface ApprovalRecord {
  role: ApprovalRole;
  decision: ApprovalDecision;
  approverName: string;
  approverEmail: string | null;
  approverTitle: string | null;
  comments: string | null;
  recordedByName: string | null;
  decidedAt: Date;
}

export interface Risk {
  severity: "HIGH" | "MEDIUM" | "LOW";
  title: string;
  detail: string;
}

export interface ClosureReportData {
  version: 1;
  generatedAt: string;
  isFinal: boolean;
  project: ReturnType<typeof projectInfo> & {
    finalOutcome: string | null;
    lessonsLearned: string | null;
    closedAt: string | null;
  };
  timeline: {
    plannedStart: string;
    plannedEnd: string;
    actualEnd: string | null;
    plannedDays: number;
    actualDays: number | null;
    varianceDays: number | null;
  };
  summary: TaskSummary;
  health: ProjectHealth;
  employees: EmployeeStat[];
  deliverables: TaskRef[];
  bugs: {
    total: number;
    resolved: number;
    open: number;
    resolvedList: TaskRef[];
    openList: TaskRef[];
  };
  pendingIssues: TaskRef[];
  risks: Risk[];
  approvals: Array<{
    role: ApprovalRole;
    decision: ApprovalDecision;
    approverName: string;
    approverEmail: string | null;
    approverTitle: string | null;
    comments: string | null;
    recordedByName: string | null;
    decidedAt: string;
  }>;
}

export function buildClosureReport(input: {
  project: ReportProject;
  tasks: MetricTask[];
  employees: MetricEmployee[];
  approvals: ApprovalRecord[];
  now: Date;
}): ClosureReportData {
  const { project, tasks, employees, approvals, now } = input;
  const names = new Map(employees.map((e) => [e.id, e.name]));
  const summary = computeSummary(tasks, now);
  const health = computeHealth(tasks, project, now, summary);

  const latestCompletion = tasks.reduce<Date | null>(
    (max, t) =>
      t.completedAt && (!max || t.completedAt > max) ? t.completedAt : max,
    null,
  );
  const actualEnd = project.closedAt ?? (summary.completed === summary.total ? latestCompletion : null);
  const days = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / DAY_MS);

  const bugs = tasks.filter((t) => t.type === "BUG");
  const resolvedBugs = bugs.filter(isDone);
  const openBugs = bugs.filter((t) => !isDone(t)).sort(byUrgency);
  const open = tasks.filter((t) => !isDone(t)).sort(byUrgency);

  const risks: Risk[] = [];
  if (summary.overdue > 0) {
    risks.push({
      severity: summary.overdue / Math.max(1, summary.total) >= 0.2 ? "HIGH" : "MEDIUM",
      title: "Overdue work",
      detail: `${summary.overdue} task(s) are past their due date.`,
    });
  }
  if (summary.blocked > 0) {
    risks.push({
      severity: "HIGH",
      title: "Blocked tasks",
      detail: `${summary.blocked} task(s) are blocked and need a decision or dependency resolved.`,
    });
  }
  if (openBugs.length > 0) {
    const critical = openBugs.filter(isHighPriority).length;
    risks.push({
      severity: critical > 0 ? "HIGH" : "LOW",
      title: "Open defects",
      detail: `${openBugs.length} bug(s) remain open, ${critical} of them high priority.`,
    });
  }
  if (open.length > 0 && now > project.endDate) {
    risks.push({
      severity: "MEDIUM",
      title: "Schedule overrun",
      detail: `${open.length} task(s) remain open after the planned end date.`,
    });
  }
  if (summary.highPriorityOpen > 0) {
    risks.push({
      severity: "MEDIUM",
      title: "High-priority work outstanding",
      detail: `${summary.highPriorityOpen} high-priority task(s) are not complete.`,
    });
  }

  return {
    version: 1,
    generatedAt: now.toISOString(),
    isFinal: project.status === "CLOSED",
    project: {
      ...projectInfo(project),
      finalOutcome: project.finalOutcome,
      lessonsLearned: project.lessonsLearned,
      closedAt: project.closedAt?.toISOString() ?? null,
    },
    timeline: {
      plannedStart: project.startDate.toISOString(),
      plannedEnd: project.endDate.toISOString(),
      actualEnd: actualEnd?.toISOString() ?? null,
      plannedDays: days(project.startDate, project.endDate),
      actualDays: actualEnd ? days(project.startDate, actualEnd) : null,
      varianceDays: actualEnd ? days(project.endDate, actualEnd) : null,
    },
    summary,
    health,
    employees: computeEmployeeStats(tasks, employees, now),
    deliverables: tasks
      .filter((t) => isDone(t) && t.type !== "BUG")
      .sort((a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0))
      .map((t) => toRef(t, names, now)),
    bugs: {
      total: bugs.length,
      resolved: resolvedBugs.length,
      open: openBugs.length,
      resolvedList: resolvedBugs.map((t) => toRef(t, names, now)),
      openList: openBugs.map((t) => toRef(t, names, now)),
    },
    pendingIssues: open.map((t) => toRef(t, names, now)),
    risks,
    approvals: approvals.map((a) => ({
      role: a.role,
      decision: a.decision,
      approverName: a.approverName,
      approverEmail: a.approverEmail,
      approverTitle: a.approverTitle,
      comments: a.comments,
      recordedByName: a.recordedByName,
      decidedAt: a.decidedAt.toISOString(),
    })),
  };
}
