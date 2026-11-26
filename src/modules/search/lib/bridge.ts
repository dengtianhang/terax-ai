import { invoke } from "@tauri-apps/api/core";
import type {
  SearchCancellation,
  SearchErrorCode,
  SearchRequest,
  SearchResponse,
} from "../types";
const codes = new Set<string>([
  "ROOT_UNAVAILABLE",
  "NOT_AUTHORIZED",
  "INVALID_QUERY",
  "CANCELLED",
  "SCAN_FAILED",
]);
export function searchErrorCode(error: unknown): SearchErrorCode {
  const value = error instanceof Error ? error.message : error;
  return typeof value === "string" && codes.has(value)
    ? (value as SearchErrorCode)
    : "SCAN_FAILED";
}
export function searchWorkspace(
  request: SearchRequest,
): Promise<SearchResponse> {
  return invoke<SearchResponse>("fs_grep_interactive", {
    root: request.scope.root,
    pattern: request.query,
    workspace: request.scope.workspace,
    pageEpoch: request.pageEpoch,
    consumer: request.consumer,
    requestId: request.requestId,
    maxResults: request.maxResults,
  });
}
export function cancelWorkspaceSearch(
  request: SearchCancellation,
): Promise<void> {
  return invoke<void>("fs_grep_cancel", {
    pageEpoch: request.pageEpoch,
    consumer: request.consumer,
    requestId: request.requestId,
  });
}
