import { afterEach, describe, expect, it, vi } from "vitest";
import { googleWorkspaceDriveFilesListTool } from "../../src/mcp/tools/curated/drive_files_list";
import type { ToolContext } from "../../src/mcp/tools/types";

const ctx: ToolContext = {
  userId: "user-1",
  tenantId: "tenant-1",
  googleAccessToken: "token-123",
  googleAccountEmail: "user@example.com",
  logger: {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  },
};

describe("google_workspace_drive_files_list", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the expected request and trims the response", async () => {
    const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = String(input);
      expect(url).toContain("https://www.googleapis.com/drive/v3/files?");
      expect(url).toContain("pageSize=5");
      expect(url).toContain("q=name+contains+");
      expect(init).toMatchObject({
        headers: { Authorization: "Bearer token-123" },
      });
      return new Response(
        JSON.stringify({
          files: [
            {
              id: "file-1",
              name: "Quarterly Plan",
              mimeType: "application/vnd.google-apps.document",
              modifiedTime: "2026-04-21T00:00:00Z",
              webViewLink: "https://drive.google.com/file/d/file-1/view",
              ignored: true,
            },
          ],
          nextPageToken: "next-1",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const result = await googleWorkspaceDriveFilesListTool.handler(
      { q: "name contains 'Quarterly'", pageSize: 5 },
      ctx,
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result).toEqual({
      files: [
        {
          id: "file-1",
          name: "Quarterly Plan",
          mimeType: "application/vnd.google-apps.document",
          modifiedTime: "2026-04-21T00:00:00Z",
          webViewLink: "https://drive.google.com/file/d/file-1/view",
        },
      ],
      nextPageToken: "next-1",
    });
  });
});
