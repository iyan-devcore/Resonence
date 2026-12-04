"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, Eye, FileBarChart } from "lucide-react";
import { toast } from "sonner";

import { useTRPC } from "@/trpc/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS } from "../data/constants";
import type { TaskRef } from "../lib/report-builders";
import { formatDateTime, formatDay } from "../lib/format";
import { useInvalidateProjects } from "../hooks/use-invalidate-projects";
import { HealthBadge } from "./badges";

function periodLabel(type: string, start: Date | string, end: Date | string) {
  const s = new Date(start);
  const e = new Date(new Date(end).getTime() - 1);
  const fmt = (d: Date) => new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(d);
  return type === "DAILY" ? fmt(s) : `${fmt(s)} – ${fmt(e)}`;
}

function TaskList({ tasks, empty, dateField }: { tasks: TaskRef[]; empty: string; dateField: "due" | "completed" }) {
  if (tasks.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-20">Key</TableHead>
            <TableHead>Title</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Priority</TableHead>
            <TableHead>Owner</TableHead>
            <TableHead>{dateField === "due" ? "Due" : "Completed"}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tasks.map((t, i) => (
            <TableRow key={`${t.key ?? t.title}-${i}`}>
              <TableCell className="font-mono text-xs">{t.key ?? "–"}</TableCell>
              <TableCell className="max-w-64 truncate">{t.title}</TableCell>
              <TableCell className="text-xs">{TASK_STATUS_LABELS[t.status]}</TableCell>
              <TableCell className="text-xs">{TASK_PRIORITY_LABELS[t.priority]}</TableCell>
              <TableCell className="text-xs">{t.assignee ?? "Unassigned"}</TableCell>
              <TableCell className="text-xs whitespace-nowrap">
                {dateField === "due" ? formatDay(t.dueDate) : formatDateTime(t.completedAt)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function ReportViewer({ id, projectId, onClose }: { id: string; projectId: string; onClose: () => void }) {
  const trpc = useTRPC();
  const { data } = useQuery(trpc.monitoring.getReport.queryOptions({ id }));
  const r = data?.data;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{r ? `${r.type === "DAILY" ? "Daily" : "Weekly"} report` : "Report"}</DialogTitle>
          <DialogDescription>
            {r ? `${periodLabel(r.type, r.periodStart, r.periodEnd)} · ${r.timezone} · generated ${formatDateTime(r.generatedAt)}` : "Loading..."}
          </DialogDescription>
        </DialogHeader>
        {!r ? (
          <Skeleton className="h-64" />
        ) : (
          <div className="space-y-5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <HealthBadge status={r.health.status} />
              <Button variant="outline" size="sm" asChild className="ml-auto">
                <a href={`/api/projects/${projectId}/reports/${id}`}>
                  <Download /> PDF
                </a>
              </Button>
            </div>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ["Completion", `${r.summary.completionPct}%`],
                ["Completed in period", r.progress.completedInPeriod],
                ["Pending", r.summary.pending],
                ["Overdue", r.summary.overdue],
              ].map(([label, value]) => (
                <div key={label} className="rounded-md border p-3">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="text-lg font-semibold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            <section className="space-y-2">
              <h3 className="font-medium">Tasks completed</h3>
              <TaskList tasks={r.completedInPeriod} empty="Nothing completed in this period." dateField="completed" />
            </section>
            <section className="space-y-2">
              <h3 className="font-medium">Overdue tasks</h3>
              <TaskList tasks={r.overdue} empty="No overdue tasks." dateField="due" />
            </section>
            <section className="space-y-2">
              <h3 className="font-medium">Major issues and blockers</h3>
              {r.blockers.length === 0 ? (
                <p className="text-muted-foreground">No blockers.</p>
              ) : (
                <ul className="list-inside list-disc space-y-1">
                  {r.blockers.map((b, i) => (
                    <li key={i}>
                      {b.key && <span className="font-mono text-xs">{b.key} </span>}
                      {b.title} — <span className="text-muted-foreground">{b.reason}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="space-y-2">
              <h3 className="font-medium">Employee-wise performance</h3>
              <div className="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Employee</TableHead>
                      <TableHead className="text-right">Assigned</TableHead>
                      <TableHead className="text-right">Done in period</TableHead>
                      <TableHead className="text-right">Overdue</TableHead>
                      <TableHead className="text-right">Completion</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {r.employees.map((e) => (
                      <TableRow key={e.employeeId ?? "none"}>
                        <TableCell>{e.name}</TableCell>
                        <TableCell className="text-right tabular-nums">{e.assigned}</TableCell>
                        <TableCell className="text-right tabular-nums">{e.completedInPeriod}</TableCell>
                        <TableCell className="text-right tabular-nums">{e.overdue}</TableCell>
                        <TableCell className="text-right tabular-nums">{e.completionPct}%</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </section>
            <section className="space-y-2">
              <h3 className="font-medium">Pending tasks</h3>
              <TaskList tasks={r.pending} empty="No pending tasks." dateField="due" />
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ReportsPanel({ projectId }: { projectId: string }) {
  const trpc = useTRPC();
  const invalidate = useInvalidateProjects();
  const reports = useQuery(trpc.monitoring.listReports.queryOptions({ projectId }));
  const generate = useMutation(trpc.monitoring.generateReport.mutationOptions({}));
  const [viewing, setViewing] = useState<string | null>(null);

  const run = async (type: "DAILY" | "WEEKLY") => {
    try {
      const res = await generate.mutateAsync({ projectId, type });
      await invalidate();
      setViewing(res.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not generate the report");
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Daily and weekly reports are generated automatically by the scheduler. You can also create one for
          the current period.
        </p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => run("DAILY")} disabled={generate.isPending}>
            {generate.isPending ? <Spinner /> : <FileBarChart />} Today so far
          </Button>
          <Button variant="outline" onClick={() => run("WEEKLY")} disabled={generate.isPending}>
            {generate.isPending ? <Spinner /> : <FileBarChart />} This week so far
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Type</TableHead>
              <TableHead>Period</TableHead>
              <TableHead className="text-right">Completion</TableHead>
              <TableHead className="text-right">Done in period</TableHead>
              <TableHead className="text-right">Overdue</TableHead>
              <TableHead>Health</TableHead>
              <TableHead>Source</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {reports.isLoading && (
              <TableRow>
                <TableCell colSpan={8}>
                  <Skeleton className="h-6" />
                </TableCell>
              </TableRow>
            )}
            {reports.data?.length === 0 && (
              <TableRow>
                <TableCell colSpan={8} className="py-10 text-center text-sm text-muted-foreground">
                  No reports yet.
                </TableCell>
              </TableRow>
            )}
            {reports.data?.map((r) => (
              <TableRow key={r.id}>
                <TableCell>
                  <Badge variant="outline" className="font-normal">
                    {r.type === "DAILY" ? "Daily" : "Weekly"}
                  </Badge>
                </TableCell>
                <TableCell className="text-sm whitespace-nowrap">{periodLabel(r.type, r.periodStart, r.periodEnd)}</TableCell>
                <TableCell className="text-right tabular-nums">{r.completionPct}%</TableCell>
                <TableCell className="text-right tabular-nums">{r.completedInPeriod}</TableCell>
                <TableCell className="text-right tabular-nums">{r.overdue}</TableCell>
                <TableCell>
                  <HealthBadge status={r.health} />
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {r.generatedBy === "system" ? "Scheduled" : "On demand"}
                </TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon-sm" aria-label="View report" onClick={() => setViewing(r.id)}>
                      <Eye />
                    </Button>
                    <Button variant="ghost" size="icon-sm" asChild aria-label="Download PDF">
                      <a href={`/api/projects/${projectId}/reports/${r.id}`}>
                        <Download />
                      </a>
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {viewing && <ReportViewer id={viewing} projectId={projectId} onClose={() => setViewing(null)} />}
    </div>
  );
}
