import { assert, describe, expect, it, vi } from "vitest";
import type { EditorTab, Tab } from "@/modules/tabs";
import { applyMarkdownView, planFileTabOpen } from "@/modules/tabs/lib/useTabs";
import {
  editableEditorHandle,
  isEditableEditorTab,
  navigateEditableEditor,
  type EditorNavigation,
} from "./editorInteraction";

const raw: EditorTab = {
  id: 1,
  kind: "editor",
  title: "notes.md",
  path: "/project/notes.md",
  spaceId: "one",
  dirty: false,
  preview: false,
};
const rendered = applyMarkdownView([raw], raw.id, "rendered")[0];
const split: EditorTab = { ...raw, markdownSplit: true };
const legacy: Tab = {
  id: 2,
  kind: "markdown",
  title: raw.title,
  path: raw.path,
  spaceId: raw.spaceId,
};

function handle() {
  return {
    undo: vi.fn(),
    redo: vi.fn(),
    save: vi.fn(),
    triggerAiComplete: vi.fn(),
    triggerCodeComplete: vi.fn(),
    openSearch: vi.fn(),
    getSelection: vi.fn(),
    gotoLine: vi.fn(),
    focus: vi.fn(),
  };
}

describe("editor interaction routing", () => {
  it.each([rendered, legacy])(
    "does not route editing or search to a retained $kind owner",
    (tab) => {
      const owner = handle();
      const target = editableEditorHandle(tab, owner);
      target?.undo();
      target?.redo();
      target?.save();
      target?.triggerAiComplete();
      target?.triggerCodeComplete();
      target?.openSearch();
      target?.getSelection();

      for (const operation of Object.values(owner)) {
        expect(operation).not.toHaveBeenCalled();
      }
      expect(target).toBeNull();
      expect(isEditableEditorTab(tab)).toBe(false);
    },
  );

  it.each([raw, split, { ...raw, path: "/project/code.ts" }])(
    "keeps raw, split and ordinary editor handles available: %j",
    (tab) => {
      const owner = handle();
      expect(isEditableEditorTab(tab)).toBe(true);
      expect(editableEditorHandle(tab, owner)).toBe(owner);
    },
  );

  it("restores the same editor target after Rendered returns to Raw", () => {
    const owner = handle();
    const restored = applyMarkdownView([rendered], raw.id, "raw")[0];
    expect(editableEditorHandle(rendered, owner)).toBeNull();
    expect(editableEditorHandle(restored, owner)).toBe(owner);
  });

  it.each<Tab | undefined>([
    undefined,
    {
      id: 3,
      kind: "terminal",
      title: "shell",
      spaceId: "one",
      paneTree: { kind: "leaf", id: 1 },
      activeLeafId: 1,
    },
    {
      id: 4,
      kind: "git-history",
      title: "History",
      spaceId: "one",
      repoRoot: "/project",
    },
  ])("never captures another surface's editor shortcuts: %j", (tab) => {
    expect(isEditableEditorTab(tab)).toBe(false);
    expect(editableEditorHandle(tab, handle())).toBeNull();
  });

  it("does not expose a handle before the active editor registers", () => {
    expect(editableEditorHandle(raw, undefined)).toBeNull();
    expect(editableEditorHandle(split, null)).toBeNull();
  });

  it.each<EditorNavigation>([
    { line: 42, focus: true },
    { line: 42, focus: false },
    { focus: true },
  ])("does not navigate or queue a Rendered owner: %j", (navigation) => {
    const owner = handle();
    const pending = new Map<number, EditorNavigation>();
    navigateEditableEditor(rendered, owner, navigation, pending);
    navigateEditableEditor(rendered, null, navigation, pending);
    expect(owner.gotoLine).not.toHaveBeenCalled();
    expect(owner.focus).not.toHaveBeenCalled();
    expect(pending.size).toBe(0);
    expect(rendered).toMatchObject({ markdownView: "rendered" });
  });

  it.each([raw, split])(
    "navigates raw and split without changing focus options: %j",
    (tab) => {
      const owner = handle();
      const pending = new Map<number, EditorNavigation>();
      navigateEditableEditor(tab, owner, { line: 42, focus: false }, pending);
      expect(owner.gotoLine).toHaveBeenCalledWith(42, { focus: false });
      expect(owner.focus).not.toHaveBeenCalled();
      navigateEditableEditor(tab, owner, { focus: true }, pending);
      expect(owner.focus).toHaveBeenCalledOnce();
      expect(pending.size).toBe(0);
    },
  );

  it("reuses a Rendered target without focusing its hidden editor or switching to Raw", () => {
    const plan = planFileTabOpen(
      [{ ...raw, id: 2, spaceId: "two" }, rendered],
      raw.path,
      true,
      raw.spaceId,
      () => 3,
    );
    const target = plan.tabs.find((tab) => tab.id === plan.tabId);
    const owner = handle();
    const pending = new Map<number, EditorNavigation>();
    navigateEditableEditor(target, owner, { line: 8, focus: true }, pending);
    expect(target).toBe(rendered);
    expect(owner.gotoLine).not.toHaveBeenCalled();
    expect(owner.focus).not.toHaveBeenCalled();
    expect(pending.size).toBe(0);
  });

  it("keeps delayed navigation for an editor that has not registered", () => {
    const pending = new Map<number, EditorNavigation>();
    const navigation = { line: 5, focus: true };
    navigateEditableEditor(raw, undefined, navigation, pending);
    expect(pending.get(raw.id)).toBe(navigation);
    const owner = handle();
    navigateEditableEditor(raw, owner, navigation, pending);
    expect(owner.gotoLine).toHaveBeenCalledWith(5, { focus: true });
  });

  it("rejects expired search navigation without constraining ordinary callers", () => {
    const pending = new Map<number, EditorNavigation>();
    const owner = handle();
    const navigation = { line: 42, focus: true, isValid: () => false };
    navigateEditableEditor(raw, owner, navigation, pending);
    navigateEditableEditor(raw, undefined, navigation, pending);
    expect(owner.gotoLine).not.toHaveBeenCalled();
    expect(pending.size).toBe(0);
    navigateEditableEditor(raw, owner, { line: 5, focus: false }, pending);
    expect(owner.gotoLine).toHaveBeenCalledWith(5, { focus: false });
  });

  it("carries the search validity guard through both pending layers", () => {
    const pending = new Map<number, EditorNavigation>();
    const owner = handle();
    const isValid = () => true;
    const navigation = { line: 42, focus: true, isValid };
    navigateEditableEditor(raw, undefined, navigation, pending);
    const queued = pending.get(raw.id);
    assert(queued);
    navigateEditableEditor(raw, owner, queued, pending);
    expect(owner.gotoLine).toHaveBeenCalledWith(42, { focus: true, isValid });
    expect(pending.size).toBe(0);
  });

  it("reuses the dirty same-space tab without losing buffer identity", () => {
    const dirty = { ...raw, dirty: true };
    const plan = planFileTabOpen([dirty, { ...raw, id: 2, spaceId: "two" }], raw.path, true, "one", () => 3);
    expect(plan.tabId).toBe(dirty.id);
    expect(plan.tabs).toHaveLength(2);
    expect(plan.tabs.find((tab) => tab.id === dirty.id)).toBe(dirty);
    expect(dirty.dirty).toBe(true);
  });

  it("rejects delayed navigation if the owner became Rendered before registration", () => {
    const pending = new Map<number, EditorNavigation>();
    const navigation = { line: 5, focus: true };
    navigateEditableEditor(raw, undefined, navigation, pending);
    const queued = pending.get(raw.id);
    assert(queued);
    pending.delete(raw.id);
    const owner = handle();
    navigateEditableEditor(rendered, owner, queued, pending);
    expect(owner.gotoLine).not.toHaveBeenCalled();
    expect(owner.focus).not.toHaveBeenCalled();
    expect(pending.size).toBe(0);
  });
});
