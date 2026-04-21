import { AppLayout } from "./layout";
import {
  hostInstructions,
  LANDING_SUBCOPY,
  LANDING_TITLE,
  scopeBundles,
  type ScopeBundleId,
} from "./copy";
import type {
  AuditEventRecord,
  GoogleAccountRecord,
  HostConnectionRecord,
} from "../storage/d1";
import type { McpPrincipal } from "../auth/mcp_oauth";

function formatDateTime(value: number | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function scopeToken(scope: string): string {
  const parts = scope.split("/");
  return parts[parts.length - 1] ?? scope;
}

export function LandingPage() {
  return (
    <AppLayout title={LANDING_TITLE} description={LANDING_SUBCOPY}>
      <section class="hero">
        <span class="eyebrow">Hosted remote MCP for Google Workspace</span>
        <h1>{LANDING_TITLE}</h1>
        <p class="lede">{LANDING_SUBCOPY}</p>
        <div class="hero-actions">
          <a href="/app/connect-google" class="button button-primary">Get started</a>
        </div>
      </section>

      <section class="panel panel-grid">
        <div>
          <h2>What you get</h2>
          <p>Sign in once, connect Google once, then reuse the same MCP URL across your AI hosts.</p>
        </div>
        <ul class="feature-list">
          <li>Zero local CLI setup</li>
          <li>Zero Google Cloud project setup</li>
          <li>One MCP URL for Claude Desktop, Cursor, and ChatGPT</li>
        </ul>
      </section>
    </AppLayout>
  );
}

export function ConnectGooglePage({
  principal,
  selectedBundle,
}: {
  principal: McpPrincipal;
  selectedBundle: ScopeBundleId;
}) {
  return (
    <AppLayout title="Connect your Google account" description="Choose a scope bundle and continue with Google.">
      <section class="stack-lg">
        <div class="identity-card">
          <span class="eyebrow">Signed in</span>
          <h1>Connect your Google account</h1>
          <p class="lede">Signed in as <strong>{principal.email}</strong>. Choose the level of Google access you want to grant.</p>
        </div>

        <div class="bundle-grid">
          {scopeBundles.map((bundle) => {
            const scopes = bundle.scopes.join(" ");
            return (
              <article class={bundle.id === selectedBundle ? "bundle-card bundle-card-selected" : "bundle-card"}>
                <div class="bundle-header">
                  <h2>{bundle.label}</h2>
                  {bundle.id === selectedBundle ? <span class="pill pill-accent">Recommended</span> : null}
                </div>
                <p>{bundle.description}</p>
                <ul class="feature-list compact-list">
                  {bundle.includes.map((item) => (
                    <li>{item}</li>
                  ))}
                </ul>
                <a href={`/auth/google/start?scopes=${encodeURIComponent(scopes)}`} class="button button-primary button-block">
                  Continue with Google
                </a>
              </article>
            );
          })}
        </div>
      </section>
    </AppLayout>
  );
}

export function ChooseHostPage({ mcpResourceUrl }: { mcpResourceUrl: string }) {
  return (
    <AppLayout title="Choose your AI host" description="Paste one MCP URL into Claude Desktop, Cursor, or ChatGPT.">
      <section class="stack-lg">
        <div>
          <span class="eyebrow">One more step</span>
          <h1>Choose your AI host</h1>
          <p class="lede">Your Google account is connected. Paste this MCP URL into your host, then approve the browser authorization prompt.</p>
        </div>
        <div class="host-grid">
          {Object.values(hostInstructions).map((host) => (
            <article class="host-card">
              <h2>{host.title}</h2>
              <div class="copy-row">
                <label>MCP URL</label>
                <code>{mcpResourceUrl}</code>
              </div>
              <div class="instruction-block">
                <strong>{host.fileLabel}</strong>
                <p>{host.body}</p>
              </div>
              <pre><code>{host.json(mcpResourceUrl)}</code></pre>
              <a href="/app" class="button button-secondary">Open admin console</a>
            </article>
          ))}
        </div>
      </section>
    </AppLayout>
  );
}

export function AdminConsolePage({
  principal,
  googleAccounts,
  hostConnections,
  auditEvents,
}: {
  principal: McpPrincipal;
  googleAccounts: GoogleAccountRecord[];
  hostConnections: HostConnectionRecord[];
  auditEvents: AuditEventRecord[];
}) {
  return (
    <AppLayout title="Admin console" description="Linked accounts, host connections, and recent audit activity.">
      <section class="stack-lg">
        <div>
          <span class="eyebrow">Admin console</span>
          <h1>{principal.email}</h1>
          <p class="lede">Manage connected Google accounts, MCP hosts, and recent account activity.</p>
        </div>

        <section class="panel stack-md">
          <div class="section-heading">
            <h2>Connected Google accounts</h2>
            <a href="/app/connect-google" class="button button-secondary">Connect another</a>
          </div>
          {googleAccounts.length === 0 ? <p class="empty-state">No Google accounts linked yet.</p> : (
            <div class="stack-md">
              {googleAccounts.map((account) => (
                <article class="record-card">
                  <div class="section-heading">
                    <div>
                      <h3>{account.email}</h3>
                      <p class="muted">Status: {account.status} {account.isDefault ? "· Default" : ""}</p>
                    </div>
                    <div class="action-row">
                      <form method="post" action={`/app/google-accounts/${account.id}/reconnect`}>
                        <button type="submit" class="button button-secondary">Reconnect</button>
                      </form>
                      <form method="post" action="/auth/google/revoke">
                        <input type="hidden" name="accountId" value={account.id} />
                        <button type="submit" class="button button-secondary">Revoke</button>
                      </form>
                      {!account.isDefault ? (
                        <form method="post" action={`/app/google-accounts/${account.id}/default`}>
                          <button type="submit" class="button button-primary">Set default</button>
                        </form>
                      ) : null}
                    </div>
                  </div>
                  <p class="muted">Last used: {formatDateTime(account.lastUsedAt)}</p>
                  <ul class="tag-list">
                    {account.scopes.map((scope) => (
                      <li>{scopeToken(scope)}</li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          )}
        </section>

        <section class="panel stack-md">
          <h2>Host connections</h2>
          {hostConnections.length === 0 ? <p class="empty-state">No MCP hosts have connected yet.</p> : (
            <div class="stack-md">
              {hostConnections.map((connection) => (
                <article class="record-card">
                  <h3>{connection.hostType}</h3>
                  <p class="muted">Client ID: {connection.mcpClientId}</p>
                  <p class="muted">Created: {formatDateTime(connection.createdAt)} · Last seen: {formatDateTime(connection.lastSeenAt)}</p>
                </article>
              ))}
            </div>
          )}
        </section>

        <section class="panel stack-md">
          <h2>Audit log</h2>
          {auditEvents.length === 0 ? <p class="empty-state">No audit events yet.</p> : (
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Action</th>
                    <th>Resource</th>
                    <th>Metadata</th>
                  </tr>
                </thead>
                <tbody>
                  {auditEvents.map((event) => (
                    <tr>
                      <td>{formatDateTime(event.occurredAt)}</td>
                      <td>{event.action}</td>
                      <td>{event.resource ?? "—"}</td>
                      <td><code>{JSON.stringify(event.metadata)}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </section>
    </AppLayout>
  );
}
