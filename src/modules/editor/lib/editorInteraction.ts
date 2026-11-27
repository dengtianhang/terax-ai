import type { EditorPaneHandle } from "@/modules/editor/EditorPane";
import { filePathKey } from "@/modules/lsp/lib/uri";
import type { EditorTab, Tab } from "@/modules/tabs";

export function resolveOpenEditorPath(
  tabs: readonly Tab[],
  path: string,
  spaceId: string,
): string {
  const key = filePathKey(path);
  for (const tab of tabs) {
    if (
      tab.kind === "editor" &&
      tab.spaceId === spaceId &&
      filePathKey(tab.path) === key
    ) {
      return tab.path;
    }
  }
  return path;
}

export function isEditableEditorTab(tab: Tab | undefined): tab is EditorTab {
  return tab?.kind === "editor" && tab.markdownView !== "rendered";
}

export function editableEditorHandle<T>(
  tab: Tab | undefined,
  handle: T | null | undefined,
): T | null {
  return isEditableEditorTab(tab) ? (handle ?? null) : null;
}

export type EditorNavigation = { line?: number; column?: number; focus: boolean; isValid?: () => boolean };

export function navigateEditableEditor(
  tab: Tab | undefined,
  handle: Pick<EditorPaneHandle, "gotoLine" | "focus"> | null | undefined,
  navigation: EditorNavigation,
  pending: Map<number, EditorNavigation>,
): void {
  if (navigation.isValid && !navigation.isValid()) {
    if (tab) pending.delete(tab.id);
    return;
  }
  if (!isEditableEditorTab(tab)) return;
  if (handle) {
    pending.delete(tab.id);
    if (navigation.line !== undefined)
      handle.gotoLine(navigation.line, {
        focus: navigation.focus,
        ...(navigation.column !== undefined && { column: navigation.column }),
        ...(navigation.isValid && { isValid: navigation.isValid }),
      });
    else if (navigation.focus) handle.focus();
  } else if (navigation.line !== undefined || navigation.focus) {
    pending.set(tab.id, navigation);
  }
}
