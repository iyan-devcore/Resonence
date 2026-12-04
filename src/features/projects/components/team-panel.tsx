"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useDebounce } from "use-debounce";
import { CheckCircle2, Download, Link2, Plus, UserRound } from "lucide-react";
import { toast } from "sonner";

import { useTRPC } from "@/trpc/client";
import { Badge } from "@/components/ui/badge";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import { useInvalidateProjects } from "../hooks/use-invalidate-projects";
import { STATUS_COLORS } from "./badges";

interface EmployeeRow {
  id: string;
  name: string;
  email: string | null;
  designation: string | null;
  jiraAccountId: string | null;
  active: boolean;
}

function EmployeeDialog({
  employee,
  jiraEnabled,
  jiraProjectKey,
  onClose,
}: {
  employee?: EmployeeRow;
  jiraEnabled: boolean;
  jiraProjectKey: string | null;
  onClose: () => void;
}) {
  const trpc = useTRPC();
  const invalidate = useInvalidateProjects();
  const [form, setForm] = useState({
    name: employee?.name ?? "",
    email: employee?.email ?? "",
    designation: employee?.designation ?? "",
    jiraAccountId: employee?.jiraAccountId ?? null,
    jiraName: employee?.jiraAccountId ? "Linked" : null as string | null,
    active: employee?.active ?? true,
  });
  const [query, setQuery] = useState(employee?.email ?? "");
  const [debounced] = useDebounce(query, 300);

  const users = useQuery({
    ...trpc.employees.searchJiraUsers.queryOptions({
      query: debounced,
      projectKey: jiraProjectKey ?? undefined,
    }),
    enabled: jiraEnabled && debounced.length >= 2,
  });

  const create = useMutation(trpc.employees.create.mutationOptions({}));
  const update = useMutation(trpc.employees.update.mutationOptions({}));
  const pending = create.isPending || update.isPending;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (employee) {
        await update.mutateAsync({
          id: employee.id,
          name: form.name,
          email: form.email,
          designation: form.designation,
          jiraAccountId: form.jiraAccountId,
          active: form.active,
        });
      } else {
        await create.mutateAsync({
          name: form.name,
          email: form.email,
          designation: form.designation,
          jiraAccountId: form.jiraAccountId ?? undefined,
        });
      }
      toast.success("Employee saved");
      await invalidate();
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{employee ? "Edit employee" : "Add employee"}</DialogTitle>
          <DialogDescription>
            Link a Jira account so task assignments sync both ways.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="e-name">Name</Label>
            <Input id="e-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="e-email">Email</Label>
              <Input id="e-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="e-role">Designation</Label>
              <Input id="e-role" value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} />
            </div>
          </div>

          {jiraEnabled && (
            <div className="grid gap-1.5">
              <Label htmlFor="e-jira">Jira account</Label>
              {form.jiraAccountId ? (
                <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                  <span className="flex items-center gap-1.5">
                    <CheckCircle2 className="size-4" style={{ color: STATUS_COLORS.good }} aria-hidden />
                    {form.jiraName}
                  </span>
                  <Button type="button" variant="ghost" size="xs" onClick={() => setForm({ ...form, jiraAccountId: null, jiraName: null })}>
                    Unlink
                  </Button>
                </div>
              ) : (
                <>
                  <Input
                    id="e-jira"
                    placeholder="Search Jira users by name or email"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {users.isFetching && <p className="text-xs text-muted-foreground">Searching...</p>}
                  {users.error && <p className="text-xs text-destructive">{users.error.message}</p>}
                  {users.data && users.data.length > 0 && (
                    <ul className="max-h-40 divide-y overflow-y-auto rounded-md border text-sm">
                      {users.data.map((u) => (
                        <li key={u.accountId}>
                          <button
                            type="button"
                            className="flex w-full flex-col items-start px-3 py-1.5 text-left hover:bg-accent"
                            onClick={() => setForm({ ...form, jiraAccountId: u.accountId, jiraName: u.displayName })}
                          >
                            <span>{u.displayName}</span>
                            {u.emailAddress && <span className="text-xs text-muted-foreground">{u.emailAddress}</span>}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {users.data?.length === 0 && <p className="text-xs text-muted-foreground">No matching Jira users.</p>}
                </>
              )}
            </div>
          )}

          {employee && (
            <div className="flex items-center gap-2">
              <Switch id="e-active" checked={form.active} onCheckedChange={(v) => setForm({ ...form, active: v })} />
              <Label htmlFor="e-active">Active</Label>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner />} Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function TeamPanel({ jiraProjectKey }: { jiraProjectKey: string | null }) {
  const trpc = useTRPC();
  const invalidate = useInvalidateProjects();
  const employees = useQuery(trpc.employees.list.queryOptions());
  const status = useQuery(trpc.jira.status.queryOptions());
  const importFromJira = useMutation(trpc.employees.importFromJira.mutationOptions({}));
  const [dialog, setDialog] = useState<{ employee?: EmployeeRow } | null>(null);
  const jiraEnabled = !!status.data?.configured;

  const runImport = async () => {
    try {
      const res = await importFromJira.mutateAsync({ projectKey: jiraProjectKey ?? undefined });
      toast.success(`Imported ${res.created} new and linked ${res.linked} existing employee(s)`);
      await invalidate();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Import failed");
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Employees are shared by all projects in this workspace. Jira assignees are added automatically.
        </p>
        <div className="flex gap-2">
          {jiraEnabled && (
            <Button variant="outline" onClick={runImport} disabled={importFromJira.isPending}>
              {importFromJira.isPending ? <Spinner /> : <Download />} Import from Jira
            </Button>
          )}
          <Button onClick={() => setDialog({})}>
            <Plus /> Add employee
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Designation</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Jira</TableHead>
              <TableHead className="text-right">Tasks</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {employees.isLoading && (
              <TableRow>
                <TableCell colSpan={5}>
                  <Skeleton className="h-6" />
                </TableCell>
              </TableRow>
            )}
            {employees.data?.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">
                  <UserRound className="mx-auto mb-2 size-5" />
                  No employees yet.
                </TableCell>
              </TableRow>
            )}
            {employees.data?.map((e) => (
              <TableRow key={e.id} className="cursor-pointer" onClick={() => setDialog({ employee: e })}>
                <TableCell className="font-medium">
                  {e.name}
                  {!e.active && (
                    <Badge variant="secondary" className="ml-2 font-normal">
                      Inactive
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-sm">{e.designation ?? "–"}</TableCell>
                <TableCell className="text-sm">{e.email ?? "–"}</TableCell>
                <TableCell className="text-sm">
                  {e.jiraAccountId ? (
                    <span className="inline-flex items-center gap-1">
                      <Link2 className="size-3.5" style={{ color: STATUS_COLORS.good }} aria-hidden /> Linked
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Not linked</span>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">{e.taskCount}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {dialog && (
        <EmployeeDialog
          employee={dialog.employee}
          jiraEnabled={jiraEnabled}
          jiraProjectKey={jiraProjectKey}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
