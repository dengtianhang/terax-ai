import type { GitHistoryTab, Tab } from "@/modules/tabs";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import { isWorkspaceReady } from "@/modules/spaces/lib/workspaceReady";
import { repositoryContainsContext } from "@/modules/source-control/useSourceControl";
import { useCallback, useLayoutEffect, useRef } from "react";
import { GitHistoryPane, type GitHistorySearchHandle } from "./GitHistoryPane";

type CommitFileDiffOpenInput = {
  repoRoot: string;
  sha: string;
  shortSha: string;
  subject: string;
  path: string;
  originalPath: string | null;
};

type Props = {
  tabs: Tab[];
  activeId: number;
  onOpenCommitFile: (input: CommitFileDiffOpenInput) => void;
  onSearchHandle?: (handle: GitHistorySearchHandle | null) => void;
};

export function GitHistoryStack({
  tabs,
  activeId,
  onOpenCommitFile,
  onSearchHandle,
}: Props) {
  const active = tabs.find(
    (t): t is GitHistoryTab => t.kind === "git-history" && t.id === activeId,
  );
  const space = useSpaces((state) => state.spaces.find((candidate) => candidate.id === active?.spaceId));
  const hydrated = useSpaces((state) => state.hydrated);
  const failed = useSpaces((state) => state.failedRootSpaceIds);
  const env = useWorkspaceEnvStore((state) => state.env);
  const ownerKey = active
    ? `${active.id}\0${active.repoRoot}\0${space?.root ?? ""}\0${hydrated}\0${env.kind === "wsl" ? env.distro : "local"}`
    : null;
  const ownerRef = useRef(false);
  useLayoutEffect(() => {
    if (ownerKey === null) {
      ownerRef.current = false;
      return;
    }
    ownerRef.current = true;
    return () => {
      ownerRef.current = false;
    };
  }, [ownerKey]);
  const isCurrent = useCallback(
    () => ownerRef.current,
    [],
  );
  if (!active || !space || !isWorkspaceReady(hydrated, space, env, failed) ||
      !repositoryContainsContext(space.root, active.repoRoot)) return null;
  return (
    <GitHistoryPane
      key={active.id}
      repoRoot={active.repoRoot}
      onOpenCommitFile={onOpenCommitFile}
      onSearchHandle={onSearchHandle}
      isCurrent={isCurrent}
    />
  );
}
