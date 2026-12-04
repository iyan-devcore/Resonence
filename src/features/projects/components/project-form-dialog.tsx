"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";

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
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";

import { fromDateInput, toDateInput } from "../lib/format";
import { useInvalidateProjects } from "../hooks/use-invalidate-projects";

interface ProjectValues {
  id?: string;
  name: string;
  code: string | null;
  description: string | null;
  objectives: string | null;
  clientName: string | null;
  managerName: string | null;
  startDate: Date;
  endDate: Date;
}

export function ProjectFormDialog({
  open,
  onOpenChange,
  project,
  defaultJiraKey,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project?: ProjectValues;
  defaultJiraKey?: string | null;
}) {
  const trpc = useTRPC();
  const router = useRouter();
  const invalidate = useInvalidateProjects();
  const editing = !!project?.id;

  const [form, setForm] = useState(() => ({
    name: project?.name ?? "",
    code: project?.code ?? "",
    clientName: project?.clientName ?? "",
    managerName: project?.managerName ?? "",
    startDate: toDateInput(project?.startDate ?? new Date()),
    endDate: toDateInput(project?.endDate ?? null),
    description: project?.description ?? "",
    objectives: project?.objectives ?? "",
    jiraProjectKey: defaultJiraKey ?? "",
  }));
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const create = useMutation(trpc.projects.create.mutationOptions({}));
  const update = useMutation(trpc.projects.update.mutationOptions({}));
  const pending = create.isPending || update.isPending;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const startDate = fromDateInput(form.startDate);
    const endDate = fromDateInput(form.endDate);
    if (!form.name.trim() || !startDate || !endDate) {
      toast.error("Name, start date and end date are required");
      return;
    }
    const values = {
      name: form.name,
      code: form.code,
      clientName: form.clientName,
      managerName: form.managerName,
      description: form.description,
      objectives: form.objectives,
      startDate,
      endDate,
    };

    try {
      if (editing) {
        await update.mutateAsync({ id: project!.id!, ...values });
        toast.success("Project updated");
      } else {
        const res = await create.mutateAsync({ ...values, jiraProjectKey: form.jiraProjectKey });
        if (res.linkError) toast.warning(`Project created, but Jira linking failed: ${res.linkError}`);
        else toast.success(form.jiraProjectKey ? "Project created and linked to Jira" : "Project created");
        router.push(`/projects/${res.id}`);
      }
      await invalidate();
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Something went wrong");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit project" : "New project"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "Update project details used on the dashboard and in reports."
              : "Projects group tasks, track progress and can sync with a Jira project."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-[1fr_140px]">
            <div className="grid gap-1.5">
              <Label htmlFor="p-name">Project name</Label>
              <Input id="p-name" value={form.name} onChange={set("name")} required maxLength={120} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="p-code">Code</Label>
              <Input id="p-code" value={form.code} onChange={set("code")} maxLength={20} placeholder="RSN" />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="p-client">Client</Label>
              <Input id="p-client" value={form.clientName} onChange={set("clientName")} maxLength={120} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="p-manager">Project manager</Label>
              <Input id="p-manager" value={form.managerName} onChange={set("managerName")} maxLength={120} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="p-start">Start date</Label>
              <Input id="p-start" type="date" value={form.startDate} onChange={set("startDate")} required />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="p-end">End date</Label>
              <Input id="p-end" type="date" value={form.endDate} min={form.startDate} onChange={set("endDate")} required />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="p-desc">Description</Label>
            <Textarea id="p-desc" value={form.description} onChange={set("description")} rows={2} maxLength={2000} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="p-obj">Objectives</Label>
            <Textarea
              id="p-obj"
              value={form.objectives}
              onChange={set("objectives")}
              rows={3}
              maxLength={4000}
              placeholder="What this project must achieve; used in the closure report."
            />
          </div>
          {!editing && (
            <div className="grid gap-1.5">
              <Label htmlFor="p-jira">Jira project key (optional)</Label>
              <Input
                id="p-jira"
                value={form.jiraProjectKey}
                onChange={set("jiraProjectKey")}
                placeholder="KAN"
                className="uppercase"
                maxLength={10}
              />
              <p className="text-xs text-muted-foreground">
                Existing issues are imported and new tasks are created in Jira. Leave empty to link later.
              </p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner />}
              {editing ? "Save changes" : "Create project"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
