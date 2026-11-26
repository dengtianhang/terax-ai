import { MergeView } from "@codemirror/merge";
import { EditorState, type Extension } from "@codemirror/state";
import { lineNumbers } from "@codemirror/view";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import {
  clampDiffSplitRatio,
  diffSplitRatioFromPointer,
  MAX_DIFF_SPLIT_RATIO,
  MIN_DIFF_SPLIT_RATIO,
} from "./lib/diffSplitRatio";
import type { DiffChunkChange } from "./lib/restoreDiffChunk";
import "./gitDiff.css";

let splitRatio = 50;

export function SplitGitDiffEditor({
  original,
  modified,
  extensions,
  mergeRef,
  resizeLabel,
  restoreLabel,
  onRestore,
  busy,
}: {
  original: string;
  modified: string;
  extensions: Extension;
  mergeRef: RefObject<MergeView | null>;
  resizeLabel: string;
  restoreLabel: string;
  onRestore?: (change: DiffChunkChange) => void;
  busy: boolean;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef(onRestore);
  const allowRestore = onRestore !== undefined;
  useLayoutEffect(() => {
    restoreRef.current = onRestore;
  }, [onRestore]);

  useEffect(() => {
    const parent = parentRef.current;
    if (!parent) return;
    const restore = EditorState.changeFilter.of((transaction) => {
      if (!transaction.docChanged) return true;
      if (transaction.isUserEvent("revert")) {
        transaction.changes.iterChanges((from, to, _start, _end, inserted) => {
          queueMicrotask(() => {
            if (mergeRef.current === merge)
              restoreRef.current?.({ from, to, insert: inserted.toString() });
          });
        });
      }
      return false;
    });
    const merge = new MergeView({
      a: { doc: original, extensions: [extensions, lineNumbers()] },
      b: { doc: modified, extensions: [extensions, lineNumbers(), restore] },
      parent,
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 6 },
      revertControls: allowRestore ? "a-to-b" : undefined,
      renderRevertControl: () => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "→";
        button.className = "terax-diff-restore";
        button.title = restoreLabel;
        button.setAttribute("aria-label", restoreLabel);
        // MergeView handles mouse-down. A keyboard or assistive click has no mouse-down.
        button.onclick = (event) => {
          if (event.detail === 0)
            button.dispatchEvent(
              new MouseEvent("mousedown", { bubbles: true }),
            );
        };
        return button;
      },
    });
    mergeRef.current = merge;
    const editors = merge.dom.querySelector<HTMLDivElement>(
      ".cm-mergeViewEditors",
    );
    if (!editors)
      return () => {
        mergeRef.current = null;
        merge.destroy();
      };
    const separator =
      editors.querySelector<HTMLElement>(".cm-merge-revert") ??
      document.createElement("div");
    if (!separator.parentElement)
      editors.insertBefore(separator, editors.lastElementChild);
    separator.classList.add("terax-diff-separator");
    separator.tabIndex = 0;
    separator.setAttribute("role", "separator");
    separator.setAttribute("aria-orientation", "vertical");
    separator.setAttribute("aria-label", resizeLabel);
    separator.setAttribute("aria-valuemin", String(MIN_DIFF_SPLIT_RATIO));
    separator.setAttribute("aria-valuemax", String(MAX_DIFF_SPLIT_RATIO));

    const resize = (value: number) => {
      splitRatio = clampDiffSplitRatio(value);
      editors.style.gridTemplateColumns = `minmax(0, ${splitRatio}fr) 26px minmax(0, ${100 - splitRatio}fr)`;
      separator.setAttribute("aria-valuenow", String(Math.round(splitRatio)));
      merge.a.requestMeasure();
      merge.b.requestMeasure();
    };
    separator.onpointerdown = (event) => {
      if (event.button !== 0 || event.target !== separator) return;
      separator.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    separator.onpointermove = (event) => {
      if (!separator.hasPointerCapture(event.pointerId)) return;
      const bounds = editors.getBoundingClientRect();
      resize(
        diffSplitRatioFromPointer(
          event.clientX - 13,
          bounds.left,
          Math.max(1, bounds.width - 26),
        ),
      );
    };
    separator.onkeydown = (event) => {
      if (
        event.target !== separator ||
        (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
      )
        return;
      resize(splitRatio + (event.key === "ArrowLeft" ? -5 : 5));
      event.preventDefault();
    };
    resize(splitRatio);

    return () => {
      mergeRef.current = null;
      merge.destroy();
    };
  }, [
    allowRestore,
    extensions,
    mergeRef,
    modified,
    original,
    resizeLabel,
    restoreLabel,
  ]);

  return (
    <div
      ref={parentRef}
      className="terax-split-diff h-full min-w-0 overflow-hidden"
      aria-busy={busy}
    />
  );
}
