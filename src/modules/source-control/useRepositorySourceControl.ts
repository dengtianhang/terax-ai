import {
  native,
  type GitRepositorySnapshot,
  type GitStatusSnapshot,
} from "@/modules/ai/lib/native";
import { useLayoutEffect, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type {
  SourceControlRefreshMode,
  SourceControlRemoteAction,
  SourceControlRemoteActionMode,
  SourceControlRemoteActionResult,
  SourceControlSummary,
} from "./useSourceControl";

type RepositoryState = {
  status: GitStatusSnapshot | null;
  busyAction: SourceControlRemoteAction | null;
  lastRemoteError: string | null;
  isLoading: boolean;
};

export function createRepositorySourceControl(
  repoRoot: string,
  snapshot: GitRepositorySnapshot | undefined,
  isMounted: () => boolean = () => true,
) {
  let state: RepositoryState = {
    status: snapshot?.repo.repoRoot === repoRoot ? snapshot.status : null,
    busyAction: null,
    lastRemoteError: null,
    isLoading: false,
  };
  let disposed = false;
  let generation = 0;
  const listeners = new Set<() => void>();
  const active = () => !disposed && isMounted();
  const publish = (patch: Partial<RepositoryState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const readStatus = async (isCurrent: () => boolean) => {
    if (!isCurrent()) return;
    try {
      const status = await native.gitStatus(repoRoot);
      if (isCurrent()) publish({ status });
    } catch {
      // 保留本作用域最近一次成功的状态。
    }
  };

  const refresh = async (options?: { remote?: SourceControlRefreshMode }) => {
    if (!active() || !repoRoot) return;
    const request = ++generation;
    const isCurrent = () => active() && request === generation;
    publish({ isLoading: true, busyAction: null });
    try {
      if (options?.remote === "always" && snapshot?.repo.upstream) {
        try {
          await native.gitFetch(repoRoot);
          if (!isCurrent()) return;
          publish({ lastRemoteError: null });
        } catch (error) {
          if (!isCurrent()) return;
          publish({ lastRemoteError: String(error) });
        }
      }
      await readStatus(isCurrent);
    } finally {
      if (isCurrent()) publish({ isLoading: false });
    }
  };

  const runRemoteAction = async (
    mode: SourceControlRemoteActionMode = "contextual",
  ): Promise<SourceControlRemoteActionResult> => {
    if (!active() || !snapshot || !state.status) {
      return { ok: false, action: null, blocked: "no-repo" };
    }
    const status = state.status;
    if (!status.upstream) {
      return { ok: false, action: null, blocked: "missing-upstream" };
    }
    const contextualAction = status.ahead > 0 && status.behind > 0
      ? null
      : status.behind > 0 ? "pull" : status.ahead > 0 ? "push" : "fetch";
    const action = mode === "contextual" ? contextualAction : mode;
    if (!action) return { ok: false, action: null, blocked: "diverged" };
    const request = ++generation;
    const isCurrent = () => active() && request === generation;
    publish({ busyAction: action, isLoading: false });
    try {
      if (action === "push") await native.gitPush(repoRoot);
      else {
        await native.gitFetch(repoRoot);
        if (!isCurrent()) return { ok: false, action };
        if (action === "pull") await native.gitPullFfOnly(repoRoot);
      }
      if (!isCurrent()) return { ok: false, action };
      publish({ lastRemoteError: null });
      await readStatus(isCurrent);
      return { ok: true, action };
    } catch (error) {
      const message = String(error);
      if (isCurrent()) publish({ lastRemoteError: message });
      return { ok: false, action, error: message };
    } finally {
      if (isCurrent()) publish({ busyAction: null });
    }
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose: () => { disposed = true; generation++; },
    invalidate: () => { generation++; },
    updateSnapshot: (next: GitRepositorySnapshot | undefined) => {
      if (snapshot === next || disposed) return;
      snapshot = next;
      generation++;
      publish({
        status: next?.repo.repoRoot === repoRoot ? next.status : null,
        isLoading: false,
        busyAction: null,
      });
    },
    applyStatus: (updater: (status: GitStatusSnapshot) => GitStatusSnapshot) => {
      if (active() && state.status) publish({ status: updater(state.status) });
    },
    refresh,
    runRemoteAction,
  };
}

type RepositorySession = {
  scopeKey: string;
  control: ReturnType<typeof createRepositorySourceControl>;
};

export function selectRepositorySourceControl(
  current: RepositorySession | null,
  workspaceKey: string,
  repoRoot: string,
  snapshot: GitRepositorySnapshot | undefined,
  isMounted?: () => boolean,
): RepositorySession {
  const scopeKey = `${workspaceKey}\0${repoRoot}`;
  if (current?.scopeKey === scopeKey) return current;
  current?.control.dispose();
  return { scopeKey, control: createRepositorySourceControl(repoRoot, snapshot, isMounted) };
}

export function useRepositorySourceControl(
  repoRoot: string,
  snapshot: GitRepositorySnapshot | undefined,
  allRepositories: GitRepositorySnapshot[],
  parent: SourceControlSummary,
): SourceControlSummary {
  const workspaceKey = `${parent.scopeKey ?? parent.contextPath ?? ""}\0${parent.actionsAllowed !== false}`;
  const mounted = useRef(true);
  const sessionRef = useRef<RepositorySession | null>(null);
  const session = selectRepositorySourceControl(
    sessionRef.current, workspaceKey, repoRoot,
    parent.actionsAllowed !== false ? snapshot : undefined,
    () => mounted.current && parent.actionsAllowed !== false && (parent.isCurrent?.() ?? true),
  );
  sessionRef.current = session;
  const control = session.control;
  const state = useSyncExternalStore(control.subscribe, control.getSnapshot, control.getSnapshot);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      control.invalidate();
    };
  }, [control]);
  useEffect(() => { control.updateSnapshot(parent.actionsAllowed !== false ? snapshot : undefined); }, [control, snapshot, parent.actionsAllowed]);

  const repo = parent.actionsAllowed !== false && snapshot?.repo.repoRoot === repoRoot ? snapshot.repo : null;
  return useMemo<SourceControlSummary>(() => ({
    contextPath: repoRoot,
    actionsAllowed: parent.actionsAllowed !== false,
    disabledReason: parent.disabledReason ?? null,
    scopeKey: workspaceKey,
    scopeIdentity: parent.scopeIdentity,
    allowRepositoryFallback: parent.allowRepositoryFallback ?? true,
    isCurrent: () => mounted.current && sessionRef.current === session && (parent.isCurrent?.() ?? true) && parent.actionsAllowed !== false,
    repo,
    ...state,
    repositories: allRepositories,
    changedCount: state.status?.changedFiles.length ?? 0,
    upstream: state.status?.upstream ?? repo?.upstream ?? null,
    ahead: state.status?.ahead ?? 0,
    behind: state.status?.behind ?? 0,
    hasRepo: !!repo,
    localError: null,
    applyStatus: control.applyStatus,
    refresh: control.refresh,
    runRemoteAction: control.runRemoteAction,
  }), [repoRoot, repo, state, allRepositories, control, parent, workspaceKey, session]);
}
