import {
  native,
  type GitRepoInfo,
  type GitRepositorySnapshot,
  type GitStatusSnapshot,
} from "@/modules/ai/lib/native";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  SourceControlRefreshMode,
  SourceControlRemoteAction,
  SourceControlRemoteActionMode,
  SourceControlRemoteActionResult,
  SourceControlSummary,
} from "./useSourceControl";

export function useRepositorySourceControl(
  repoRoot: string,
  snapshot: GitRepositorySnapshot | undefined,
  allRepositories: GitRepositorySnapshot[],
): SourceControlSummary {
  const [status, setStatus] = useState<GitStatusSnapshot | null>(
    () => snapshot?.status ?? null,
  );
  const [busyAction, setBusyAction] = useState<SourceControlRemoteAction | null>(null);
  const [lastRemoteError, setLastRemoteError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    setStatus(snapshot?.status ?? null);
  }, [snapshot]);

  const repo: GitRepoInfo | null = snapshot?.repo ?? null;

  const applyStatus = useCallback(
    (updater: (s: GitStatusSnapshot) => GitStatusSnapshot) => {
      setStatus((previous) => (previous ? updater(previous) : previous));
    },
    [],
  );

  const refresh = useCallback(
    async (options?: { remote?: SourceControlRefreshMode }) => {
      const remoteMode = options?.remote ?? "never";
      if (remoteMode === "always" && repo?.upstream) {
        try {
          await native.gitFetch(repo.repoRoot);
          setLastRemoteError(null);
        } catch (error) {
          setLastRemoteError(String(error));
        }
      }
      setIsLoading(true);
      try {
        setStatus(await native.gitStatus(repoRoot));
      } catch {
        // Preserve last known status when refresh fails.
      } finally {
        setIsLoading(false);
      }
    },
    [repo?.upstream, repoRoot],
  );

  const runRemoteAction = useCallback(
    async (
      mode: SourceControlRemoteActionMode = "contextual",
    ): Promise<SourceControlRemoteActionResult> => {
      if (!repo || !status) {
        return { ok: false, action: null, blocked: "no-repo" };
      }
      if (!status.upstream) {
        return { ok: false, action: null, blocked: "missing-upstream" };
      }
      const contextualAction: SourceControlRemoteAction | null =
        status.ahead > 0 && status.behind > 0
          ? null
          : status.behind > 0
            ? "pull"
            : status.ahead > 0
              ? "push"
              : "fetch";
      const action = mode === "contextual" ? contextualAction : mode;
      if (!action) return { ok: false, action: null, blocked: "diverged" };

      setBusyAction(action);
      try {
        if (action === "fetch") await native.gitFetch(repo.repoRoot);
        else if (action === "pull") {
          await native.gitFetch(repo.repoRoot);
          await native.gitPullFfOnly(repo.repoRoot);
        } else await native.gitPush(repo.repoRoot);
        setLastRemoteError(null);
        await refresh({ remote: "never" });
        return { ok: true, action };
      } catch (error) {
        const message = String(error);
        setLastRemoteError(message);
        return { ok: false, action, error: message };
      } finally {
        setBusyAction(null);
      }
    },
    [refresh, repo, status],
  );

  return useMemo<SourceControlSummary>(
    () => ({
      contextPath: repoRoot,
      repo,
      status,
      repositories: allRepositories,
      changedCount: status?.changedFiles.length ?? 0,
      upstream: status?.upstream ?? repo?.upstream ?? null,
      ahead: status?.ahead ?? 0,
      behind: status?.behind ?? 0,
      hasRepo: !!repo,
      isLoading,
      localError: null,
      busyAction,
      lastRemoteError,
      applyStatus,
      refresh,
      runRemoteAction,
    }),
    [
      repo,
      repoRoot,
      status,
      allRepositories,
      isLoading,
      busyAction,
      lastRemoteError,
      applyStatus,
      refresh,
      runRemoteAction,
    ],
  );
}
