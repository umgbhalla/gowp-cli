import { z } from "zod";
import type { DiscoveryDocument } from "../../../discovery/schema";
import { SERVICES } from "../../../discovery/services";
import { fetchDiscovery } from "../../../discovery/fetcher";
import { generateDynamicTool } from "../../../discovery/tool_generator";
import type { Env } from "../../../env";
import type { McpToolDefinition } from "../types";

const CURATED_METHOD_CATALOG = [
  { methodId: "drive.files.list", service: "drive", description: "List Drive files." },
  { methodId: "drive.files.get", service: "drive", description: "Get Drive file metadata." },
  { methodId: "drive.files.create", service: "drive", description: "Create a Drive file." },
  { methodId: "drive.files.update", service: "drive", description: "Update Drive file metadata." },
  { methodId: "drive.files.delete", service: "drive", description: "Delete a Drive file." },
  { methodId: "drive.permissions.create", service: "drive", description: "Share a Drive file." },
  { methodId: "drive.permissions.list", service: "drive", description: "List Drive permissions." },
  { methodId: "drive.replies.list", service: "drive", description: "List Drive comment replies." },
  { methodId: "gmail.users.messages.list", service: "gmail", description: "List Gmail messages." },
  { methodId: "gmail.users.messages.get", service: "gmail", description: "Get a Gmail message." },
  { methodId: "gmail.users.messages.send", service: "gmail", description: "Send a Gmail message." },
  { methodId: "gmail.users.labels.list", service: "gmail", description: "List Gmail labels." },
  { methodId: "gmail.users.drafts.create", service: "gmail", description: "Create a Gmail draft." },
  { methodId: "gmail.users.threads.list", service: "gmail", description: "List Gmail threads." },
  { methodId: "calendar.events.list", service: "calendar", description: "List calendar events." },
  { methodId: "calendar.events.get", service: "calendar", description: "Get a calendar event." },
  { methodId: "calendar.events.insert", service: "calendar", description: "Create a calendar event." },
  { methodId: "calendar.calendars.get", service: "calendar", description: "Get calendar metadata." },
  { methodId: "calendar.calendarList.list", service: "calendar", description: "List calendars." },
  { methodId: "docs.documents.get", service: "docs", description: "Get a Google Doc." },
  { methodId: "docs.documents.create", service: "docs", description: "Create a Google Doc." },
  { methodId: "docs.documents.batchUpdate", service: "docs", description: "Update a Google Doc." },
  { methodId: "sheets.spreadsheets.get", service: "sheets", description: "Get spreadsheet metadata." },
  { methodId: "sheets.spreadsheets.values.get", service: "sheets", description: "Read sheet values." },
  { methodId: "sheets.spreadsheets.values.update", service: "sheets", description: "Write sheet values." },
  { methodId: "sheets.spreadsheets.values.append", service: "sheets", description: "Append sheet values." },
  { methodId: "tasks.tasklists.list", service: "tasks", description: "List task lists." },
  { methodId: "tasks.tasks.list", service: "tasks", description: "List tasks." },
  { methodId: "tasks.tasks.insert", service: "tasks", description: "Create a task." },
  { methodId: "people.people.connections.list", service: "people", description: "List contacts." },
  { methodId: "chat.spaces.list", service: "chat", description: "List chat spaces." },
  { methodId: "chat.spaces.messages.create", service: "chat", description: "Send a chat message." },
  { methodId: "slides.presentations.get", service: "slides", description: "Get a presentation." },
  { methodId: "slides.presentations.create", service: "slides", description: "Create a presentation." },
  { methodId: "forms.forms.get", service: "forms", description: "Get a form." },
  { methodId: "forms.forms.responses.list", service: "forms", description: "List form responses." },
  { methodId: "classroom.courses.list", service: "classroom", description: "List courses." },
  { methodId: "classroom.courses.courseWork.list", service: "classroom", description: "List coursework." },
  { methodId: "keep.notes.list", service: "keep", description: "List notes." },
  { methodId: "meet.spaces.create", service: "meet", description: "Create a Meet space." },
  { methodId: "workspaceevents.subscriptions.list", service: "events", description: "List Workspace event subscriptions." },
  { methodId: "admin.activities.list", service: "reports", description: "List audit activities." },
  { methodId: "script.projects.getContent", service: "script", description: "Get Apps Script project content." },
  { methodId: "script.projects.updateContent", service: "script", description: "Update Apps Script project content." },
  { methodId: "drive.drives.list", service: "drive", description: "List shared drives." },
  { methodId: "gmail.users.settings.getAutoForwarding", service: "gmail", description: "Get Gmail forwarding settings." },
  { methodId: "calendar.freebusy.query", service: "calendar", description: "Query free/busy." },
  { methodId: "sheets.spreadsheets.batchUpdate", service: "sheets", description: "Batch update a spreadsheet." },
  { methodId: "drive.changes.list", service: "drive", description: "List Drive changes." },
  { methodId: "gmail.users.history.list", service: "gmail", description: "List Gmail history." },
];

const discoverInput = z.object({
  query: z.string().min(1),
  service: z.string().optional(),
});

export function generateDynamicToolsFor(service: string, doc: DiscoveryDocument) {
  return CURATED_METHOD_CATALOG.filter((entry) => entry.service === service).map((entry) =>
    generateDynamicTool(doc, entry.methodId),
  );
}

export async function generateDynamicToolsForService(env: Env, service: string) {
  const entry = SERVICES[service];
  if (!entry) {
    throw new Error(`Unknown service: ${service}`);
  }
  const doc = await fetchDiscovery(env, entry.apiName, entry.apiVersion);
  return generateDynamicToolsFor(service, doc);
}

export const googleWorkspaceDiscoverTool: McpToolDefinition<
  typeof discoverInput,
  { candidates: Array<{ name: string; description: string; inputSchemaHint: string }> }
> = {
  name: "google_workspace_discover",
  description: "Search common Google Workspace tools without executing them.",
  tier: 1,
  inputSchema: discoverInput,
  handler: async ({ query, service }) => {
    const needle = query.toLowerCase();
    const candidates = CURATED_METHOD_CATALOG.filter((entry) => {
      if (service && entry.service !== service) {
        return false;
      }
      return entry.methodId.toLowerCase().includes(needle) || entry.description.toLowerCase().includes(needle);
    }).slice(0, 12);

    return {
      candidates: candidates.map((entry) => ({
        name: `google_workspace_${entry.methodId.replaceAll(/[.-]/g, "_")}`,
        description: entry.description,
        inputSchemaHint: `${entry.service} → ${entry.methodId}`,
      })),
    };
  },
};
