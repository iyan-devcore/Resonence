import { auth } from "@clerk/nextjs/server";

import { prisma } from "@/lib/db";
import { renderPeriodicReportPdf } from "@/lib/projects/pdf";
import type { PeriodicReportData } from "@/features/projects/lib/report-builders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ projectId: string; reportId: string }> },
) {
  const { userId, orgId } = await auth();
  if (!userId || !orgId) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { projectId, reportId } = await params;
  const report = await prisma.projectReport.findFirst({
    where: { id: reportId, projectId, orgId },
  });
  if (!report) {
    return new Response("Not found", { status: 404 });
  }

  const pdf = await renderPeriodicReportPdf(report.data as unknown as PeriodicReportData);
  const day = report.periodStart.toISOString().slice(0, 10);

  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${report.type.toLowerCase()}-report-${day}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
