import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { useI18n } from "@/lib/i18n/useI18n";
import { IS_WINDOWS } from "@/lib/platform";
import { native } from "@/modules/ai/lib/native";
import { listenFileWritten, listenFsChanged, parentDir, watchAdd, watchRemove } from "@/modules/explorer/lib/watch";
import { useWorkspaceEnvStore, workspaceCanonicalToLogical } from "@/modules/workspace";
import {
  goToNextChunk,
  goToPreviousChunk,
  type MergeView,
  unifiedMergeView,
} from "@codemirror/merge";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isTauri } from "@tauri-apps/api/core";
import CodeMirror, { type ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SplitGitDiffEditor } from "./SplitGitDiffEditor";
import {
  commitDiffKey,
  fetchCommitDiff,
  fetchWorkingDiff,
  getCachedDiff,
  invalidateDiff,
  workingDiffKey,
} from "./lib/diffCache";
import {
  DEFAULT_DIFF_VIEW_MODE,
  type DiffViewMode,
  effectiveDiffViewMode,
} from "./lib/diffViewMode";
import {
  buildSharedExtensions,
  DEFAULT_INDENT,
  languageCompartment,
} from "./lib/extensions";
import { resolveLanguage, resolveLanguageSync } from "./lib/languageResolver";
import {
  type DiffChunkChange,
  restoreDiffChunkText,
} from "./lib/restoreDiffChunk";
import { useEditorThemeExt } from "./lib/useEditorThemeExt";

export type WorkingSource = {
  kind: "working";
  repoRoot: string;
  path: string;
  mode: "-" | "+";
  originalPath: string | null;
};

export type CommitSource = {
  kind: "commit";
  repoRoot: string;
  sha: string;
  path: string;
  originalPath: string | null;
};

type Props = {
  source: WorkingSource | CommitSource;
  chipLabel?: string;
  active: boolean;
  fileNavigation?: {
    previous: boolean;
    next: boolean;
    navigate: (direction: "previous" | "next") => void;
  };
  canRestore?: boolean;
  onRestore?: () => void;
};

const LARGE_FILE_THRESHOLD = 256 * 1024;
const VIEW_MODE_KEY = "terax.gitDiff.viewMode";

function preferredDiffMode(): DiffViewMode {
  try {
    return window.localStorage.getItem(VIEW_MODE_KEY) === "unified"
      ? "unified"
      : DEFAULT_DIFF_VIEW_MODE;
  } catch {
    return DEFAULT_DIFF_VIEW_MODE;
  }
}

const SHARED_EXT = buildSharedExtensions();
const READONLY_EXT = [
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
];
const DIFF_THEME = EditorView.theme({
  "&.cm-merge-b .cm-changedText, .cm-changedText": {
    background: "rgba(110, 200, 120, 0.20) !important",
    borderRadius: "3px",
    padding: "0 1px",
  },
  "&.cm-merge-a .cm-changedText": {
    backgroundColor: "rgba(220, 90, 90, 0.22) !important",
  },
  ".cm-deletedChunk .cm-deletedText, &.cm-merge-b .cm-deletedText": {
    background: "rgba(220, 90, 90, 0.22) !important",
    borderRadius: "3px",
    padding: "0 1px",
  },
  "&.cm-merge-b .cm-changedLine, .cm-changedLine, .cm-inlineChangedLine": {
    backgroundColor: "rgba(110, 200, 120, 0.05) !important",
  },
  "&.cm-merge-a .cm-changedLine": {
    backgroundColor: "rgba(220, 90, 90, 0.05) !important",
  },
  ".cm-deletedChunk": {
    backgroundColor: "rgba(220, 90, 90, 0.05) !important",
    paddingTop: "1px",
    paddingBottom: "1px",
  },
  "&.cm-merge-b .cm-changedLineGutter, .cm-changedLineGutter": {
    background: "rgba(110, 200, 120, 0.55) !important",
  },
  ".cm-deletedLineGutter, &.cm-merge-a .cm-changedLineGutter": {
    background: "rgba(220, 90, 90, 0.5) !important",
  },
  ".cm-changeGutter": {
    width: "2px !important",
    paddingLeft: "0 !important",
  },
  ".cm-collapsedLines": {
    background: "var(--muted) !important",
    color: "var(--muted-foreground, #9ca3af)",
    fontSize: "10.5px",
    padding: "2px 8px",
    opacity: 0.7,
  },
});

