import { getCurrentText } from "@/lib/i18n";
import { native } from "@/modules/ai/lib/native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  clearRepositoryTargetForSpace,
  repositoryTargetForSpace,
  setRepositoryTargetForSpace,
  type SourceControlRepositoryTargets,
} from "./repositoryTarget";

type RequestCounter = { current: number };

type Params = {
  spaceId: string;
  workspaceKey: string;
  spaceRoot: string | null;
  ready: boolean;
  isContextCurrent: (spaceId: string, contextKey: string) => boolean;
  openSourceControl: () => void;
  openCommitHistoryTab: (input: {
    repoRoot: string;
    branch: string | null;
  }) => void;
};

export function useRepositoryTargeting({
  spaceId,
  workspaceKey,
  spaceRoot,
  ready,
  isContextCurrent,
  openSourceControl,
  openCommitHistoryTab,
}: Params) {
  const [targets, setTargets] = useState<SourceControlRepositoryTargets>({});
  const sourceControlRequestRef = useRef(0);
  const historyRequestRef = useRef(0);
  const requestScope = workspaceKey;
  const scope = useMemo(() => ({ key: requestScope, ready }), [requestScope, ready]);
  const latestScope = useRef<object | null>(scope);
  latestScope.current = scope;
  const isCurrent = useCallback(() =>
    ready && !!spaceRoot && latestScope.current === scope && isContextCurrent(spaceId, requestScope),
  [ready, spaceRoot, scope, isContextCurrent, spaceId, requestScope]);
  const repositoryTarget = useMemo(
    () => repositoryTargetForSpace(targets, spaceId, requestScope),
    [spaceId, targets, requestScope],
  );

  useEffect(() => {
    latestScope.current = scope;
    return () => { if (latestScope.current === scope) latestScope.current = null; };
  }, [scope]);

  const resolveRepository = useCallback(
    async (path: string, requestRef: RequestCounter) => {
      if (!isCurrent()) return null;
      const requestId = ++requestRef.current;
      const current = () => requestId === requestRef.current && isCurrent();
      try {
        const repo = await native.gitResolveRepo(path);
        if (!current()) return null;
        if (!repo) toast.info(getCurrentText("No Git repository contains this folder."));
        return repo ? { repo, current } : null;
      } catch (error) {
        if (current()) {
          toast.error(getCurrentText("Could not resolve Git repository"), {
            description: String(error),
          });
        }
        return null;
      }
    },
    [isCurrent],
  );

  const openInSourceControl = useCallback(
    async (path: string) => {
      const result = await resolveRepository(path, sourceControlRequestRef);
      if (!result?.current()) return;
      setTargets((current) => result.current()
        ? setRepositoryTargetForSpace(current, spaceId, requestScope, result.repo.repoRoot)
        : current);
      openSourceControl();
    },
    [openSourceControl, resolveRepository, spaceId, requestScope],
  );

  const openGitHistory = useCallback(
    async (path: string) => {
      const result = await resolveRepository(path, historyRequestRef);
      if (!result?.current()) return;
      openCommitHistoryTab({ repoRoot: result.repo.repoRoot, branch: result.repo.branch });
    },
    [openCommitHistoryTab, resolveRepository],
  );

  const followActiveContext = useCallback(() => {
    if (!isCurrent()) return;
    sourceControlRequestRef.current += 1;
    setTargets((current) =>
      clearRepositoryTargetForSpace(current, spaceId, requestScope),
    );
  }, [isCurrent, spaceId, requestScope]);

  return {
    repositoryTarget,
    openInSourceControl,
    openGitHistory,
    followActiveContext,
  };
}
