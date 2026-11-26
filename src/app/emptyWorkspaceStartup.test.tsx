import type { EditorPaneHandle } from "@/modules/editor/EditorPane";
import type { SearchTarget } from "@/modules/header";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { isWorkspaceReady } from "@/modules/spaces/lib/workspaceReady";
import { useTabs } from "@/modules/tabs/lib/useTabs";
import { useWorkspaceCwd } from "@/modules/tabs/lib/useWorkspaceCwd";
import type { TerminalSearchController } from "@/modules/terminal/search/TerminalSearchController";
import { mountHook } from "@/test/nullHookHost";
import { invoke } from "@tauri-apps/api/core";
import { Children, isValidElement, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { resolveSearchTarget, useOpenNewTab, WorkspaceEmptyState } from "./App";
import { useLaunchFiles } from "./hooks/useLaunchFiles";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock(import("@/modules/terminal/lib/terminalSessionApi"), async (original) => ({
  ...await original(),
  disposeSession: vi.fn(),
}));

const initialLocale = usePreferencesStore.getState().locale;

const env = { kind: "local" } as const;
const space = { id: "b", root: "C:/b", name: "B", env, createdAt: 0, updatedAt: 0 };
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
let unmount: (() => void) | undefined;
afterEach(async () => {
  unmount?.();
  unmount = undefined;
  await settled();
  vi.unstubAllGlobals();
  usePreferencesStore.setState({ locale: initialLocale });
  vi.clearAllMocks();
});

it("launch_file_waits_for_boot_and_opens_in_empty_space_once", async () => {
  const host = mountHook(() => {
    const tabs = useTabs();
    useLaunchFiles(tabs.booted, tabs.openFileTab, tabs.newMarkdownTab);
    return tabs;
  });
  unmount = host.unmount;
  vi.mocked(invoke).mockResolvedValueOnce(["C:\\b\\startup.ts"]);
  host.render(undefined);
  await settled();
  expect(invoke).not.toHaveBeenCalled();
  flushSync(() => {
    host.value().setActiveSpaceForNewTabs(space.id);
    host.value().replaceTabs([], 0);
    host.value().markBooted();
  });
  await settled();
  host.render(undefined);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("get_launch_files");
  expect(host.value().tabs).toEqual([
    expect.objectContaining({ id: host.value().activeId, spaceId: "b", kind: "editor", path: "C:/b/startup.ts", preview: false }),
  ]);
  expect(host.value().activeId).not.toBe(0);
});

it.each([
  ["en-US", "No tabs yet", "New terminal"],
  ["zh-CN", "还没有标签页", "新建终端"],
] as const)("explicit_new_uses_ready_space_cwd (%s)", (locale, message, label) => {
  usePreferencesStore.setState({ locale });
  const host = mountHook(({ booted, ready }: { booted: boolean; ready: boolean }) => {
    const tabs = useTabs();
    const workspaceReady = isWorkspaceReady(ready, space, env);
    const { inheritedCwdForNewTab } = useWorkspaceCwd(undefined, tabs.tabs, workspaceReady ? space.root : null);
    const openNewTab = useOpenNewTab(workspaceReady, tabs.newTab, inheritedCwdForNewTab);
    const surface = WorkspaceEmptyState({ booted, workspaceReady, tabCount: tabs.tabs.length, onNew: openNewTab });
    return { tabs, surface, openNewTab };
  });
  unmount = host.unmount;
  for (const props of [{ booted: false, ready: true }, { booted: true, ready: false }]) {
    expect(host.render(props).surface).toBeNull();
  }
  flushSync(() => host.value().openNewTab());
  expect(host.value().tabs.tabs).toEqual([]);
  host.value().tabs.setActiveSpaceForNewTabs(space.id);
  const props = { booted: true, ready: true };
  const { surface } = host.render(props);
  expect(renderToStaticMarkup(surface)).toContain(message);
  const button = Children.toArray(surface?.props.children).find((child) =>
    isValidElement<{ onClick: () => void }>(child) && child.type === "button",
  );
  if (!isValidElement<{ onClick: () => void }>(button)) throw new Error("missing New terminal button");
  expect(renderToStaticMarkup(button)).toContain(`>${label}</button>`);
  flushSync(button.props.onClick);
  expect(host.value().tabs.tabs).toEqual([
    expect.objectContaining({ id: host.value().tabs.activeId, kind: "terminal", spaceId: "b", cwd: "C:/b" }),
  ]);
  expect(host.render(props).surface).toBeNull();
});

it("same_batch_empty_snapshot_drops_old_refs_before_opening_file", () => {
  const host = mountHook(() => useTabs());
  unmount = host.unmount;
  host.render(undefined);
  flushSync(() => {
    host.value().setActiveSpaceForNewTabs(space.id);
    host.value().newTab("C:/old-workdir");
    host.value().openFileTab("C:/b/startup.ts");
  });
  const oldFileId = host.value().activeId;
  let newFileId = 0;
  flushSync(() => {
    host.value().replaceTabs([], 0);
    newFileId = host.value().openFileTab("C:/b/startup.ts", true);
  });
  expect(newFileId).not.toBe(oldFileId);
  expect(host.value().activeId).toBe(newFileId);
  expect(host.value().tabs).toEqual([
    expect.objectContaining({ id: newFileId, kind: "editor", spaceId: "b", path: "C:/b/startup.ts" }),
  ]);
});

function fixture(path: string) {
  const noop = () => {};
  return {
    addon: {
      findNext: vi.fn(() => false),
      findPrevious: () => false,
      clearDecorations: noop,
    } satisfies TerminalSearchController,
    editor: {
      setQuery: noop,
      findNext: noop,
      findPrevious: noop,
      clearQuery: noop,
      openSearch: noop,
      focus: vi.fn(),
      getSelection: () => null,
      getPath: () => path,
      getBufferState: () => ({ status: "ready", content: "" }),
      getScrollElement: () => null,
      reload: () => false,
      gotoLine: noop,
      undo: noop,
      redo: noop,
      save: async () => {},
      triggerAiComplete: noop,
      triggerCodeComplete: noop,
    } satisfies EditorPaneHandle,
    terminal: { focus: vi.fn() },
  };
}
const handlesA = fixture("C:/a/search.ts");
const handlesB = fixture("C:/b/search.ts");

it.each(["terminal", "editor"] as const)("does not publish another space's mounted %s search handle during a switch", (kind) => {
  const rendered: SearchTarget[] = [];
  const host = mountHook((id: number) => {
    const terminalRefs = useRef(new Map([[111, handlesA.terminal], [222, handlesB.terminal]]));
    const handles = id === 11 ? handlesA : handlesB;
    const leafId = id === 11 ? 111 : 222;
    const [registered, setRegistered] = useState<{ id: number; leafId: number; handles: typeof handles } | null>(null);
    useEffect(() => { setRegistered({ id, leafId, handles }); }, [id, leafId, handles]);
    const terminal = registered && kind === "terminal" ? {
      ownerId: registered.leafId,
      handle: registered.handles.addon,
    } : null;
    const editor = registered && kind === "editor" ? {
      ownerId: registered.id,
      handle: registered.handles.editor,
    } : null;
    const target = resolveSearchTarget(id, kind === "terminal" ? leafId : null, terminal, editor, null, terminalRefs);
    rendered.push(target);
    return target;
  });
  unmount = host.unmount;
  host.render(11);
  const a = host.render(11);
  expect(a?.kind).toBe(kind);
  expect(a?.kind === "terminal" ? a.addon : a?.kind === "editor" ? a.handle : null).toBe(kind === "terminal" ? handlesA.addon : handlesA.editor);
  const switchStart = rendered.length;
  host.render(22);
  expect.soft(rendered[switchStart]).toBeNull();
  const b = host.render(22);
  expect(b?.kind).toBe(kind);
  expect(b?.kind === "terminal" ? b.addon : b?.kind === "editor" ? b.handle : null).toBe(kind === "terminal" ? handlesB.addon : handlesB.editor);
  b?.focus();
  expect(handlesB[kind].focus).toHaveBeenCalledExactlyOnceWith();
  expect(handlesA[kind].focus).not.toHaveBeenCalled();
});

