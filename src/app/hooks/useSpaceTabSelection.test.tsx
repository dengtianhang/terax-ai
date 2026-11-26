import type { Tab } from "@/modules/tabs/lib/useTabs";
import { mountHook } from "@/test/nullHookHost";
import { createElement, useEffect, useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { selectSpaceTabs, useSpaceTabSelection } from "./useSpaceTabSelection";

afterEach(async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
});

const tabs: Tab[] = [
  { id: 11, kind: "terminal", title: "shell", spaceId: "a", activeLeafId: 111, paneTree: { kind: "leaf", id: 111 } },
  { id: 12, kind: "editor", title: "draft", spaceId: "a", path: "C:/a/draft.ts", dirty: true, preview: false },
];

it("switch_to_empty_clears_active_without_disposing_others", () => {
  const setActiveSpaceForNewTabs = vi.fn();
  const writes = vi.fn();
  const focus = vi.fn();
  const dispose = vi.fn();
  const renders: Array<{ space: string; selected: number; target: number }> = [];
  function Owner({ tab, visible }: { tab: Tab; visible: boolean }) {
    useEffect(() => () => dispose(tab.id), [tab]);
    useEffect(() => { if (visible) focus(tab.id); }, [tab, visible]);
    return null;
  }
  const host = mountHook(({ activeSpaceId }: { activeSpaceId: string }) => {
    const [activeId, setActiveId] = useState(11);
    const tabsRef = useRef(tabs);
    useSpaceTabSelection( {
      activeSpaceId, hydrated: true, activeId, tabsRef,
      setActiveId: (id: number) => { writes(id); setActiveId(id); },
      setActiveSpaceForNewTabs,
    });
    const { activeTab } = selectSpaceTabs(tabs, activeSpaceId, activeId);
    const target = activeTab?.id ?? 0;
    renders.push({ space: activeSpaceId, selected: activeId, target });
    return { activeId, setActiveId, tabs: tabsRef.current, target };
  }, ({ tabs, target }) => tabs.map((tab) => createElement(Owner, { key: tab.id, tab, visible: tab.id === target })));
  try {
    host.render({ activeSpaceId: "a" });
    expect(host.value().target).toBe(11);
    focus.mockClear();
    host.render({ activeSpaceId: "b" });
    expect.soft(renders.find(({ space }) => space === "b")).toMatchObject({ selected: 11, target: 0 });
    expect.soft(writes).toHaveBeenLastCalledWith(0);
    host.render({ activeSpaceId: "b" });
    expect.soft(host.value().activeId).toBe(0);
    expect(setActiveSpaceForNewTabs).toHaveBeenLastCalledWith("b");
    expect(host.value().tabs).toBe(tabs);
    expect(focus).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    host.render({ activeSpaceId: "a" });
    host.render({ activeSpaceId: "a" });
    expect(host.value().activeId).toBe(12);
    expect(focus).toHaveBeenCalledExactlyOnceWith(12);
  } finally {
    host.unmount();
  }
});

it("keeps an explicit legal target when returning to a populated space", () => {
  const tabsRef = { current: tabs };
  const setActiveId = vi.fn();
  const setActiveSpaceForNewTabs = vi.fn();
  const host = mountHook((selection: { activeSpaceId: string; activeId: number }) =>
    useSpaceTabSelection( { ...selection, hydrated: true, tabsRef, setActiveId, setActiveSpaceForNewTabs }),
  );
  try {
    host.render({ activeSpaceId: "b", activeId: 0 });
    host.render({ activeSpaceId: "a", activeId: 11 });
    expect(setActiveSpaceForNewTabs).toHaveBeenLastCalledWith("a");
    expect(setActiveId).not.toHaveBeenCalled();
  } finally {
    host.unmount();
  }
});
