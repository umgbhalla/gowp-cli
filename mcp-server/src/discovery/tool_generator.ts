import { z, type ZodTypeAny } from "zod";
import type { DiscoveryDocument, MethodParameter, RestMethod, RestResource } from "./schema";
import type { McpToolDefinition } from "../mcp/tools/types";

function appendEnumDescriptions(parameter: MethodParameter): string | undefined {
  if (!parameter.description) {
    return undefined;
  }
  if (!parameter.enum?.length || !parameter.enumDescriptions?.length) {
    return parameter.description;
  }
  const details = parameter.enum
    .map((value, index) => `${value}: ${parameter.enumDescriptions?.[index] ?? ""}`.trim())
    .join("; ");
  return `${parameter.description} Allowed values: ${details}`;
}

function buildParameterSchema(parameter: MethodParameter): ZodTypeAny {
  const description = `${parameter.deprecated ? "(Deprecated) " : ""}${appendEnumDescriptions(parameter) ?? ""}`.trim();
  let schema: ZodTypeAny;

  switch (parameter.type) {
    case "integer": {
      let integerSchema = z.number().int();
      if (parameter.minimum !== undefined) {
        integerSchema = integerSchema.min(Number(parameter.minimum));
      }
      if (parameter.maximum !== undefined) {
        integerSchema = integerSchema.max(Number(parameter.maximum));
      }
      schema = integerSchema;
      break;
    }
    case "boolean":
      schema = z.boolean();
      break;
    default: {
      let stringSchema: ZodTypeAny = z.string();
      if (parameter.enum?.length) {
        stringSchema = stringSchema.refine((value) => parameter.enum?.includes(String(value)) ?? false, {
          message: `Expected one of: ${parameter.enum.join(", ")}`,
        });
      }
      schema = stringSchema;
    }
  }

  if (parameter.repeated) {
    schema = z.array(schema);
  }

  if (description) {
    schema = schema.describe(description);
  }

  if (!parameter.required) {
    schema = schema.optional();
  }

  return schema;
}

function buildInputSchema(method: RestMethod, doc: DiscoveryDocument) {
  const shape: Record<string, ZodTypeAny> = {};
  for (const [name, parameter] of Object.entries(method.parameters ?? {})) {
    shape[name] = buildParameterSchema(parameter);
  }

  if (!shape.fields && doc.parameters?.fields) {
    shape.fields = buildParameterSchema(doc.parameters.fields);
  }

  if (method.request?.$ref) {
    shape.body = z
      .record(z.unknown())
      .describe(`Request body. Schema: ${method.request.$ref}.`)
      .optional();
  }

  shape.account = z
    .string()
    .describe("Google account email to use. Defaults to the tenant default account.")
    .optional();

  return z.object(shape);
}

function buildDescription(method: RestMethod, methodId: string) {
  return method.description ?? `Execute ${methodId}`;
}

function methodIdToToolName(methodId: string): string {
  return `google_workspace_${methodId.replaceAll(/[.-]/g, "_")}`;
}

function findMethod(resources: Record<string, RestResource> | undefined, methodId: string): RestMethod | null {
  if (!resources) {
    return null;
  }

  for (const resource of Object.values(resources)) {
    for (const method of Object.values(resource.methods ?? {})) {
      if (method.id === methodId) {
        return method;
      }
    }
    const nested = findMethod(resource.resources, methodId);
    if (nested) {
      return nested;
    }
  }

  return null;
}

export function generateDynamicTool(
  discoveryDoc: DiscoveryDocument,
  methodId: string,
): McpToolDefinition<ZodTypeAny, { methodId: string }> {
  const method = findMethod(discoveryDoc.resources, methodId);
  if (!method) {
    throw new Error(`Discovery method not found: ${methodId}`);
  }

  return {
    name: methodIdToToolName(methodId),
    description: buildDescription(method, methodId),
    tier: 2,
    inputSchema: buildInputSchema(method, discoveryDoc),
    handler: async () => ({ methodId }),
  };
}
