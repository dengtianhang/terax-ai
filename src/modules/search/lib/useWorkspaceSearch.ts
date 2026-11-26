import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { useWorkspaceEnvStore } from "@/modules/workspace/env";
import { resolveSearchScope } from "./searchScope";
import type { SearchInput, SearchState, SearchConsumer } from "../types";
import {
  cancelWorkspaceSearch,
  searchErrorCode,
  searchWorkspace,
} from "./bridge";
import { bindSearchPage, nextSearchRequestId } from "./pageSession";
import { createSearchController, searchInputKey } from "./searchController";
export type WorkspaceSearchOptions = Omit<SearchInput, "pageEpoch"> & {
  pageEpoch?: string | null;
  consumer: SearchConsumer;
  minLength: number;
  debounceMs: number;
  maxResults: number;
};
export function useWorkspaceSearch(
  input: WorkspaceSearchOptions,
): SearchState & { retry: () => void } {
  const { consumer, minLength, debounceMs, maxResults } = input;
  const [attempt, setAttempt] = useState(0);
  const revision = useRef(0n);
  const [scopeRevision, setScopeRevision] = useState("0");
  const key = JSON.stringify([
    searchInputKey({ ...input, pageEpoch: input.pageEpoch ?? null }),
    input.pageEpoch === undefined,
    consumer,
    minLength,
    debounceMs,
    maxResults,
    attempt,
    scopeRevision,
  ]);
  const baseline: SearchState = {
    scope: input.scope,
    query: input.query,
    status: input.scope ? "idle" : "no-project",
    response: null,
    errorCode: null,
    requestId: null,
  };
  const [published, setPublished] = useState<{
    key: string;
    state: SearchState;
  } | null>(null);
  const controller = useRef<ReturnType<typeof createSearchController> | null>(
    null,
  );
  const publicationKey = useRef(key);
  const latest = useRef(input);
  latest.current = input;
  useLayoutEffect(() => {
    const instance = createSearchController({
      search: searchWorkspace,
      cancel: cancelWorkspaceSearch,
      bindPage: bindSearchPage,
      nextRequestId: nextSearchRequestId,
      onChange: (state) => setPublished({ key: publicationKey.current, state }),
      getScopeRevision: () => revision.current.toString(),
      consumer,
      minLength,
      debounceMs,
      maxResults,
    });
    controller.current = instance;
    return () => {
      instance.dispose();
      controller.current = null;
    };
  }, [consumer, minLength, debounceMs, maxResults]);
  useLayoutEffect(() => {
    const sourceKey = () => {
      const state = useSpaces.getState();
      return JSON.stringify(
        resolveSearchScope({
          hydrated: state.hydrated,
          activeSpace: state.spaces.find(
            (space) => space.id === state.activeId,
          ),
          workspace: useWorkspaceEnvStore.getState().env,
          failedRootSpaceIds: state.failedRootSpaceIds,
        }),
      );
    };
    let previous = sourceKey();
    const onChange = () => {
      const next = sourceKey();
      if (next === previous) return;
      previous = next;
      revision.current += 1n;
      controller.current?.invalidate();
      setScopeRevision(revision.current.toString());
    };
    const spaces = useSpaces.subscribe(onChange);
    const workspace = useWorkspaceEnvStore.subscribe(onChange);
    return () => {
      spaces();
      workspace();
    };
  }, []);
  useLayoutEffect(() => {
    const captured = latest.current;
    const captureRevision = revision.current;
    const instance = controller.current;
    if (!instance) return;
    publicationKey.current = key;
    let current = true;
    const initial = { ...captured, pageEpoch: captured.pageEpoch ?? null };
    instance.update(initial);
    if (
      captured.pageEpoch === undefined &&
      captured.scope &&
      captured.enabled &&
      !captured.composing &&
      captured.query.trim() &&
      captured.query.length >= minLength
    ) {
      setPublished({
        key,
        state: {
          scope: captured.scope,
          query: captured.query,
          status: "searching",
          response: null,
          errorCode: null,
          requestId: null,
        },
      });
      void bindSearchPage()
        .then((pageEpoch) => {
          if (current && captureRevision === revision.current)
            instance.update({ ...captured, pageEpoch });
        })
        .catch((error) => {
          if (current && captureRevision === revision.current)
            setPublished({
              key,
              state: {
                scope: captured.scope,
                query: captured.query,
                status: "error",
                response: null,
                errorCode: searchErrorCode(error),
                requestId: null,
              },
            });
        });
    }
    return () => {
      current = false;
      instance.update({ ...initial, enabled: false });
    };
  }, [key, minLength]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { ...(published?.key === key ? published.state : baseline), retry };
}
