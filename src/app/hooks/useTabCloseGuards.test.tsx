import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountHook } from "@/test/nullHookHost";
import { useTabCloseGuards } from "./useTabCloseGuards";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { EditorTab, Tab } from "@/modules/tabs";
import { CloseDialogs } from "@/app/components/CloseDialogs";
import { AlertDialog, AlertDialogAction, AlertDialogCancel } from "@/components/ui/alert-dialog";
import { elements, invoke } from "@/modules/tabs/TabBar.testHarness";

const terminalApi = vi.hoisted(() => ({
  leafHasForegroundProcess: vi.fn(async () => false),
  leafIds: vi.fn(() => [] as number[]),
}));
vi.mock("@/modules/terminal", () => terminalApi);

function editor(id: number, spaceId: string, dirty = false): EditorTab {
  return {
    id,
    kind: "editor",
    spaceId,
    title: `tab-${id}`,
    path: `/file-${id}`,
    dirty,
    preview: false,
  };
}

function terminal(id: number, spaceId: string): Tab {
  return {
    id,
    kind: "terminal",
    spaceId,
    title: `tab-${id}`,
    paneTree: { kind: "leaf", id: 10 },
    activeLeafId: 10,
  };
}

describe("useTabCloseGuards left close", () => {
  it.each(["confirm", "cancel"])("left dialog %s keeps the captured close target", async (action) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    usePreferencesStore.setState({ confirmCloseRunningTerminal: false });
    const disposeTabs = vi.fn();
    const host = mountHook((props: { tabs: Tab[]; activeId: number }) => {
      const guards = useTabCloseGuards({
        ...props,
        disposeTab: vi.fn(),
        disposeDeletedTabs: vi.fn(),
        disposeTabs,
      });
      const dialog = CloseDialogs({
        tabs: props.tabs,
        pendingCloseTab: null,
        onCancelClose: vi.fn(),
        onConfirmClose: vi.fn(),
        pendingTerminalCloseTab: null,
        onCancelTerminalClose: vi.fn(),
        onConfirmTerminalClose: vi.fn(),
        pendingDeleteTabs: null,
        onCancelDeleteClose: vi.fn(),
        onConfirmDeleteClose: vi.fn(),
        pendingCloseMany: guards.pendingCloseMany,
        closeManyConfirming: guards.closeManyConfirming,
        onCancelCloseMany: guards.cancelCloseMany,
        onConfirmCloseMany: guards.confirmCloseMany,
        pendingAppClose: null,
        onCancelAppClose: vi.fn(),
        onConfirmAppClose: vi.fn(),
      });
      return { guards, dialog };
    });
    const tabs = [editor(1, "a", true), editor(2, "a"), editor(3, "a"), editor(4, "a"), editor(5, "b")];
    act(() => host.render({ tabs, activeId: 1 }));
    await act(async () => {
      host.value().guards.handleCloseTabsToLeft(3);
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    act(() => host.render({ tabs: [editor(6, "a"), ...tabs], activeId: 4 }));
    const dialog = elements(host.value().dialog).find((node) => node.type === AlertDialog && node.props.open === true);
    const button = elements(dialog).find((node) => node.type === (action === "confirm" ? AlertDialogAction : AlertDialogCancel));
    await act(async () => {
      invoke(button, "onClick", { preventDefault: vi.fn() });
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    if (action === "confirm") {
      expect(disposeTabs).toHaveBeenCalledExactlyOnceWith(3, { closeIds: [1, 2], nextActiveId: 4 });
    } else {
      expect(disposeTabs).not.toHaveBeenCalled();
    }
    expect(host.value().guards.pendingCloseMany).toBeNull();
    act(() => host.unmount());
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("routes dirty left tabs through the existing close-many confirmation", async () => {
    usePreferencesStore.setState({ confirmCloseRunningTerminal: false });
    const disposeTabs = vi.fn();
    const host = mountHook(useTabCloseGuards);
    const tabs: Tab[] = [
      editor(1, "a", true),
      editor(2, "a"),
      editor(3, "a"),
      editor(4, "b"),
    ];
    act(() => {
      host.render({
        tabs,
        activeId: 1,
        disposeTab: vi.fn(),
        disposeDeletedTabs: vi.fn(),
        disposeTabs,
      });
    });
    await act(async () => {
      host.value().handleCloseTabsToLeft(3);
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    expect(disposeTabs).not.toHaveBeenCalled();
    expect(host.value().pendingCloseMany).toMatchObject({
      kind: "left",
      anchorId: 3,
      plan: { closeIds: [1, 2], nextActiveId: 3 },
      dirtyIds: [1],
    });
    act(() => host.unmount());
  });

  it("routes a running terminal left tab through the same confirmation", async () => {
    usePreferencesStore.setState({ confirmCloseRunningTerminal: true });
    terminalApi.leafIds.mockReturnValue([10]);
    terminalApi.leafHasForegroundProcess.mockResolvedValue(true);
    const disposeTabs = vi.fn();
    const host = mountHook(useTabCloseGuards);
    act(() => {
      host.render({
        tabs: [terminal(1, "a"), editor(2, "a"), editor(3, "a")],
        activeId: 3,
        disposeTab: vi.fn(),
        disposeDeletedTabs: vi.fn(),
        disposeTabs,
      });
    });
    await act(async () => {
      host.value().handleCloseTabsToLeft(3);
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    expect(disposeTabs).not.toHaveBeenCalled();
    expect(host.value().pendingCloseMany).toMatchObject({
      kind: "left",
      plan: { closeIds: [1, 2], nextActiveId: 3 },
      busyLeafIds: [10],
    });
    act(() => host.unmount());
  });
});
