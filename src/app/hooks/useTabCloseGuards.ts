import {
  type CloseManyHazards,
  type CloseManyKind,
  type CloseManyPending,
  type CloseManyTarget,
  deletedPathTabs,
  evaluateCloseHazards,
  hasCloseManyHazards,
  hasNewCloseManyHazards,
} from "@/app/hooks/tabCloseGuards";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  type CloseTabsPlan,
  nextActiveInSpace,
  planCloseOtherTabs,
  planCloseTabsToLeft,
  planCloseTabsToRight,
  type Tab,
} from "@/modules/tabs";
import { leafHasForegroundProcess, leafIds } from "@/modules/terminal";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

function confirmRunningTerminal(): boolean {
  return usePreferencesStore.getState().confirmCloseRunningTerminal;
}

type Params = {
  tabs: Tab[];
  activeId: number;
  disposeTab: (id: number) => void;
  disposeDeletedTabs: (ids: number[]) => void;
  disposeTabs: (anchorId: number, plan: CloseTabsPlan) => void;
};

/**
 * Guards tab closing: dirty editors and terminals with a live foreground
 * process route through a confirmation dialog instead of closing immediately.
 * Owns the pending-close states the dialogs render from.
 */
export function useTabCloseGuards({
  tabs,
  activeId,
  disposeTab,
  disposeDeletedTabs,
  disposeTabs,
}: Params) {
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);
  useLayoutEffect(() => {
    tabsRef.current = tabs;
    activeIdRef.current = activeId;
  }, [tabs, activeId]);
  const [pendingCloseTab, setPendingCloseTab] = useState<number | null>(null);
  const [pendingTerminalCloseTab, setPendingTerminalCloseTab] = useState<
    number | null
  >(null);
  const [pendingDeleteTabs, setPendingDeleteTabs] = useState<number[] | null>(
    null,
  );
  const [pendingCloseMany, setPendingCloseMany] =
    useState<CloseManyPending | null>(null);
  const [closeManyConfirming, setCloseManyConfirming] = useState(false);
  const closeManyRequestRef = useRef(0);

  const handleClose = useCallback(
    async (id: number) => {
      if (nextActiveInSpace(tabs, id, true) === null) return;
      const t = tabs.find((x) => x.id === id);
      if (t?.kind === "editor" && t.dirty) {
        setPendingCloseTab(id);
        return;
      }
      if (t?.kind === "terminal" && confirmRunningTerminal()) {
        const leaves = leafIds(t.paneTree);
        const checks = await Promise.all(leaves.map(leafHasForegroundProcess));
        if (checks.some(Boolean)) {
          setPendingTerminalCloseTab(id);
          return;
        }
      }
      disposeTab(id);
    },
    [tabs, disposeTab],
  );

  const planCloseMany = useCallback(
    (kind: CloseManyKind, anchorId: number) =>
      kind === "left"
        ? planCloseTabsToLeft(tabsRef.current, anchorId, activeIdRef.current)
        : kind === "right"
          ? planCloseTabsToRight(tabsRef.current, anchorId, activeIdRef.current)
          : planCloseOtherTabs(tabsRef.current, anchorId, activeIdRef.current),
    [],
  );

  const requestCloseMany = useCallback(
    async (target: CloseManyTarget, acknowledged?: CloseManyHazards) => {
      const requestId = ++closeManyRequestRef.current;
      setCloseManyConfirming(acknowledged !== undefined);
      const closeIds = new Set(
        target.kind === "directory" ? [] : target.plan.closeIds,
      );
      const hazards = await evaluateCloseHazards(
        () => {
          const affected = target.kind === "directory"
            ? target.getTabs()
            : tabsRef.current.filter((tab) => closeIds.has(tab.id));
          return {
            dirtyIds: affected
              .filter((tab) => tab.kind === "editor" && tab.dirty)
              .map((tab) => tab.id),
            leafIds: affected
              .filter((tab) => tab.kind === "terminal")
              .flatMap((tab) => leafIds(tab.paneTree)),
          };
        },
        leafHasForegroundProcess,
        confirmRunningTerminal(),
      );
      if (requestId !== closeManyRequestRef.current) return;
      setCloseManyConfirming(false);
      if (target.kind === "directory") {
        if (!target.isCurrent()) {
          setPendingCloseMany(null);
          return;
        }
        if (hazards.dirtyIds.length > 0) {
          setPendingCloseMany(null);
          target.onDirty();
          return;
        }
      }
      const needsConfirmation = acknowledged
        ? hasNewCloseManyHazards(acknowledged, hazards)
        : hasCloseManyHazards(hazards);
      if (needsConfirmation) {
        setPendingCloseMany({ ...target, ...hazards });
        return;
      }
      setPendingCloseMany(null);
      if (target.kind === "directory") {
        target.onOpen();
      } else {
        disposeTabs(target.anchorId, {
          closeIds: target.plan.closeIds,
          nextActiveId: activeIdRef.current,
        });
      }
    },
    [disposeTabs],
  );

  const handleCloseMany = useCallback(
    (kind: CloseManyKind, anchorId: number) => {
      const plan = planCloseMany(kind, anchorId);
      if (plan.closeIds.length > 0) {
        void requestCloseMany({ kind, anchorId, plan });
      }
    },
    [planCloseMany, requestCloseMany],
  );

  const handleCloseTabsToLeft = useCallback(
    (anchorId: number) => {
      void handleCloseMany("left", anchorId);
    },
    [handleCloseMany],
  );

  const handleCloseTabsToRight = useCallback(
    (anchorId: number) => {
      void handleCloseMany("right", anchorId);
    },
    [handleCloseMany],
  );

  const handleCloseOtherTabs = useCallback(
    (anchorId: number) => {
      void handleCloseMany("other", anchorId);
    },
    [handleCloseMany],
  );

  const confirmCloseMany = useCallback(async () => {
    if (pendingCloseMany) {
      await requestCloseMany(pendingCloseMany, pendingCloseMany);
    }
  }, [pendingCloseMany, requestCloseMany]);

  const cancelCloseMany = useCallback(() => {
    closeManyRequestRef.current += 1;
    setPendingCloseMany(null);
    setCloseManyConfirming(false);
  }, []);

  const confirmClose = useCallback(() => {
    if (pendingCloseTab !== null) {
      disposeTab(pendingCloseTab);
      setPendingCloseTab(null);
    }
  }, [pendingCloseTab, disposeTab]);

  const cancelClose = useCallback(() => {
    setPendingCloseTab(null);
  }, []);

  const confirmTerminalClose = useCallback(() => {
    if (pendingTerminalCloseTab !== null) disposeTab(pendingTerminalCloseTab);
    setPendingTerminalCloseTab(null);
  }, [pendingTerminalCloseTab, disposeTab]);

  const cancelTerminalClose = useCallback(() => {
    setPendingTerminalCloseTab(null);
  }, []);

  const confirmDeleteClose = useCallback(() => {
    if (pendingDeleteTabs !== null) {
      disposeDeletedTabs(pendingDeleteTabs);
      setPendingDeleteTabs(null);
    }
  }, [pendingDeleteTabs, disposeDeletedTabs]);

  const cancelDeleteClose = useCallback(() => {
    setPendingDeleteTabs(null);
  }, []);

  const handlePathsDeleted = useCallback(
    (paths: string[]) => {
      const affected = deletedPathTabs(tabsRef.current, paths);
      disposeDeletedTabs(affected.cleanIds);
      if (affected.dirtyIds.length > 0) {
        setPendingDeleteTabs((current) => [
          ...new Set([...(current ?? []), ...affected.dirtyIds]),
        ]);
      }
    },
    [disposeDeletedTabs],
  );

  return {
    pendingCloseTab,
    pendingTerminalCloseTab,
    pendingDeleteTabs,
    pendingCloseMany,
    closeManyConfirming,
    handleClose,
    handleCloseTabsToLeft,
    handleCloseTabsToRight,
    handleCloseOtherTabs,
    requestCloseMany,
    confirmClose,
    cancelClose,
    confirmTerminalClose,
    cancelTerminalClose,
    confirmDeleteClose,
    cancelDeleteClose,
    confirmCloseMany,
    cancelCloseMany,
    handlePathsDeleted,
  };
}
