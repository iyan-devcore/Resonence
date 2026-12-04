/**
 * Optional in-process scheduler for long-running Node servers (`next start`,
 * `next dev`). Every JIRA_SCHEDULER_INTERVAL_MINUTES it calls this app's own
 * /api/jira/cron endpoint, so the same authenticated code path runs whether
 * the trigger is this timer or an external cron service.
 *
 * On serverless hosts leave JIRA_SCHEDULER_INTERVAL_MINUTES at 0 and call
 * /api/jira/cron from the platform's scheduler instead.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const minutes = Number(process.env.JIRA_SCHEDULER_INTERVAL_MINUTES ?? 0);
  const secret = process.env.CRON_SECRET;
  const appUrl = process.env.APP_URL;
  if (!Number.isFinite(minutes) || minutes <= 0) return;
  if (!secret || !appUrl) {
    console.warn("[jira] JIRA_SCHEDULER_INTERVAL_MINUTES is set but CRON_SECRET or APP_URL is missing; scheduler disabled");
    return;
  }

  const globalForScheduler = globalThis as unknown as { jiraSchedulerStarted?: boolean };
  if (globalForScheduler.jiraSchedulerStarted) return;
  globalForScheduler.jiraSchedulerStarted = true;

  const url = `${appUrl.replace(/\/+$/, "")}/api/jira/cron`;
  const tick = async () => {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(5 * 60_000),
      });
      if (!res.ok && res.status !== 202) {
        console.error(`[jira] scheduled sync returned ${res.status}`);
      }
    } catch (error) {
      console.error("[jira] scheduled sync request failed", error);
    }
  };

  setInterval(tick, minutes * 60_000).unref?.();
  setTimeout(tick, 30_000).unref?.();
  console.log(`[jira] in-process scheduler enabled (every ${minutes} min)`);
}
