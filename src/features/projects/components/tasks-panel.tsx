"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useDebounce } from "use-debounce";
import { ExternalLink, MoreHorizontal, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";

import type { TaskStatus } from "@/generated/prisma/client";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

import { TASK_STATUSES, TASK_STATUS_LABELS, TASK_TYPE_LABELS } from "../data/constants";
import { formatDay } from "../lib/format";
import { useInvalidateProjects } from "../hooks/use-invalidate-projects";
import { PriorityBadge, SyncBadge, TaskStatusBadge } from "./badges";
import { TaskFormDialog, type EditableTask } from "./task-form-dialog";

const DAY_MS = 24 * 60 * 60 * 1000;

export function TasksPanel({
  projectId,
  readOnly,
  linked,
}: {
  projectId: string;
  readOnly: boolean;
  linked: boolean;
}) {
  const trpc = useTRPC();
  const invalidate = useInvalidateProjects();
  const [search, setSearch] = useState("");
  const [debounced] = useDebounce(search, 300);
  const [status, setStatus] = useState<TaskStatus | "all">("all");
  const [assignee, setAssignee] = useState("all");
  const [dialog, setDialog] = useState<{ task?: EditableTask } | null>(null);

  const employees = useQuery(trpc.employees.list.queryOptions());
  const tasks = useQuery({
    ...trpc.tasks.list.queryOptions({
      projectId,
      search: debounced || undefined,
      status: status === "all" ? undefined : status,
      assigneeId: assignee === "all" ? undefined : assignee,
    }),
    // While pushes to Jira are in flight, poll so keys and sync states appear
    // (only for recent edits, so a job in long retry backoff doesn't poll forever)
    refetchInterval: (query) =>
      query.state.data?.some(
        (t) => t.syncStatus === "PENDING" && Date.now() - new Date(t.updatedAt).getTime() < 2 * 60_000,
      )
        ? 3000
        : false,
  });

  const remove = useMutation(trpc.tasks.delete.mutationOptions({}));
  const retry = useMutation(trpc.tasks.retrySync.mutationOptions({}));

  const run = async (action: () => Promise<unknown>, success: string) => {
    try {
      await action();
      toast.success(success);
      await invalidate();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Action failed");
    }
  };

  // Captured once per mount so renders stay pure
  const [now] = useState(() => Date.now());

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title or Jira key"
            className="h-9 pl-8"
          />
        </div>
        <Select value={status} onValueChange={(v) => setStatus(v as TaskStatus | "all")}>
          <SelectTrigger className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            {TASK_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {TASK_STATUS_LABELS[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={assignee} onValueChange={setAssignee}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Everyone</SelectItem>
            <SelectItem value="unassigned">Unassigned</SelectItem>
            {employees.data?.map((e) => (
              <SelectItem key={e.id} value={e.id}>
                {e.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!readOnly && (
          <Button onClick={() => setDialog({})}>
            <Plus /> New task
          </Button>
        )}
      </div>

      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-24">Key</TableHead>
              <TableHead>Title</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Priority</TableHead>
              <TableHead>Assignee</TableHead>
              <TableHead>Due</TableHead>
              <TableHead>Jira sync</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {tasks.isLoading &&
              [...Array(4)].map((_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={8}>
                    <Skeleton className="h-6" />
                  </TableCell>
                </TableRow>
              ))}
            {tasks.data?.length === 0 && (
              <TableRow>
                <TableCell colSpan={8} className="py-10 text-center text-sm text-muted-foreground">
                  No tasks found.
                </TableCell>
              </TableRow>
            )}
            {tasks.data?.map((t) => {
              const overdue =
                t.status !== "DONE" && t.dueDate && now >= new Date(t.dueDate).getTime() + DAY_MS;
              const deletable = !t.jiraIssueId || t.syncStatus === "DETACHED";
              return (
                <TableRow
                  key={t.id}
                  className={cn(!readOnly && "cursor-pointer")}
                  onClick={() => !readOnly && setDialog({ task: t })}
                >
                  <TableCell className="font-mono text-xs">
                    {t.jiraUrl ? (
                      <a
                        href={t.jiraUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 hover:underline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {t.jiraIssueKey}
                        <ExternalLink className="size-3" />
                      </a>
                    ) : (
                      <span className="text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="max-w-80">
                    <p className="truncate font-medium">{t.title}</p>
                    <p className="text-xs text-muted-foreground">{TASK_TYPE_LABELS[t.type]}</p>
                  </TableCell>
                  <TableCell>
                    <TaskStatusBadge status={t.status} />
                  </TableCell>
                  <TableCell>
                    <PriorityBadge priority={t.priority} />
                  </TableCell>
                  <TableCell className="text-sm">{t.assignee?.name ?? "–"}</TableCell>
                  <TableCell className={cn("text-sm whitespace-nowrap", overdue && "font-medium text-destructive")}>
                    {formatDay(t.dueDate)}
                    {overdue && <span className="sr-only"> (overdue)</span>}
                  </TableCell>
                  <TableCell>
                    <SyncBadge status={t.syncStatus} error={t.syncError} />
                  </TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    {!readOnly && (t.syncStatus === "FAILED" || deletable) && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-sm" aria-label="Task actions">
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {t.syncStatus === "FAILED" && (
                            <DropdownMenuItem
                              onClick={() => run(() => retry.mutateAsync({ id: t.id }), "Retrying sync")}
                            >
                              <RefreshCw /> Retry Jira sync
                            </DropdownMenuItem>
                          )}
                          {deletable && (
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() => {
                                if (confirm(`Delete "${t.title}"?`)) {
                                  void run(() => remove.mutateAsync({ id: t.id }), "Task deleted");
                                }
                              }}
                            >
                              <Trash2 /> Delete
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {tasks.data?.some((t) => t.syncStatus === "FAILED") && (
        <p className="text-xs text-muted-foreground">
          Hover a failed sync to see the error, or open the Jira tab for the integration log.
        </p>
      )}

      {dialog && (
        <TaskFormDialog
          projectId={projectId}
          task={dialog.task}
          open
          onOpenChange={(o) => !o && setDialog(null)}
          linked={linked}
        />
      )}
    </div>
  );
}
