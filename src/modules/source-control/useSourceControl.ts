import {
  native,
  type GitRepoInfo,
  type GitRepositorySnapshot,
  type GitStatusSnapshot,
} from "@/modules/ai/lib/native";
import { listenFileWritten, listenFsChanged } from "@/modules/explorer/lib/watch";
import {
  useWorkspaceEnvStore, workspaceScopeKey, workspaceCanonicalToLogical,
  type WorkspaceEnv,
} from "@/modules/workspace";
import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createTrailingRefresh } from "./trailingRefresh";

const AUTO_FETCH_THROTTLE_MS = 5 * 60_000;
const AUTO_FETCH_LRU_LIMIT = 16;
const FOCUS_REFRESH_MIN_INTERVAL_MS = 1500;
// Skip the context-change refetch when the data is this fresh and the new path
// is still inside the loaded repo (cd-within-repo produces identical status).
const SC_STATUS_TTL_MS = 2000;

export type SourceControlRefreshMode = "auto" | "always" | "never";
export type SourceControlRemoteAction = "fetch" | "pull" | "push";
export type SourceControlRemoteActionMode =
  | "contextual"
  | SourceControlRemoteAction;

export type SourceControlRemoteActionResult = {
  ok: boolean;
  action: SourceControlRemoteAction | null;
  error?: string;
  blocked?: "diverged" | "missing-upstream" | "no-repo";
};

export type SourceControlSummary = {
  contextPath: string | null;
  repo: GitRepoInfo | null;
  status: GitStatusSnapshot | null;
  repositories: GitRepositorySnapshot[];
  changedCount: number;
  changesTruncated?: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  hasRepo: boolean;
  isLoading: boolean;
  localError: string | null;
  busyAction: SourceControlRemoteAction | null;
  lastRemoteError: string | null;
  actionsAllowed?: boolean;
  disabledReason?: string | null;
  scopeKey?: string;
  scopeIdentity?: string;
  isCurrent?: () => boolean;
  allowRepositoryFallback?: boolean;
  applyStatus: (
    updater: (status: GitStatusSnapshot) => GitStatusSnapshot,
  ) => void;
  refresh: (options?: {
    remote?: SourceControlRefreshMode;
  }) => Promise<void>;
  runRemoteAction: (
    mode?: SourceControlRemoteActionMode,
  ) => Promise<SourceControlRemoteActionResult>;
};

type SourceControlScope = {
  contextKey: string;
  workspaceKey: string;
  enabled: boolean;
  /** Stable space identity. Optional preserves the old pure-test contract. */
  spaceId?: string;
  root?: string | null;
  discoveryKey?: string;
};

type SourceControlSummaryState = {
  scope?: SourceControlScope;
  scopeKey?: string;
  contextPath: string | null;
  repo: GitRepoInfo | null;
  status: GitStatusSnapshot | null;
  repositories: GitRepositorySnapshot[];
  hasRepo: boolean;
  isLoading: boolean;
  localError: string | null;
  busyAction: SourceControlRemoteAction | null;
  lastRemoteError: string | null;
  disabledReason?: string | null;
};

type RefreshableSourceControlState = Pick<
  SourceControlSummaryState,
  | "contextPath"
  | "repo"
  | "status"
  | "hasRepo"
  | "isLoading"
  | "localError"
  | "lastRemoteError"
>;

const EMPTY_STATE: SourceControlSummaryState = {
  contextPath: null,
  repo: null,
  status: null,
  repositories: [],
  hasRepo: false,
  isLoading: false,
  localError: null,
  busyAction: null,
  lastRemoteError: null,
};

