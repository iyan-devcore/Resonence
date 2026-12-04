import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  computeBurnUp,
  computeEmployeeStats,
  computeHealth,
  computeSummary,
  isOverdue,
  type MetricTask,
} from "../metrics";
import {
  currentPeriod,
  previousDayPeriod,
  previousWeekPeriod,
  startOfZonedDay,
  zonedDayKey,
} from "../periods";
import { buildClosureReport, buildPeriodicReport } from "../report-builders";

const d = (iso: string) => new Date(iso);
let seq = 0;
const task = (over: Partial<MetricTask> = {}): MetricTask => ({
  id: `t${++seq}`,
  title: `Task ${seq}`,
  status: "TODO",
  priority: "MEDIUM",
  type: "TASK",
  assigneeId: null,
  dueDate: null,
  completedAt: null,
  createdAt: d("2026-07-01T00:00:00Z"),
  ...over,
});

const NOW = d("2026-11-21T12:00:00Z");

describe("isOverdue", () => {
  it("becomes overdue only after the whole due day has passed", () => {
    const t = task({ dueDate: d("2026-11-21T00:00:00Z") });
    assert.equal(isOverdue(t, d("2026-11-21T23:59:59Z")), false);
    assert.equal(isOverdue(t, d("2026-11-22T00:00:00Z")), true);
  });

  it("is never overdue when done or without a due date", () => {
    assert.equal(isOverdue(task({ status: "DONE", dueDate: d("2026-01-01T00:00:00Z") }), NOW), false);
    assert.equal(isOverdue(task(), NOW), false);
  });
});

describe("computeSummary", () => {
  const tasks = [
    task({ status: "DONE" }),
    task({ status: "DONE", priority: "HIGH" }),
    task({ status: "IN_PROGRESS" }),
    task({ status: "IN_REVIEW", priority: "HIGHEST" }),
    task({ status: "TODO", dueDate: d("2026-11-01T00:00:00Z") }),
    task({ status: "BLOCKED", priority: "HIGH" }),
  ];
  const s = computeSummary(tasks, NOW);

  it("partitions tasks into completed / in progress / pending", () => {
    assert.equal(s.total, 6);
    assert.equal(s.completed, 2);
    assert.equal(s.inProgress, 2);
    assert.equal(s.pending, 2);
    assert.equal(s.completed + s.inProgress + s.pending, s.total);
  });

  it("counts overdue, blocked and high-priority work", () => {
    assert.equal(s.overdue, 1);
    assert.equal(s.blocked, 1);
    assert.equal(s.highPriorityOpen, 2);
    assert.equal(s.highPriorityTotal, 3);
    assert.equal(s.completionPct, 33.3);
  });

  it("handles an empty project", () => {
    assert.equal(computeSummary([], NOW).completionPct, 0);
  });
});

describe("computeHealth", () => {
  const window = { startDate: d("2026-07-01T00:00:00Z"), endDate: d("2026-11-30T00:00:00Z") };

  it("is NOT_STARTED with no tasks", () => {
    assert.equal(computeHealth([], window, NOW).status, "NOT_STARTED");
  });

  it("is ON_TRACK when completion keeps pace with the schedule", () => {
    const tasks = [...Array(19)].map(() => task({ status: "DONE" })).concat(task());
    assert.equal(computeHealth(tasks, window, NOW).status, "ON_TRACK");
  });

  it("is AT_RISK when something is blocked", () => {
    const tasks = [...Array(18)].map(() => task({ status: "DONE" })).concat(task({ status: "BLOCKED" }), task());
    const h = computeHealth(tasks, window, NOW);
    assert.equal(h.status, "AT_RISK");
    assert.ok(h.reasons.some((r) => r.includes("blocked")));
  });

  it("is OFF_TRACK when far behind schedule", () => {
    const tasks = [task({ status: "DONE" }), task(), task(), task()];
    const h = computeHealth(tasks, window, NOW);
    assert.equal(h.status, "OFF_TRACK");
    assert.ok(h.expectedPct > 90);
  });

  it("is OFF_TRACK after the end date with open work", () => {
    const tasks = [...Array(9)].map(() => task({ status: "DONE" })).concat(task());
    assert.equal(computeHealth(tasks, window, d("2026-12-05T00:00:00Z")).status, "OFF_TRACK");
  });
});

describe("computeEmployeeStats", () => {
  const employees = [
    { id: "e1", name: "Asha" },
    { id: "e2", name: "Ravi" },
  ];
  const tasks = [
    task({ assigneeId: "e1", status: "DONE", dueDate: d("2026-11-10T00:00:00Z"), completedAt: d("2026-11-10T18:00:00Z") }),
    task({ assigneeId: "e1", status: "DONE", dueDate: d("2026-11-10T00:00:00Z"), completedAt: d("2026-11-12T08:00:00Z") }),
    task({ assigneeId: "e1", status: "TODO", dueDate: d("2026-11-01T00:00:00Z") }),
    task({ assigneeId: "e2", status: "IN_PROGRESS" }),
    task({ assigneeId: null }),
  ];
  const rows = computeEmployeeStats(tasks, employees, NOW);

  it("aggregates per employee with Unassigned last", () => {
    assert.deepEqual(rows.map((r) => r.name), ["Asha", "Ravi", "Unassigned"]);
    const asha = rows[0];
    assert.equal(asha.assigned, 3);
    assert.equal(asha.completed, 2);
    assert.equal(asha.overdue, 1);
    assert.equal(asha.completionPct, 66.7);
    assert.equal(asha.onTimePct, 50); // one on the due day, one two days late
  });

  it("reports null on-time rate when nothing completed had a due date", () => {
    assert.equal(rows[1].onTimePct, null);
  });
});

