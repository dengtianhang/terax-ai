import { mountHook } from "@/test/nullHookHost";
import { act, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "./CommandPalette";
import type { SearchHit, SearchScope } from "@/modules/search";
const boundary = vi.hoisted(() => ({ error: vi.fn(), state: {} as Record<string, unknown> }));
vi.mock("@/modules/settings/preferences", () => {
  const state = { locale: "zh-CN", shortcuts: {} };
  return {
    usePreferencesStore: Object.assign(
      (select: (value: typeof state) => unknown) => select(state),
      { getState: () => state },
    ),
  };
});
vi.mock("@/modules/theme", () => ({ listBuiltinThemes: () => [], useTheme: () => ({ themeId: "default", customThemes: [], previewThemeId: vi.fn() }) }));
vi.mock("./hooks/useContentSearch", () => ({ CONTENT_SEARCH_MIN_QUERY: 2, useContentSearch: () => boundary.state }));
vi.mock("./hooks/useCommandHistory", () => ({ useCommandHistory: () => ({ results: [], loading: false }) }));
vi.mock("sonner", () => ({ toast: { error: boundary.error } }));
const scope: SearchScope = { spaceId: "one", root: "/project", workspace: { kind: "local" } };
const hit: SearchHit = { path: "/project/a.ts", rel: "a.ts", line: 42, text: "content", ranges: [], preview_truncated: false };
const roots: { unmount: () => void }[] = [];
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); boundary.state = { scope, query: "content", results: [hit], loading: false, error: null, partial: false, limited: false }; });
afterEach(() => { act(() => roots.splice(0).forEach((root) => { root.unmount(); })); vi.unstubAllGlobals(); });
describe("production palette search opening", () => {
  it("retains the hit's search scope through close and reports stable unavailable feedback", async () => {
    const received: unknown[][] = [];
    const onOpenContentHit = async (...args: unknown[]) => { received.push(args); return "unavailable" as const; };
    const host = mountHook(() => {
      const [open, onOpenChange] = useState(true);
      return CommandPalette({ open, initialMode: "content", searchScope: scope, commandItems: [], onOpenChange, onOpenContentHit, insertCommand: null });
    });
    roots.push(host);
    const timers: (() => void)[] = [];
    Object.assign(document, { getElementById: () => null });
    Object.assign(window, { setTimeout: (callback: () => void) => { timers.push(callback); return timers.length; }, clearTimeout: vi.fn() });
    act(() => { host.render(undefined); });
    const item = elements(host.value()).find((element) => element.props.value === "content:/project/a.ts:42");
    if (!item) throw new Error("content result missing");
    act(() => { (item.props.onSelect as () => void)(); });
    await act(async () => { timers.splice(0).forEach((callback) => { callback(); }); });
    expect(received[0].slice(0, 2)).toEqual([scope, hit]);
    expect((received[0][2] as () => boolean)()).toBe(true);
    expect(boundary.error).toHaveBeenCalledWith("无法打开搜索结果。请刷新搜索后重试。");
    const isCurrent = received[0][2] as () => boolean;
    boundary.state = { ...boundary.state, requestId: 2 };
    act(() => { host.render(undefined); });
    expect(isCurrent()).toBe(true);
  });
});
