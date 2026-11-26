import { cn } from "@/lib/utils";
import type { MarkdownTab, Tab } from "@/modules/tabs";
import { MarkdownPreviewPane } from "./MarkdownPreviewPane";

type Props = {
  tabs: Tab[];
  activeId: number;
  onSetMarkdownView: (id: number, mode: "rendered" | "raw") => void;
  onSetMarkdownSplit: (id: number, enabled: boolean) => void;
};

export function MarkdownStack({
  tabs,
  activeId,
  onSetMarkdownView,
  onSetMarkdownSplit,
}: Props) {
  const markdowns = tabs.filter(
    (tab): tab is MarkdownTab => tab.kind === "markdown" && !tab.cold,
  );
  if (markdowns.length === 0) return null;
  return (
    <div className="relative h-full w-full">
      {markdowns.map((tab) => {
        const visible = tab.id === activeId;
        return (
          <div
            key={tab.id}
            className={cn(
              "absolute inset-0",
              !visible && "invisible pointer-events-none",
            )}
            aria-hidden={!visible}
          >
            <MarkdownPreviewPane
              path={tab.path}
              visible={visible}
              showSplit
              onSetView={(mode) => {
                if (mode === "split") {
                  onSetMarkdownView(tab.id, "raw");
                  onSetMarkdownSplit(tab.id, true);
                } else {
                  onSetMarkdownView(tab.id, mode);
                }
              }}
            />
          </div>
        );
      })}
    </div>
  );
}
