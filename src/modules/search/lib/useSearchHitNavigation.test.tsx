import { mountHook } from "@/test/nullHookHost";
import { useTabs } from "@/modules/tabs/lib/useTabs";
import type { EditorPaneHandle } from "@/modules/editor/EditorPane";
import type { EditorNavigation } from "@/modules/editor/lib/editorInteraction";
import { act } from "react";
import { assert, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSearchHitNavigation } from "./useSearchHitNavigation";
import type { SearchHit, SearchScope } from "../types";
vi.mock("@/modules/terminal/lib/terminalSessionApi", () => ({ disposeSession: vi.fn() }));
vi.mock("@/modules/settings/store", () => ({ setLastWslDistro: vi.fn() }));
const scope: SearchScope = { spaceId: "one", root: "/project", workspace: { kind: "local" } };
const hit: SearchHit = { path: "/project/a.md", rel: "a.md", line: 42, text: "preview", ranges: [], preview_truncated: false };
const roots: { unmount: () => void }[] = [];
function setup() {
  let current: SearchScope | null = scope;
  const listeners = new Set<() => void>();
  const getScope = () => current;
  const subscribeScope = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const handles = new Map<number, EditorPaneHandle>();
  const pending = new Map<number, EditorNavigation>();
  const owner = { gotoLine: vi.fn(), focus: vi.fn() } as unknown as EditorPaneHandle;
  let canonicalize = async (path: string) => path;
  const host = mountHook(() => {
    const tabs = useTabs();
    const open = useSearchHitNavigation({ tabs: tabs.tabs, activeId: tabs.activeId, getScope, subscribeScope, canonicalize: (p) => canonicalize(p), openFileTab: tabs.openFileTab, setMarkdownView: tabs.setMarkdownView, setActiveId: tabs.setActiveId, handles, pending });
    return { ...tabs, open };
  });
  roots.push(host);
  act(() => { host.render(undefined); });
  return { host, pending, handles, owner, queued(id: number) { const value = pending.get(id); assert(value); return value; },
    setScope(value: SearchScope | null) { current = value; listeners.forEach((listener) => { listener(); }); },
    setCanonicalize(value: typeof canonicalize) { canonicalize = value; },
    async open(target = hit) { let result = "unavailable"; await act(async () => { result = await host.value().open(scope, target); }); return result; },
  };
}
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { act(() => roots.splice(0).forEach((root) => { root.unmount(); })); vi.unstubAllGlobals(); });
describe("production search coordinator with real useTabs", () => {
  it("waits for the App mirror of a newly opened tab before consuming the existing queue", async () => {
    const s = setup();
    expect(await s.open()).toBe("opened");
    const tab = s.host.value().tabs.find((tab) => tab.kind === "editor");
    assert(tab);
    expect(tab).toMatchObject({ path: "/project/a.md", spaceId: "one" });
    expect(s.pending.get(tab.id)?.line).toBe(42);
    s.handles.set(tab.id, s.owner);
    act(() => { s.host.render(undefined); });
    expect(s.owner.gotoLine).toHaveBeenCalledWith(42, expect.objectContaining({ focus: true }));
    expect(s.pending.size).toBe(0);
  });
  it("converts the existing rendered Markdown tab to its raw mode without adding a second tab", async () => {
    const s = setup(); let id!: number;
    act(() => { s.host.value().setActiveSpaceForNewTabs("one"); id = s.host.value().newMarkdownTab(hit.path); });
    expect(await s.open()).toBe("opened");
    expect(s.host.value().tabs.filter((tab) => "path" in tab && tab.path === hit.path)).toHaveLength(1);
    expect(s.host.value().tabs.find((tab) => tab.id === id)).toMatchObject({ kind: "editor", path: hit.path });
    expect(s.host.value().activeId).toBe(id);
  });
  it("reuses a dirty rendered owner and switches raw without replacing or reading its buffer", async () => {
    const s = setup(); let id!: number;
    act(() => { id = s.host.value().openFileTab(hit.path, true, { spaceId: "one" }); });
    act(() => { s.host.value().setMarkdownView(id, "rendered"); s.host.value().updateTab(id, { dirty: true }); });
    s.handles.set(id, s.owner);
    expect(await s.open()).toBe("opened");
    expect(s.host.value().tabs.filter((tab) => tab.kind === "editor")).toHaveLength(1);
    expect(s.host.value().tabs.find((tab) => tab.id === id)).toMatchObject({ dirty: true });
    expect(s.host.value().tabs.find((tab) => tab.id === id)).not.toHaveProperty("markdownView");
    expect(s.owner.gotoLine).toHaveBeenCalledWith(42, expect.objectContaining({ focus: true }));
    expect(await s.open()).toBe("opened");
    expect(s.owner.gotoLine).toHaveBeenCalledTimes(2);
    expect(s.host.value().tabs.filter((tab) => tab.kind === "editor")).toHaveLength(1);
  });
  it("invalidates root canonicalization after synchronous scope ABA without waiting for React", async () => {
    const s = setup(); let finish!: (value: string) => void;
    s.setCanonicalize((path) => path === scope.root ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve(path));
    const opening = s.host.value().open(scope, hit);
    s.setScope({ ...scope, spaceId: "two" }); s.setScope(scope);
    finish(scope.root);
    expect(await opening).toBe("stale");
    expect(s.host.value().tabs.some((tab) => tab.kind === "editor")).toBe(false);
  });
  it("expires a pending target when its tab is hidden or closed", async () => {
    const s = setup(); await s.open();
    const id = s.host.value().activeId; const navigation = s.queued(id);
    act(() => { s.host.value().setActiveId(1); });
    expect(navigation.isValid?.()).toBe(false); expect(s.pending.size).toBe(0);
    act(() => { s.host.value().setActiveId(id); });
    expect(navigation.isValid?.()).toBe(false);
    await s.open(); const closing = s.queued(id);
    act(() => { s.host.value().openFileTab("/project/fallback.md", true, { spaceId: "one", activate: false }); });
    act(() => { s.host.value().closeTab(id); });
    expect(closing.isValid?.()).toBe(false); expect(s.pending.size).toBe(0);
  });
  it("does not open after a different tab navigation during canonicalization", async () => {
    const s = setup(); let id!: number;
    act(() => { id = s.host.value().openFileTab("/project/other.md", true, { spaceId: "one" }); });
    let finish!: (value: string) => void;
    s.setCanonicalize((path) => path === scope.root ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve(path));
    const opening = s.host.value().open(scope, hit);
    act(() => { s.host.value().setActiveId(1); });
    finish(scope.root);
    expect(await opening).toBe("stale");
    expect(s.host.value().tabs.filter((tab) => tab.kind === "editor").map((tab) => tab.id)).toEqual([id]);
  });
  it("does not resurrect a closed existing hit during canonicalization", async () => {
    const s = setup(); let id!: number;
    act(() => { id = s.host.value().openFileTab(hit.path, true, { spaceId: "one" }); });
    act(() => { s.host.value().openFileTab("/project/fallback.md", true, { spaceId: "one", activate: false }); });
    let finish!: (value: string) => void;
    s.setCanonicalize((path) => path === scope.root ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve(path));
    const opening = s.host.value().open(scope, hit);
    act(() => { s.host.value().closeTab(id); });
    finish(scope.root);
    expect(await opening).toBe("stale");
    expect(s.host.value().tabs.some((tab) => tab.id === id)).toBe(false);
  });
  it("rejects an obsolete consumer request even when scope is unchanged", async () => {
    const s = setup(); let current = true; let finish!: (value: string) => void;
    s.setCanonicalize((path) => path === scope.root ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve(path));
    const opening = s.host.value().open(scope, hit, () => current);
    current = false; finish(scope.root);
    expect(await opening).toBe("stale");
    expect(s.host.value().tabs.some((tab) => tab.kind === "editor")).toBe(false);
  });
  it("new clicks replace the previous queue and reject its delayed owner", async () => {
    const s = setup(); await s.open();
    const firstId = s.host.value().activeId; const first = s.queued(firstId);
    await s.open({ ...hit, path: "/project/b.md" });
    expect(first.isValid?.()).toBe(false); expect(s.pending.has(firstId)).toBe(false);
    expect(s.pending.get(s.host.value().activeId)?.line).toBe(42);
  });
});
