import { z } from "zod";
import type { McpToolDefinition } from "../types";
import { McpToolError } from "../types";

const inputSchema = z.object({
  q: z.string().optional(),
  pageSize: z.number().int().min(1).max(100).default(10),
  pageToken: z.string().optional(),
  fields: z.string().optional(),
});

async function parseGoogleResponse(response: Response) {
  if (response.ok) {
    return response.json() as Promise<{
      files?: Array<{
        id?: string;
        name?: string;
        mimeType?: string;
        modifiedTime?: string;
        webViewLink?: string;
      }>;
      nextPageToken?: string;
    }>;
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {}

  const reason =
    typeof payload === "object" && payload && "error" in payload
      ? ((payload as { error?: { errors?: Array<{ reason?: string }>; reason?: string; message?: string } }).error?.errors?.[0]?.reason ??
        (payload as { error?: { reason?: string } }).error?.reason)
      : undefined;
  const message =
    typeof payload === "object" && payload && "error" in payload
      ? ((payload as { error?: { message?: string } }).error?.message ?? "Google API request failed.")
      : "Google API request failed.";

  if (response.status === 401 || reason === "authError") {
    throw new McpToolError("Authentication failed. Reconnect the Google account and try again.", response.status, payload);
  }
  if (reason === "accessNotConfigured") {
    throw new McpToolError("This API is temporarily unavailable. Please contact support.", response.status, payload);
  }
  if (reason === "rateLimitExceeded" || reason === "userRateLimitExceeded" || response.status === 429) {
    throw new McpToolError("Google API rate limit exceeded. Try again in a moment.", response.status, payload);
  }
  throw new McpToolError(message, response.status, payload);
}

export const googleWorkspaceDriveFilesListTool: McpToolDefinition<
  typeof inputSchema,
  { files: Array<{ id?: string; name?: string; mimeType?: string; modifiedTime?: string; webViewLink?: string }>; nextPageToken?: string }
> = {
  name: "google_workspace_drive_files_list",
  description: "List Google Drive files.",
  tier: 1,
  inputSchema,
  handler: async ({ q, pageSize = 10, pageToken, fields }, ctx) => {
    const url = new URL("https://www.googleapis.com/drive/v3/files");
    url.searchParams.set("pageSize", String(pageSize));
    if (q) url.searchParams.set("q", q);
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    url.searchParams.set(
      "fields",
      fields ?? "nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink)",
    );

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${ctx.googleAccessToken}` },
    });
    const payload = await parseGoogleResponse(response);
    return {
      files: (payload.files ?? []).map((file) => ({
        ...(file.id ? { id: file.id } : {}),
        ...(file.name ? { name: file.name } : {}),
        ...(file.mimeType ? { mimeType: file.mimeType } : {}),
        ...(file.modifiedTime ? { modifiedTime: file.modifiedTime } : {}),
        ...(file.webViewLink ? { webViewLink: file.webViewLink } : {}),
      })),
      ...(payload.nextPageToken ? { nextPageToken: payload.nextPageToken } : {}),
    };
  },
};