export function sourceControlStateForScope(
  state: SourceControlSummaryState,
  scope: SourceControlScope,
  contextPath: string | null,
): SourceControlSummaryState {
  if (state.scope === scope) return state;
  const stableDiscovery =
    scope.enabled &&
    !!scope.discoveryKey &&
    state.scope?.discoveryKey === scope.discoveryKey;
  if (stableDiscovery) {
    return {
      ...state,
      scope,
      scopeKey: undefined,
      contextPath,
      repo: null,
      status: null,
      hasRepo: false,
      isLoading: false,
      busyAction: null,
      localError: null,
      lastRemoteError: null,
      disabledReason: null,
    };
  }
  if (scope.enabled && state.scope?.workspaceKey === scope.workspaceKey
    && repositoryContainsContext(state.repo?.repoRoot ?? null, contextPath)) {
    return {
      ...state, scope, scopeKey: undefined, contextPath, repositories: [],
      isLoading: false, busyAction: null, localError: null, lastRemoteError: null,
    };
  }
  return EMPTY_STATE;
}

export function summarizeWorkspaceChanges(repositories: GitRepositorySnapshot[], current: GitStatusSnapshot | null) {
  const statuses = new Map(repositories.map(({ status }) => [status.repoRoot, status]));
  if (current) statuses.set(current.repoRoot, current);
  let changedCount = 0;
  let changesTruncated = false;
  for (const status of statuses.values()) {
    changedCount += status.changedFiles.length;
    changesTruncated ||= status.truncated;
  }
  return { changedCount, changesTruncated };
}

type InflightRefresh = {
  scope: object;
  mode: SourceControlRefreshMode;
  promise: Promise<void>;
};

type SourceControlDiscoveryState = {
  contextKey: string;
  repositories: GitRepositorySnapshot[];
};

type SourceControlSnapshotRead = {
  /** Stable space root used only for repository discovery. */
  discoveryPath?: string;
  /** Active content or explicit target used for the current status read. */
  contextPath: string;
  contextKey: string;
  reusableRepo: GitRepoInfo | null;
  previous: SourceControlDiscoveryState | null;
  /** False for an external or not-ready active target. */
  enabled?: boolean;
  workspaceEnv?: WorkspaceEnv;
  isCurrent: () => boolean;
};

export async function readSourceControlSnapshot(
  input: SourceControlSnapshotRead,
): Promise<{
  repo: GitRepoInfo | null;
  status: GitStatusSnapshot | null;
  repositories: GitRepositorySnapshot[];
  localError: string | null;
  disabledReason?: string | null;
} | null> {
  let repositories: GitRepositorySnapshot[];
  let discoveryError: string | null = null;
  try {
    repositories = (await native.gitRepositoriesSnapshot(
      input.discoveryPath ?? input.contextPath,
    )).repositories;
  } catch (error) {
    repositories = input.previous?.contextKey === input.contextKey
      ? input.previous.repositories
      : [];
    discoveryError = normalizeError(error);
  }
  if (!input.isCurrent()) return null;
  if (input.enabled === false) {
    return { repo: null, status: null, repositories, localError: discoveryError };
  }

  let repo: GitRepoInfo | null = null;
  let status: GitStatusSnapshot | null = null;
  try {
    const discoveryRoot = input.discoveryPath;
    if (discoveryRoot && input.workspaceEnv) {
      repositories = repositories.filter(({ repo }) =>
        repositoryContainsContext(discoveryRoot, repo.repoRoot));
      const resolved = await resolveSpaceRepository(
        discoveryRoot, input.contextPath, input.workspaceEnv, input.isCurrent,
      );
      if (!input.isCurrent()) return null;
      repo = resolved.repo;
      if (resolved.disabledReason) {
        return { repo: null, status: null, repositories, localError: discoveryError,
          disabledReason: resolved.disabledReason };
      }
      if (repo) status = await native.gitStatus(repo.repoRoot);
    } else if (input.reusableRepo) {
      try {
        status = await native.gitStatus(input.reusableRepo.repoRoot);
        repo = input.reusableRepo;
      } catch {
        if (!input.isCurrent()) return null;
        const snapshot = await native.gitPanelSnapshot(input.contextPath);
        repo = snapshot.repo;
        status = snapshot.status;
      }
    } else {
      const snapshot = await native.gitPanelSnapshot(input.contextPath);
      repo = snapshot.repo;
      status = snapshot.status;
    }
    if (!input.isCurrent()) return null;
  } catch (error) {
    if (!input.isCurrent()) return null;
    return { repo: null, status: null, repositories, localError: normalizeError(error) };
  }
  return { repo, status, repositories, localError: discoveryError };
}

