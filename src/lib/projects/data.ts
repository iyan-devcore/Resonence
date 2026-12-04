import "server-only";

import type { ReportType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";

import type {
  MetricEmployee,
  MetricTask,
} from "@/features/projects/lib/metrics";
import {
  buildClosureReport,
  buildPeriodicReport,
  type ClosureReportData,
  type PeriodicReportData,
} from "@/features/projects/lib/report-builders";
import {
  isValidTimeZone,
  previousDayPeriod,
  previousWeekPeriod,
  type Period,
} from "@/features/projects/lib/periods";

export function reportTimeZone(): string {
  return isValidTimeZone(env.REPORT_TIMEZONE) ? env.REPORT_TIMEZONE : "UTC";
}

const taskSelect = {
  id: true,
  title: true,
  status: true,
  priority: true,
  type: true,
  assigneeId: true,
  dueDate: true,
  completedAt: true,
  createdAt: true,
  jiraIssueKey: true,
} as const;

/** Loads a project with the task and employee data the metrics need. */
export async function loadProjectMetricsData(projectId: string, orgId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, orgId },
  });
  if (!project) return null;

  const [tasks, employees] = await Promise.all([
    prisma.task.findMany({ where: { projectId }, select: taskSelect }),
    prisma.employee.findMany({
      where: { orgId },
      select: { id: true, name: true, designation: true },
    }),
  ]);

  return {
    project,
    tasks: tasks as MetricTask[],
    employees: employees as MetricEmployee[],
  };
}

export async function generateReport(input: {
  projectId: string;
  orgId: string;
  type: ReportType;
  period: Period;
  generatedBy: string;
  /** Replace an existing report for the same period (on-demand refresh). */
  overwrite?: boolean;
}) {
  const data = await loadProjectMetricsData(input.projectId, input.orgId);
  if (!data) return null;

  const report: PeriodicReportData = buildPeriodicReport({
    type: input.type,
    project: data.project,
    tasks: data.tasks,
    employees: data.employees,
    periodStart: input.period.start,
    periodEnd: input.period.end,
    now: new Date(),
    timezone: reportTimeZone(),
  });

  const where = {
    projectId_type_periodStart: {
      projectId: input.projectId,
      type: input.type,
      periodStart: input.period.start,
    },
  };

  if (!input.overwrite) {
    const existing = await prisma.projectReport.findUnique({ where });
    if (existing) return existing;
  }

  return prisma.projectReport.upsert({
    where,
    create: {
      orgId: input.orgId,
      projectId: input.projectId,
      type: input.type,
      periodStart: input.period.start,
      periodEnd: input.period.end,
      data: JSON.parse(JSON.stringify(report)),
      generatedBy: input.generatedBy,
    },
    update: {
      periodEnd: input.period.end,
      data: JSON.parse(JSON.stringify(report)),
      generatedBy: input.generatedBy,
      generatedAt: new Date(),
    },
  });
}

/**
 * Creates the latest daily and weekly report for every open project, once.
 * Idempotent: the unique (projectId, type, periodStart) key prevents repeats.
 */
export async function generateDueReports(now = new Date()) {
  const tz = reportTimeZone();
  const projects = await prisma.project.findMany({
    where: { status: { in: ["ACTIVE", "ON_HOLD", "CLOSURE_PENDING"] } },
    select: { id: true, orgId: true, startDate: true },
  });

  let created = 0;
  for (const project of projects) {
    for (const [type, period] of [
      ["DAILY", previousDayPeriod(now, tz)],
      ["WEEKLY", previousWeekPeriod(now, tz)],
    ] as const) {
      if (period.end <= project.startDate) continue; // project hadn't started
      const exists = await prisma.projectReport.findUnique({
        where: {
          projectId_type_periodStart: {
            projectId: project.id,
            type,
            periodStart: period.start,
          },
        },
        select: { id: true },
      });
      if (exists) continue;
      await generateReport({
        projectId: project.id,
        orgId: project.orgId,
        type,
        period,
        generatedBy: "system",
      });
      created += 1;
    }
  }
  return created;
}

/**
 * The closure report. Once a project is CLOSED the snapshot frozen at
 * closure is returned, so later Jira activity cannot alter the signed report.
 */
export async function getClosureReport(
  projectId: string,
  orgId: string,
): Promise<ClosureReportData | null> {
  const data = await loadProjectMetricsData(projectId, orgId);
  if (!data) return null;

  if (data.project.status === "CLOSED" && data.project.closureSnapshot) {
    return data.project.closureSnapshot as unknown as ClosureReportData;
  }

  const approvals = await prisma.projectApproval.findMany({
    where: { projectId },
    orderBy: { role: "asc" },
  });

  return buildClosureReport({
    project: data.project,
    tasks: data.tasks,
    employees: data.employees,
    approvals,
    now: new Date(),
  });
}
