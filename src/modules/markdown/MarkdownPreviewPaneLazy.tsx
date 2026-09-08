import { lazy, Suspense } from "react";
import { cn } from "@/lib/utils";

type Props = {
  path: string;
  visible: boolean;
  content?: string;
  onSetView: (mode: "rendered" | "raw") => void;
  showViewToggle?: boolean;
};

const MarkdownPreviewPaneInner = lazy(() =>
  import("./MarkdownPreviewPane").then((module) => ({ default: module.MarkdownPreviewPane })),
);

export function MarkdownPreviewPaneLazy(props: Props) {
  return (
    <Suspense fallback={<div className={cn("flex h-full items-center justify-center text-xs text-muted-foreground", !props.visible && "pointer-events-none")}>正在加载视图…</div>}>
      <MarkdownPreviewPaneInner {...props} />
    </Suspense>
  );
}
