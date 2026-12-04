import { auth } from "@clerk/nextjs/server";

import { getClosureReport, reportTimeZone } from "@/lib/projects/data";
import { renderClosureReportPdf } from "@/lib/projects/pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function slug(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { userId, orgId } = await auth();
  if (!userId || !orgId) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { projectId } = await params;
  const report = await getClosureReport(projectId, orgId);
  if (!report) {
    return new Response("Not found", { status: 404 });
  }

  const pdf = await renderClosureReportPdf(report, reportTimeZone());
  const filename = `${slug(report.project.name)}-closure-report${report.isFinal ? "" : "-draft"}.pdf`;

  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
