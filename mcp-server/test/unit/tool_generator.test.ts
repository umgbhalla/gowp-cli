import { describe, expect, it } from "vitest";
import { generateDynamicTool } from "../../src/discovery/tool_generator";
import type { DiscoveryDocument } from "../../src/discovery/schema";
import driveDiscoveryFixture from "../fixtures/drive-v3-discovery.json";

const driveDiscovery = driveDiscoveryFixture as DiscoveryDocument;

describe("tool_generator", () => {
  it("builds a dynamic tool from a discovery method", () => {
    const tool = generateDynamicTool(driveDiscovery, "drive.files.list");

    expect(tool.name).toBe("google_workspace_drive_files_list");
    expect(tool.description).toContain("Lists the user's files");

    const parsed = tool.inputSchema.parse({ pageSize: 10, q: "name contains 'Q1'" });
    expect(parsed.pageSize).toBe(10);
    expect(parsed.q).toBe("name contains 'Q1'");
    expect(() => tool.inputSchema.parse({ pageSize: 1001 })).toThrow();
  });
});
