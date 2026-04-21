import type { DiscoveryDocument, MethodParameter, RestMethod } from "./schema";

function isUnreserved(char: string): boolean {
  return /[A-Za-z0-9\-._~]/.test(char);
}

function isHexDigit(char: string): boolean {
  return /[A-Fa-f0-9]/.test(char);
}

function utf8PercentEncode(char: string): string {
  return Array.from(new TextEncoder().encode(char), (byte) =>
    `%${byte.toString(16).toUpperCase().padStart(2, "0")}`,
  ).join("");
}

function encodePathPreservingSlashes(value: string): string {
  let encoded = "";
  for (const char of value) {
    if (char === "/") {
      encoded += "/";
    } else if (isUnreserved(char)) {
      encoded += char;
    } else {
      encoded += utf8PercentEncode(char);
    }
  }
  return encoded;
}

function validateReservedExpansion(value: string): void {
  if (/([/]|^)\.\.([/]|$)/.test(value)) {
    throw new Error("Path parameter contains forbidden '..' segment");
  }
  if (/[\u0000-\u001F\u007F]/.test(value)) {
    throw new Error("Path parameter contains control characters");
  }
  if (value.includes("?") || value.includes("#") || value.includes("%")) {
    throw new Error("Path parameter contains URL-breaking characters");
  }
}

export function encodePathSegment(value: string): string {
  let encoded = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (!char) {
      continue;
    }
    if (isUnreserved(char)) {
      encoded += char;
      continue;
    }
    if (char === "%") {
      const a = value[index + 1];
      const b = value[index + 2];
      if (a && b && isHexDigit(a) && isHexDigit(b)) {
        encoded += `%${a}${b}`.toUpperCase();
        index += 2;
        continue;
      }
    }
    encoded += utf8PercentEncode(char);
  }
  return encoded;
}

export function selectPathTemplate(method: RestMethod): string {
  if (!method.flatPath) {
    return method.path;
  }

  const pathParameters = Object.entries(method.parameters ?? {})
    .filter(([, parameter]) => parameter.location === "path")
    .map(([name]) => name);

  const matchesAll = pathParameters.every(
    (name) => method.flatPath?.includes(`{${name}}`) || method.flatPath?.includes(`{+${name}}`),
  );

  return matchesAll ? method.flatPath : method.path;
}

export function renderPathTemplate(
  template: string,
  params: Record<string, string | number | boolean | undefined>,
): string {
  return template.replaceAll(/\{(\+)?([^}]+)\}/g, (_match, reserved: string | undefined, key: string) => {
    const value = params[key];
    if (value === undefined) {
      return `{${reserved ? "+" : ""}${key}}`;
    }

    const stringValue = String(value);
    if (reserved) {
      validateReservedExpansion(stringValue);
      return encodePathPreservingSlashes(stringValue);
    }

    return encodePathSegment(stringValue);
  });
}

function isPathParameter(name: string, template: string, parameter?: MethodParameter): boolean {
  if (template.includes(`{${name}}`) || template.includes(`{+${name}}`)) {
    return true;
  }
  return parameter?.location === "path";
}

export function buildUrl(
  discoveryDoc: DiscoveryDocument,
  method: RestMethod,
  params: Record<string, string | number | boolean | Array<string | number | boolean> | undefined>,
): string {
  const baseUrl = discoveryDoc.baseUrl ?? `${discoveryDoc.rootUrl}${discoveryDoc.servicePath}`;
  const pathTemplate = selectPathTemplate(method);
  const pathValues = Object.fromEntries(
    Object.entries(params).filter(([, value]) => !Array.isArray(value)),
  ) as Record<string, string | number | boolean | undefined>;
  const renderedPath = renderPathTemplate(pathTemplate, pathValues);
  const url = new URL(renderedPath, baseUrl);

  for (const [name, value] of Object.entries(params)) {
    if (value === undefined) {
      continue;
    }

    const parameter = method.parameters?.[name];
    if (isPathParameter(name, pathTemplate, parameter)) {
      if (!pathTemplate.includes(`{${name}}`) && !pathTemplate.includes(`{+${name}}`) && parameter?.location === "path") {
        throw new Error(`Path parameter '${name}' is not present in URL template`);
      }
      continue;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        url.searchParams.append(name, String(item));
      }
      continue;
    }

    url.searchParams.append(name, String(value));
  }

  return url.toString();
}