function countDiffLines(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (let i = 0; i < patch.length; i++) {
    if (i > 0 && patch.charCodeAt(i - 1) !== 10) continue;
    const c = patch.charCodeAt(i);
    if (c === 43 && patch.charCodeAt(i + 1) !== 43) added++;
    else if (c === 45 && patch.charCodeAt(i + 1) !== 45) removed++;
  }
  if (patch.length > 0 && patch.charCodeAt(0) === 43) added++;
  else if (patch.length > 0 && patch.charCodeAt(0) === 45) removed++;
  return { added, removed };
}

type LoadState =
  | { kind: "idle" }
  | { kind: "loading" }
  | {
      kind: "loaded";
      originalContent: string;
      modifiedContent: string;
      isBinary: boolean;
      fallbackPatch: string;
      /** Resolved before mount: a late compartment reconfigure would leave
       * the merge view's deleted-chunk widgets unhighlighted. */
      langExt: Extension | null;
    }
  | { kind: "error"; message: string };

function cacheKey(source: WorkingSource | CommitSource): string {
  return source.kind === "working"
    ? workingDiffKey(source.repoRoot, source.path, source.mode)
    : commitDiffKey(source.repoRoot, source.sha, source.path);
}

function loadStateFromCache(source: WorkingSource | CommitSource): LoadState {
  const hit = getCachedDiff(cacheKey(source));
  if (!hit) return { kind: "idle" };
  return {
    kind: "loaded",
    originalContent: hit.originalContent,
    modifiedContent: hit.modifiedContent,
    isBinary: hit.isBinary,
    fallbackPatch: hit.fallbackPatch,
    langExt: resolveLanguageSync(source.path)?.ext ?? null,
  };
}