function sourceControlContextKey(
  workspaceKey: string,
  contextPath: string | null,
): string {
  return `${workspaceKey}\0${contextPath ?? ""}`;
}

function normalizedContextPath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  if (normalized === "/" || /^[A-Za-z]:\/$/.test(normalized)) {
    return normalized;
  }
  return normalized.replace(/\/+$/, "");
}

export function repositoryContainsContext(
  repoRoot: string | null,
  contextPath: string | null,
): boolean {
  if (!repoRoot || !contextPath) return false;
  let root = normalizedContextPath(repoRoot);
  let context = normalizedContextPath(contextPath);
  const windowsPaths =
    (/^[A-Za-z]:\//.test(root) && /^[A-Za-z]:\//.test(context)) ||
    (root.startsWith("//") && context.startsWith("//"));
  if (windowsPaths) {
    root = root.toLowerCase();
    context = context.toLowerCase();
  }
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return context === root || context.startsWith(prefix);
}

export const OUTSIDE_WORKSPACE = "File is outside current workspace";

export async function resolveSpaceRepository(
  spaceRoot: string,
  path: string,
  env: WorkspaceEnv,
  isCurrent: () => boolean,
): Promise<{ repo: GitRepoInfo | null; disabledReason: string | null }> {
  if (!isCurrent() || !repositoryContainsContext(spaceRoot, path)) {
    return { repo: null, disabledReason: OUTSIDE_WORKSPACE };
  }
  const canonicalPath = workspaceCanonicalToLogical(await native.canonicalize(path), env);
  if (!isCurrent() || !canonicalPath || !repositoryContainsContext(spaceRoot, canonicalPath)) {
    return { repo: null, disabledReason: OUTSIDE_WORKSPACE };
  }
  const repo = await native.gitResolveRepo(canonicalPath);
  if (!isCurrent()) return { repo: null, disabledReason: "Repository context changed" };
  if (repo && !repositoryContainsContext(spaceRoot, repo.repoRoot)) {
    return { repo: null, disabledReason: OUTSIDE_WORKSPACE };
  }
  return { repo, disabledReason: null };
}

type ContextRefreshPlan =
  /** Disabled: drop everything. */
  | "reset"
  /** Run `git status` for the new context. */
  | "refresh"
  /** Fresh data already covers this context: just record the new path. */
  | "reuse"
  /** Nobody is looking and the loaded repo no longer applies: drop it, no git. */
  | "clear"
  /** Nobody is looking: leave the loaded snapshot alone, no git. */
  | "keep";

/**
 * What a context change (or a consumer appearing) should do.
 *
 * While no live consumer is on screen (`live` false) git is never run: the
 * snapshot is only kept if it still describes the repository the context is in,
 * because a rail badge showing another repo's change count is worse than none.
 * When a consumer appears the same decision runs with `live` true, so stale
 * data is refreshed on open instead of in the background.
 */
export function planContextRefresh(input: {
  enabled: boolean;
  live: boolean;
  contextPath: string | null;
  repoRoot: string | null;
  hasRepo: boolean;
  /** Milliseconds since the last completed refresh. */
  ageMs: number;
}): ContextRefreshPlan {
  if (!input.enabled) return "reset";
  const sameRepo = repositoryContainsContext(input.repoRoot, input.contextPath);
  if (!input.live) {
    if (!input.hasRepo && input.repoRoot === null) return "keep";
    return sameRepo ? "keep" : "clear";
  }
  if (input.ageMs < SC_STATUS_TTL_MS && sameRepo && input.hasRepo) {
    return "reuse";
  }
  return "refresh";
}

export function beginSourceControlRefresh<
  T extends RefreshableSourceControlState,
>(current: T, contextPath: string, reuseCurrentRepository: boolean): T {
  return {
    ...current,
    contextPath,
    repo: reuseCurrentRepository ? current.repo : null,
    status: reuseCurrentRepository ? current.status : null,
    hasRepo: reuseCurrentRepository ? current.hasRepo : false,
    isLoading: true,
    localError: null,
    lastRemoteError: reuseCurrentRepository ? current.lastRemoteError : null,
  };
}

function normalizeError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "Unknown source control error";
}

