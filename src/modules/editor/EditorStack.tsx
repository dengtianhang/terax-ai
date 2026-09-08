import { cn, isMarkdownPath } from "@/lib/utils";
import { MarkdownViewToggle } from "@/modules/markdown/MarkdownViewToggle";
import type { EditorTab, MarkdownTab, Tab } from "@/modules/tabs";
import { useEffect, useRef, useState } from "react";
import { EditorPane, type EditorPaneHandle } from "./EditorPane";
import { MarkdownPreviewPaneLazy } from "@/modules/markdown/MarkdownPreviewPaneLazy";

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
    (t): t is EditorTab | MarkdownTab =>
      (t.kind === "editor" || t.kind === "markdown") && !t.cold,
  );

  // Stable per-tab callbacks. Inline arrows in `ref` and `onDirtyChange`
  // change identity every render, which makes React detach+reattach the ref
  // callback and re-invoke `onDirtyChange`, triggering setState loops in
  // the parent. Memoizing per id keeps each callback's identity stable.
  const registerRef = useRef(registerHandle);
  const dirtyRef = useRef(onDirtyChange);
  const closeRef = useRef(onCloseTab);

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
    new Map<number, (h: EditorPaneHandle | null) => void>(),
  );
  const dirtyCallbacks = useRef(new Map<number, (dirty: boolean) => void>());
  const closeCallbacks = useRef(new Map<number, () => void>());
  const contentCallbacks = useRef(new Map<number, (content: string) => void>());
  const [splitIds, setSplitIds] = useState<Set<number>>(() => new Set());
  const [draftContents, setDraftContents] = useState<Map<number, string>>(
    new Map(),
  );
  const splitRoots = useRef(new Map<number, HTMLDivElement>());

  const getRefCallback = (id: number) => {
    let cb = refCallbacks.current.get(id);
    if (!cb) {
      cb = (h: EditorPaneHandle | null) => registerRef.current(id, h);
      refCallbacks.current.set(id, cb);
    }
    return cb;
  };
  const getDirtyCallback = (id: number) => {
    let cb = dirtyCallbacks.current.get(id);
    if (!cb) {
      cb = (dirty: boolean) => dirtyRef.current(id, dirty);
      dirtyCallbacks.current.set(id, cb);
    }
    return cb;
  };
  const getContentCallback = (id: number) => {
    let cb = contentCallbacks.current.get(id);
    if (!cb) {
      cb = (content: string) => {
        setDraftContents((current) => {
          if (current.get(id) === content) return current;
          const next = new Map(current);
          next.set(id, content);
          return next;
        });
      };
      contentCallbacks.current.set(id, cb);
    }
    return cb;
  };
  const getCloseCallback = (id: number) => {
    let cb = closeCallbacks.current.get(id);
    if (!cb) {
      cb = () => closeRef.current(id);
      closeCallbacks.current.set(id, cb);
    }
    return cb;
  };

  // Drop callback entries for closed tabs to avoid unbounded growth.
  useEffect(() => {
    const live = new Set(editors.map((t) => t.id));
    for (const id of refCallbacks.current.keys()) {
      if (!live.has(id)) refCallbacks.current.delete(id);
    }
    for (const id of dirtyCallbacks.current.keys()) {
      if (!live.has(id)) dirtyCallbacks.current.delete(id);
    }
    for (const id of closeCallbacks.current.keys()) {
      if (!live.has(id)) closeCallbacks.current.delete(id);
    }
    for (const id of contentCallbacks.current.keys()) {
      if (!live.has(id)) contentCallbacks.current.delete(id);
    }
    setDraftContents((current) => {
      const next = new Map([...current].filter(([id]) => live.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [editors]);

  useEffect(() => {
    const cleanups: (() => void)[] = [];
    const observers: MutationObserver[] = [];
    const bindRoot = (root: HTMLDivElement) => {
      let cleanup: (() => void) | undefined;
      const bind = () => {
        if (cleanup) return;
        const editorScroller = root.querySelector<HTMLElement>(".cm-scroller");
        const previewScroller = root.querySelector<HTMLElement>("[data-markdown-preview-scroll]");
        if (!editorScroller || !previewScroller) return;

        let syncing = false;
        const syncScroll = (source: HTMLElement, target: HTMLElement) => {
          if (syncing) return;
          const sourceMax = Math.max(0, source.scrollHeight - source.clientHeight);
          const targetMax = Math.max(0, target.scrollHeight - target.clientHeight);
          const ratio = sourceMax > 0 ? source.scrollTop / sourceMax : 0;
          syncing = true;
          target.scrollTop = ratio * targetMax;
          requestAnimationFrame(() => {
            syncing = false;
          });
        };
        const onEditorScroll = () => syncScroll(editorScroller, previewScroller);
        const onPreviewScroll = () => syncScroll(previewScroller, editorScroller);
        editorScroller.addEventListener("scroll", onEditorScroll, { passive: true });
        previewScroller.addEventListener("scroll", onPreviewScroll, { passive: true });
        cleanup = () => {
          editorScroller.removeEventListener("scroll", onEditorScroll);
          previewScroller.removeEventListener("scroll", onPreviewScroll);
        };
        cleanups.push(cleanup);
      };
      bind();
      const observer = new MutationObserver(bind);
      observer.observe(root, { childList: true, subtree: true });
      observers.push(observer);
    };
    for (const root of splitRoots.current.values()) bindRoot(root);
    return () => {
      observers.forEach((observer) => observer.disconnect());
      cleanups.forEach((cleanup) => {
        cleanup();
      });
    };
  })

  if (editors.length === 0) return null;
  return (
    <div className="relative h-full w-full">
      {editors.map((t) => {
        const visible = t.id === activeId;
        const markdown = isMarkdownPath(t.path);
        const split =
          markdown &&
          t.kind === "editor" &&
          (t.markdownSplit === true || splitIds.has(t.id));
        const dirty = t.kind === "editor" && t.dirty;
        const setMode = (mode: "rendered" | "raw" | "split") => {
          if (mode === "split") {
            if (!dirty) {
              setSplitIds((current) => new Set(current).add(t.id));
              if (t.kind === "markdown") onSetMarkdownView(t.id, "raw");
              onSetMarkdownSplit(t.id, true);
            }
            return;
          }
          if (split) {
            setSplitIds((current) => {
              const next = new Set(current);
              next.delete(t.id);
              return next;
            });
            onSetMarkdownSplit(t.id, false);
          }
          onSetMarkdownView(t.id, mode);
        };
        return (
          <div
            key={t.id}
            className={cn(
              "absolute inset-0",
              !visible && "invisible pointer-events-none",
            )}
            aria-hidden={!visible}
          >
            <div
              ref={(element) => {
                if (element) splitRoots.current.set(t.id, element);
                else splitRoots.current.delete(t.id);
              }}
              className="relative h-full overflow-hidden bg-background"
            >
              {markdown && (
                <MarkdownViewToggle
                  mode={
                    split ? "split" : t.kind === "markdown" ? "rendered" : "raw"
                  }
                  onChange={setMode}
                  showSplit
                  splitDisabled={dirty}
                  splitHint="保存文件后才能开启分栏"
                  renderedDisabled={dirty}
                  renderedHint="保存文件后才能切换到视图"
                />
              )}
              <div className="relative h-full overflow-hidden">
                <div
                  className={cn(
                    "h-full",
                    t.kind === "markdown" && "invisible pointer-events-none",
                  )}
                  style={{ width: split ? "50%" : "100%" }}
                >
                  <EditorPane
                    ref={getRefCallback(t.id)}
                    path={t.path}
                    overrideLanguage={
                      t.kind === "editor" ? t.overrideLanguage : undefined
                    }
                    onDirtyChange={getDirtyCallback(t.id)}
                    onContentChange={
                      markdown ? getContentCallback(t.id) : undefined
                    }
                    onClose={getCloseCallback(t.id)}
                  />
                </div>
                {(split || t.kind === "markdown") && (
                  <div
                    className="absolute inset-y-0 right-0 overflow-hidden"
                    data-markdown-preview-pane
                    style={{ width: split ? "50%" : "100%" }}
                  >
                    <MarkdownPreviewPaneLazy
                      path={t.path}
                      visible={visible}
                      content={
                        draftContents.has(t.id)
                          ? draftContents.get(t.id)
                          : undefined
                      }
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
