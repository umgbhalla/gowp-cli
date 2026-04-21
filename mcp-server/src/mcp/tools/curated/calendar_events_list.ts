import { z } from "zod";
import type { McpToolDefinition } from "../types";
import { McpToolError } from "../types";

const inputSchema = z.object({
  timeMin: z.string().optional(),
  timeMax: z.string().optional(),
  maxResults: z.number().int().min(1).max(250).default(10),
  pageToken: z.string().optional(),
  fields: z.string().optional(),
});

export const googleWorkspaceCalendarEventsListTool: McpToolDefinition<typeof inputSchema, unknown> = {
  name: "google_workspace_calendar_events_list",
  description: "List events on the primary calendar.",
  tier: 1,
  inputSchema,
  handler: async ({ timeMin, timeMax, maxResults = 10, pageToken, fields }, ctx) => {
    const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
    url.searchParams.set("maxResults", String(maxResults));
    if (timeMin) url.searchParams.set("timeMin", timeMin);
    if (timeMax) url.searchParams.set("timeMax", timeMax);
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    if (fields) url.searchParams.set("fields", fields);

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${ctx.googleAccessToken}` },
    });
    if (!response.ok) {
      throw new McpToolError("Failed to list calendar events.", response.status, await response.text());
    }
    return response.json();
  },
};
