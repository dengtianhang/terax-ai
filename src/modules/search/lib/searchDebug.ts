import type { SearchDebugInput, SearchDebugSnapshot } from "../types";
import { searchErrorCode } from "./bridge";
const stages = new Set(["scope", "page", "debounce", "scan"]);
const statuses = new Set([
  "no-project",
  "idle",
  "debouncing",
  "searching",
  "success",
  "empty",
  "error",
]);
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0;
export function buildSearchDebugSnapshot(
  input: SearchDebugInput,
): SearchDebugSnapshot {
  return {
    stage: input.stage && stages.has(input.stage) ? input.stage : "scope",
    status: statuses.has(input.status) ? input.status : "idle",
    consumer: input.consumer === "palette" ? "palette" : "sidebar",
    requestId:
      typeof input.requestId === "number" &&
      Number.isSafeInteger(input.requestId) &&
      input.requestId > 0
        ? input.requestId
        : null,
    queryLength: typeof input.query === "string" ? input.query.length : 0,
    root: "[redacted]",
    matchCount: count(input.response?.hits.length),
    filesScanned: count(input.response?.files_scanned),
    readErrors: count(input.response?.read_errors),
    incomplete: input.response?.incomplete === true,
    truncated: input.response?.truncated === true,
    elapsedMs:
      typeof input.elapsedMs === "number" && Number.isFinite(input.elapsedMs)
        ? Math.max(0, input.elapsedMs)
        : null,
    errorCode:
      input.errorCode === null ? null : searchErrorCode(input.errorCode),
  };
}
