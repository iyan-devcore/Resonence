"use client";

import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, PlugZap, RefreshCw, XCircle } from "lucide-react";
import { toast } from "sonner";

import { useTRPC } from "@/trpc/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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

import { formatDateTime, formatDay } from "../lib/format";
import { useInvalidateProjects } from "../hooks/use-invalidate-projects";
import { STATUS_COLORS } from "./badges";

function Check({ ok, label, detail }: { ok: boolean; label: string; detail?: React.ReactNode }) {
  const Icon = ok ? CheckCircle2 : XCircle;
  return (
    <li className="flex items-start gap-2">
      <Icon className="mt-0.5 size-4 shrink-0" style={{ color: ok ? STATUS_COLORS.good : STATUS_COLORS.neutral }} aria-hidden />
      <div>
        <p>{label}</p>
        {detail && <p className="text-xs break-all text-muted-foreground">{detail}</p>}
      </div>
    </li>
  );
}

const LEVEL_STYLE = {
  INFO: "text-muted-foreground",
  WARN: "text-[#b7791f]",
  ERROR: "text-destructive",
} as const;

export function IntegrationPanel({ projectId }: { projectId: string }) {
  const trpc = useTRPC();
  const invalidate = useInvalidateProjects();
  const { data: project } = useSuspenseQuery(trpc.projects.getById.queryOptions({ id: projectId }));
  const { data: status } = useSuspenseQuery(trpc.jira.status.queryOptions());
  const [linkKey, setLinkKey] = useState(status.defaultProjectKey);
  const [level, setLevel] = useState<"all" | "INFO" | "WARN" | "ERROR">("all");

  const test = useMutation(trpc.jira.testConnection.mutationOptions({}));
  const link = useMutation(trpc.projects.linkJira.mutationOptions({}));
  const sync = useMutation(trpc.jira.syncNow.mutationOptions({}));
  const retry = useMutation(trpc.jira.retryJob.mutationOptions({}));

  const linked = !!project.jiraProjectKey;
  const info = useQuery({
    ...trpc.jira.projectInfo.queryOptions({ projectKey: project.jiraProjectKey ?? "KAN" }),
    enabled: status.configured && linked,
  });
  const issues = useInfiniteQuery({
    ...trpc.jira.issues.infiniteQueryOptions(
      { projectId },
      { getNextPageParam: (last) => last.nextCursor ?? undefined },
    ),
    enabled: status.configured && linked,
  });
  const logs = useQuery(
    trpc.jira.logs.queryOptions({ projectId, level: level === "all" ? undefined : level, limit: 100 }),
  );
  const failed = useQuery(trpc.jira.failedJobs.queryOptions());

  const runSync = async (full: boolean) => {
    try {
      const res = await sync.mutateAsync({ projectId, full });
      const r = res.reconcile;
      toast.success(
        r
          ? `Synced: ${res.jobs.succeeded} pushed, ${r.created} imported, ${r.updated} updated${r.detached ? `, ${r.detached} detached` : ""}`
          : "Sync complete",
      );
      await invalidate();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Sync failed");
    }
  };

  const runLink = async () => {
    try {
      const res = await link.mutateAsync({ projectId, jiraProjectKey: linkKey });
      toast.success(`Linked. Imported ${res?.created ?? 0} issue(s) from Jira.`);
      await invalidate();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not link the project");
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Connection</CardTitle>
            <CardDescription>Credentials stay on the server and are never sent to the browser.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <ul className="space-y-2">
              <Check
                ok={status.configured}
                label={status.configured ? "Jira credentials configured" : "Jira credentials missing"}
                detail={status.configured ? `${status.baseUrl} as ${status.accountEmail}` : `Set ${status.missingVars.join(", ")}`}
              />
              <Check
                ok={status.webhookSecretSet}
                label="Webhook secret (JIRA_WEBHOOK_SECRET)"
                detail={`Webhook URL: ${status.webhookUrl}`}
              />
              <Check
                ok={status.cronSecretSet}
                label="Scheduled reconciliation (CRON_SECRET)"
                detail={
                  status.scheduler?.lastRunAt
                    ? `Last run ${formatDateTime(status.scheduler.lastRunAt)}${status.schedulerIntervalMinutes ? `, every ${status.schedulerIntervalMinutes} min` : ""}`
                    : status.schedulerIntervalMinutes
                      ? `In-process every ${status.schedulerIntervalMinutes} min; not run yet`
                      : `Call ${status.cronUrl} from a scheduler`
                }
              />
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                disabled={!status.configured || test.isPending}
                onClick={() => test.mutate({ projectKey: project.jiraProjectKey ?? undefined })}
              >
                {test.isPending ? <Spinner /> : <PlugZap />} Test connection
              </Button>
              {status.pendingJobs > 0 && <Badge variant="outline">{status.pendingJobs} queued</Badge>}
              {status.failedJobs > 0 && <Badge variant="destructive">{status.failedJobs} failed</Badge>}
            </div>
            {test.data && (
              <div className="rounded-md border p-3 text-xs">
                {test.data.ok ? (
                  <p className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="size-4" style={{ color: STATUS_COLORS.good }} aria-hidden />
                    Connected as {test.data.account?.displayName} · project {test.data.project?.key} ({test.data.project?.name}) · Jira {test.data.server?.version ?? "Cloud"}
                  </p>
                ) : (
                  <p className="flex items-start gap-1.5 text-destructive">
                    <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> {test.data.error}
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Jira project</CardTitle>
            <CardDescription>
              {linked ? "Tasks in this project are synchronised with this Jira project." : "Link this project to start syncing."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            {!linked ? (
              <div className="flex gap-2">
                <Input
                  value={linkKey}
                  onChange={(e) => setLinkKey(e.target.value.toUpperCase())}
                  className="w-32 uppercase"
                  aria-label="Jira project key"
                />
                <Button disabled={!status.configured || link.isPending || !linkKey} onClick={runLink}>
                  {link.isPending && <Spinner />} Link and import
                </Button>
              </div>
            ) : info.isLoading ? (
              <Skeleton className="h-20" />
            ) : info.error ? (
              <p className="text-destructive">{info.error.message}</p>
            ) : info.data ? (
              <dl className="grid grid-cols-2 gap-3">
                <div>
                  <dt className="text-xs text-muted-foreground">Project</dt>
                  <dd>
                    <a href={info.data.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium hover:underline">
                      {info.data.key} · {info.data.name} <ExternalLink className="size-3" />
                    </a>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Type</dt>
                  <dd>{info.data.style}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Lead</dt>
                  <dd>{info.data.lead ?? "–"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Issue types</dt>
                  <dd>{info.data.issueTypes.join(", ")}</dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-xs text-muted-foreground">Last reconciled</dt>
                  <dd>{formatDateTime(project.jiraLastReconciledAt)}</dd>
                </div>
              </dl>
            ) : null}
            {linked && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={!status.configured || sync.isPending} onClick={() => runSync(false)}>
                  {sync.isPending ? <Spinner /> : <RefreshCw />} Sync now
                </Button>
                <Button variant="ghost" disabled={!status.configured || sync.isPending} onClick={() => runSync(true)}>
                  Full resync
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {linked && status.configured && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Issues in Jira</CardTitle>
            <CardDescription>Live view of {project.jiraProjectKey}, most recently updated first.</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {issues.isLoading ? (
              <Skeleton className="h-24" />
            ) : issues.error ? (
              <p className="text-sm text-destructive">{issues.error.message}</p>
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-24">Key</TableHead>
                      <TableHead>Summary</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Assignee</TableHead>
                      <TableHead>Due</TableHead>
                      <TableHead>In app</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {issues.data?.pages.flatMap((p) => p.issues).map((i) => (
                      <TableRow key={i.id}>
                        <TableCell className="font-mono text-xs">
                          <a href={i.url} target="_blank" rel="noreferrer" className="hover:underline">
                            {i.key}
                          </a>
                        </TableCell>
                        <TableCell className="max-w-72 truncate">{i.summary}</TableCell>
                        <TableCell className="text-sm">{i.status}</TableCell>
                        <TableCell className="text-sm">{i.assignee ?? "–"}</TableCell>
                        <TableCell className="text-sm whitespace-nowrap">{formatDay(i.dueDate)}</TableCell>
                        <TableCell className="text-xs">
                          {i.linked ? "Linked" : <span className="text-muted-foreground">Not yet imported</span>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {issues.hasNextPage && (
                  <Button variant="ghost" size="sm" className="mt-2" onClick={() => issues.fetchNextPage()} disabled={issues.isFetchingNextPage}>
                    {issues.isFetchingNextPage && <Spinner />} Load more
                  </Button>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}

      {failed.data && failed.data.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Failed syncs</CardTitle>
            <CardDescription>These changes could not be pushed to Jira after all retries.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {failed.data.map((job) => (
              <div key={job.id} className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    {job.task.jiraIssueKey && <span className="mr-1.5 font-mono text-xs">{job.task.jiraIssueKey}</span>}
                    {job.task.title}
                  </p>
                  <p className="text-xs break-words text-destructive">{job.lastError}</p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={retry.isPending}
                  onClick={async () => {
                    try {
                      await retry.mutateAsync({ jobId: job.id });
                      toast.success("Retried");
                      await invalidate();
                    } catch (error) {
                      toast.error(error instanceof Error ? error.message : "Retry failed");
                    }
                  }}
                >
                  Retry
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div className="space-y-1.5">
            <CardTitle className="text-base">Integration log</CardTitle>
            <CardDescription>Last 100 events for this project (kept for 30 days).</CardDescription>
          </div>
          <Select value={level} onValueChange={(v) => setLevel(v as typeof level)}>
            <SelectTrigger size="sm" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All levels</SelectItem>
              <SelectItem value="INFO">Info</SelectItem>
              <SelectItem value="WARN">Warnings</SelectItem>
              <SelectItem value="ERROR">Errors</SelectItem>
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {logs.data?.length === 0 ? (
            <p className="text-sm text-muted-foreground">No events yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-32">Time</TableHead>
                  <TableHead className="w-20">Level</TableHead>
                  <TableHead className="w-28">Direction</TableHead>
                  <TableHead>Event</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logs.data?.map((log) => (
                  <TableRow key={log.id}>
                    <TableCell className="text-xs whitespace-nowrap">{formatDateTime(log.createdAt)}</TableCell>
                    <TableCell className={`text-xs font-medium ${LEVEL_STYLE[log.level]}`}>{log.level}</TableCell>
                    <TableCell className="text-xs">
                      {log.direction === "OUTBOUND" ? "App → Jira" : log.direction === "INBOUND" ? "Jira → App" : "System"}
                    </TableCell>
                    <TableCell className="text-xs">
                      <span className="font-mono text-muted-foreground">{log.action}</span>{" "}
                      {log.jiraIssueKey && <span className="font-mono">{log.jiraIssueKey} </span>}
                      {log.message}
                      {log.durationMs !== null && <span className="text-muted-foreground"> ({log.durationMs} ms)</span>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
