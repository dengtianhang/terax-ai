import { act } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { elements, invoke } from "@/modules/tabs/TabBar.testHarness";
import { mountHook } from "@/test/nullHookHost";
import { CloseDialogs } from "./CloseDialogs";
import type { CloseManyPending } from "@/app/hooks/tabCloseGuards";
import type { Tab } from "@/modules/tabs";

function editor(id: number, dirty = false): Tab {
  return {
    id,
    kind: "editor",
    spaceId: "a",
    title: `tab-${id}`,
    path: `/file-${id}`,
    dirty,
    preview: false,
  };
}

function pendingLeft(): CloseManyPending {
  return {
    kind: "left",
    anchorId: 3,
    plan: { closeIds: [1, 2], nextActiveId: 3 },
    dirtyIds: [1],
    busyLeafIds: [],
  };
}

describe("CloseDialogs left close confirmation", () => {
  beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
  afterEach(() => vi.unstubAllGlobals());

  it.each(["dirty", "terminal"])("%s displays left-specific confirmation", (hazard) => {
    const onCancelCloseMany = vi.fn();
    const onConfirmCloseMany = vi.fn();
    const host = mountHook(CloseDialogs);
    act(() => {
      host.render({
        tabs: [editor(1, true), editor(2), editor(3)],
        pendingCloseTab: null,
        onCancelClose: vi.fn(),
        onConfirmClose: vi.fn(),
        pendingTerminalCloseTab: null,
        onCancelTerminalClose: vi.fn(),
        onConfirmTerminalClose: vi.fn(),
        pendingDeleteTabs: null,
        onCancelDeleteClose: vi.fn(),
        onConfirmDeleteClose: vi.fn(),
        pendingCloseMany: {
          ...pendingLeft(),
          dirtyIds: hazard === "dirty" ? [1] : [],
          busyLeafIds: hazard === "terminal" ? [10] : [],
        },
        closeManyConfirming: false,
        onCancelCloseMany,
        onConfirmCloseMany,
        pendingAppClose: null,
        onCancelAppClose: vi.fn(),
        onConfirmAppClose: vi.fn(),
      });
    });
    const nodes = elements(
      elements(host.value()).find(
        (node) => node.type === AlertDialog && node.props.open === true,
      ),
    );
    expect(nodes.find((node) => node.type === AlertDialogTitle)?.props.children).toBe(
      "Close Tabs to the Left",
    );
    expect(nodes.find((node) => node.type === AlertDialogDescription)?.props.children).toContain(
      hazard === "dirty" ? "unsaved changes" : "to the left",
    );
    expect(nodes.find((node) => node.type === AlertDialogDescription)?.props.children).not.toContain(
      "other tabs",
    );
    const cancel = nodes.find(
      (node) => node.type === AlertDialogCancel,
    );
    const confirm = nodes.find(
      (node) => node.type === AlertDialogAction &&
        node.props.children === "Close Anyway",
    );
    act(() => {
      invoke(cancel, "onClick");
      invoke(confirm, "onClick", { preventDefault: vi.fn() });
    });
    expect(onCancelCloseMany).toHaveBeenCalledOnce();
    expect(onConfirmCloseMany).toHaveBeenCalledOnce();
    act(() => host.unmount());
  });
});
