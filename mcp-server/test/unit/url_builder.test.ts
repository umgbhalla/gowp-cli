import { describe, expect, it } from "vitest";
import { buildUrl, encodePathSegment, renderPathTemplate, selectPathTemplate } from "../../src/discovery/url_builder";
import type { DiscoveryDocument, RestMethod } from "../../src/discovery/schema";

describe("url_builder", () => {
  it("encodes single path segments", () => {
    expect(encodePathSegment("abc/123")).toBe("abc%2F123");
    expect(encodePathSegment("file with spaces")).toBe("file%20with%20spaces");
    expect(encodePathSegment("hash#1!A1:B2")).toBe("hash%231%21A1%3AB2");
  });

  it("prefers flatPath when placeholders match", () => {
    const method: RestMethod = {
      httpMethod: "GET",
      path: "v1/{+name}",
      flatPath: "v1/{name}",
      parameters: { name: { location: "path", required: true, type: "string" } },
    };
    expect(selectPathTemplate(method)).toBe("v1/{name}");
  });

  it("falls back to path when flatPath placeholders mismatch", () => {
    const method: RestMethod = {
      httpMethod: "GET",
      path: "v1/presentations/{presentationId}",
      flatPath: "v1/presentations/{presentationsId}",
      parameters: { presentationId: { location: "path", required: true, type: "string" } },
    };
    expect(selectPathTemplate(method)).toBe("v1/presentations/{presentationId}");
  });

  it("renders reserved expansion while preserving slashes", () => {
    expect(
      renderPathTemplate("v1/{+name}", { name: "projects/p1/locations/us/topics/topic 1" }),
    ).toBe("v1/projects/p1/locations/us/topics/topic%201");
  });

  it("builds URL with query parameters", () => {
    const doc: DiscoveryDocument = {
      name: "drive",
      version: "v3",
      rootUrl: "https://www.googleapis.com/",
      servicePath: "drive/v3/",
    };
    const method: RestMethod = {
      httpMethod: "GET",
      path: "files/{fileId}",
      parameters: {
        fileId: { location: "path", required: true, type: "string" },
        fields: { location: "query", type: "string" },
      },
    };

    expect(buildUrl(doc, method, { fileId: "abc/123", fields: "id,name" })).toBe(
      "https://www.googleapis.com/drive/v3/files/abc%2F123?fields=id%2Cname",
    );
  });
});
