/**
 * Pure project-monitoring calculations shared by the dashboard, the periodic
 * reports and the closure report.
 */
import type {
  TaskPriority,
  TaskStatus,
  TaskType,
} from "@/generated/prisma/client";

import { PRIORITY_RANK } from "../data/constants";
import { zonedDayKey, addZonedDays, startOfZonedDay } from "./periods";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface MetricTask {
  id: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  type: TaskType;
  assigneeId: string | null;
  dueDate: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  jiraIssueKey?: string | null;
}

export interface MetricEmployee {
  id: string;
  name: string;
  designation?: string | null;
}

export interface ProjectWindow {
  startDate: Date;
  endDate: Date;
}

export const isDone = (t: Pick<MetricTask, "status">) => t.status === "DONE";

export const isHighPriority = (t: Pick<MetricTask, "priority">) =>
  t.priority === "HIGH" || t.priority === "HIGHEST";

/**
 * Due dates are calendar days (stored as 00:00 UTC). A task becomes overdue
 * once its whole due day has passed.
 */
export function isOverdue(
  t: Pick<MetricTask, "status" | "dueDate">,
  now: Date,
): boolean {
  if (isDone(t) || !t.dueDate) return false;
  return now.getTime() >= t.dueDate.getTime() + DAY_MS;
}

/** Completed on or before the end of the due day (null if no due date). */
export function completedOnTime(
  t: Pick<MetricTask, "status" | "dueDate" | "completedAt">,
): boolean | null {
  if (!isDone(t) || !t.dueDate || !t.completedAt) return null;
  return t.completedAt.getTime() < t.dueDate.getTime() + DAY_MS;
}

const pct = (part: number, whole: number) =>
  whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10;

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

export interface TaskSummary {
  total: number;
  completed: number;
  /** In progress + in review */
  inProgress: number;
  /** To do + blocked (work not progressing) */
  pending: number;
  blocked: number;
  overdue: number;
  highPriorityOpen: number;
  highPriorityTotal: number;
  completionPct: number;
  byStatus: Record<TaskStatus, number>;
}

