import { z } from "zod";
import { TRPCError } from "@trpc/server";

import { prisma } from "@/lib/db";
import {
  generateReport,
  getClosureReport,
  loadProjectMetricsData,
  reportTimeZone,
} from "@/lib/projects/data";
import { getProjectOrThrow } from "@/lib/projects/access";
import {
  byUrgency,
  computeBurnUp,
  computeEmployeeStats,
  computeHealth,
  computeSummary,
  isDone,
  isOverdue,
} from "@/features/projects/lib/metrics";
import { currentPeriod } from "@/features/projects/lib/periods";
import { findBlockers, type PeriodicReportData } from "@/features/projects/lib/report-builders";

import { createTRPCRouter, orgProcedure } from "../init";

const DAY_MS = 24 * 60 * 60 * 1000;

export const monitoringRouter = createTRPCRouter({
  /**
   * Dashboard metrics. Filters:
   *  - from/to: restrict to tasks created in the date range
   *  - employeeId: restrict to one assignee ("unassigned" for none)
   * Project health is always computed for the whole project.
   */
  dashboard: orgProcedure
    .input(
      z.object({
        projectId: z.string(),
        from: z.date().nullable().optional(),
        to: z.date().nullable().optional(),
        employeeId: z.string().nullable().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const data = await loadProjectMetricsData(input.projectId, ctx.orgId);
      if (!data) throw new TRPCError({ code: "NOT_FOUND" });

      const now = new Date();
      const tz = reportTimeZone();
      const from = input.from ?? null;
      // Make "to" inclusive of the whole selected day
      const toExclusive = input.to ? new Date(input.to.getTime() + DAY_MS) : null;

      let tasks = data.tasks;
      if (from) tasks = tasks.filter((t) => t.createdAt >= from);
      if (toExclusive) tasks = tasks.filter((t) => t.createdAt < toExclusive);
      const dateFiltered = tasks;
      if (input.employeeId) {
        tasks = tasks.filter((t) =>
          input.employeeId === "unassigned" ? !t.assigneeId : t.assigneeId === input.employeeId,
        );
      }

      const summary = computeSummary(tasks, now);
      const projectSummary = computeSummary(data.tasks, now);
      const health = computeHealth(data.tasks, data.project, now, projectSummary);
      const names = new Map(data.employees.map((e) => [e.id, e.name]));

      const trendFrom = from ?? data.project.startDate;
      const trendTo = new Date(
        Math.min(toExclusive ? toExclusive.getTime() - 1 : now.getTime(), now.getTime()),
      );

      const employees = computeEmployeeStats(dateFiltered, data.employees, now).filter(
        (row) =>
          !input.employeeId ||
          (input.employeeId === "unassigned" ? row.employeeId === null : row.employeeId === input.employeeId),
      );

      const upcoming = tasks
        .filter(
          (t) =>
            !isDone(t) &&
            t.dueDate &&
            !isOverdue(t, now) &&
            t.dueDate.getTime() - now.getTime() < 7 * DAY_MS,
        )
        .sort(byUrgency)
        .slice(0, 10)
        .map((t) => ({
          id: t.id,
          key: t.jiraIssueKey ?? null,
          title: t.title,
          priority: t.priority,
          dueDate: t.dueDate,
          assignee: t.assigneeId ? (names.get(t.assigneeId) ?? null) : null,
        }));

      return {
        project: {
          id: data.project.id,
          name: data.project.name,
          startDate: data.project.startDate,
          endDate: data.project.endDate,
          status: data.project.status,
        },
        filtersApplied: !!(from || toExclusive || input.employeeId),
        summary,
        health,
        burnUp: trendFrom <= trendTo ? computeBurnUp(tasks, trendFrom, trendTo, tz) : [],
        employees,
        blockers: findBlockers(tasks, names, now).slice(0, 10),
        upcoming,
        timezone: tz,
      };
    }),

  listReports: orgProcedure
    .input(z.object({ projectId: z.string(), type: z.enum(["DAILY", "WEEKLY"]).optional() }))
    .query(async ({ ctx, input }) => {
      await getProjectOrThrow(input.projectId, ctx.orgId);
      const reports = await prisma.projectReport.findMany({
        where: { projectId: input.projectId, ...(input.type ? { type: input.type } : {}) },
        orderBy: { periodStart: "desc" },
        take: 60,
      });
      return reports.map((r) => {
        const d = r.data as unknown as PeriodicReportData;
        return {
          id: r.id,
          type: r.type,
          periodStart: r.periodStart,
          periodEnd: r.periodEnd,
          generatedAt: r.generatedAt,
          generatedBy: r.generatedBy,
          completionPct: d.summary?.completionPct ?? 0,
          completedInPeriod: d.progress?.completedInPeriod ?? 0,
          overdue: d.summary?.overdue ?? 0,
          health: d.health?.status ?? "NOT_STARTED",
        };
      });
    }),

  getReport: orgProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const report = await prisma.projectReport.findFirst({ where: { id: input.id, orgId: ctx.orgId } });
      if (!report) throw new TRPCError({ code: "NOT_FOUND" });
      return { id: report.id, projectId: report.projectId, data: report.data as unknown as PeriodicReportData };
    }),

  /** Generate (or refresh) the report for the current day/week so far. */
  generateReport: orgProcedure
    .input(z.object({ projectId: z.string(), type: z.enum(["DAILY", "WEEKLY"]) }))
    .mutation(async ({ ctx, input }) => {
      await getProjectOrThrow(input.projectId, ctx.orgId);
      const report = await generateReport({
        projectId: input.projectId,
        orgId: ctx.orgId,
        type: input.type,
        period: currentPeriod(input.type, new Date(), reportTimeZone()),
        generatedBy: ctx.userId,
        overwrite: true,
      });
      if (!report) throw new TRPCError({ code: "NOT_FOUND" });
      return { id: report.id };
    }),

  closureReport: orgProcedure
    .input(z.object({ projectId: z.string() }))
    .query(async ({ ctx, input }) => {
      const report = await getClosureReport(input.projectId, ctx.orgId);
      if (!report) throw new TRPCError({ code: "NOT_FOUND" });
      return report;
    }),
});
