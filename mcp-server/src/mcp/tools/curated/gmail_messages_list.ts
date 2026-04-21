import { z } from "zod";
import type { McpToolDefinition } from "../types";
import { McpToolError } from "../types";

const inputSchema = z.object({
  q: z.string().optional(),
  maxResults: z.number().int().min(1).max(100).default(10),
  pageToken: z.string().optional(),
  fields: z.string().optional(),
});

export const googleWorkspaceGmailMessagesListTool: McpToolDefinition<typeof inputSchema, unknown> = {
  name: "google_workspace_gmail_messages_list",
  description: "List Gmail messages for the authenticated user.",
  tier: 1,
  inputSchema,
  handler: async ({ q, maxResults = 10, pageToken, fields }, ctx) => {
    const url = new URL("https://www.googleapis.com/gmail/v1/users/me/messages");
    url.searchParams.set("maxResults", String(maxResults));
    if (q) url.searchParams.set("q", q);
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    if (fields) url.searchParams.set("fields", fields);

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${ctx.googleAccessToken}` },
    });
    if (!response.ok) {
      throw new McpToolError("Failed to list Gmail messages.", response.status, await response.text());
    }
    return response.json();
  },
};
