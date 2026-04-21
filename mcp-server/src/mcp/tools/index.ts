/**
 * Tool registry.
 *
 * Tiered per docs/spec/04-discovery-tools.md §7:
 *   Tier 1: Curated tools (hand-written, always visible in tools/list).
 *   Tier 2: Dynamic tools (Discovery-generated, revealed via meta-tool).
 *   Tier 3: Composite tools (multi-step orchestration).
 *
 * Worker contract: every tool exports `{ name, description, inputSchema, handler }`.
 * This registry is consumed by the MCP server inside SessionAgent DO.
 */
import type { McpToolDefinition } from "./types";

// biome-ignore lint/suspicious/noExplicitAny: placeholder until tools worker fills in
export function registerTools(): McpToolDefinition<any, any>[] {
  // Discovery+tools worker fills this in with:
  //   - google_workspace_discover (meta-tool)
  //   - google_workspace_drive_files_list (first real tool)
  //   - google_workspace_drive_files_get
  //   - google_workspace_calendar_events_list
  //   - etc.
  return [];
}