export function GitDiffPane({
  source,
  chipLabel,
  active,
  fileNavigation,
  canRestore,
  onRestore,
}: Props) {
  const { tt, t } = useI18n();
  const workspace = useWorkspaceEnvStore((state) => state.env);
  const cmRef = useRef<ReactCodeMirrorRef>(null);
  const mergeRef = useRef<MergeView | null>(null);
  const owner = useRef<symbol | null>(null);
  const restoringRef = useRef(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [preferred, setPreferred] = useState(preferredDiffMode);
  const themeExt = useEditorThemeExt();
  const [state, setState] = useState<LoadState>(() =>
    active ? loadStateFromCache(source) : { kind: "idle" },
  );

  const key = cacheKey(source);
  const workingPath = source.kind === "working"
    ? `${source.repoRoot.replace(/\/$/, "")}/${source.path}`
    : null;
  useLayoutEffect(() => {
    owner.current = active ? Symbol(key) : null;
    return () => {
      owner.current = null;
    };
  }, [active, key]);

  useEffect(() => {
    if (!active || !workingPath || !isTauri()) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const comparable = (path: string) => {
      const normalized = path.replace(/\\/g, "/");
      return IS_WINDOWS && workspace.kind === "local" ? normalized.toLowerCase() : normalized;
    };
    const expected = comparable(workingPath);
    const changed = (paths: string[]) => {
      if (!alive || !paths.some((path) =>
        comparable(workspaceCanonicalToLogical(path, workspace) ?? path) === expected,
      )) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!alive || restoringRef.current) return;
        invalidateDiff(key);
        setReload((value) => value + 1);
      }, 100);
    };
    const listeners = [
      listenFsChanged(changed).catch(() => undefined),
      listenFileWritten(({ path }) => changed([path])).catch(() => undefined),
    ];
    const dirs = [parentDir(workingPath)];
    watchAdd(dirs, [workingPath], workspace);
    return () => {
      alive = false;
      clearTimeout(timer);
      for (const listener of listeners) void listener.then((unlisten) => unlisten?.());
      watchRemove(dirs, [workingPath], workspace);
      invalidateDiff(key);
    };
  }, [active, workingPath, key, workspace]);

  useEffect(() => {
    if (!active) return;
    const cached = loadStateFromCache(source);
    if (cached.kind === "loaded") {
      setState(cached);
      return;
    }
    let cancelled = false;
    setState({ kind: "loading" });
    const promise =
      source.kind === "working"
        ? fetchWorkingDiff(
            source.repoRoot,
            source.path,
            source.mode,
            source.originalPath,
          )
        : fetchCommitDiff(
            source.repoRoot,
            source.sha,
            source.path,
            source.originalPath,
          );
    Promise.all([promise, resolveLanguage(source.path).catch(() => null)])
      .then(([res, lang]) => {
        if (cancelled) return;
        setState({
          kind: "loaded",
          originalContent: res.originalContent,
          modifiedContent: res.modifiedContent,
          isBinary: res.isBinary,
          fallbackPatch: res.fallbackPatch,
          langExt: lang?.ext ?? null,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setState({
          kind: "error",
          message:
            err && typeof err === "object" && "message" in err
              ? String((err as { message: unknown }).message)
              : String(err),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [active, key, source, reload]);

  const path = source.path;
  const repoRoot = source.repoRoot;
  const mode = source.kind === "working" ? source.mode : "+";
  const loaded = state.kind === "loaded" ? state : null;
  const originalContent = loaded?.originalContent ?? "";
  const modifiedContent = loaded?.modifiedContent ?? "";
  const isBinary = loaded?.isBinary ?? false;
  const fallbackPatch = loaded?.fallbackPatch ?? "";

  const isTooLarge =
    originalContent.length > LARGE_FILE_THRESHOLD ||
    modifiedContent.length > LARGE_FILE_THRESHOLD;
  const useFallback = isBinary || isTooLarge;
  const diffMode = effectiveDiffViewMode(
    preferred,
    originalContent,
    modifiedContent,
  );

  const setMode = (mode: DiffViewMode) => {
    setPreferred(mode);
    try {
      window.localStorage.setItem(VIEW_MODE_KEY, mode);
    } catch {
      /* session preference still applies */
    }
  };

  const restore = async (change: DiffChunkChange) => {
    const current = owner.current;
    if (
      !current ||
      !canRestore ||
      source.kind !== "working" ||
      source.mode !== "-" ||
      restoringRef.current
    )
      return;
    restoringRef.current = true;
    setRestoring(true);
    setRestoreError(null);
    try {
      await native.gitRestoreDiffChunk(repoRoot, {
        path,
        expectedIndex: originalContent,
        expectedWorktree: modifiedContent,
        content: restoreDiffChunkText(modifiedContent, change),
      });
      if (owner.current === current) onRestore?.();
    } catch (error) {
      if (owner.current === current) setRestoreError(String(error));
    } finally {
      invalidateDiff(key);
      restoringRef.current = false;
      if (owner.current === current) {
        setRestoring(false);
        setState({ kind: "loading" });
        setReload((value) => value + 1);
      }
    }
  };

  const goToChunk = (direction: "previous" | "next") => {
    const view = mergeRef.current?.b ?? cmRef.current?.view;
    if (!view) return;
    const command =
      direction === "previous" ? goToPreviousChunk : goToNextChunk;
    if (command(view)) view.focus();
  };

  const langExt = loaded?.langExt ?? null;
  const sharedExtensions = useMemo(
    () => [
      ...SHARED_EXT,
      DEFAULT_INDENT,
      languageCompartment.of(langExt ?? []),
      ...READONLY_EXT,
      DIFF_THEME,
    ],
    [langExt],
  );
  const splitExtensions = useMemo(
    () => [sharedExtensions, themeExt, EditorView.lineWrapping],
    [sharedExtensions, themeExt],
  );
  const extensions = useMemo(
    () => [
      sharedExtensions,
      unifiedMergeView({
        original: originalContent,
        mergeControls: false,
        highlightChanges: true,
        gutter: true,
        syntaxHighlightDeletions: true,
        collapseUnchanged: { margin: 3, minSize: 6 },
      }),
    ],
    [originalContent, sharedExtensions],
  );

  // Cache-hit path only: the diff came from the cache before the language
  // pack was imported. Resolve and reconfigure once the view exists.
  useEffect(() => {
    if (useFallback || state.kind !== "loaded" || state.langExt) return;
    let cancelled = false;
    resolveLanguage(path).then((res) => {
      if (cancelled || !res) return;
      setState((s) => (s.kind === "loaded" ? { ...s, langExt: res.ext } : s));
    });
    return () => {
      cancelled = true;
    };
  }, [useFallback, path, state]);

  const stats = useMemo(
    () =>
      useFallback ? countDiffLines(fallbackPatch) : { added: 0, removed: 0 },
    [useFallback, fallbackPatch],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border/60 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Badge
            variant="outline"
            className="text-[10px] uppercase tracking-wide"
          >
            {chipLabel ?? mode}
          </Badge>
          {isBinary ? (
            <Badge variant="secondary" className="text-[10px]">
              {tt("Binary / patch fallback")}
            </Badge>
          ) : isTooLarge ? (
            <Badge variant="secondary" className="text-[10px]">
              {tt("Large file / patch view")}
            </Badge>
          ) : null}
          <span
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={path}
          >
            {path}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-3 text-[10.5px] tabular-nums text-muted-foreground">
          <span className="truncate max-w-80 font-mono">{repoRoot}</span>
          {useFallback ? (
            <>
              <span className="text-emerald-600 dark:text-emerald-400">
                +{stats.added}
              </span>
              <span className="text-rose-600 dark:text-rose-400">
                −{stats.removed}
              </span>
            </>
          ) : null}
        </div>
      </div>

      {(fileNavigation || (loaded && !useFallback)) && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1">
          {fileNavigation && (
            <>
              <Button
                size="xs"
                variant="ghost"
                disabled={!fileNavigation.previous || restoring}
                aria-label={t("git.diffPreviousFile")}
                title={t("git.diffPreviousFile")}
                onClick={() => fileNavigation.navigate("previous")}
              >
                ←
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={!fileNavigation.next || restoring}
                aria-label={t("git.diffNextFile")}
                title={t("git.diffNextFile")}
                onClick={() => fileNavigation.navigate("next")}
              >
                →
              </Button>
            </>
          )}
          {loaded && !useFallback && (
            <>
              <Button
                size="xs"
                variant="ghost"
                disabled={originalContent === modifiedContent}
                aria-label={t("git.diffPreviousChange")}
                title={t("git.diffPreviousChange")}
                onClick={() => goToChunk("previous")}
              >
                ↑
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={originalContent === modifiedContent}
                aria-label={t("git.diffNextChange")}
                title={t("git.diffNextChange")}
                onClick={() => goToChunk("next")}
              >
                ↓
              </Button>
              <div className="ml-auto flex gap-1">
                <Button
                  size="xs"
                  variant={diffMode === "split" ? "secondary" : "ghost"}
                  aria-pressed={diffMode === "split"}
                  disabled={!originalContent || !modifiedContent || restoring}
                  onClick={() => setMode("split")}
                >
                  {t("git.diffSideBySide")}
                </Button>
                <Button
                  size="xs"
                  variant={diffMode === "unified" ? "secondary" : "ghost"}
                  aria-pressed={diffMode === "unified"}
                  disabled={restoring}
                  onClick={() => setMode("unified")}
                >
                  {t("git.diffInline")}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
      {restoreError && (
        <div
          role="alert"
          className="shrink-0 border-b border-border/60 px-3 py-1.5 text-xs text-destructive"
        >
          {restoreError}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden">
        {state.kind === "loading" || state.kind === "idle" ? (
          <div className="flex h-full items-center justify-center gap-2 text-[11px] text-muted-foreground">
            <Spinner className="size-3" />
            {tt("Loading diff…")}
          </div>
        ) : state.kind === "error" ? (
          <div className="flex h-full items-center justify-center px-6 text-center text-[11.5px] text-destructive">
            {state.message}
          </div>
        ) : useFallback ? (
          <ScrollArea className="h-full">
            <pre className="min-h-full whitespace-pre-wrap wrap-break-word p-4 font-mono text-[12px] leading-relaxed text-muted-foreground">
              {fallbackPatch || tt("Diff preview is not available for this file.")}
            </pre>
          </ScrollArea>
        ) : diffMode === "split" ? (
          <SplitGitDiffEditor
            original={originalContent}
            modified={modifiedContent}
            extensions={splitExtensions}
            mergeRef={mergeRef}
            resizeLabel={t("git.diffResize")}
            restoreLabel={t("git.diffRestoreChunk")}
            onRestore={canRestore ? restore : undefined}
            busy={restoring}
          />
        ) : (
          <CodeMirror
            ref={cmRef}
            value={modifiedContent}
            theme={themeExt}
            extensions={extensions}
            editable={false}
            height="100%"
            className="h-full"
            basicSetup={{
              lineNumbers: true,
              foldGutter: true,
              highlightActiveLine: false,
              highlightActiveLineGutter: false,
              searchKeymap: true,
            }}
          />
        )}
      </div>
    </div>
  );
}