export function computeSummary(tasks: MetricTask[], now: Date): TaskSummary {
  const byStatus: Record<TaskStatus, number> = {
    TODO: 0,
    IN_PROGRESS: 0,
    IN_REVIEW: 0,
    BLOCKED: 0,
    DONE: 0,
  };
  let overdue = 0;
  let highPriorityOpen = 0;
  let highPriorityTotal = 0;

  for (const t of tasks) {
    byStatus[t.status] += 1;
    if (isOverdue(t, now)) overdue += 1;
    if (isHighPriority(t)) {
      highPriorityTotal += 1;
      if (!isDone(t)) highPriorityOpen += 1;
    }
  }

  const completed = byStatus.DONE;

  return {
    total: tasks.length,
    completed,
    inProgress: byStatus.IN_PROGRESS + byStatus.IN_REVIEW,
    pending: byStatus.TODO + byStatus.BLOCKED,
    blocked: byStatus.BLOCKED,
    overdue,
    highPriorityOpen,
    highPriorityTotal,
    completionPct: pct(completed, tasks.length),
    byStatus,
  };
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export type HealthStatus = "ON_TRACK" | "AT_RISK" | "OFF_TRACK" | "NOT_STARTED";

export interface ProjectHealth {
  status: HealthStatus;
  /** % of the planned schedule that has elapsed */
  expectedPct: number;
  /** % of tasks completed */
  actualPct: number;
  reasons: string[];
}

/**
 * Health rules (documented in docs/jira-integration/ARCHITECTURE.md):
 *  OFF_TRACK - past end date with open work, >=20% of tasks overdue, or
 *              completion trails elapsed schedule by >=25 points
 *  AT_RISK   - any blocked task, >=5% overdue, an overdue high-priority task,
 *              or completion trails schedule by >=10 points
 *  ON_TRACK  - otherwise
 */
export function computeHealth(
  tasks: MetricTask[],
  window: ProjectWindow,
  now: Date,
  summary: TaskSummary = computeSummary(tasks, now),
): ProjectHealth {
  const span = window.endDate.getTime() - window.startDate.getTime();
  const elapsed = now.getTime() - window.startDate.getTime();
  const expectedPct =
    span <= 0
      ? 100
      : Math.round(Math.min(1, Math.max(0, elapsed / span)) * 1000) / 10;
  const actualPct = summary.completionPct;

  if (summary.total === 0) {
    return {
      status: "NOT_STARTED",
      expectedPct,
      actualPct,
      reasons: ["No tasks have been planned yet."],
    };
  }

  const offTrack: string[] = [];
  const atRisk: string[] = [];

  const open = summary.total - summary.completed;
  const overdueRatio = summary.overdue / summary.total;
  const gap = expectedPct - actualPct;
  const highOverdue = tasks.filter(
    (t) => isHighPriority(t) && isOverdue(t, now),
  ).length;

  if (now.getTime() > window.endDate.getTime() && open > 0) {
    offTrack.push(`Past the planned end date with ${open} open task(s).`);
  }
  if (overdueRatio >= 0.2) {
    offTrack.push(`${summary.overdue} of ${summary.total} tasks are overdue.`);
  } else if (overdueRatio >= 0.05) {
    atRisk.push(`${summary.overdue} task(s) overdue.`);
  }
  if (gap >= 25) {
    offTrack.push(
      `Completion (${actualPct}%) trails the schedule (${expectedPct}% elapsed) by ${Math.round(gap)} points.`,
    );
  } else if (gap >= 10) {
    atRisk.push(
      `Completion (${actualPct}%) trails the schedule (${expectedPct}% elapsed).`,
    );
  }
  if (summary.blocked > 0) atRisk.push(`${summary.blocked} task(s) blocked.`);
  if (highOverdue > 0) {
    atRisk.push(`${highOverdue} high-priority task(s) overdue.`);
  }

  if (offTrack.length > 0) {
    return { status: "OFF_TRACK", expectedPct, actualPct, reasons: [...offTrack, ...atRisk] };
  }
  if (atRisk.length > 0) {
    return { status: "AT_RISK", expectedPct, actualPct, reasons: atRisk };
  }
  return {
    status: "ON_TRACK",
    expectedPct,
    actualPct,
    reasons: ["Progress is in line with the schedule."],
  };
}

// ---------------------------------------------------------------------------
// Employee performance
// ---------------------------------------------------------------------------

export interface EmployeeStat {
  employeeId: string | null;
  name: string;
  designation: string | null;
  assigned: number;
  completed: number;
  inProgress: number;
  pending: number;
  overdue: number;
  completionPct: number;
  /** % of completed tasks (with a due date) finished on time; null if none */
  onTimePct: number | null;
  /** Tasks completed inside the optional period */
  completedInPeriod: number;
}

export function computeEmployeeStats(
  tasks: MetricTask[],
  employees: MetricEmployee[],
  now: Date,
  period?: { start: Date; end: Date },
): EmployeeStat[] {
  const byId = new Map(employees.map((e) => [e.id, e]));
  const groups = new Map<string | null, MetricTask[]>();

  for (const t of tasks) {
    const key = t.assigneeId && byId.has(t.assigneeId) ? t.assigneeId : null;
    const list = groups.get(key) ?? [];
    list.push(t);
    groups.set(key, list);
  }

  const rows: EmployeeStat[] = [];

  for (const [employeeId, list] of groups) {
    const employee = employeeId ? byId.get(employeeId) : undefined;
    const completed = list.filter(isDone);
    const timed = completed
      .map(completedOnTime)
      .filter((v): v is boolean => v !== null);

    rows.push({
      employeeId,
      name: employee?.name ?? "Unassigned",
      designation: employee?.designation ?? null,
      assigned: list.length,
      completed: completed.length,
      inProgress: list.filter(
        (t) => t.status === "IN_PROGRESS" || t.status === "IN_REVIEW",
      ).length,
      pending: list.filter((t) => t.status === "TODO" || t.status === "BLOCKED")
        .length,
      overdue: list.filter((t) => isOverdue(t, now)).length,
      completionPct: pct(completed.length, list.length),
      onTimePct: timed.length === 0 ? null : pct(timed.filter(Boolean).length, timed.length),
      completedInPeriod: period
        ? completed.filter(
            (t) =>
              t.completedAt &&
              t.completedAt >= period.start &&
              t.completedAt < period.end,
          ).length
        : completed.length,
    });
  }

  // Employees first (most work first), "Unassigned" last
  return rows.sort((a, b) => {
    if (a.employeeId === null) return 1;
    if (b.employeeId === null) return -1;
    return b.assigned - a.assigned || a.name.localeCompare(b.name);
  });
}

// ---------------------------------------------------------------------------
// Burn-up trend
// ---------------------------------------------------------------------------

export interface TrendPoint {
  date: string; // YYYY-MM-DD in the report timezone
  scope: number; // cumulative tasks created
  completed: number; // cumulative tasks completed
}

/** Cumulative scope vs completed per day (a burn-up chart). Max 366 points. */
export function computeBurnUp(
  tasks: MetricTask[],
  from: Date,
  to: Date,
  timeZone: string,
): TrendPoint[] {
  const createdByDay = new Map<string, number>();
  const completedByDay = new Map<string, number>();
  let scopeBefore = 0;
  let completedBefore = 0;

  const start = startOfZonedDay(from, timeZone);

  for (const t of tasks) {
    if (t.createdAt < start) scopeBefore += 1;
    else {
      const k = zonedDayKey(t.createdAt, timeZone);
      createdByDay.set(k, (createdByDay.get(k) ?? 0) + 1);
    }
    if (t.status === "DONE" && t.completedAt) {
      if (t.completedAt < start) completedBefore += 1;
      else {
        const k = zonedDayKey(t.completedAt, timeZone);
        completedByDay.set(k, (completedByDay.get(k) ?? 0) + 1);
      }
    }
  }

  const points: TrendPoint[] = [];
  let scope = scopeBefore;
  let completed = completedBefore;
  let day = start;

  for (let i = 0; i < 366 && day <= to; i += 1) {
    const key = zonedDayKey(day, timeZone);
    scope += createdByDay.get(key) ?? 0;
    completed += completedByDay.get(key) ?? 0;
    points.push({ date: key, scope, completed });
    day = addZonedDays(day, 1, timeZone);
  }

  return points;
}

// ---------------------------------------------------------------------------
// Sorting helpers
// ---------------------------------------------------------------------------

/** Most urgent first: priority desc, then earliest due date, then title. */
export function byUrgency(a: MetricTask, b: MetricTask): number {
  const p = PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
  if (p !== 0) return p;
  const ad = a.dueDate?.getTime() ?? Number.POSITIVE_INFINITY;
  const bd = b.dueDate?.getTime() ?? Number.POSITIVE_INFINITY;
  if (ad !== bd) return ad - bd;
  return a.title.localeCompare(b.title);
}
