import type { WorkspaceEnv } from "@/modules/workspace";

export type SearchScope = {
  spaceId: string;
  root: string;
  workspace: WorkspaceEnv;
};
export type SearchConsumer = "palette" | "sidebar";
export type SearchHit = {
  path: string;
  rel: string;
  line: number;
  text: string;
  ranges: [number, number][];
  preview_truncated: boolean;
};
export type SearchResponse = {
  hits: SearchHit[];
  truncated: boolean;
  files_scanned: number;
  cancelled: boolean;
  incomplete: boolean;
  read_errors: number;
};
export type SearchErrorCode =
  | "ROOT_UNAVAILABLE"
  | "NOT_AUTHORIZED"
  | "INVALID_QUERY"
  | "CANCELLED"
  | "SCAN_FAILED";
export type SearchRequest = {
  scope: SearchScope;
  query: string;
  consumer: SearchConsumer;
  pageEpoch: string;
  requestId: number;
  maxResults: number;
};
export type SearchCancellation = Pick<
  SearchRequest,
  "consumer" | "pageEpoch" | "requestId"
>;
export type SearchStatus =
  | "no-project"
  | "idle"
  | "debouncing"
  | "searching"
  | "success"
  | "empty"
  | "error";
export type SearchState = {
  scope: SearchScope | null;
  query: string;
  status: SearchStatus;
  response: SearchResponse | null;
  errorCode: SearchErrorCode | null;
  requestId: number | null;
};
export type SearchInput = {
  scope: SearchScope | null;
  pageEpoch: string | null;
  query: string;
  enabled: boolean;
  composing: boolean;
};
export type SearchDebugInput = SearchState & {
  consumer: SearchConsumer;
  stage?: "scope" | "page" | "debounce" | "scan";
  elapsedMs?: number;
};
export type SearchDebugSnapshot = {
  stage: "scope" | "page" | "debounce" | "scan";
  status: SearchStatus;
  consumer: SearchConsumer;
  requestId: number | null;
  queryLength: number;
  root: "[redacted]";
  matchCount: number;
  filesScanned: number;
  readErrors: number;
  incomplete: boolean;
  truncated: boolean;
  elapsedMs: number | null;
  errorCode: SearchErrorCode | null;
};
