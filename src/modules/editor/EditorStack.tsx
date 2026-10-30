import { cn, isMarkdownPath } from "@/lib/utils";
import { MarkdownViewToggle } from "@/modules/markdown";
import { MarkdownPreviewPaneLazy } from "@/modules/markdown/MarkdownPreviewPaneLazy";
import type { EditorTab, Tab } from "@/modules/tabs";
import { useEffect, useRef, useState } from "react";
import { EditorPane, type EditorPaneHandle } from "./EditorPane";

type Props = {
  tabs: Tab[];
  activeId: number;
  onDirtyChange: (id: number, dirty: boolean) => void;
  registerHandle: (id: number, handle: EditorPaneHandle | null) => void;
  onCloseTab: (id: number) => void;
  onSetMarkdownView: (id: number, mode: "rendered" | "raw") => void;
  onSetMarkdownSplit: (id: number, enabled: boolean) => void;
};

export function EditorStack({
  tabs,
  activeId,
  onDirtyChange,
  registerHandle,
  onCloseTab,
  onSetMarkdownView,
  onSetMarkdownSplit,
}: Props) {
  const editors = tabs.filter(
    (tab): tab is EditorTab => tab.kind === "editor" && !tab.cold,
  );
  const registerRef = useRef(registerHandle);
  const dirtyRef = useRef(onDirtyChange);
  const closeRef = useRef(onCloseTab);
  const [splitRoots, setSplitRoots] = useState<Set<number>>(() => new Set());
  useEffect(() => {
    registerRef.current = registerHandle;
  }, [registerHandle]);
  useEffect(() => {
    dirtyRef.current = onDirtyChange;
  }, [onDirtyChange]);
  useEffect(() => {
    closeRef.current = onCloseTab;
  }, [onCloseTab]);

  const refCallbacks = useRef(
    new Map<number, (handle: EditorPaneHandle | null) => void>(),
  );
  const dirtyCallbacks = useRef(new Map<number, (dirty: boolean) => void>());
  const closeCallbacks = useRef(new Map<number, () => void>());
  const getRefCallback = (id: number) => {
    let callback = refCallbacks.current.get(id);
    if (!callback) {
      callback = (handle) => registerRef.current(id, handle);
      refCallbacks.current.set(id, callback);
    }
    return callback;
  };
  const getDirtyCallback = (id: number) => {
    let callback = dirtyCallbacks.current.get(id);
    if (!callback) {
      callback = (dirty) => dirtyRef.current(id, dirty);
      dirtyCallbacks.current.set(id, callback);
    }
    return callback;
  };
  const getCloseCallback = (id: number) => {
    let callback = closeCallbacks.current.get(id);
    if (!callback) {
      callback = () => closeRef.current(id);
      closeCallbacks.current.set(id, callback);
    }
    return callback;
  };

  useEffect(() => {
    const live = new Set(editors.map((tab) => tab.id));
    for (const id of refCallbacks.current.keys()) {
      if (!live.has(id)) refCallbacks.current.delete(id);
    }
    for (const id of dirtyCallbacks.current.keys()) {
      if (!live.has(id)) dirtyCallbacks.current.delete(id);
    }
    for (const id of closeCallbacks.current.keys()) {
      if (!live.has(id)) closeCallbacks.current.delete(id);
    }
    setSplitRoots((current) => {
      const next = new Set([...current].filter((id) => live.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [editors]);

  if (editors.length === 0) return null;
  return (
    <div className="relative h-full w-full">
      {editors.map((tab) => {
        const visible = tab.id === activeId;
        const markdown = isMarkdownPath(tab.path);
        const split = markdown && tab.markdownSplit === true;
        const setMode = (mode: "rendered" | "raw" | "split") => {
          if (mode === "split") {
            if (!tab.dirty) {
              setSplitRoots((current) => new Set(current).add(tab.id));
              onSetMarkdownSplit(tab.id, true);
            }
            return;
          }
          if (split || splitRoots.has(tab.id)) {
            setSplitRoots((current) => {
              const next = new Set(current);
              next.delete(tab.id);
              return next;
            });
            onSetMarkdownSplit(tab.id, false);
          }
          onSetMarkdownView(tab.id, mode);
        };
        const splitActive = split || splitRoots.has(tab.id);
        return (
          <div
            key={tab.id}
            className={cn(
              "absolute inset-0",
              !visible && "invisible pointer-events-none",
            )}
            aria-hidden={!visible}
          >
            <div className="relative h-full overflow-hidden bg-background">
              {markdown && (
                <MarkdownViewToggle
                  mode={splitActive ? "split" : "raw"}
                  onChange={setMode}
                  showSplit
                  splitDisabled={tab.dirty}
                  splitHint="保存文件后才能开启分栏"
                  renderedDisabled={tab.dirty}
                  renderedHint="保存文件后才能切换到视图"
                />
              )}
              <div className="relative h-full overflow-hidden">
                <div
                  className="h-full"
                  style={{ width: splitActive ? "50%" : "100%" }}
                >
                  <EditorPane
                    ref={getRefCallback(tab.id)}
                    path={tab.path}
                    overrideLanguage={tab.overrideLanguage}
                    onDirtyChange={getDirtyCallback(tab.id)}
                    onClose={getCloseCallback(tab.id)}
                  />
                </div>
                {splitActive && (
                  <div className="absolute inset-y-0 right-0 w-1/2 overflow-hidden border-l border-border/60">
                    <MarkdownPreviewPaneLazy
                      path={tab.path}
                      visible={visible}
                      onSetView={() => undefined}
                      showViewToggle={false}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
