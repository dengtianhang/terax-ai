import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n/useI18n";
import { isDiagnosticsShortcut } from "@/modules/shortcuts/shortcuts";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Refresh01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type Ref, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { buildSearchDebugSnapshot } from "./lib/searchDebug";
import { groupSearchHits, splitSearchPreview } from "./lib/searchResults";
import type { SearchHit, SearchScope, SearchState } from "./types";

export type SearchPanelProps = {
  scope: SearchScope | null;
  state: SearchState;
  query: string;
  onQueryChange: (query: string) => void;
  onCompositionChange: (composing: boolean) => void;
  onRetry: () => void;
  onOpenHit: (
    scope: SearchScope,
    hit: SearchHit,
    isCurrent?: () => boolean,
  ) => Promise<"opened" | "stale" | "unavailable">;
  inputRef?: Ref<HTMLInputElement>;
};

export function SearchDiagnostics({ state }: { state: SearchState }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        !isDiagnosticsShortcut(event) ||
        (event.target instanceof Element &&
          event.target.closest(".terax-code-editor"))
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen((value) => !value);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKey, { capture: true });
  }, []);
  if (!open) return null;
  const json = JSON.stringify(
    buildSearchDebugSnapshot({
      ...state,
      consumer: "sidebar",
      stage: !state.scope
        ? "scope"
        : state.status === "debouncing"
          ? "debounce"
          : state.status === "searching" && state.requestId === null
            ? "page"
            : "scan",
    }),
    null,
    2,
  );
  return (
    <section
      aria-label={t("search.diagnostics")}
      className="absolute bottom-8 left-4 z-50 flex max-h-[70%] w-80 max-w-[calc(100%-2rem)] flex-col gap-2 overflow-auto rounded-lg border border-border bg-card p-3 text-xs text-foreground"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium">{t("search.diagnostics")}</h2>
        <Button
          variant="ghost"
          size="xs"
          aria-label={t("search.closeDiagnostics")}
          onClick={() => setOpen(false)}
        >
          {t("common.close")}
        </Button>
      </div>
      <pre className="whitespace-pre-wrap break-words text-[11px]">{json}</pre>
      <Button
        variant="outline"
        size="xs"
        aria-label={t("search.copyDiagnostics")}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(json);
            toast.success(t("search.diagnosticsCopied"));
          } catch {
            toast.error(
              t("search.diagnosticsCopyFailed", { code: "COPY_FAILED" }),
            );
          }
        }}
      >
        {t("editor.copyDiagnostics")}
      </Button>
    </section>
  );
}

