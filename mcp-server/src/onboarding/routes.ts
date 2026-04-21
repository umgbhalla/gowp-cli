import type { Hono } from "hono";
import { requireMcpBearer } from "../auth/mcp_oauth";
import type { HonoBindings } from "../env";
import {
  getGoogleAccount,
  insertAuditEvent,
  listGoogleAccounts,
  listHostConnections,
  recentAuditEvents,
  setDefaultGoogleAccount,
} from "../storage/d1";
import { scopeBundles, type ScopeBundleId } from "./copy";
import {
  AdminConsolePage,
  ChooseHostPage,
  ConnectGooglePage,
  LandingPage,
} from "./pages";

function parseScopeBundle(value: string | undefined): ScopeBundleId {
  if (!value) return "core";
  return scopeBundles.some((bundle) => bundle.id === value)
    ? (value as ScopeBundleId)
    : "core";
}

export function mountOnboardingRoutes(app: Hono<HonoBindings>): void {
  app.get("/", (c) => c.html(LandingPage()));

  app.get("/app/connect-google", async (c) => {
    const principal = await requireMcpBearer(c);
    const selectedBundle = parseScopeBundle(c.req.query("bundle"));
    return c.html(ConnectGooglePage({ principal, selectedBundle }));
  });

  app.get("/app/choose-host", async (c) => {
    await requireMcpBearer(c);
    return c.html(ChooseHostPage({ mcpResourceUrl: c.env.MCP_RESOURCE_URL }));
  });

  app.get("/app", async (c) => {
    const principal = await requireMcpBearer(c);
    const [googleAccounts, hostConnections, auditEvents] = await Promise.all([
      listGoogleAccounts(c.env, principal.userId),
      listHostConnections(c.env, principal.userId),
      recentAuditEvents(c.env, principal.userId, 20),
    ]);
    return c.html(
      AdminConsolePage({
        principal,
        googleAccounts,
        hostConnections,
        auditEvents,
      }),
    );
  });

  app.post("/app/google-accounts/:accountId/default", async (c) => {
    const principal = await requireMcpBearer(c);
    const accountId = c.req.param("accountId");
    await setDefaultGoogleAccount(c.env, principal.userId, accountId);
    await insertAuditEvent(c.env, {
      tenantId: principal.tenantId,
      userId: principal.userId,
      action: "account.default_set",
      resource: `google_account:${accountId}`,
      metadata: { accountId },
    });
    return c.redirect("/app", 303);
  });

  app.post("/app/google-accounts/:accountId/reconnect", async (c) => {
    const principal = await requireMcpBearer(c);
    const accountId = c.req.param("accountId");
    const account = await getGoogleAccount(c.env, principal.userId, accountId);
    const scopes = account?.scopes ?? scopeBundles[0].scopes;
    return c.redirect(
      `/auth/google/start?scopes=${encodeURIComponent(scopes.join(" "))}`,
      303,
    );
  });
}
