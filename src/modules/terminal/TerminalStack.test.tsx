import { readFileSync } from "node:fs";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceSurface } from "@/app/components/WorkspaceSurface";
import type { TerminalTab } from "@/modules/tabs/lib/useTabs";
import type { PaneTreeView } from "./PaneTreeView";
import { TerminalStack } from "./TerminalStack";

const paneProps = vi.hoisted(() => [] as ComponentProps<typeof PaneTreeView>[]);
vi.mock("./PaneTreeView", () => ({
  PaneTreeView: (props: ComponentProps<typeof PaneTreeView>) => {
    paneProps.push(props);
    return null;
  },
}));
vi.mock("@/modules/terminal", async () => import("./TerminalStack"));
vi.mock("@/modules/editor", () => ({
  EditorStack: () => null,
  AiDiffStack: () => null,
  GitDiffStack: () => null,
}));
vi.mock("@/modules/git-history", () => ({ GitHistoryStack: () => null }));
vi.mock("@/modules/markdown", () => ({ MarkdownStack: () => null }));
vi.mock("@/modules/preview", () => ({ PreviewStack: () => null }));

const single: TerminalTab = {
  id: 1,
  spaceId: "s",
  kind: "terminal",
  title: "shell",
  activeLeafId: 11,
  paneTree: { kind: "leaf", id: 11 },
};
const split: TerminalTab = {
  id: 2,
  spaceId: "s",
  kind: "terminal",
  title: "split",
  activeLeafId: 22,
  paneTree: {
    kind: "split",
    id: 100,
    dir: "row",
    children: [
      { kind: "leaf", id: 22 },
      {
        kind: "split",
        id: 101,
        dir: "col",
        children: [
          { kind: "leaf", id: 33 },
          { kind: "leaf", id: 44 },
        ],
      },
    ],
  },
};

function stackProps() {
  return {
    tabs: [single, split],
    activeId: 2,
    registerHandle: vi.fn(),
    onSearchReady: vi.fn(),
    onCwd: vi.fn(),
    onExit: vi.fn(),
    onFocusLeaf: vi.fn(),
    onClosePane: vi.fn(),
  };
}

beforeEach(() => {
  paneProps.length = 0;
});

describe("终端关闭回调接线", () => {
  it("App 的 capture 快捷键策略显式排除关闭按钮（源码契约辅助检查）", () => {
    const source = readFileSync(
      new URL("../../app/App.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toMatch(
      /const shortcutsDisabled = useCallback\(\s*\(id: ShortcutId, e: KeyboardEvent\) => \{\s*if \(\(e.target as Element \| null\)\?\.closest\("\[data-pane-close\]"\)\) return true;/,
    );
  });

  it("TerminalStack 按整个标签页的 leaf 数决定关闭入口并传递原回调", () => {
    const props = stackProps();
    renderToStaticMarkup(<TerminalStack {...props} />);
    expect(paneProps.map((pane) => pane.canClosePane)).toEqual([false, true]);
    expect(paneProps.map((pane) => pane.node)).toEqual([
      single.paneTree,
      split.paneTree,
    ]);
    expect(paneProps[1].onClosePane).toBe(props.onClosePane);
    paneProps[1].onClosePane(44);
    expect(props.onClosePane).toHaveBeenCalledExactlyOnceWith(44);
    expect(props.onExit).not.toHaveBeenCalled();
    paneProps[1].onFocusLeaf(33);
    expect(props.onFocusLeaf).toHaveBeenCalledExactlyOnceWith(2, 33);
  });

  it("WorkspaceSurface 将明确关闭回调传到真实 TerminalStack，不混用自然退出", () => {
    const props = stackProps();
    renderToStaticMarkup(
      <WorkspaceSurface
        tabs={props.tabs}
        activeId={2}
        activeTab={split}
        registerTerminalHandle={props.registerHandle}
        onSearchReady={props.onSearchReady}
        onCwd={props.onCwd}
        onExit={props.onExit}
        onFocusLeaf={props.onFocusLeaf}
        onClosePane={props.onClosePane}
        registerEditorHandle={vi.fn()}
        onEditorDirtyChange={vi.fn()}
        onEditorCloseTab={vi.fn()}
        registerPreviewHandle={vi.fn()}
        onPreviewUrlChange={vi.fn()}
        onAiDiffAccept={vi.fn()}
        onAiDiffReject={vi.fn()}
        onOpenCommitFile={vi.fn()}
        onGitHistorySearchHandle={vi.fn()}
        onSetMarkdownView={vi.fn()}
        onSetMarkdownSplit={vi.fn()}
      />,
    );
    expect(paneProps[1].onClosePane).toBe(props.onClosePane);
    paneProps[1].onClosePane(33);
    expect(props.onClosePane).toHaveBeenCalledExactlyOnceWith(33);
    expect(props.onExit).not.toHaveBeenCalled();
  });
});
