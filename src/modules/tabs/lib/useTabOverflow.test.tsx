import { mountHook } from "@/test/nullHookHost";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeSizes, ScrollElement } from "../TabBar.testHarness";
import { tabOverflowState, useTabOverflow } from "./useTabOverflow";
import type { Tab } from "./useTabs";

const none = { overflow: false, canScrollLeft: false, canScrollRight: false };
const start = { overflow: true, canScrollLeft: false, canScrollRight: true };
const middle = { overflow: true, canScrollLeft: true, canScrollRight: true };
const end = { overflow: true, canScrollLeft: true, canScrollRight: false };
const cleanups: (() => void)[] = [];
let observers: ReturnType<typeof observeSizes>;
beforeEach(() => {
  observers = observeSizes();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  act(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
});

function setup() {
  const frame = new ScrollElement();
  const viewport = new ScrollElement();
  viewport.clientWidth = 252;
  const content = new ScrollElement();
  const refs = [frame, viewport, content].map((el) => ({
    current: el as unknown as HTMLDivElement,
  }));
  let renders = 0;
  const host = mountHook(
    ({ tabs, compact }: { tabs: readonly Tab[]; compact?: boolean }) => {
      renders++;
      return useTabOverflow(refs[0], refs[1], refs[2], tabs, compact);
    },
  );
  const tabs: Tab[] = [
    {
      id: 1,
      kind: "markdown",
      title: "one.md",
      path: "/one.md",
      spaceId: "one",
    },
    {
      id: 2,
      kind: "markdown",
      title: "two.md",
      path: "/two.md",
      spaceId: "one",
    },
  ];
  const render = (input: { tabs: readonly Tab[]; compact?: boolean }) =>
    act(() => {
      host.render(input);
    });
  const unmount = () => act(() => host.unmount());
  render({ tabs });
  cleanups.push(unmount);
  return {
    ...host,
    render,
    unmount,
    frame,
    viewport,
    content,
    tabs,
    renders: () => renders,
  };
}
function flags(value: ReturnType<typeof useTabOverflow>) {
  return {
    overflow: value.overflow,
    canScrollLeft: value.canScrollLeft,
    canScrollRight: value.canScrollRight,
  };
}

describe("tabOverflowState", () => {
  it.each([
    [300, 300, 300, 0, none],
    [300, 600, 252, 0, start],
    [300, 600, 252, 100, middle],
    [300, 600, 252, 347.5, end],
    [300, 600, 252, -20, start],
    [300, 600, 252, 900, end],
    [300, 301, 252, 0, start],
    [300, 301.5, 252, 0, start],
    [300, 600, 252, 0.5, start],
  ])(
    "按可用宽度%s/内容%s/viewport%s/位置%s判断",
    (availableWidth, contentWidth, viewportWidth, scrollLeft, expected) => {
      expect(
        tabOverflowState({
          availableWidth: availableWidth as number,
          contentWidth: contentWidth as number,
          viewportWidth: viewportWidth as number,
          scrollLeft: scrollLeft as number,
        }),
      ).toEqual(expected);
    },
  );

  it("按钮扣减viewport不能反过来改变显示资格", () => {
    for (let cycle = 0; cycle < 3; cycle++) {
      expect(
        tabOverflowState({
          availableWidth: 300,
          contentWidth: 300,
          viewportWidth: 252,
          scrollLeft: 0,
        }),
      ).toEqual(none);
      expect(
        tabOverflowState({
          availableWidth: 300,
          contentWidth: 301.5,
          viewportWidth: 300,
          scrollLeft: 0,
        }),
      ).toEqual(start);
      expect(
        tabOverflowState({
          availableWidth: 300,
          contentWidth: 301.5,
          viewportWidth: 252,
          scrollLeft: 0,
        }),
      ).toEqual(start);
    }
  });
});

describe("真实useTabOverflow生命周期", () => {
  it("初始测量、scroll和resize同步边界", () => {
    const h = setup();
    expect(flags(h.value())).toEqual(start);
    h.viewport.scrollLeft = 100;
    act(() => h.viewport.dispatchEvent(new Event("scroll")));
    expect(flags(h.value())).toEqual(middle);
    h.viewport.scrollLeft = 347.5;
    act(() => observers[0].callback());
    expect(flags(h.value())).toEqual(end);
    h.frame.clientWidth = 600;
    act(() => observers[0].callback());
    expect(flags(h.value())).toEqual(none);
    expect(observers[0].observe.mock.calls.flat()).toEqual([
      h.frame,
      h.viewport,
      h.content,
    ]);
  });

  it("同metrics没有额外render且卸载释放监听器并忽略迟到通知", () => {
    const h = setup();
    expect(flags(h.value())).toEqual(start);
    const remove = vi.spyOn(h.viewport, "removeEventListener");
    act(() => h.viewport.dispatchEvent(new Event("scroll")));
    const stable = h.renders();
    act(() => {
      observers[0].callback();
      h.viewport.dispatchEvent(new Event("scroll"));
    });
    expect(h.renders()).toBe(stable);
    h.unmount();
    cleanups.pop();
    expect(remove).toHaveBeenCalledWith("scroll", expect.any(Function));
    expect(observers[0].disconnect).toHaveBeenCalledOnce();
    h.content.scrollWidth = 10;
    act(() => {
      observers[0].callback();
      h.viewport.dispatchEvent(new Event("scroll"));
    });
    expect(h.renders()).toBe(stable);
  });

  it("compact与标签增删重排及仅标题改变触发重测", () => {
    const h = setup();
    expect(flags(h.value())).toEqual(start);
    const changes = [
      { tabs: h.tabs, compact: true },
      { tabs: [...h.tabs, { ...h.tabs[0], id: 3 }] },
      { tabs: [h.tabs[1]] },
      { tabs: [h.tabs[1], h.tabs[0]] },
      {
        tabs: h.tabs.map((tab) => ({ ...tab, title: `${tab.title} renamed` })),
      },
    ];
    for (const change of changes) {
      h.content.scrollWidth = 300;
      h.render(change);
      expect(flags(h.value())).toEqual(none);
      h.content.scrollWidth = 600;
      act(() => observers[0].callback());
      expect(flags(h.value())).toEqual(start);
    }
  });

  it("只以真实viewport页宽滚动，禁用方向与零宽不产生滚动", () => {
    const h = setup();
    act(() => h.value().scroll(-1));
    expect(h.viewport.scrollBy).not.toHaveBeenCalled();
    act(() => h.value().scroll(1));
    expect(h.viewport.scrollBy).toHaveBeenLastCalledWith({
      left: 252,
      behavior: "auto",
    });
    h.viewport.scrollLeft = 100;
    act(() => h.viewport.dispatchEvent(new Event("scroll")));
    act(() => h.value().scroll(-1));
    expect(h.viewport.scrollBy).toHaveBeenLastCalledWith({
      left: -252,
      behavior: "auto",
    });
    h.viewport.scrollLeft = 348;
    act(() => h.viewport.dispatchEvent(new Event("scroll")));
    const count = h.viewport.scrollBy.mock.calls.length;
    act(() => h.value().scroll(1));
    h.viewport.clientWidth = 0;
    act(() => h.value().scroll(-1));
    expect(h.viewport.scrollBy).toHaveBeenCalledTimes(count);
  });
});
