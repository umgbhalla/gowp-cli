import type { z } from "zod";

export interface ToolContext {
  userId: string;
  tenantId: string;
  googleAccessToken: string;
  googleAccountEmail: string;
  logger: {
    debug: (msg: string, extra?: Record<string, unknown>) => void;
    info: (msg: string, extra?: Record<string, unknown>) => void;
    warn: (msg: string, extra?: Record<string, unknown>) => void;
    error: (msg: string, extra?: Record<string, unknown>) => void;
  };
}

export interface McpToolDefinition<Input extends z.ZodTypeAny, Output> {
  name: string;
  description: string;
  tier: 1 | 2 | 3;
  inputSchema: Input;
  handler: (input: z.infer<Input>, ctx: ToolContext) => Promise<Output>;
}

export class McpToolError extends Error {
  constructor(message: string, public readonly status?: number, public readonly details?: unknown) {
    super(message);
    this.name = "McpToolError";
  }
}
