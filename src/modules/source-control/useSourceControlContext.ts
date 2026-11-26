import { useCallback, useMemo, useRef } from "react";
import { toast } from "sonner";
import { native } from "@/modules/ai/lib/native";
import { useWorkspaceEnvStore, workspaceScopeKey } from "@/modules/workspace";
import type { SidebarViewId } from "@/modules/sidebar";
import type { Tab } from "@/modules/tabs";
import {
  activeRepositoryContextPath,
  activeRepositoryContentPath,
  gitGraphRepositoryPath,
  sourceControlRepositoryPath,
  type SourceControlRepositoryTarget,
} from "./repositoryTarget";
import { isStatusLive, statusConsumers } from "./statusConsumers";
import { OUTSIDE_WORKSPACE, repositoryContainsContext, resolveSpaceRepository, useSourceControl } from "./useSourceControl";

export async function openSourceControlGraph(input: {
  explicitRoot?: unknown;
  contextPath: string | null;
  known: { repoRoot: string; branch: string } | null;
  knownBranch: string | null;
  open: (args: { repoRoot: string; branch: string | null }) => void;
  isCurrent: () => boolean;
  spaceRoot?: string | null;
  actionsAllowed?: boolean;
}): Promise<string | undefined> {
  if (!input.isCurrent() || input.actionsAllowed === false) return OUTSIDE_WORKSPACE;
  const explicitRoot = typeof input.explicitRoot === "string" ? input.explicitRoot : null;
  if (input.explicitRoot === "") return "No repository target";
  if (!explicitRoot && input.known && input.isCurrent()) {
    if (input.spaceRoot && !repositoryContainsContext(input.spaceRoot, input.known.repoRoot)) return OUTSIDE_WORKSPACE;
    input.open({ repoRoot: input.known.repoRoot, branch: input.knownBranch });
    return;
  }
  const root = explicitRoot ?? input.contextPath;
  if (!root) return "No repository context";
  try {
    const repo = input.spaceRoot
      ? (await resolveSpaceRepository(input.spaceRoot, root, useWorkspaceEnvStore.getState().env, input.isCurrent)).repo
      : await native.gitResolveRepo(root);
    if (!input.isCurrent()) return "Repository context changed";
    if (!repo) return `Unable to resolve repository: ${root}`;
    input.open({ repoRoot: repo.repoRoot, branch: repo.branch });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

type Params = {
  spaceId: string | null;
  spaceRoot: string | null;
  workspaceReady: boolean;
  activeTab: Tab | undefined;
  tabs: Tab[];
  activeTerminalLeafCwd: string | null;
  explorerRoot: string | null;
  launchCwd: string | null;
  launchCwdResolved: boolean;
  home: string | null;
  sidebarView: SidebarViewId;
  /** The sidebar panel is collapsed to 0 px (still mounted, not on screen). */
  sidebarCollapsed: boolean;
  /** The `explorerGitDecorations` preference. */
  explorerGitDecorations: boolean;
  autoRefresh?: boolean;
  repositoryTarget: SourceControlRepositoryTarget;
  cycleSidebarView: (view: SidebarViewId) => void;
  openCommitHistoryTab: (args: {
    repoRoot: string;
    branch: string | null;
  }) => void;
};

/**
 * Resolves the source-control context path off the active tab and feeds the
 * source-control summary. When git is not active the badge tracks a stable
 * per-session path so tab switches / cd don't re-fire git IPC.
 */
export function useSourceControlContext({
  spaceId,
  spaceRoot,
  workspaceReady,
  activeTab,
  tabs,
  activeTerminalLeafCwd,
  explorerRoot: _explorerRoot,
  sidebarView,
  sidebarCollapsed,
  explorerGitDecorations,
  autoRefresh,
  repositoryTarget,
  cycleSidebarView,
  openCommitHistoryTab,
}: Params) {
  const root = workspaceReady ? spaceRoot : null;
  const contentPath = activeRepositoryContentPath(activeTab);
  const outside = contentPath !== null && !repositoryContainsContext(root, contentPath);
  const actionsAllowed = !!root && !!spaceId && !outside && (!activeTab || activeTab.spaceId === spaceId);
  const sourceControlContextPath = actionsAllowed ? activeRepositoryContextPath({
    activeTab,
    activeTerminalLeafCwd: repositoryContainsContext(root, activeTerminalLeafCwd) ? activeTerminalLeafCwd : null,
    explorerRoot: root,
    workspaceFallbackPath: root,
  }) : null;
  const hasOpenGitTab = useMemo(
    () =>
      tabs.some(
        (t) =>
          t.kind === "git-diff" ||
          t.kind === "git-history" ||
          t.kind === "git-commit-file",
      ),
    [tabs],
  );
  // Ambient path tracks the explorer root so the rail badge and explorer git
  // decorations reflect the repo you are actually looking at. cd-within-repo
  // churn is absorbed by the status TTL + reusable-root path in useSourceControl.
  const badgeContextPath = root;
  const sourceControlPath = actionsAllowed ? sourceControlRepositoryPath({
    contextPath: sourceControlContextPath,
    badgeContextPath,
    sidebarView,
    hasOpenGitTab,
    target: repositoryTarget,
  }) : null;
  const graphContextPath = gitGraphRepositoryPath({
    contextPath: sourceControlContextPath,
    sidebarView,
    target: repositoryTarget,
  });
  // `git status` runs on focus / context changes only while something that
  // shows git state is on screen; otherwise the next consumer refreshes it.
  const live = isStatusLive(
    statusConsumers({
      sidebarCollapsed,
      sidebarView,
      activeTabKind: activeTab?.kind,
      explorerGitDecorations,
    }),
  );
  const workspaceEnv = useWorkspaceEnvStore((s) => s.env);
  const spaceScopeKey = JSON.stringify([spaceId, workspaceScopeKey(workspaceEnv), root]);
  const sourceControl = useSourceControl(sourceControlPath, !!root && !!spaceId, {
    live,
    autoRefresh,
    spaceId,
    workspaceKey: spaceScopeKey,
    discoveryPath: root,
    actionsAllowed,
    allowRepositoryFallback: contentPath === null,
    disabledReason: outside ? OUTSIDE_WORKSPACE : !actionsAllowed ? "Workspace is not ready" : null,
  });

  const toggleSourceControl = useCallback(() => {
    cycleSidebarView("source-control");
  }, [cycleSidebarView]);

  const graphScopeKey = `${spaceScopeKey}\0${graphContextPath ?? ""}\0${sourceControlPath ?? ""}\0${actionsAllowed}`;
  const graphScopeRef = useRef({ key: graphScopeKey });
  if (graphScopeRef.current.key !== graphScopeKey) {
    graphScopeRef.current = { key: graphScopeKey };
  }
  const graphScope = graphScopeRef.current;
  const graphRequestRef = useRef(0);
  const openGitGraphFromContext = useCallback(async (explicitRoot?: string) => {
    if (graphScopeRef.current !== graphScope || !actionsAllowed || sourceControl.disabledReason) return;
    const request = ++graphRequestRef.current;
    const isCurrent = () => graphScopeRef.current === graphScope && graphRequestRef.current === request;
    const known = live && sourceControl.hasRepo ? sourceControl.repo : null;
    const fixedTargetIsLoaded =
      sidebarView !== "source-control" ||
      repositoryTarget.mode !== "fixed" ||
      known?.repoRoot === repositoryTarget.repoRoot;
    const error = await openSourceControlGraph({
      explicitRoot,
      spaceRoot: root,
      actionsAllowed,
      contextPath: graphContextPath,
      known: fixedTargetIsLoaded ? known : null,
      knownBranch: sourceControl.status?.branch ?? null,
      open: openCommitHistoryTab,
      isCurrent,
    });
    if (typeof explicitRoot === "string" && error && isCurrent()) toast.error(error);
  }, [
    openCommitHistoryTab,
    sourceControl.hasRepo,
    sourceControl.repo,
    sourceControl.status?.branch,
    live,
    graphContextPath,
    repositoryTarget,
    sidebarView,
    graphScope,
    actionsAllowed,
    root,
    sourceControl.disabledReason,
  ]);

  return { sourceControl, toggleSourceControl, openGitGraphFromContext };
}
