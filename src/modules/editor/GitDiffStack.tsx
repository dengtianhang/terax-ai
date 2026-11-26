import type { GitCommitFileDiffTab, GitDiffTab, Tab } from "@/modules/tabs";
import type { GitDiffOpenInput } from "@/modules/tabs/lib/useTabs";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { isWorkspaceReady } from "@/modules/spaces/lib/workspaceReady";
import { useWorkspaceEnvStore, workspaceScopeKey } from "@/modules/workspace";
import {
  repositoryContainsContext,
  type SourceControlSummary,
} from "@/modules/source-control/useSourceControl";
import { gitChangesViewKey, resolveAdjacentGitDiffFile, useGitChangesLayout } from "@/modules/source-control/gitDiffFileNavigation";
import { native } from "@/modules/ai/lib/native";
import { IS_WINDOWS } from "@/lib/platform";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  GitDiffPane,
  type CommitSource,
  type WorkingSource,
} from "./GitDiffPane";

type Props = {
  tabs: Tab[];
  activeId: number;
  sourceControl?: SourceControlSummary;
  onOpenDiff?: (input: GitDiffOpenInput) => void;
};

export function GitDiffStack({
  tabs,
  activeId,
  sourceControl,
  onOpenDiff,
}: Props) {
  const active = tabs.find(
    (t): t is GitDiffTab | GitCommitFileDiffTab =>
      (t.kind === "git-diff" || t.kind === "git-commit-file") &&
      t.id === activeId,
  );
  const space = useSpaces((state) =>
    state.spaces.find((candidate) => candidate.id === active?.spaceId),
  );
  const hydrated = useSpaces((state) => state.hydrated);
  const failed = useSpaces((state) => state.failedRootSpaceIds);
  const env = useWorkspaceEnvStore((state) => state.env);
  const changesView = useGitChangesLayout((state) => state.layout);
  const collapsed = useGitChangesLayout((state) => state.collapsed.get(
    gitChangesViewKey(sourceControl?.scopeIdentity, active?.repoRoot ?? null),
  ));
  const source = useMemo<WorkingSource | CommitSource | null>(() => {
    if (!active) return null;
    const { repoRoot, path, originalPath } = active;
    return active.kind === "git-diff"
      ? { kind: "working", repoRoot, path, originalPath, mode: active.mode }
      : { kind: "commit", repoRoot, path, originalPath, sha: active.sha };
  }, [active]);
  const ready =
    !!active &&
    !!space &&
    isWorkspaceReady(hydrated, space, env, failed) &&
    repositoryContainsContext(space.root, active.repoRoot);
  const owner = useMemo(
    () => ({ id: active?.id, source, space, env, ready }),
    [active?.id, source, space, env, ready],
  );
  const ownerRef = useRef<typeof owner | null>(null);
  const [navigating, setNavigating] = useState(false);
  const request = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    ownerRef.current = owner;
    setNavigating(false);
    return () => {
      ownerRef.current = null;
      request.current = null;
    };
  }, [owner]);

  if (!active || !source || !ready) return null;
  const status =
    sourceControl?.status?.repoRoot === source.repoRoot
      ? sourceControl.status
      : sourceControl?.repositories.find(
          (entry) => entry.repo.repoRoot === source.repoRoot,
        )?.status;
  const adjacent =
    source.kind === "working" && status
      ? resolveAdjacentGitDiffFile(status.changedFiles, source, changesView, collapsed)
      : null;
  const allowed =
    sourceControl?.actionsAllowed !== false &&
    (sourceControl?.isCurrent?.() ?? true);

  const navigate = async (direction: "previous" | "next") => {
    const target = adjacent?.[direction];
    if (
      !target ||
      !onOpenDiff ||
      !allowed ||
      ownerRef.current !== owner ||
      request.current
    )
      return;
    const token = Symbol();
    request.current = token;
    setNavigating(true);
    const isCurrent = () =>
      ownerRef.current === owner &&
      request.current === token &&
      (sourceControl?.isCurrent?.() ?? true);
    try {
      const fresh = await native.gitStatus(source.repoRoot);
      if (!isCurrent()) return;
      const file = fresh.changedFiles.find(
        (change) =>
          change.path === target.path &&
          (target.mode === "+" ? change.staged : change.unstaged),
      );
      if (fresh.repoRoot === source.repoRoot && file) {
        onOpenDiff({
          repoRoot: source.repoRoot,
          path: file.path,
          mode: target.mode,
          originalPath: file.originalPath,
        });
      } else {
        void sourceControl?.refresh({ remote: "never" });
      }
    } catch (error) {
      if (isCurrent()) toast.error(String(error));
    } finally {
      if (ownerRef.current === owner && request.current === token) {
        request.current = null;
        setNavigating(false);
      }
    }
  };

  const file = status?.changedFiles.find((item) => item.path === source.path);
  const absolutePath = `${source.repoRoot.replace(/\/$/, "")}/${source.path}`;
  const comparablePath = (path: string) =>
    IS_WINDOWS && env.kind === "local" ? path.toLowerCase() : path;
  const spaces = useSpaces.getState().spaces;
  const dirtyEditor = tabs.some((tab) => {
    if (
      tab.kind !== "editor" ||
      !tab.dirty ||
      comparablePath(tab.path) !== comparablePath(absolutePath)
    )
      return false;
    const tabEnv = spaces.find((item) => item.id === tab.spaceId)?.env;
    return tabEnv && workspaceScopeKey(tabEnv) === workspaceScopeKey(env);
  });
  const canRestore =
    allowed &&
    source.kind === "working" &&
    source.mode === "-" &&
    file?.unstaged === true &&
    !file.untracked &&
    !dirtyEditor;

  return (
    <div className="h-full w-full">
      <GitDiffPane
        key={active.id}
        active
        source={source}
        chipLabel={
          active.kind === "git-commit-file" ? active.shortSha : undefined
        }
        fileNavigation={
          source.kind === "working" && onOpenDiff
            ? {
                previous: allowed && !navigating && !!adjacent?.previous,
                next: allowed && !navigating && !!adjacent?.next,
                navigate: (direction) => {
                  void navigate(direction);
                },
              }
            : undefined
        }
        canRestore={canRestore}
        onRestore={() => {
          void sourceControl?.refresh({ remote: "never" });
        }}
      />
    </div>
  );
}
