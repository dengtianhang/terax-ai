import { useI18n } from "@/lib/i18n/useI18n";
import { MarkdownPreviewPaneLazy } from "@/modules/markdown/MarkdownPreviewPaneLazy";
import type { MarkdownBufferState } from "@/modules/markdown/markdownSplitState";
import { connectMarkdownSplitScroll } from "@/modules/markdown/markdownSplitScroll";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { EditorPane, type EditorPaneHandle } from "./EditorPane";
import { clampDiffSplitRatio, diffSplitRatioFromPointer, MAX_DIFF_SPLIT_RATIO, MIN_DIFF_SPLIT_RATIO } from "./lib/diffSplitRatio";

type Props = {
  path: string;
  projectRoot?: string | null;
  overrideLanguage?: string | null;
  split: boolean;
  rendered?: boolean;
  visible: boolean;
  registerHandle: (handle: EditorPaneHandle | null) => void;
  onDirtyChange: (dirty: boolean) => void;
  onClose: () => void;
};

export function MarkdownSplitEditor({
  path,
  projectRoot,
  overrideLanguage,
  split,
  rendered = false,
  visible,
  registerHandle,
  onDirtyChange,
  onClose,
}: Props) {
  const { t } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(50);
  const editorRef = useRef<EditorPaneHandle | null>(null);
  const [editorElement, setEditorElement] = useState<HTMLElement | null>(null);
  const [previewElement, setPreviewElement] = useState<HTMLElement | null>(
    null,
  );
  const progress = useRef(0);
  useLayoutEffect(() => {
    if (split && visible && editorElement && previewElement)
      return connectMarkdownSplitScroll(
        editorElement,
        previewElement,
        progress,
      );
  }, [split, visible, editorElement, previewElement]);
  const [buffer, setBuffer] = useState<MarkdownBufferState>({
    status: "loading",
  });
  const latest = useRef(buffer);
  const active = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  const cancel = useCallback(() => {
    generation.current++;
    clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  const publish = useCallback((state: MarkdownBufferState) => {
    latest.current = state;
    setBuffer(state);
  }, []);
  const receive = useCallback(
    (state: MarkdownBufferState) => {
      if (!active.current) return;
      cancel();
      if (state.status !== "ready" || latest.current.status !== "ready") {
        publish(state);
        return;
      }
      const version = generation.current;
      timer.current = setTimeout(() => {
        if (active.current && generation.current === version) publish(state);
      }, 150);
    },
    [cancel, publish],
  );
  const attachEditor = useCallback(
    (handle: EditorPaneHandle | null) => {
      editorRef.current = handle;
      registerHandle(handle);
    },
    [registerHandle],
  );

  useLayoutEffect(() => {
    active.current = split && visible;
    cancel();
    if (active.current)
      publish(editorRef.current?.getBufferState() ?? { status: "loading" });
    return () => {
      active.current = false;
      cancel();
    };
  }, [split, visible, cancel, publish]);

  return (
    <div ref={container} className="relative h-full overflow-hidden">
      <div
        className="h-full"
        style={{
          width: split ? `${width}%` : "100%",
          display: rendered ? "none" : undefined,
        }}
      >
        <EditorPane
          ref={attachEditor}
          path={path}
          projectRoot={projectRoot}
          active={visible && !rendered}
          overrideLanguage={overrideLanguage}
          onDirtyChange={onDirtyChange}
          onClose={onClose}
          onBufferStateChange={split && visible ? receive : undefined}
          onScrollElement={split && visible ? setEditorElement : undefined}
        />
      </div>
      {(split || rendered) && (
        <div
          className={
            rendered
              ? "absolute inset-0 overflow-hidden"
              : "absolute inset-y-0 right-0 overflow-hidden border-l border-border/60"
          }
          style={rendered ? undefined : { left: `${width}%` }}
        >
          <MarkdownPreviewPaneLazy
            path={path}
            visible={visible}
            buffer={split ? buffer : undefined}
            onSetView={() => undefined}
            showViewToggle={false}
            onScrollElement={split && visible ? setPreviewElement : undefined}
          />
        </div>
      )}
      {split && !rendered && (
        <hr tabIndex={0} aria-orientation="vertical" aria-label={t("markdown.resizeSplit")}
          aria-valuemin={MIN_DIFF_SPLIT_RATIO} aria-valuemax={MAX_DIFF_SPLIT_RATIO} aria-valuenow={Math.round(width)}
          className="absolute inset-y-0 z-10 m-0 h-full w-3 -translate-x-1/2 cursor-col-resize touch-none border-0 hover:bg-ring/20 focus-visible:bg-ring/20 focus-visible:outline-ring"
          style={{ left: `${width}%` }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            event.preventDefault();
          }}
          onPointerMove={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const rect = container.current?.getBoundingClientRect();
            if (rect?.width) setWidth(diffSplitRatioFromPointer(event.clientX, rect.left, rect.width));
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            const delta = event.key === "ArrowLeft" ? -5 : 5;
            setWidth((current) => clampDiffSplitRatio(current + delta));
            event.preventDefault();
          }}
        />
      )}
    </div>
  );
}
