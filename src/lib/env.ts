import { z } from "zod";
import { createEnv } from "@t3-oss/env-nextjs";

export const env = createEnv({
  server: {
    POLAR_ACCESS_TOKEN: z.string().min(1),
    POLAR_SERVER: z.enum(["sandbox", "production"]).default("sandbox"),
    POLAR_PRODUCT_ID: z.string().min(1),
    POLAR_METER_VOICE_CREATION: z.string().min(1),
    POLAR_METER_TTS_GENERATION: z.string().min(1),
    POLAR_METER_TTS_PROPERTY: z.string().min(1),
    DATABASE_URL: z.string().min(1),
    APP_URL: z.string().min(1),
    R2_ACCOUNT_ID: z.string().min(1),
    R2_ACCESS_KEY_ID: z.string().min(1),
    R2_SECRET_ACCESS_KEY: z.string().min(1),
    R2_BUCKET_NAME: z.string().min(1),
    CHATTERBOX_API_URL: z.url(),
    CHATTERBOX_API_KEY: z.string().min(1),

    // Jira Cloud integration (optional - the Projects module shows a
    // "not configured" state until these are set)
    JIRA_BASE_URL: z.url().optional(),
    JIRA_EMAIL: z.email().optional(),
    JIRA_API_TOKEN: z.string().min(1).optional(),
    JIRA_PROJECT_KEY: z.string().min(1).default("KAN"),
    JIRA_WEBHOOK_SECRET: z.string().min(16).optional(),
    CRON_SECRET: z.string().min(16).optional(),
    JIRA_SCHEDULER_INTERVAL_MINUTES: z.coerce.number().int().min(0).default(0),
    REPORT_TIMEZONE: z.string().min(1).default("UTC"),
  },
  emptyStringAsUndefined: true,
  experimental__runtimeEnv: {},
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
});
