import { lazy, Suspense } from "react";
import type { ComponentProps } from "react";
import type { MarkdownPreviewPane as MarkdownPreviewPaneType } from "./MarkdownPreviewPane";

const MarkdownPreviewPaneInner = lazy(() =>
  import("./MarkdownPreviewPane").then((module) => ({
    default: module.MarkdownPreviewPane,
  })),
);

type Props = ComponentProps<typeof MarkdownPreviewPaneType>;

export function MarkdownPreviewPaneLazy(props: Props) {
  return (
    <Suspense fallback={null}>
      <MarkdownPreviewPaneInner {...props} />
    </Suspense>
  );
}
