/**
 * Service alias → Discovery API name/version registry.
 * Mirrors crates/google-workspace/src/services.rs on the Rust side.
 *
 * Owned by: discovery+tools worker.
 */

export interface ServiceEntry {
  alias: string;            // user-facing name (e.g. "drive")
  apiName: string;          // Discovery `name` (e.g. "drive")
  apiVersion: string;       // Discovery `version` (e.g. "v3")
  scopes: string[];         // default scope hint
}

export const SERVICES: Record<string, ServiceEntry> = {
  drive: {
    alias: "drive",
    apiName: "drive",
    apiVersion: "v3",
    scopes: ["https://www.googleapis.com/auth/drive.readonly"],
  },
  gmail: {
    alias: "gmail",
    apiName: "gmail",
    apiVersion: "v1",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
  },
  calendar: {
    alias: "calendar",
    apiName: "calendar",
    apiVersion: "v3",
    scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
  },
  docs: {
    alias: "docs",
    apiName: "docs",
    apiVersion: "v1",
    scopes: ["https://www.googleapis.com/auth/documents.readonly"],
  },
  sheets: {
    alias: "sheets",
    apiName: "sheets",
    apiVersion: "v4",
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  },
};
