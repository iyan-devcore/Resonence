import { env } from "@/lib/env";
import { runScheduledSync } from "@/lib/jira/scheduler";
import { safeEqual } from "@/lib/jira/webhook-signature";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Scheduled reconciliation + report generation. Call every 5-15 minutes from
 * any scheduler (Railway/Vercel cron, GitHub Actions, cron + curl) with
 *   Authorization: Bearer <CRON_SECRET>
 */
async function handler(request: Request) {
  if (!env.CRON_SECRET) {
    return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  }

  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token || !safeEqual(token, env.CRON_SECRET)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await runScheduledSync("cron");
    return Response.json(result, { status: result.ran ? 200 : 202 });
  } catch (error) {
    console.error("[jira] cron run failed", error);
    return Response.json({ error: "Scheduled sync failed" }, { status: 500 });
  }
}

export { handler as GET, handler as POST };