describe("computeBurnUp", () => {
  it("accumulates scope and completion per day", () => {
    const tasks = [
      task({ createdAt: d("2026-06-30T10:00:00Z") }),
      task({ createdAt: d("2026-07-01T10:00:00Z"), status: "DONE", completedAt: d("2026-07-02T10:00:00Z") }),
      task({ createdAt: d("2026-07-02T10:00:00Z") }),
    ];
    const points = computeBurnUp(tasks, d("2026-07-01T00:00:00Z"), d("2026-07-03T00:00:00Z"), "UTC");
    assert.deepEqual(points, [
      { date: "2026-07-01", scope: 2, completed: 0 },
      { date: "2026-07-02", scope: 3, completed: 1 },
      { date: "2026-07-03", scope: 3, completed: 1 },
    ]);
  });
});

describe("periods (timezone aware)", () => {
  const tz = "Asia/Kolkata";

  it("finds local midnight", () => {
    // 21 Nov 02:00 IST is still 20 Nov in UTC
    const local = startOfZonedDay(d("2026-11-20T20:30:00Z"), tz);
    assert.equal(local.toISOString(), "2026-11-20T18:30:00.000Z");
    assert.equal(zonedDayKey(d("2026-11-20T20:30:00Z"), tz), "2026-11-21");
  });

  it("computes the previous local day", () => {
    const p = previousDayPeriod(d("2026-11-21T06:00:00Z"), tz);
    assert.equal(p.start.toISOString(), "2026-11-19T18:30:00.000Z");
    assert.equal(p.end.toISOString(), "2026-11-20T18:30:00.000Z");
  });

  it("computes the previous Monday-Sunday week", () => {
    // 21 Nov 2026 is a Saturday
    const p = previousWeekPeriod(d("2026-11-21T06:00:00Z"), "UTC");
    assert.equal(p.start.toISOString(), "2026-11-09T00:00:00.000Z");
    assert.equal(p.end.toISOString(), "2026-11-16T00:00:00.000Z");
    const current = currentPeriod("WEEKLY", d("2026-11-21T06:00:00Z"), "UTC");
    assert.equal(current.start.toISOString(), "2026-11-16T00:00:00.000Z");
  });

  it("handles DST transitions", () => {
    // Europe/London switches to GMT on 25 Oct 2026; that day is 25 hours long
    const p = previousDayPeriod(d("2026-10-26T12:00:00Z"), "Europe/London");
    assert.equal(p.start.toISOString(), "2026-10-24T23:00:00.000Z");
    assert.equal(p.end.toISOString(), "2026-10-26T00:00:00.000Z");
  });
});

describe("report builders", () => {
  const project = {
    id: "p1",
    name: "Resonance",
    code: "RSN",
    description: null,
    objectives: "Ship v1",
    clientName: "LJ University",
    managerName: "PM",
    startDate: d("2026-07-01T00:00:00Z"),
    endDate: d("2026-11-30T00:00:00Z"),
    status: "ACTIVE" as const,
    jiraProjectKey: "KAN",
    finalOutcome: null,
    lessonsLearned: null,
    closedAt: null,
  };
  const employees = [{ id: "e1", name: "Asha" }];
  const tasks = [
    task({ status: "DONE", assigneeId: "e1", completedAt: d("2026-11-20T10:00:00Z"), jiraIssueKey: "KAN-1" }),
    task({ status: "DONE", completedAt: d("2026-11-10T10:00:00Z"), type: "BUG" }),
    task({ status: "BLOCKED", priority: "HIGH" }),
    task({ type: "BUG", priority: "HIGHEST", dueDate: d("2026-11-01T00:00:00Z") }),
  ];

  it("daily report lists only work completed in the period", () => {
    const r = buildPeriodicReport({
      type: "DAILY",
      project,
      tasks,
      employees,
      periodStart: d("2026-11-20T00:00:00Z"),
      periodEnd: d("2026-11-21T00:00:00Z"),
      now: NOW,
      timezone: "UTC",
    });
    assert.equal(r.progress.completedInPeriod, 1);
    assert.equal(r.completedInPeriod[0].key, "KAN-1");
    assert.equal(r.completedInPeriod[0].assignee, "Asha");
    assert.equal(r.overdue.length, 1);
    assert.deepEqual(
      r.blockers.map((b) => b.reason).sort(),
      ["Blocked", "High priority and overdue"].sort(),
    );
  });

  it("closure report separates deliverables, bugs and risks", () => {
    const r = buildClosureReport({ project, tasks, employees, approvals: [], now: NOW });
    assert.equal(r.isFinal, false);
    assert.equal(r.deliverables.length, 1);
    assert.equal(r.bugs.total, 2);
    assert.equal(r.bugs.resolved, 1);
    assert.equal(r.bugs.open, 1);
    assert.equal(r.pendingIssues.length, 2);
    assert.ok(r.risks.some((x) => x.title === "Blocked tasks"));
    assert.ok(r.risks.some((x) => x.title === "Open defects" && x.severity === "HIGH"));
    assert.equal(r.timeline.plannedDays, 152);
  });

  it("closure report is final once closed", () => {
    const r = buildClosureReport({
      project: { ...project, status: "CLOSED", closedAt: d("2026-11-30T10:00:00Z") },
      tasks,
      employees,
      approvals: [],
      now: NOW,
    });
    assert.equal(r.isFinal, true);
    assert.equal(r.timeline.actualDays, 152);
    assert.equal(r.timeline.varianceDays, 0);
  });
});
