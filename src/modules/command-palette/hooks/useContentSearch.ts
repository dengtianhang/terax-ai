import { useWorkspaceSearch } from "@/modules/search/lib/useWorkspaceSearch";
import type { SearchHit, SearchScope } from "@/modules/search/types";
export const CONTENT_SEARCH_MIN_QUERY = 2;
export type ContentHit = SearchHit;
export function useContentSearch(
  scope: SearchScope | null,
  term: string,
  enabled: boolean,
  composing = false,
) {
  const state = useWorkspaceSearch({
    scope,
    query: term,
    enabled,
    composing,
    consumer: "palette",
    minLength: CONTENT_SEARCH_MIN_QUERY,
    debounceMs: 140,
    maxResults: 80,
  });
  return {
    ...state,
    results: state.response?.hits ?? [],
    loading: state.status === "debouncing" || state.status === "searching",
    error: state.errorCode,
    partial: !!(state.response?.incomplete || state.response?.read_errors),
    limited:
      !!state.response &&
      (state.response.truncated || state.response.hits.length >= 80),
  };
}
