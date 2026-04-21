export type ScopeBundleId = "core" | "collaboration" | "mail_heavy" | "admin_limited";

export interface ScopeBundle {
  id: ScopeBundleId;
  label: string;
  description: string;
  scopes: string[];
  includes: string[];
}

export const LANDING_TITLE = "Connect Google Workspace to Claude, Cursor, ChatGPT";
export const LANDING_SUBCOPY =
  "No CLI. No Google Cloud setup. Sign in, connect your Google account, and paste one MCP URL into your AI host.";

export const scopeBundles: ScopeBundle[] = [
  {
    id: "core",
    label: "Core",
    description: "Safe default for reading Drive files and Calendar events.",
    scopes: [
      "openid",
      "email",
      "profile",
      "https://www.googleapis.com/auth/drive.metadata.readonly",
      "https://www.googleapis.com/auth/calendar.readonly",
    ],
    includes: ["Drive file metadata", "Calendar read access", "Basic profile"],
  },
  {
    id: "collaboration",
    label: "Collaboration",
    description: "Adds Docs and Sheets access for shared work.",
    scopes: [
      "openid",
      "email",
      "profile",
      "https://www.googleapis.com/auth/drive",
      "https://www.googleapis.com/auth/documents",
      "https://www.googleapis.com/auth/spreadsheets",
      "https://www.googleapis.com/auth/calendar.readonly",
    ],
    includes: ["Drive read/write", "Docs edit", "Sheets edit", "Calendar read"],
  },
  {
    id: "mail_heavy",
    label: "Mail-heavy",
    description: "For inbox workflows, drafting, and attachment-heavy tasks.",
    scopes: [
      "openid",
      "email",
      "profile",
      "https://www.googleapis.com/auth/gmail.modify",
      "https://www.googleapis.com/auth/drive",
      "https://www.googleapis.com/auth/calendar",
    ],
    includes: ["Gmail read/send", "Drive read/write", "Calendar read/write"],
  },
  {
    id: "admin_limited",
    label: "Admin-limited",
    description: "Operational access without full mail permissions.",
    scopes: [
      "openid",
      "email",
      "profile",
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/admin.directory.user.readonly",
    ],
    includes: ["Drive read", "Calendar read", "Directory user read"],
  },
];

export const hostInstructions = {
  claude_desktop: {
    title: "Claude Desktop",
    fileLabel: "claude_desktop_config.json",
    body: "Open Claude Desktop settings, add a remote MCP server, and paste the URL below. Claude will open a browser window the first time it needs authorization.",
    json: (url: string) => `{
  \"mcpServers\": {
    \"gws\": {
      \"type\": \"http\",
      \"url\": \"${url}\"
    }
  }
}`,
  },
  cursor: {
    title: "Cursor",
    fileLabel: "Cursor MCP config",
    body: "In Cursor, create a new MCP server, choose HTTP transport, and paste the same URL. Approve the browser OAuth prompt when Cursor asks for access.",
    json: (url: string) => `{
  \"name\": \"GWS\",
  \"type\": \"http\",
  \"url\": \"${url}\"
}`,
  },
  chatgpt: {
    title: "ChatGPT",
    fileLabel: "ChatGPT connector JSON",
    body: "In ChatGPT settings, add a custom connector or MCP server entry, then paste the URL. ChatGPT will complete the OAuth flow in a browser tab.",
    json: (url: string) => `{
  \"server_label\": \"GWS\",
  \"transport\": \"http\",
  \"url\": \"${url}\"
}`,
  },
} as const;
