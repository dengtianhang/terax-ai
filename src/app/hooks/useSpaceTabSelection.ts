import { DEFAULT_SPACE_ID, type Tab } from "@/modules/tabs/lib/useTabs";
import { type RefObject, useEffect, useRef } from "react";

type Selection = {
  activeSpaceId: string | null;
  hydrated: boolean;
  activeId: number;
  tabsRef: RefObject<Tab[]>;
  setActiveId: (id: number) => void;
  setActiveSpaceForNewTabs: (spaceId: string) => void;
};

export function selectSpaceTabs(tabs: Tab[], spaceId: string | null, activeId: number) {
  const spaceTabs = tabs.filter((tab) => tab.spaceId === (spaceId ?? DEFAULT_SPACE_ID));
  return { spaceTabs, activeTab: spaceTabs.find((tab) => tab.id === activeId) };
}

export function useSpaceTabSelection({
  activeSpaceId,
  hydrated,
  activeId,
  tabsRef,
  setActiveId,
  setActiveSpaceForNewTabs,
}: Selection): void {
  const prevSpaceRef = useRef(activeSpaceId);
  useEffect(() => {
    if (!hydrated || !activeSpaceId) return;
    setActiveSpaceForNewTabs(activeSpaceId);
    const prev = prevSpaceRef.current;
    prevSpaceRef.current = activeSpaceId;
    if (prev === null || prev === activeSpaceId) return;
    const { spaceTabs, activeTab } = selectSpaceTabs(tabsRef.current, activeSpaceId, activeId);
    // An explicit cross-space jump may already have selected the intended tab.
    if (activeTab) return;
    setActiveId(spaceTabs[spaceTabs.length - 1]?.id ?? 0);
  }, [activeSpaceId, activeId, hydrated, tabsRef, setActiveSpaceForNewTabs, setActiveId]);
}
