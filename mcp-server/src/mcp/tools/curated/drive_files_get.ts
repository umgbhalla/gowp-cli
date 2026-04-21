import { z } from "zod";
import type { McpToolDefinition } from "../types";
import { McpToolError } from "../types";
import { encodePathSegment } from "../../../discovery/url_builder";

const inputSchema = z.object({
  fileId: z.string().min(1),
  fields: z.string().optional(),
});

export const googleWorkspaceDriveFilesGetTool: McpToolDefinition<typeof inputSchema, unknown> = {
  name: "google_workspace_drive_files_get",
  description: "Get Google Drive file metadata.",
  tier: 1,
  inputSchema,
  handler: async ({ fileId, fields }, ctx) => {
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodePathSegment(fileId)}`);
    url.searchParams.set("fields", fields ?? "id,name,mimeType,modifiedTime,createdTime,owners,parents,webViewLink,size");
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${ctx.googleAccessToken}` },
    });
    if (!response.ok) {
      throw new McpToolError("Failed to fetch Drive file metadata.", response.status, await response.text());
    }
    return response.json();
  },
};
