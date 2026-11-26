import { afterEach, describe, expect, it, vi } from "vitest";
import { setImmediate } from "node:timers";
import { mountHook } from "@/test/nullHookHost";
import { useSidebarPanel, shouldPersistSidebarWidth } from "./useSidebarPanel";
import { SidebarRail } from "./SidebarRail";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
afterEach(async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
});
it.each(["search", "source-control", "explorer", "invalid"])(
  "持久化视图%s只接受三种合法值",
  (value) => {
    const h = mountHook(useSidebarPanel);
    window.localStorage = {
      getItem: (key: string) => (key === "terax.sidebar.view" ? value : null),
      setItem: vi.fn(),
    } as unknown as Storage;
    try {
      h.render({ current: null });
      expect(h.value().sidebarView).toBe(
        value === "invalid" ? "explorer" : value,
      );
    } finally {
      h.unmount();
    }
  },
);
it("旧文件名动作打开Files后在ref就绪消费，不调用search侧栏", () => {
  const h = mountHook(useSidebarPanel);
  window.localStorage = {
    getItem: (key: string) => (key === "terax.sidebar.view" ? "search" : null),
    setItem: vi.fn(),
  } as unknown as Storage;
  const focusSearch = vi.fn();
  const explorerRef = {
    current: { focus: vi.fn(), isFocused: () => false, focusSearch },
  };
  try {
    h.render(explorerRef);
    const open = (h.value() as unknown as { openExplorerSearch?: () => void })
      .openExplorerSearch;
    expect(open).toBeTypeOf("function");
    flushSync(() => open?.());
    expect(h.value().sidebarView).toBe("explorer");
    expect(focusSearch).toHaveBeenCalledOnce();
  } finally {
    h.unmount();
  }
});
it("rail 默认以简体中文提供三个独立可读入口", () => {
  const out = renderToStaticMarkup(
    createElement(SidebarRail, {
      activeView: "explorer",
      changedCount: 0,
      onSelectView: () => {},
    }),
  );
  expect(out).toContain('aria-label="文件"');
  expect(out).toContain('aria-label="Git"');
  expect(out).toContain('aria-label="搜索"');
});

describe("shouldPersistSidebarWidth", () => {
  it("only persists a positive width from direct user interaction", () => {
    expect(shouldPersistSidebarWidth(320, true)).toBe(true);
    expect(shouldPersistSidebarWidth(320, false)).toBe(false);
    expect(shouldPersistSidebarWidth(0, true)).toBe(false);
  });
});
