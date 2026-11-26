import type {
  SearchCancellation,
  SearchConsumer,
  SearchInput,
  SearchRequest,
  SearchResponse,
  SearchState,
} from "../types";
import { searchErrorCode } from "./bridge";

export type SearchControllerOptions = {
  search: (request: SearchRequest) => Promise<SearchResponse>;
  cancel: (request: SearchCancellation) => Promise<void>;
  nextRequestId: (consumer: SearchConsumer, pageEpoch: string) => number;
  bindPage: () => Promise<string>;
  onChange: (state: SearchState) => void;
  getScopeRevision?: () => string;
  minLength: number;
  debounceMs: number;
  maxResults: number;
  consumer: SearchConsumer;
};
export function searchInputKey(input: SearchInput): string {
  const scope = input.scope;
  return JSON.stringify([
    scope?.spaceId,
    scope?.root,
    scope?.workspace.kind,
    scope?.workspace.kind === "wsl" ? scope.workspace.distro : null,
    input.pageEpoch,
    input.query,
    input.enabled,
    input.composing,
  ]);
}
export function createSearchController(options: SearchControllerOptions) {
  let input: SearchInput | null = null;
  let key: string | null = null;
  let generation = 0;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: SearchCancellation | null = null;
  function invalidate() {
    generation++;
    clearTimeout(timer);
    timer = undefined;
    if (running) {
      const ticket = running;
      running = null;
      void Promise.resolve()
        .then(() => options.cancel(ticket))
        .catch(() => {});
    }
  }
  function schedule() {
    if (!input || disposed) return;
    invalidate();
    const captured = input;
    const scope = captured.scope;
    const version = generation;
    const state: SearchState = {
      scope: captured.scope,
      query: captured.query,
      status: !captured.scope ? "no-project" : "idle",
      response: null,
      errorCode: null,
      requestId: null,
    };
    const captureRevision = options.getScopeRevision?.();
    const current = () =>
      !disposed &&
      generation === version &&
      captureRevision === options.getScopeRevision?.();
    const publish = (change: Partial<SearchState>) => {
      if (current()) options.onChange({ ...state, ...change });
    };
    if (
      !scope ||
      !captured.enabled ||
      captured.composing ||
      !captured.pageEpoch ||
      !captured.query.trim() ||
      captured.query.length < options.minLength
    ) {
      publish({});
      return;
    }
    publish({ status: "debouncing" });
    timer = setTimeout(() => {
      timer = undefined;
      void (async () => {
        let requestId: number | null = null;
        try {
          if (!current()) return;
          const epoch = await options.bindPage();
          if (!current()) return;
          if (epoch !== captured.pageEpoch) throw new Error("CANCELLED");
          requestId = options.nextRequestId(options.consumer, epoch);
          if (!current()) return;
          const ticket = {
            pageEpoch: epoch,
            consumer: options.consumer,
            requestId,
          };
          running = ticket;
          publish({ status: "searching", requestId });
          // onChange 可能同步更新输入，分配身份后也必须重验。
          if (!current()) return;
          const response = await options.search({
            ...ticket,
            scope,
            query: captured.query,
            maxResults: options.maxResults,
          });
          if (!current()) return;
          running = null;
          if (response.cancelled) {
            publish({ status: "error", requestId, errorCode: "CANCELLED" });
            return;
          }
          publish({
            status:
              response.hits.length ||
              response.incomplete ||
              response.read_errors ||
              response.truncated
                ? "success"
                : "empty",
            response,
            requestId,
          });
        } catch (error) {
          if (!current()) return;
          running = null;
          publish({
            status: "error",
            requestId,
            errorCode: searchErrorCode(error),
          });
        }
      })();
    }, options.debounceMs);
  }
  return {
    update(next: SearchInput) {
      if (disposed) return;
      const nextKey = searchInputKey(next);
      if (nextKey === key) return;
      key = nextKey;
      input = {
        ...next,
        scope: next.scope
          ? { ...next.scope, workspace: { ...next.scope.workspace } }
          : null,
      };
      schedule();
    },
    invalidate() {
      key = null;
      invalidate();
    },
    retry() {
      schedule();
    },
    dispose() {
      if (!disposed) {
        disposed = true;
        invalidate();
        input = null;
      }
    },
  };
}