export function SearchPanel({
  scope,
  state,
  query,
  onQueryChange,
  onCompositionChange,
  onRetry,
  onOpenHit,
  inputRef,
}: SearchPanelProps) {
  const { t } = useI18n();
  const groups = useMemo(
    () => groupSearchHits(state.response?.hits ?? []),
    [state.response],
  );
  const [collapsedState, setCollapsedState] = useState<{
    key: string;
    paths: ReadonlySet<string>;
  }>({ key: "", paths: new Set() });
  const [feedback, setFeedback] = useState<{
    key: string;
    message: "search.resultStale" | "search.navigationUnavailable";
  } | null>(null);
  const identity = JSON.stringify([scope, query, state.requestId]);
  const collapsed =
    collapsedState.key === identity ? collapsedState.paths : new Set<string>();
  const current = useRef(identity);
  const navigationVersion = useRef(0);
  if (current.current !== identity) navigationVersion.current++;
  current.current = identity;
  useEffect(
    () => () => {
      current.current = "";
      navigationVersion.current++;
    },
    [],
  );
  const response = state.response;
  const incomplete = response?.incomplete || (response?.read_errors ?? 0) > 0;
  let status = t("search.idle");
  if (!scope || state.status === "no-project")
    status = t("search.noProject");
  else if (state.status === "debouncing")
    status = t("search.debouncing");
  else if (state.status === "searching") status = t("search.searching");
  else if (state.status === "error")
    status = t("search.error", { code: state.errorCode ?? "SCAN_FAILED" });
  else if (incomplete) status = t("search.incomplete");
  else if (state.status === "empty") status = t("search.empty");
  const lineCount = response?.hits.length ?? 0;
  const focusClass =
    "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40";
  return (
    <section
      aria-label={t("search.workspace")}
      className="flex h-full min-h-0 min-w-0 flex-col text-xs text-foreground"
    >
      <div className="flex shrink-0 items-center justify-between px-3 pb-1 pt-3">
        <h2 className="text-xs font-medium">{t("sidebar.search")}</h2>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("search.retry")}
          disabled={!scope || !query.trim()}
          onClick={onRetry}
        >
          <HugeiconsIcon icon={Refresh01Icon} size={14} />
        </Button>
      </div>
      {scope && (
        <p
          title={scope.root}
          className="mb-2 truncate px-3 text-[11px] text-muted-foreground"
        >
          {t("search.projectRoot")}: <span translate="no">{scope.root}</span>
        </p>
      )}
      <div className="relative mx-3 mb-2">
        <Input
          ref={inputRef}
          aria-label={t("search.input")}
          placeholder={t("search.input")}
          value={query}
          maxLength={4096}
          disabled={!scope}
          className="h-7 rounded-md pr-7 text-xs md:text-xs"
          onChange={(event) => onQueryChange(event.currentTarget.value)}
          onCompositionStart={() => onCompositionChange(true)}
          onCompositionEnd={(event) => {
            onQueryChange(event.currentTarget.value);
            onCompositionChange(false);
          }}
          onBlur={() => onCompositionChange(false)}
        />
        {query ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("search.clear")}
            className="absolute right-0.5 top-0.5"
            onClick={() => {
              onCompositionChange(false);
              onQueryChange("");
            }}
          >
            <HugeiconsIcon icon={Cancel01Icon} size={12} />
          </Button>
        ) : null}
      </div>
      <div
        role="status"
        aria-live="polite"
        className="shrink-0 space-y-1 px-3 pb-2 text-[11px] leading-relaxed text-muted-foreground"
      >
        {state.status !== "success" || incomplete ? <p>{status}</p> : null}
        {response ? (
          <>
            <p>
              {t("search.matches", {
                lines: lineCount,
                lineSuffix: lineCount === 1 ? "" : "s",
                files: groups.length,
                fileSuffix: groups.length === 1 ? "" : "s",
              })}
            </p>
            <p>
              {t("search.scanSummary", {
                files: response.files_scanned,
                errors: response.read_errors,
              })}
            </p>
            {lineCount >= 2000 || response.truncated ? (
              <p>{t("search.narrow")}</p>
            ) : null}
            {response.truncated ? <p>{t("search.truncated")}</p> : null}
          </>
        ) : null}
        {feedback?.key === identity ? <p>{t(feedback.message)}</p> : null}
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden pb-2">
        {groups.map((group) => {
          const expanded = !collapsed.has(group.rel);
          return (
            <div key={group.rel} className="min-w-0">
              <button
                type="button"
                aria-label={t("search.toggleFile", { path: group.rel })}
                aria-expanded={expanded}
                className={`flex w-full min-w-0 items-center gap-1 px-2 py-1 text-left font-medium hover:bg-muted/50 ${focusClass}`}
                onClick={() =>
                  setCollapsedState((previous) => {
                    const next = new Set(
                      previous.key === identity ? previous.paths : [],
                    );
                    if (next.has(group.rel)) next.delete(group.rel);
                    else next.add(group.rel);
                    return { key: identity, paths: next };
                  })
                }
              >
                <HugeiconsIcon
                  icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
                  size={12}
                  className="shrink-0"
                />
                <span className="min-w-0 flex-1 truncate" title={group.rel}>
                  {group.rel}
                </span>
                <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                  {group.hits.length}
                </span>
              </button>
              {expanded
                ? group.hits.map((hit) => (
                    <button
                      key={`${hit.path}:${hit.line}`}
                      type="button"
                      aria-label={t("search.openHit", {
                        path: group.rel,
                        line: hit.line,
                      })}
                      disabled={!scope}
                      className={`flex w-full min-w-0 items-baseline gap-2 px-3 py-1 text-left hover:bg-muted/50 ${focusClass}`}
                      onClick={async () => {
                        if (!scope) return;
                        const captured = identity;
                        const version = navigationVersion.current;
                        try {
                          const result = await onOpenHit(scope, hit, () => current.current === captured && navigationVersion.current === version);
                          if (
                            current.current === captured && navigationVersion.current === version &&
                            result !== "opened"
                          )
                            setFeedback({
                              key: captured,
                              message:
                                result === "stale"
                                  ? "search.resultStale"
                                  : "search.navigationUnavailable",
                            });
                        } catch {
                          if (current.current === captured)
                            setFeedback({
                              key: captured,
                              message: "search.navigationUnavailable",
                            });
                        }
                      }}
                    >
                      <span className="w-8 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">
                        {hit.line}
                      </span>
                      <span className="min-w-0 flex-1 truncate whitespace-pre">
                        {splitSearchPreview(hit).map((part, index) =>
                          part.match ? (
                            <mark
                              // biome-ignore lint/suspicious/noArrayIndexKey: 纯文本片段无状态，每次随当前命中替换。
                              key={index}
                              className="rounded-sm bg-primary/20 text-foreground"
                            >
                              {part.text}
                            </mark>
                          ) : (
                            part.text
                          ),
                        )}
                      </span>
                      {hit.preview_truncated ? (
                        <span
                          className="shrink-0 text-muted-foreground"
                          title={t("search.previewTruncated")}
                        >
                          <span aria-hidden="true">…</span>
                          <span className="sr-only">{t("search.previewTruncated")}</span>
                        </span>
                      ) : null}
                    </button>
                  ))
                : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
