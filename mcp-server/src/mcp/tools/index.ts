import type { Env } from "../../env";
import { fetchDiscovery } from "../../discovery/fetcher";
import { SERVICES } from "../../discovery/services";
import type { McpToolDefinition } from "./types";
import { googleWorkspaceCalendarEventsListTool } from "./curated/calendar_events_list";
import { googleWorkspaceDiscoverTool, generateDynamicToolsFor } from "./curated/discover";
import { googleWorkspaceDriveFilesGetTool } from "./curated/drive_files_get";
import { googleWorkspaceDriveFilesListTool } from "./curated/drive_files_list";
import { googleWorkspaceGmailMessagesListTool } from "./curated/gmail_messages_list";

export function registerTools(): McpToolDefinition<any, any>[] {
  return [
    googleWorkspaceDiscoverTool,
    googleWorkspaceDriveFilesListTool,
    googleWorkspaceDriveFilesGetTool,
    googleWorkspaceCalendarEventsListTool,
    googleWorkspaceGmailMessagesListTool,
  ];
}

export async function generateDynamicToolsForService(env: Env, service: string) {
  const entry = SERVICES[service];
  if (!entry) {
    throw new Error(`Unknown service: ${service}`);
  }

  const doc = await fetchDiscovery(env, entry.apiName, entry.apiVersion);
  return generateDynamicToolsFor(service, doc);
}