function getContextualAction(
  status: GitStatusSnapshot | null,
): SourceControlRemoteAction | null {
  if (!status?.upstream) return null;
  if (status.ahead > 0 && status.behind > 0) return null;
  if (status.behind > 0) return "pull";
  if (status.ahead > 0) return "push";
  return "fetch";
}

function touchAutoFetch(map: Map<string, number>, key: string): void {
  map.delete(key);
  map.set(key, Date.now());
  while (map.size > AUTO_FETCH_LRU_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export type UseSourceControlOptions = {
  /** Stable space root used for discovery, independent of active content. */
  discoveryPath?: string | null;
  /** Stable workspace identity, used to invalidate callbacks across spaces. */
  spaceId?: string | null;
  workspaceKey?: string;
  /** Whether the active content may receive Git operations. */
  actionsAllowed?: boolean;
  allowRepositoryFallback?: boolean;
  disabledReason?: string | null;
  live?: boolean;
  autoRefresh?: boolean;
};

export function useSourceControl(
  contextPath: string | null,
  enabled: boolean = true,
  { live = true, autoRefresh = true, discoveryPath = contextPath, spaceId, workspaceKey: explicitWorkspaceKey,
    actionsAllowed = true, allowRepositoryFallback = true, disabledReason = null }: UseSourceControlOptions = {},
): SourceControlSummary {
  const workspaceEnv = useWorkspaceEnvStore((s) => s.env);
  const workspaceKey = explicitWorkspaceKey ?? JSON.stringify([
    spaceId ?? "", workspaceScopeKey(workspaceEnv), discoveryPath,
  ]);
  const [state, setState] = useState<SourceControlSummaryState>({
    contextPath: null,
    repo: null,
    status: null,
    repositories: [],
    hasRepo: false,
    isLoading: false,
    localError: null,
    busyAction: null,
    lastRemoteError: null,
  });
  const stateRef = useRef(state);
  const requestIdRef = useRef(0);
  const inflightRef = useRef<InflightRefresh | null>(null);
  const autoFetchByRepoRef = useRef(new Map<string, number>());
  const enabledRef = useRef(enabled);
  const lastRefreshAtRef = useRef(0);
  const resetWorkspaceKeyRef = useRef(workspaceKey);
  const contextKey = `${sourceControlContextKey(workspaceKey, contextPath)}\0${actionsAllowed}`;
  const discoveryKey = `${workspaceKey}\0${discoveryPath ?? ""}`;
  const contextKeyRef = useRef(contextKey);
  contextKeyRef.current = contextKey;
  const scopeRef = useRef({ contextKey, workspaceKey, enabled, discoveryKey });
  if (scopeRef.current.contextKey !== contextKey || scopeRef.current.enabled !== enabled) {
    scopeRef.current = { contextKey, workspaceKey, enabled, discoveryKey };
  }
  const scope = scopeRef.current;
  const visibleState = sourceControlStateForScope(state, scope, contextPath);
  stateRef.current = visibleState;
  enabledRef.current = enabled;
  const remoteActionIdRef = useRef(0);

  useEffect(() => {
    if (resetWorkspaceKeyRef.current === workspaceKey) return;
    resetWorkspaceKeyRef.current = workspaceKey;
    requestIdRef.current++;
    inflightRef.current = null;
    autoFetchByRepoRef.current.clear();
    setState({
      contextPath: null,
      repo: null,
      status: null,
      repositories: [],
      hasRepo: false,
      isLoading: false,
      localError: null,
      busyAction: null,
      lastRemoteError: null,
    });
  }, [workspaceKey]);

  const applyStatus = useCallback(
    (updater: (status: GitStatusSnapshot) => GitStatusSnapshot) => {
      setState((current) => {
        if (scopeRef.current !== scope || current.scope !== scope || !current.status) return current;
        const next = updater(current.status);
        if (next === current.status) return current;
        return { ...current, status: next };
      });
    },
    [scope],
  );

  const doRefresh = useCallback(
    async (remoteMode: SourceControlRefreshMode): Promise<void> => {
      const refreshContextKey = contextKey;
      if (
        !enabledRef.current ||
        scopeRef.current !== scope ||
        refreshContextKey !== contextKeyRef.current
      ) {
        return;
      }
      const requestId = ++requestIdRef.current;
      const isCurrentRequest = () =>
        requestId === requestIdRef.current &&
        scopeRef.current === scope &&
        refreshContextKey === contextKeyRef.current;

      if (!discoveryPath) {
        if (!isCurrentRequest()) return;
        setState({
          contextPath: null,
          repo: null,
          status: null,
          repositories: [],
          hasRepo: false,
          isLoading: false,
          localError: null,
          busyAction: null,
          lastRemoteError: null,
        });
        return;
      }

      const previous = stateRef.current;
      const reusableRoot = previous.scopeKey === contextKey && actionsAllowed
        ? previous.repo?.repoRoot ?? null : null;
      setState((current) => ({
        ...beginSourceControlRefresh(
          current.scope === scope ? current : previous,
          contextPath ?? discoveryPath,
          !!reusableRoot,
        ),
        scope,
        scopeKey: contextKey,
        busyAction: null,
      }));

      try {
        const snapshot = await readSourceControlSnapshot({
          discoveryPath,
          contextPath: contextPath ?? discoveryPath,
          contextKey: discoveryKey,
          workspaceEnv,
          enabled: actionsAllowed && !!contextPath,
          reusableRepo: reusableRoot ? previous.repo : null,
          previous: previous.scope?.discoveryKey === discoveryKey
            ? { contextKey: discoveryKey, repositories: previous.repositories }
            : null,
          isCurrent: isCurrentRequest,
        });
        if (!snapshot || !isCurrentRequest()) return;
        const { repo, repositories, localError } = snapshot;
        let { status } = snapshot;

        let nextRemoteError = stateRef.current.lastRemoteError;
        const shouldAutoFetch =
          repo?.upstream &&
          remoteMode !== "never" &&
          (remoteMode === "always" ||
            Date.now() -
              (autoFetchByRepoRef.current.get(repo.repoRoot) ?? 0) >=
              AUTO_FETCH_THROTTLE_MS);

        if (shouldAutoFetch) {
          try {
            await native.gitFetch(repo.repoRoot);
            if (!isCurrentRequest()) return;
            touchAutoFetch(autoFetchByRepoRef.current, repo.repoRoot);
            nextRemoteError = null;
            status = await native.gitStatus(repo.repoRoot);
            if (!isCurrentRequest()) return;
          } catch (error) {
            nextRemoteError = normalizeError(error);
          }
        }

        if (!isCurrentRequest()) return;
        setState((current) => isCurrentRequest() ? ({
          ...current,
          repo,
          status,
          repositories,
          hasRepo: !!repo,
          disabledReason: snapshot.disabledReason ?? null,
          isLoading: false,
          localError,
          lastRemoteError: nextRemoteError,
        }) : current);
      } catch (error) {
        if (!isCurrentRequest()) return;
        setState((current) => ({
          ...current,
          repo: null,
          repositories: [],
          hasRepo: false,
          status: null,
          isLoading: false,
          localError: normalizeError(error),
        }));
      } finally {
        if (isCurrentRequest()) {
          lastRefreshAtRef.current = Date.now();
        }
      }
    },
    [contextKey, contextPath, discoveryPath, discoveryKey, actionsAllowed, workspaceEnv, scope],
  );

  const refresh = useCallback(
    async (options?: { remote?: SourceControlRefreshMode }) => {
      if (scopeRef.current !== scope || !enabledRef.current) return;
      const remoteMode = options?.remote ?? "never";
      const inflight = inflightRef.current;
      if (inflight?.scope === scope) {
        const cur = inflight.mode;
        const upgrade =
          (cur === "never" && remoteMode !== "never") ||
          (cur === "auto" && remoteMode === "always");
        if (!upgrade) return inflight.promise;
      }
      const run = doRefresh(remoteMode).finally(() => {
        if (inflightRef.current?.promise === run) {
          inflightRef.current = null;
        }
      });
      inflightRef.current = { scope, mode: remoteMode, promise: run };
      return run;
    },
    [doRefresh, scope],
  );

  const runRemoteAction = useCallback(
    async (
      mode: SourceControlRemoteActionMode = "contextual",
    ): Promise<SourceControlRemoteActionResult> => {
      if (scopeRef.current !== scope || !enabledRef.current || !actionsAllowed || stateRef.current.disabledReason) {
        return { ok: false, action: null, blocked: "no-repo" };
      }
      const { repo, status } = stateRef.current;
      if (!repo || !status) {
        return { ok: false, action: null, blocked: "no-repo" };
      }
      if (!status.upstream) {
        return { ok: false, action: null, blocked: "missing-upstream" };
      }

      const action = mode === "contextual" ? getContextualAction(status) : mode;
      if (!action) {
        return { ok: false, action: null, blocked: "diverged" };
      }

      const actionId = ++remoteActionIdRef.current;
      const actionRequestId = ++requestIdRef.current;
      inflightRef.current = null;
      const isCurrentContext = () =>
        scopeRef.current === scope && actionId === remoteActionIdRef.current;
      const isCurrentAction = () =>
        isCurrentContext() && actionRequestId === requestIdRef.current;
      setState((current) => isCurrentAction()
        ? { ...(current.scope === scope ? current : stateRef.current), busyAction: action }
        : current);

      try {
        if (action === "fetch") {
          await native.gitFetch(repo.repoRoot);
          if (!isCurrentAction()) return { ok: false, action };
          touchAutoFetch(autoFetchByRepoRef.current, repo.repoRoot);
        } else if (action === "pull") {
          await native.gitFetch(repo.repoRoot);
          if (!isCurrentAction()) return { ok: false, action };
          touchAutoFetch(autoFetchByRepoRef.current, repo.repoRoot);
          await native.gitPullFfOnly(repo.repoRoot);
        } else {
          await native.gitPush(repo.repoRoot);
        }
        if (isCurrentAction()) {
          setState((current) => isCurrentAction() ? { ...current, lastRemoteError: null } : current);
          await refresh({ remote: "never" });
        }
        return { ok: true, action };
      } catch (error) {
        const message = normalizeError(error);
        if (isCurrentAction()) {
          setState((current) => isCurrentAction() ? { ...current, lastRemoteError: message } : current);
          await refresh({ remote: "never" }).catch(() => {});
        }
        return { ok: false, action, error: message };
      } finally {
        setState((current) => isCurrentContext() ? { ...current, busyAction: null } : current);
      }
    },
    [actionsAllowed, refresh, scope],
  );

  useEffect(() => {
    if (!enabled) {
      requestIdRef.current++;
      setState(EMPTY_STATE);
      return;
    }
    setState((current) => ({ ...current, lastRemoteError: null }));
    const run = () => {
      const current = stateRef.current;
      const plan = planContextRefresh({
        enabled,
        live,
        contextPath,
        repoRoot: current.repo?.repoRoot ?? null,
        hasRepo: current.hasRepo,
        ageMs: Date.now() - lastRefreshAtRef.current,
      });
      switch (plan) {
        case "refresh":
          if (autoRefresh) void refresh({ remote: "never" });
          return;
        case "reuse":
          setState(stateRef.current);
          return;
        case "clear":
          // Drop any refresh still in flight for the context we just left.
          requestIdRef.current++;
          setState(EMPTY_STATE);
          return;
        default:
          return;
      }
    };
    // A consumer that is on screen with nothing to show (a freshly opened
    // panel after a snapshot was dropped) must not wait for an idle slot, or it
    // would flash "no repository" first.
    const current = stateRef.current;
    if (live && contextPath && !current.hasRepo && !current.isLoading) {
      run();
      return;
    }
    const idle =
      typeof window.requestIdleCallback === "function"
        ? window.requestIdleCallback(run, { timeout: 600 })
        : (window.setTimeout(run, 0) as unknown as number);
    return () => {
      if (typeof window.cancelIdleCallback === "function") {
        try {
          window.cancelIdleCallback(idle as number);
        } catch {
          /* noop */
        }
      } else {
        window.clearTimeout(idle as number);
      }
    };
  }, [refresh, contextPath, enabled, live, autoRefresh]);

  useEffect(() => {
    if (!enabled || !live || !autoRefresh) return;
    let timer = 0;
    const onFocus = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = 0;
        const elapsed = Date.now() - lastRefreshAtRef.current;
        if (elapsed < FOCUS_REFRESH_MIN_INTERVAL_MS) return;
        void refresh({ remote: "never" });
      }, 400);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      if (timer) window.clearTimeout(timer);
    };
  }, [refresh, enabled, live, autoRefresh]);

  useEffect(() => {
    if (!enabled || !live || !autoRefresh || !discoveryPath || !isTauri()) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const queue = createTrailingRefresh(async () => {
      // A manual or focus refresh already underway may have read the old files.
      while (alive && inflightRef.current?.scope === scope) {
        await inflightRef.current.promise.catch(() => {});
      }
      if (alive) await refresh({ remote: "never" });
    });
    const schedule = (paths: string[]) => {
      if (!alive || !paths.some((path) => repositoryContainsContext(
        discoveryPath, workspaceCanonicalToLogical(path, workspaceEnv) ?? path,
      ))) return;
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        queue.request();
      }, 120);
    };
    const listeners = [
      listenFileWritten(({ path }) => schedule([path])).catch(() => undefined),
      listenFsChanged(schedule).catch(() => undefined),
    ];
    return () => {
      alive = false;
      queue.dispose();
      clearTimeout(timer);
      for (const listener of listeners) void listener.then((unlisten) => unlisten?.());
    };
  }, [autoRefresh, discoveryPath, enabled, live, refresh, scope, workspaceEnv]);

  return useMemo<SourceControlSummary>(
    () => ({
      contextPath: visibleState.contextPath,
      actionsAllowed: enabled && actionsAllowed && visibleState.scopeKey === contextKey && !visibleState.disabledReason,
      disabledReason: disabledReason ?? visibleState.disabledReason ?? null,
      scopeKey: contextKey,
      scopeIdentity: workspaceKey,
      allowRepositoryFallback,
      isCurrent: () => scopeRef.current === scope && enabledRef.current && actionsAllowed && !stateRef.current.disabledReason,
      repo: actionsAllowed ? visibleState.repo : null,
      status: visibleState.status,
      repositories: visibleState.repositories,
      ...summarizeWorkspaceChanges(visibleState.repositories, visibleState.status),
      upstream: visibleState.status?.upstream ?? visibleState.repo?.upstream ?? null,
      ahead: visibleState.status?.ahead ?? 0,
      behind: visibleState.status?.behind ?? 0,
      hasRepo: visibleState.hasRepo,
      isLoading: visibleState.isLoading,
      localError: visibleState.localError,
      busyAction: visibleState.busyAction,
      lastRemoteError: visibleState.lastRemoteError,
      applyStatus,
      refresh,
      runRemoteAction,
    }),
    [visibleState, enabled, actionsAllowed, allowRepositoryFallback, disabledReason, contextKey, scope, applyStatus, refresh, runRemoteAction, workspaceKey],
  );
}
