-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('ACTIVE', 'ON_HOLD', 'CLOSURE_PENDING', 'CLOSED');

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('TODO', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED', 'DONE');

-- CreateEnum
CREATE TYPE "TaskPriority" AS ENUM ('LOWEST', 'LOW', 'MEDIUM', 'HIGH', 'HIGHEST');

-- CreateEnum
CREATE TYPE "TaskType" AS ENUM ('TASK', 'STORY', 'BUG', 'EPIC');

-- CreateEnum
CREATE TYPE "JiraSyncStatus" AS ENUM ('LOCAL_ONLY', 'PENDING', 'SYNCED', 'FAILED', 'DETACHED');

-- CreateEnum
CREATE TYPE "JiraSyncJobOperation" AS ENUM ('CREATE', 'UPDATE');

-- CreateEnum
CREATE TYPE "JiraSyncJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "JiraSyncDirection" AS ENUM ('OUTBOUND', 'INBOUND', 'SYSTEM');

-- CreateEnum
CREATE TYPE "JiraLogLevel" AS ENUM ('INFO', 'WARN', 'ERROR');

-- CreateEnum
CREATE TYPE "ReportType" AS ENUM ('DAILY', 'WEEKLY');

-- CreateEnum
CREATE TYPE "ApprovalRole" AS ENUM ('PROJECT_MANAGER', 'CLIENT');

-- CreateEnum
CREATE TYPE "ApprovalDecision" AS ENUM ('APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "description" TEXT,
    "objectives" TEXT,
    "clientName" TEXT,
    "managerName" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" "ProjectStatus" NOT NULL DEFAULT 'ACTIVE',
    "jiraProjectKey" TEXT,
    "jiraProjectId" TEXT,
    "jiraProjectName" TEXT,
    "jiraLastReconciledAt" TIMESTAMP(3),
    "jiraLastFullReconcileAt" TIMESTAMP(3),
    "finalOutcome" TEXT,
    "lessonsLearned" TEXT,
    "closureRequestedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closedByUserId" TEXT,
    "closureSnapshot" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Employee" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "designation" TEXT,
    "clerkUserId" TEXT,
    "jiraAccountId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Employee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Task" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "TaskStatus" NOT NULL DEFAULT 'TODO',
    "priority" "TaskPriority" NOT NULL DEFAULT 'MEDIUM',
    "type" "TaskType" NOT NULL DEFAULT 'TASK',
    "assigneeId" TEXT,
    "dueDate" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "jiraIssueId" TEXT,
    "jiraIssueKey" TEXT,
    "jiraStatusName" TEXT,
    "jiraUpdatedAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "localUpdatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dirtyFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "syncVersion" INTEGER NOT NULL DEFAULT 0,
    "syncStatus" "JiraSyncStatus" NOT NULL DEFAULT 'LOCAL_ONLY',
    "syncError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JiraSyncJob" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "operation" "JiraSyncJobOperation" NOT NULL,
    "status" "JiraSyncJobStatus" NOT NULL DEFAULT 'PENDING',
    "dedupeKey" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 6,
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JiraSyncJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JiraSyncLog" (
    "id" TEXT NOT NULL,
    "orgId" TEXT,
    "projectId" TEXT,
    "taskId" TEXT,
    "jiraIssueKey" TEXT,
    "direction" "JiraSyncDirection" NOT NULL,
    "action" TEXT NOT NULL,
    "level" "JiraLogLevel" NOT NULL DEFAULT 'INFO',
    "message" TEXT NOT NULL,
    "details" JSONB,
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JiraSyncLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JiraWebhookEvent" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "webhookEvent" TEXT NOT NULL,
    "issueKey" TEXT,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "JiraWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectReport" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "type" "ReportType" NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "data" JSONB NOT NULL,
    "generatedBy" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectApproval" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "role" "ApprovalRole" NOT NULL,
    "decision" "ApprovalDecision" NOT NULL,
    "approverName" TEXT NOT NULL,
    "approverEmail" TEXT,
    "approverTitle" TEXT,
    "comments" TEXT,
    "recordedByUserId" TEXT NOT NULL,
    "recordedByName" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SchedulerLock" (
    "name" TEXT NOT NULL,
    "lockedUntil" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastResult" JSONB,

    CONSTRAINT "SchedulerLock_pkey" PRIMARY KEY ("name")
);

-- CreateIndex
CREATE UNIQUE INDEX "Project_jiraProjectKey_key" ON "Project"("jiraProjectKey");

-- CreateIndex
CREATE INDEX "Project_orgId_idx" ON "Project"("orgId");

-- CreateIndex
CREATE INDEX "Employee_orgId_idx" ON "Employee"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_orgId_jiraAccountId_key" ON "Employee"("orgId", "jiraAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_orgId_email_key" ON "Employee"("orgId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "Task_jiraIssueId_key" ON "Task"("jiraIssueId");

-- CreateIndex
CREATE UNIQUE INDEX "Task_jiraIssueKey_key" ON "Task"("jiraIssueKey");

-- CreateIndex
CREATE INDEX "Task_orgId_idx" ON "Task"("orgId");

-- CreateIndex
CREATE INDEX "Task_projectId_status_idx" ON "Task"("projectId", "status");

-- CreateIndex
CREATE INDEX "Task_assigneeId_idx" ON "Task"("assigneeId");

-- CreateIndex
CREATE INDEX "Task_dueDate_idx" ON "Task"("dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "JiraSyncJob_dedupeKey_key" ON "JiraSyncJob"("dedupeKey");

-- CreateIndex
CREATE INDEX "JiraSyncJob_status_nextRunAt_idx" ON "JiraSyncJob"("status", "nextRunAt");

-- CreateIndex
CREATE INDEX "JiraSyncJob_taskId_idx" ON "JiraSyncJob"("taskId");

-- CreateIndex
CREATE INDEX "JiraSyncLog_orgId_createdAt_idx" ON "JiraSyncLog"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "JiraSyncLog_projectId_createdAt_idx" ON "JiraSyncLog"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "JiraSyncLog_jiraIssueKey_idx" ON "JiraSyncLog"("jiraIssueKey");

-- CreateIndex
CREATE UNIQUE INDEX "JiraWebhookEvent_deliveryId_key" ON "JiraWebhookEvent"("deliveryId");

-- CreateIndex
CREATE INDEX "JiraWebhookEvent_receivedAt_idx" ON "JiraWebhookEvent"("receivedAt");

-- CreateIndex
CREATE INDEX "ProjectReport_orgId_idx" ON "ProjectReport"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectReport_projectId_type_periodStart_key" ON "ProjectReport"("projectId", "type", "periodStart");

-- CreateIndex
CREATE INDEX "ProjectApproval_orgId_idx" ON "ProjectApproval"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectApproval_projectId_role_key" ON "ProjectApproval"("projectId", "role");

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JiraSyncJob" ADD CONSTRAINT "JiraSyncJob_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectReport" ADD CONSTRAINT "ProjectReport_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectApproval" ADD CONSTRAINT "ProjectApproval_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

