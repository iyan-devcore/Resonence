"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import type { TaskPriority, TaskStatus, TaskType } from "@/generated/prisma/client";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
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
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from "../data/constants";
import { fromDateInput, toDateInput } from "../lib/format";
import { useInvalidateProjects } from "../hooks/use-invalidate-projects";

export interface EditableTask {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  type: TaskType;
  assigneeId: string | null;
  dueDate: Date | null;
  jiraIssueKey: string | null;
}

export function TaskFormDialog({
  projectId,
  task,
  open,
  onOpenChange,
  linked,
}: {
  projectId: string;
  task?: EditableTask;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  linked: boolean;
}) {
  const trpc = useTRPC();
  const invalidate = useInvalidateProjects();
  const employees = useQuery(trpc.employees.list.queryOptions());
  const editing = !!task;

  const [form, setForm] = useState(() => ({
    title: task?.title ?? "",
    description: task?.description ?? "",
    status: task?.status ?? ("TODO" as TaskStatus),
    priority: task?.priority ?? ("MEDIUM" as TaskPriority),
    type: task?.type ?? ("TASK" as TaskType),
    assigneeId: task?.assigneeId ?? "none",
    dueDate: toDateInput(task?.dueDate ?? null),
  }));

  const create = useMutation(trpc.tasks.create.mutationOptions({}));
  const update = useMutation(trpc.tasks.update.mutationOptions({}));
  // Disabling submit while pending prevents double-submits creating duplicates
  const pending = create.isPending || update.isPending;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    const values = {
      title: form.title,
      description: form.description,
      status: form.status,
      priority: form.priority,
      type: form.type,
      assigneeId: form.assigneeId === "none" ? null : form.assigneeId,
      dueDate: fromDateInput(form.dueDate),
    };
    try {
      if (editing) {
        const res = await update.mutateAsync({ id: task!.id, ...values });
        toast.success(
          res.changed.length > 0 && linked && task!.jiraIssueKey
            ? `Saved. Syncing to ${task!.jiraIssueKey}...`
            : "Task saved",
        );
      } else {
        await create.mutateAsync({ projectId, ...values });
        toast.success(linked ? "Task created. Creating the Jira issue..." : "Task created");
      }
      await invalidate();
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the task");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editing ? `Edit task${task!.jiraIssueKey ? ` ${task!.jiraIssueKey}` : ""}` : "New task"}
          </DialogTitle>
          <DialogDescription>
            {linked
              ? "Changes are synchronised with Jira automatically."
              : "This project is not linked to Jira; the task stays local."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="t-title">Title</Label>
            <Input
              id="t-title"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              required
              maxLength={255}
              autoFocus
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="t-desc">Description</Label>
            <Textarea
              id="t-desc"
              rows={3}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Status</Label>
              <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v as TaskStatus })}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TASK_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {TASK_STATUS_LABELS[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label>Priority</Label>
              <Select
                value={form.priority}
                onValueChange={(v) => setForm({ ...form, priority: v as TaskPriority })}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TASK_PRIORITIES.map((p) => (
                    <SelectItem key={p} value={p}>
                      {TASK_PRIORITY_LABELS[p]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label>Type</Label>
              <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v as TaskType })}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TASK_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {TASK_TYPE_LABELS[t]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {editing && task!.jiraIssueKey && (
                <p className="text-xs text-muted-foreground">Type changes are not pushed to Jira.</p>
              )}
            </div>
            <div className="grid gap-1.5">
              <Label>Assignee</Label>
              <Select value={form.assigneeId} onValueChange={(v) => setForm({ ...form, assigneeId: v })}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Unassigned</SelectItem>
                  {employees.data
                    ?.filter((e) => e.active || e.id === form.assigneeId)
                    .map((e) => (
                      <SelectItem key={e.id} value={e.id}>
                        {e.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="t-due">Due date</Label>
              <Input
                id="t-due"
                type="date"
                value={form.dueDate}
                onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner />}
              {editing ? "Save" : "Create task"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
