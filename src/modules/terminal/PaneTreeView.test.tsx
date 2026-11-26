import {
  Children,
  isValidElement,
  type ComponentProps,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";
import { assert, describe, expect, it, vi } from "vitest";
import { PaneTreeView } from "./PaneTreeView";
import type { PaneNode } from "./lib/panes";

vi.mock("./TerminalPane", () => ({ TerminalPane: () => null }));
vi.mock("@/lib/i18n/useI18n", () => ({ useI18n: () => ({ t: () => "Close pane" }) }));

type ElementProps = HTMLAttributes<HTMLElement> & {
  children?: ReactNode;
  "data-pane-leaf"?: number;
  "data-pane-close"?: string;
  type?: string;
};
type Element = ReactElement<ElementProps>;

// 仅展开真实 PaneTreeView 元素，不挂载终端或模拟 DOM。
function elements(node: ReactNode): Element[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<ElementProps>(child)) return [];
    if (child.type === PaneTreeView) {
      return elements(
        PaneTreeView(child.props as ComponentProps<typeof PaneTreeView>),
      );
    }
    return [child, ...elements(child.props.children)];
  });
}

const nested: PaneNode = {
  kind: "split",
  id: 100,
  dir: "row",
  children: [
    { kind: "leaf", id: 11 },
    {
      kind: "split",
      id: 101,
      dir: "col",
      children: [
        { kind: "leaf", id: 22 },
        { kind: "leaf", id: 33 },
      ],
    },
  ],
};

function tree(node: PaneNode, canClosePane = true) {
  const onClosePane = vi.fn();
  const onFocusLeaf = vi.fn();
  const props = {
    node,
    canClosePane,
    onClosePane,
    onFocusLeaf,
    activeLeafId: 11,
    tabVisible: true,
    blocks: false,
    getBundle: () => ({
      setRef: vi.fn(),
      onSearchReady: vi.fn(),
      onCwd: vi.fn(),
      onExit: vi.fn(),
    }),
  };
  return { nodes: elements(PaneTreeView(props)), onClosePane, onFocusLeaf };
}

function button(nodes: Element[]) {
  const result = nodes.find((node) => node.type === "button");
  assert(result, "分屏应提供关闭按钮");
  return result;
}

function event(onCloseButton: boolean) {
  return {
    target: {
      closest: vi.fn((selector: string) =>
        onCloseButton && selector === "[data-pane-close]" ? {} : null,
      ),
    },
    stopPropagation: vi.fn(),
    preventDefault: vi.fn(),
  };
}

describe("PaneTreeView 关闭入口", () => {
  it("为嵌套 row/col 的每个 leaf 关闭自身稳定 ID", () => {
    const { nodes, onClosePane } = tree(nested);
    const buttons = nodes.filter((node) => node.type === "button");
    expect(buttons).toHaveLength(3);
    for (const close of buttons) {
      const click = event(true);
      close.props.onClick?.(click as never);
      expect(click.stopPropagation).toHaveBeenCalledOnce();
    }
    expect(onClosePane.mock.calls).toEqual([[11], [22], [33]]);
  });

  it("关闭条件为 false 时单 leaf 和递归子树都不显示按钮", () => {
    for (const node of [{ kind: "leaf", id: 11 } as const, nested]) {
      expect(
        tree(node, false).nodes.filter((item) => item.type === "button"),
      ).toHaveLength(0);
    }
  });

  it("原生按钮具有无障碍名称及 hover/键盘焦点可见样式", () => {
    const close = button(tree({ kind: "leaf", id: 22 }).nodes);
    expect(close.props.type).toBe("button");
    expect(close.props["data-pane-close"]).toBe("");
    expect(close.props["aria-label"]).toBe("Close pane");
    expect(close.props.title).toBe("Close pane");
    expect(close.props.className).toContain("group-hover:opacity-100");
    expect(close.props.className).toContain("focus-visible:opacity-100");
    expect(close.props.className).toContain("focus-visible:ring-1");
  });

  it("非活动 leaf 的鼠标关闭阻止默认抢焦点且不激活该 leaf", () => {
    const { nodes, onFocusLeaf, onClosePane } = tree({ kind: "leaf", id: 22 });
    const pane = nodes.find((node) => node.props["data-pane-leaf"] === 22);
    assert(pane);
    const close = button(nodes);
    const mouse = event(true);
    pane.props.onMouseDownCapture?.(mouse as never);
    close.props.onMouseDown?.(mouse as never);
    pane.props.onFocus?.(event(true) as never);
    close.props.onClick?.(event(true) as never);
    expect(mouse.preventDefault).toHaveBeenCalledOnce();
    expect(mouse.stopPropagation).toHaveBeenCalledOnce();
    expect(onFocusLeaf).not.toHaveBeenCalled();
    expect(onClosePane).toHaveBeenCalledExactlyOnceWith(22);
  });

  it("普通终端区域的鼠标和焦点仍激活非活动 leaf", () => {
    const { nodes, onFocusLeaf } = tree({ kind: "leaf", id: 22 });
    const pane = nodes.find((node) => node.props["data-pane-leaf"] === 22);
    assert(pane);
    pane.props.onMouseDownCapture?.(event(false) as never);
    pane.props.onFocus?.(event(false) as never);
    expect(onFocusLeaf.mock.calls).toEqual([[22], [22]]);
  });

  it.each(["Enter", " "])(
    "隔离 %j 的 keydown/keyup，保留原生默认 click 且仅关闭一次",
    (key) => {
      const { nodes, onClosePane } = tree({ kind: "leaf", id: 22 });
      const close = button(nodes);
      for (const handler of [close.props.onKeyDown, close.props.onKeyUp]) {
        const keyboard = { ...event(true), key };
        expect(handler).toBeTypeOf("function");
        handler?.(keyboard as never);
        expect(keyboard.stopPropagation).toHaveBeenCalledOnce();
        expect(keyboard.preventDefault).not.toHaveBeenCalled();
      }
      expect(onClosePane).not.toHaveBeenCalled();
      close.props.onClick?.(event(true) as never);
      expect(onClosePane).toHaveBeenCalledExactlyOnceWith(22);
    },
  );
});
