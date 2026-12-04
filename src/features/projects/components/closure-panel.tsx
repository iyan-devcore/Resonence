"use client";

import { useState } from "react";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock3, Download, Lock, XCircle } from "lucide-react";
import { toast } from "sonner";

import type { ApprovalRole } from "@/generated/prisma/client";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import { APPROVAL_ROLE_LABELS } from "../data/constants";
import { formatDateTime, formatDay } from "../lib/format";
import { useInvalidateProjects } from "../hooks/use-invalidate-projects";
import { HealthBadge, STATUS_COLORS } from "./badges";

function ApprovalDialog({
  projectId,
  role,
  defaultName,
  onClose,
}: {
  projectId: string;
  role: ApprovalRole;
  defaultName: string;
  onClose: () => void;
}) {
  const trpc = useTRPC();
  const invalidate = useInvalidateProjects();
  const record = useMutation(trpc.projects.recordApproval.mutationOptions({}));
  const [form, setForm] = useState({
    decision: "APPROVED" as "APPROVED" | "REJECTED",
    approverName: defaultName,
    approverTitle: "",
    approverEmail: "",
    comments: "",
  });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await record.mutateAsync({ projectId, role, ...form });
      toast.success(`${APPROVAL_ROLE_LABELS[role]} decision recorded`);
      await invalidate();
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the decision");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{APPROVAL_ROLE_LABELS[role]} sign-off</DialogTitle>
          <DialogDescription>
            {role === "CLIENT"
              ? "Record the client's decision on the closure report (for example after their written sign-off)."
              : "Only organisation admins can record the project manager's approval."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-1.5">
            <Label>Decision</Label>
            <Select value={form.decision} onValueChange={(v) => setForm({ ...form, decision: v as typeof form.decision })}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="APPROVED">Approve closure</SelectItem>
                <SelectItem value="REJECTED">Reject closure</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="a-name">Approver name</Label>
              <Input id="a-name" value={form.approverName} onChange={(e) => setForm({ ...form, approverName: e.target.value })} required minLength={2} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="a-title">Title</Label>
              <Input id="a-title" value={form.approverTitle} onChange={(e) => setForm({ ...form, approverTitle: e.target.value })} />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="a-email">Email</Label>
            <Input id="a-email" type="email" value={form.approverEmail} onChange={(e) => setForm({ ...form, approverEmail: e.target.value })} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="a-comments">Comments{form.decision === "REJECTED" && " (required)"}</Label>
            <Textarea
              id="a-comments"
              rows={3}
              value={form.comments}
              onChange={(e) => setForm({ ...form, comments: e.target.value })}
              required={form.decision === "REJECTED"}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={record.isPending} variant={form.decision === "REJECTED" ? "destructive" : "default"}>
              {record.isPending && <Spinner />}
              {form.decision === "APPROVED" ? "Record approval" : "Record rejection"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ClosurePanel({ projectId }: { projectId: string }) {
  const trpc = useTRPC();
  const invalidate = useInvalidateProjects();
  const { data: project } = useSuspenseQuery(trpc.projects.getById.queryOptions({ id: projectId }));
  const report = useQuery(trpc.monitoring.closureReport.queryOptions({ projectId }));

  const initiate = useMutation(trpc.projects.initiateClosure.mutationOptions({}));
  const withdraw = useMutation(trpc.projects.withdrawClosure.mutationOptions({}));
  const close = useMutation(trpc.projects.close.mutationOptions({}));

  const [outcome, setOutcome] = useState(project.finalOutcome ?? "");
  const [lessons, setLessons] = useState(project.lessonsLearned ?? "");
  const [approving, setApproving] = useState<ApprovalRole | null>(null);

  const run = async (action: () => Promise<unknown>, success: string) => {
    try {
      await action();
      toast.success(success);
      await invalidate();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Action failed");
    }
  };

  const approvals = Object.fromEntries(project.approvals.map((a) => [a.role, a])) as Partial<
    Record<ApprovalRole, (typeof project.approvals)[number]>
  >;
  const allApproved = (["PROJECT_MANAGER", "CLIENT"] as const).every((r) => approvals[r]?.decision === "APPROVED");
  const pdfHref = `/api/projects/${projectId}/closure-report`;

  const steps = [
    { label: "Prepare report", done: project.status === "CLOSURE_PENDING" || project.status === "CLOSED" },
    { label: "Approvals", done: allApproved || project.status === "CLOSED" },
    { label: "Closed", done: project.status === "CLOSED" },
  ];

  return (
    <div className="space-y-4">
      <ol className="flex flex-wrap items-center gap-2 text-sm">
        {steps.map((s, i) => (
          <li key={s.label} className="flex items-center gap-2">
            <span
              className={cn(
                "flex size-6 items-center justify-center rounded-full border text-xs font-medium",
                s.done && "border-transparent bg-foreground text-background",
              )}
            >
              {s.done ? "✓" : i + 1}
            </span>
            <span className={cn(!s.done && "text-muted-foreground")}>{s.label}</span>
            {i < steps.length - 1 && <span className="mx-1 h-px w-8 bg-border" aria-hidden />}
          </li>
        ))}
      </ol>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle className="text-base">Closure report</CardTitle>
            <CardDescription>
              {project.status === "CLOSED"
                ? `Final report, frozen at closure on ${formatDateTime(project.closedAt)}.`
                : "A live draft: it updates as tasks change until the project is closed."}
            </CardDescription>
          </div>
          <Button variant="outline" asChild>
            <a href={pdfHref}>
              <Download /> {project.status === "CLOSED" ? "Download final PDF" : "Download draft PDF"}
            </a>
          </Button>
        </CardHeader>
        <CardContent>
          {!report.data ? (
            <Skeleton className="h-20" />
          ) : (
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
              {[
                ["Tasks", report.data.summary.total],
                ["Completed", `${report.data.summary.completed} (${report.data.summary.completionPct}%)`],
                ["Deliverables", report.data.deliverables.length],
                ["Bugs resolved", `${report.data.bugs.resolved}/${report.data.bugs.total}`],
                ["Pending issues", report.data.pendingIssues.length],
                ["Risks", report.data.risks.length],
              ].map(([label, value]) => (
                <div key={label} className="rounded-md border p-3">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="font-semibold tabular-nums">{value}</dd>
                </div>
              ))}
              <div className="col-span-full flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <HealthBadge status={report.data.health.status} />
                Planned {formatDay(report.data.timeline.plannedStart)} – {formatDay(report.data.timeline.plannedEnd)}
              </div>
            </dl>
          )}
        </CardContent>
      </Card>

      {(project.status === "ACTIVE" || project.status === "ON_HOLD") && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Start closure</CardTitle>
            <CardDescription>
              Record the final outcome. Closure then needs approval from the project manager and the client.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {report.data && report.data.pendingIssues.length > 0 && (
              <p className="text-sm">
                <span className="font-medium">{report.data.pendingIssues.length} task(s) are still open.</span>{" "}
                <span className="text-muted-foreground">They will be listed as pending issues in the report.</span>
              </p>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="c-outcome">Final project outcome</Label>
              <Textarea id="c-outcome" rows={4} value={outcome} onChange={(e) => setOutcome(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="c-lessons">Lessons learned (optional)</Label>
              <Textarea id="c-lessons" rows={3} value={lessons} onChange={(e) => setLessons(e.target.value)} />
            </div>
            <div>
              <Button
                disabled={initiate.isPending || outcome.trim().length < 10}
                onClick={() =>
                  run(
                    () => initiate.mutateAsync({ projectId, finalOutcome: outcome, lessonsLearned: lessons }),
                    "Closure started. Collect the approvals next.",
                  )
                }
              >
                {initiate.isPending && <Spinner />} Start closure
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {(project.status === "CLOSURE_PENDING" || project.status === "CLOSED") && (
        <div className="grid gap-4 md:grid-cols-2">
          {(["PROJECT_MANAGER", "CLIENT"] as const).map((role) => {
            const a = approvals[role];
            const Icon = !a ? Clock3 : a.decision === "APPROVED" ? CheckCircle2 : XCircle;
            const color = !a ? STATUS_COLORS.neutral : a.decision === "APPROVED" ? STATUS_COLORS.good : STATUS_COLORS.critical;
            return (
              <Card key={role}>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Icon className="size-4" style={{ color }} aria-hidden />
                    {APPROVAL_ROLE_LABELS[role]} approval
                  </CardTitle>
                  <CardDescription>
                    {!a ? "Pending" : `${a.decision === "APPROVED" ? "Approved" : "Rejected"} by ${a.approverName} on ${formatDateTime(a.decidedAt)}`}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {a?.comments && <p className="text-muted-foreground">“{a.comments}”</p>}
                  {a?.recordedByName && (
                    <p className="text-xs text-muted-foreground">Recorded by {a.recordedByName}</p>
                  )}
                  {project.status === "CLOSURE_PENDING" && (
                    <Button variant={a ? "outline" : "default"} size="sm" onClick={() => setApproving(role)}>
                      {a ? "Change decision" : "Record decision"}
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {project.status === "CLOSURE_PENDING" && (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm">
              <p className="font-medium">Final closure</p>
              <p className="text-muted-foreground">
                {allApproved
                  ? "Both approvals are in. Closing freezes the report and makes the project read-only."
                  : "Available once the project manager and the client have both approved."}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                disabled={withdraw.isPending}
                onClick={() => run(() => withdraw.mutateAsync({ projectId }), "Closure withdrawn")}
              >
                Withdraw
              </Button>
              <Button
                disabled={!allApproved || close.isPending}
                onClick={() => {
                  if (confirm("Close this project? This cannot be undone.")) {
                    void run(() => close.mutateAsync({ projectId }), "Project closed");
                  }
                }}
              >
                {close.isPending ? <Spinner /> : <Lock />} Close project
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {approving && (
        <ApprovalDialog
          projectId={projectId}
          role={approving}
          defaultName={approving === "CLIENT" ? (project.clientName ?? "") : (project.managerName ?? "")}
          onClose={() => setApproving(null)}
        />
      )}
    </div>
  );
}
