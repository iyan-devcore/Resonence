import { TRPCError } from "@trpc/server";
import { clerkClient } from "@clerk/nextjs/server";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";
import { polar } from "@/lib/polar";
import { env } from "@/lib/env";
import { createTRPCRouter, orgProcedure } from "../init";

type ClerkClient = Awaited<ReturnType<typeof clerkClient>>;

/** Whether a Clerk organization still exists and still has members. */
async function isLiveOrganization(clerk: ClerkClient, organizationId: string) {
  try {
    const org = await clerk.organizations.getOrganization({
      organizationId,
      includeMembersCount: true,
    });
    return (org.membersCount ?? 1) > 0;
  } catch (error) {
    if (isClerkAPIResponseError(error) && error.status === 404) return false;
    throw error;
  }
}

/**
 * Polar allows one customer per email. If this email still belongs to a Polar
 * customer whose Clerk organization is gone (e.g. the Clerk account or
 * organization was deleted), Polar refuses the new checkout as "already
 * subscribed". Delete those orphaned customers - which cancels their
 * subscriptions and frees the email - so the current organization can
 * subscribe again.
 */
async function releaseOrphanedPolarCustomers(email: string, orgId: string) {
  const page = await polar.customers.list({ email, limit: 100 });
  const customers: { id: string; externalId?: string | null }[] =
    page?.result?.items ?? [];

  const clerk = await clerkClient();

  for (const customer of customers) {
    if (customer.externalId === orgId) continue;

    if (
      customer.externalId &&
      (await isLiveOrganization(clerk, customer.externalId))
    ) {
      throw new TRPCError({
        code: "CONFLICT",
        message: `${email} is already subscribed through another workspace. Cancel that subscription first, or use a different email.`,
      });
    }

    await polar.customers.delete({ id: customer.id });
  }
}

export const billingRouter = createTRPCRouter({
  createCheckout: orgProcedure.mutation(async ({ ctx }) => {
    const clerk = await clerkClient();
    const user = await clerk.users.getUser(ctx.userId);
    const primaryEmail = user.primaryEmailAddress;
    const email =
      primaryEmail?.verification?.status === "verified"
        ? primaryEmail.emailAddress
        : undefined;

    if (email) {
      await releaseOrphanedPolarCustomers(email, ctx.orgId);
    }

    const result = await polar.checkouts.create({
      products: [env.POLAR_PRODUCT_ID],
      externalCustomerId: ctx.orgId,
      customerEmail: email,
      successUrl: process.env.APP_URL,
    });

    if (!result.url) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to create checkout session",
      });
    }

    return { checkoutUrl: result.url };
  }),

  createPortalSession: orgProcedure.mutation(async ({ ctx }) => {
    const result = await polar.customerSessions.create({
      externalCustomerId: ctx.orgId,
    });

    if (!result.customerPortalUrl) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to create customer portal session",
      });
    }

    return { portalUrl: result.customerPortalUrl };
  }),

  getStatus: orgProcedure.query(async ({ ctx }) => {
    try {
      const customerState = await polar.customers.getStateExternal({
        externalId: ctx.orgId,
      });

      const hasActiveSubscription =
        (customerState.activeSubscriptions ?? []).length > 0;

      // Sum up estimated costs from all meters across active subscriptions
      let estimatedCostCents = 0;
      for (const sub of customerState.activeSubscriptions ?? []) {
        for (const meter of sub.meters ?? []) {
          estimatedCostCents += meter.amount ?? 0;
        }
      }

      return {
        hasActiveSubscription,
        customerId: customerState.id,
        estimatedCostCents,
      };
    } catch (error) {
      // 404: the customer doesn't exist in Polar yet (never checked out).
      // Anything else (bad token, wrong server) would otherwise look the same.
      if ((error as { statusCode?: number })?.statusCode !== 404) {
        console.error("[billing.getStatus] Polar request failed", error);
      }
      return {
        hasActiveSubscription: false,
        customerId: null,
        estimatedCostCents: 0,
      };
    }
  }),
});