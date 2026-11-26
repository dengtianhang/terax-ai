import { useCallback, useLayoutEffect, useRef } from "react";
import type { EditorPaneHandle } from "@/modules/editor/EditorPane";
import { isEditableEditorTab, navigateEditableEditor, type EditorNavigation } from "@/modules/editor/lib/editorInteraction";
import type { Tab } from "@/modules/tabs";
import type { SearchHit, SearchScope } from "../types";
import { openSearchHitSafely, type OpenSearchHitInput } from "./openSearchHit";

type Input = {
  tabs: Tab[];
  activeId: number;
  getScope: () => SearchScope | null;
  subscribeScope: (onChange: () => void) => () => void;
  canonicalize: OpenSearchHitInput["canonicalize"];
  openFileTab: (path: string, pin: boolean, options: { spaceId: string }) => number;
  setMarkdownView: (id: number, mode: "raw") => void;
  setActiveId: (id: number) => void;
  handles: Map<number, EditorPaneHandle>;
  pending: Map<number, EditorNavigation>;
};

export function useSearchHitNavigation(input: Input) {
  const latest = useRef(input);
  latest.current = input;
  const generation = useRef(0);
  const target = useRef<number | null>(null);
  const previousActiveId = useRef(input.activeId);
  const checkingTab = useRef<{ id: number; path: string } | null>(null);
  useLayoutEffect(() => () => { generation.current++; }, []);
  useLayoutEffect(() => {
    let scopeKey = JSON.stringify(input.getScope());
    return input.subscribeScope(() => {
      const next = JSON.stringify(latest.current.getScope());
      if (scopeKey !== next) { generation.current++; scopeKey = next; }
    });
  }, [input.subscribeScope, input.getScope]);
  useLayoutEffect(() => {
    if (previousActiveId.current !== input.activeId && target.current !== input.activeId) generation.current++;
    previousActiveId.current = input.activeId;
    if (checkingTab.current && !input.tabs.some((tab) => tab.id === checkingTab.current?.id && (tab.kind === "editor" || tab.kind === "markdown") && tab.path === checkingTab.current.path)) {
      generation.current++;
      checkingTab.current = null;
    }
    if (target.current !== null && (input.activeId !== target.current || !input.tabs.some((tab) => tab.id === target.current && isEditableEditorTab(tab)))) {
      generation.current++;
      input.pending.delete(target.current);
      target.current = null;
    }
    for (const [id, navigation] of input.pending) {
      if (!navigation.isValid) continue;
      const tab = input.tabs.find((item) => item.id === id);
      if (!tab || !navigation.isValid()) { input.pending.delete(id); continue; }
      navigateEditableEditor(tab, input.handles.get(id), navigation, input.pending);
    }
  });
  return useCallback(async (scope: SearchScope, hit: SearchHit, isCurrent: () => boolean = () => true) => {
    if (!isCurrent()) return "stale" as const;
    const version = ++generation.current;
    if (target.current !== null) latest.current.pending.delete(target.current);
    target.current = null;
    const existingTarget = latest.current.tabs.find((tab) => (tab.kind === "editor" || tab.kind === "markdown") && tab.spaceId === scope.spaceId && tab.path === hit.path);
    checkingTab.current = existingTarget ? { id: existingTarget.id, path: hit.path } : null;
    return openSearchHitSafely({
      scope, hit, getScope: () => latest.current.getScope(),
      getGeneration: () => isCurrent() ? generation.current : -1,
      canonicalize: (path, workspace) => latest.current.canonicalize(path, workspace),
      open: (path, line) => {
        const current = latest.current;
        checkingTab.current = null;
        const rendered = current.tabs.find((tab) => tab.kind === "markdown" && tab.path === path && tab.spaceId === scope.spaceId);
        const id = rendered?.id ?? current.openFileTab(path, true, { spaceId: scope.spaceId });
        if (rendered) {
          current.setMarkdownView(id, "raw");
          current.setActiveId(id);
        }
        target.current = id;
        const existing = current.tabs.find((tab) => tab.id === id);
        if (existing?.kind === "editor" && existing.markdownView === "rendered") current.setMarkdownView(id, "raw");
        const isValid = () => {
          const now = latest.current;
          const tab = now.tabs.find((item) => item.id === id);
          return isCurrent() && generation.current === version && now.activeId === id && isEditableEditorTab(tab) && tab.path === path && tab.spaceId === scope.spaceId;
        };
        // 新Tab在React提交后才出现在App镜像，沿现有队列等待真实owner。
        const navigation = { line, focus: true, isValid };
        current.pending.set(id, navigation);
        if (isEditableEditorTab(existing) && current.activeId === id) navigateEditableEditor(existing, current.handles.get(id), navigation, current.pending);
      },
    }).finally(() => { if (generation.current === version) checkingTab.current = null; });
  }, []);
}
