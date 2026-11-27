import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AgentLauncherPanel } from "@/modules/agents/components/AgentLauncherPanel";
import { mountHook } from "@/test/nullHookHost";
import { act, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabBar } from "./TabBar";
import {
  elements,
  invoke,
  observeSizes,
  pointer,
  required,
  ScrollElement,
} from "./TabBar.testHarness";
import { NewTabMenu } from "./NewTabMenu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
} from "@/components/ui/context-menu";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { fileTab, deferred } from "./TabBar.fileActions.testHarness";

const fileApi = vi.hoisted(() => ({
  invoke: vi.fn(),
  reveal: vi.fn(),
  native: vi.fn(),
  browser: vi.fn(),
  error: vi.fn(),
  desktop: true,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: fileApi.invoke,
  isTauri: () => fileApi.desktop,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({
  revealItemInDir: fileApi.reveal,
}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: fileApi.native,
}));
vi.mock("sonner", () => ({ toast: { error: fileApi.error } }));
vi.mock("@/modules/settings/store", async (original) => ({
  ...(await original<object>()),
  setLastWslDistro: vi.fn(),
}));
vi.mock("@/lib/platform", async (original) => ({
  ...(await original<object>()),
  IS_MAC: false,
  IS_WINDOWS: true,
}));

vi.mock("@/modules/terminal", () => ({
  leafIds: () => [],
  ptyIdForLeaf: () => null,
  useAgentActivityStore: () => ({ state: "idle" }),
}));
vi.mock("@/modules/agents/lib/agentIcon", () => ({ AgentIcon: () => null }));
vi.mock("@/modules/explorer/FileIcon", () => ({ FileIcon: () => null }));
vi.mock("@/modules/agents/components/AgentLauncherPanel", () => ({
  AgentLauncherPanel: () => null,
}));

const spaceMutations = [
  vi.spyOn(useSpaces.getState(), "setActive"),
  vi.spyOn(useSpaces.getState(), "setRoot"),
  vi.spyOn(useSpaces.getState(), "setEnv"),
];

function tabBarProps(): ComponentProps<typeof TabBar> {
  return {
    tabs: [
      {
        id: 1,
        kind: "editor",
        title: "one.ts",
        path: "/one.ts",
        spaceId: "one",
        preview: true,
        dirty: false,
      },
      {
        id: 2,
        kind: "editor",
        title: "two.ts",
        path: "/two.ts",
        spaceId: "one",
        preview: false,
        dirty: false,
      },
    ],
    activeId: 1,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onNewBlock: vi.fn(),
    onNewPrivate: vi.fn(),
    onNewPreview: vi.fn(),
    onNewEditor: vi.fn(),
    onNewGitGraph: vi.fn(),
    onLaunchAgents: vi.fn(),
    onClose: vi.fn(),
    onCloseTabsToLeft: vi.fn(),
    onCloseTabsToRight: vi.fn(),
    onCloseOtherTabs: vi.fn(),
    onPin: vi.fn(),
    onRename: vi.fn(),
    onReorder: vi.fn(),
  };
}

function mountTabBar(props = tabBarProps()) {
  const frame = new ScrollElement();
  const viewport = new ScrollElement();
  viewport.clientWidth = 252;
  const content = new ScrollElement();
  const active = new ScrollElement();
  viewport.querySelector.mockReturnValue(active);
  const host = mountHook(TabBar, (tree) => {
    for (const node of elements(tree)) {
      const ref = node.props.ref;
      if (!ref || typeof ref !== "object") continue;
      ref.current =
        node.type === TabsList
          ? content
          : node.props.className?.includes("overflow-x-auto")
            ? viewport
            : frame;
    }
    return null;
  });
  act(() => {
    host.render(props);
  });
  return {
    ...host,
    props,
    frame,
    viewport,
    content,
    active,
    nodes: () => elements(host.value()),
    viewportNode: () =>
      required(
        elements(host.value()).find((node) =>
          node.props.className?.includes("overflow-x-auto"),
        ),
      ),
    button: (name: string) =>
      elements(host.value()).find(
        (node) => node.type === Button && node.props["aria-label"] === name,
      ),
  };
}

const cleanups: (() => void)[] = [];
const initialLocale = usePreferencesStore.getState().locale;
let observers: ReturnType<typeof observeSizes>;
beforeEach(() => {
  usePreferencesStore.setState({ locale: "en-US" });
  vi.clearAllMocks();
  fileApi.desktop = true;
  fileApi.invoke
    .mockReset()
    .mockResolvedValue({ kind: "file", size: 1, mtime: 1 });
  fileApi.reveal.mockReset().mockResolvedValue(undefined);
  fileApi.native.mockReset().mockResolvedValue(undefined);
  fileApi.browser.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText: fileApi.browser } });
  useSpaces.setState({
    hydrated: true,
    failedRootSpaceIds: new Set(),
    activeId: "one",
    spaces: ["one", "beta"].map((id) => ({
      id,
      name: id,
      root: `/${id}`,
      env: { kind: "local" },
      createdAt: 1,
      updatedAt: 1,
    })),
  });
  observers = observeSizes();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});
afterEach(async () => {
  act(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  usePreferencesStore.setState({ locale: initialLocale });
  vi.unstubAllGlobals();
});
function setup() {
  const bar = mountTabBar();
  cleanups.push(bar.unmount);
  return bar;
}
function resize() {
  act(() => {
    for (const observer of observers) observer.callback();
  });
}
function newWrapper(bar: ReturnType<typeof mountTabBar>) {
  return required(
    bar
      .nodes()
      .find(
        (node) =>
          node.type === "div" &&
          elements(node.props.children).some(
            (child) => child.type === NewTabMenu,
          ) &&
          !elements(node.props.children).some((child) => child.type === Tabs),
      ),
  );
}
function nativeButton(node: ReturnType<typeof elements>[number]) {
  return Button(node.props as ComponentProps<typeof Button>);
}

describe("左侧关闭菜单", () => {
  it("真实右键菜单提供左侧关闭并委托锚点", () => {
    const onCloseTabsToLeft = vi.fn();
    const props = {
      ...tabBarProps(),
      tabs: [
        { ...tabBarProps().tabs[0], id: 1 },
        { ...tabBarProps().tabs[0], id: 2, title: "two.ts", path: "/two.ts", preview: false },
        { ...tabBarProps().tabs[0], id: 3, title: "three.ts", path: "/three.ts", preview: false },
      ],
      onCloseTabsToLeft,
    } as ComponentProps<typeof TabBar> & { onCloseTabsToLeft: (id: number) => void };
    const bar = mountTabBar(props);
    cleanups.push(bar.unmount);
    const item = menuItem(bar, "Close tabs to the left", 2);
    expect(item).toBeDefined();
    act(() => invoke(item, "onSelect"));
    expect(onCloseTabsToLeft).toHaveBeenCalledExactlyOnceWith(2);
    expect(menuItem(bar, "Close tabs to the left", 1)?.props.disabled).toBe(true);
  });
});

describe("标签固定控制区", () => {
  it("溢出时方向Button位于实际滚动容器外", () => {
    const bar = setup();
    const left = bar.button("Scroll tabs left");
    const right = bar.button("Scroll tabs right");
    expect(left).toBeDefined();
    expect(right).toBeDefined();
    const scrolling = elements(bar.viewportNode());
    expect(scrolling).not.toContain(left);
    expect(scrolling).not.toContain(right);
    expect(nativeButton(required(left)).type).toBe("button");
    expect(nativeButton(required(right)).type).toBe("button");
  });

  it.each([
    ["Scroll tabs left", 0],
    ["Scroll tabs right", 348],
  ] as const)("%s 禁用时真实Button样式保留命中区域", async (label, scrollLeft) => {
    const bar = setup();
    bar.viewport.scrollLeft = scrollLeft;
    act(() => bar.viewport.dispatchEvent(new Event("scroll")));
    const { Button: ActualButton } = await vi.importActual<
      typeof import("@/components/ui/button")
    >("@/components/ui/button");
    const native = ActualButton(
      required(bar.button(label)).props as ComponentProps<typeof Button>,
    );
    expect(native.type).toBe("button");
    expect(native.props.disabled).toBe(true);
    expect(native.props["aria-label"]).toBe(label);
    expect(native.props.role).toBeUndefined();
    expect(native.props.tabIndex).toBeUndefined();
    expect(
      elements(native.props.children).some(
        (node) => node.type === Button || node.type === "button",
      ),
    ).toBe(false);
    // 仅验证真实组件合并后的样式契约，不代替浏览器 hit-test。
    expect(
      native.props.className?.split(/\s+/).filter(
        (token: string) => token.startsWith("disabled:pointer-events-"),
      ),
    ).toEqual(["disabled:pointer-events-auto"]);
  });

  it("NewTabMenu不再位于滚动容器后代", () => {
    const bar = setup();
    expect(bar.nodes().filter((node) => node.type === NewTabMenu)).toHaveLength(
      1,
    );
    expect(
      elements(bar.viewportNode()).some((node) => node.type === NewTabMenu),
    ).toBe(false);
  });

  it("不溢出时不渲染方向控件，compact仍保留固定New", () => {
    const bar = setup();
    bar.content.scrollWidth = 300;
    resize();
    expect(bar.button("Scroll tabs left")).toBeUndefined();
    expect(bar.button("Scroll tabs right")).toBeUndefined();
    act(() => {
      bar.render({ ...bar.props, compact: true });
    });
    expect(
      elements(bar.viewportNode()).some((node) => node.type === NewTabMenu),
    ).toBe(false);
    const wrapper = newWrapper(bar);
    expect(wrapper.type).toBe("div");
    expect(wrapper.props.className).toContain("shrink-0");
    expect(wrapper.props.tabIndex).toBeUndefined();
    expect(wrapper.props.role).toBeUndefined();
  });

  it("方向按钮只按真实页宽滚动，disabled方向不调用滚动和标签回调", () => {
    const bar = setup();
    expect(bar.button("Scroll tabs left")?.props.disabled).toBe(true);
    expect(bar.button("Scroll tabs right")?.props.disabled).toBe(false);
    act(() => {
      invoke(bar.button("Scroll tabs left"), "onClick", pointer());
    });
    expect(bar.viewport.scrollBy).not.toHaveBeenCalled();
    act(() => {
      invoke(bar.button("Scroll tabs right"), "onClick", pointer());
    });
    expect(bar.viewport.scrollBy).toHaveBeenCalledExactlyOnceWith({
      left: 252,
      behavior: "auto",
    });
    bar.viewport.scrollLeft = 100;
    act(() => {
      bar.viewport.dispatchEvent(new Event("scroll"));
    });
    expect(bar.button("Scroll tabs left")?.props.disabled).toBe(false);
    act(() => {
      invoke(bar.button("Scroll tabs left"), "onClick", pointer());
    });
    expect(bar.viewport.scrollBy).toHaveBeenLastCalledWith({
      left: -252,
      behavior: "auto",
    });
    bar.viewport.scrollLeft = 348;
    act(() => {
      bar.viewport.dispatchEvent(new Event("scroll"));
    });
    expect(bar.button("Scroll tabs right")?.props.disabled).toBe(true);
    act(() => {
      invoke(bar.button("Scroll tabs right"), "onClick", pointer());
    });
    expect(bar.viewport.scrollBy).toHaveBeenCalledTimes(2);
    expect(bar.props.onSelect).not.toHaveBeenCalled();
    expect(bar.props.onReorder).not.toHaveBeenCalled();
    expect(bar.props.onClose).not.toHaveBeenCalled();
  });

  it("滚动不把active拉回，仅activeId改变再次scrollIntoView", () => {
    const bar = setup();
    expect(bar.active.scrollIntoView).toHaveBeenCalledExactlyOnceWith({
      block: "nearest",
      inline: "nearest",
    });
    bar.viewport.scrollLeft = 100;
    act(() => {
      bar.viewport.dispatchEvent(new Event("scroll"));
    });
    resize();
    expect(bar.active.scrollIntoView).toHaveBeenCalledTimes(1);
    act(() => {
      bar.render({ ...bar.props, activeId: 2 });
    });
    expect(bar.active.scrollIntoView).toHaveBeenCalledTimes(2);
    expect(bar.active.scrollIntoView).toHaveBeenLastCalledWith({
      block: "nearest",
      inline: "nearest",
    });
  });

  it("方向与New隔离pointer/click冒泡但不preventDefault", () => {
    const bar = setup();
    for (const node of [
      bar.button("Scroll tabs left"),
      bar.button("Scroll tabs right"),
      newWrapper(bar),
    ]) {
      for (const name of ["onPointerDown", "onPointerUp", "onClick"]) {
        const event = pointer();
        const parent = vi.fn();
        act(() => {
          invoke(node, name, event);
        });
        if (!event.stopPropagation.mock.calls.length) parent();
        expect(parent).not.toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalledOnce();
        expect(event.preventDefault).not.toHaveBeenCalled();
      }
    }
    expect(bar.props.onSelect).not.toHaveBeenCalled();
    expect(bar.props.onReorder).not.toHaveBeenCalled();
  });

  it("移动真实NewTabMenu仍保留原七个动作与唯一Button入口", () => {
    const locale = usePreferencesStore.getState().locale;
    usePreferencesStore.setState({ locale: "en-US" });
    cleanups.push(() => usePreferencesStore.setState({ locale }));
    const bar = setup();
    const menu = required(bar.nodes().find((node) => node.type === NewTabMenu));
    const host = mountHook(NewTabMenu);
    act(() => {
      host.render(menu.props as ComponentProps<typeof NewTabMenu>);
    });
    cleanups.push(host.unmount);
    const nodes = elements(host.value());
    const trigger = required(nodes.find((node) => node.type === Button));
    const native = nativeButton(trigger);
    expect(native.type).toBe("button");
    expect(native.props.title).toBe("New tab");
    expect(native.props.className).toContain("focus-visible:");
    expect(
      elements(trigger.props.children).some(
        (node) => node.type === Button || node.type === "button",
      ),
    ).toBe(false);
    expect(
      elements(newWrapper(bar)).filter((node) => node.type === "button"),
    ).toHaveLength(0);
    for (const [label, callback] of [
      ["Terminal", bar.props.onNew],
      ["Blocks", bar.props.onNewBlock],
      ["Privacy", bar.props.onNewPrivate],
      ["Editor", bar.props.onNewEditor],
      ["Preview", bar.props.onNewPreview],
      ["Git Graph", bar.props.onNewGitGraph],
    ] as const) {
      const item = nodes.find(
        (node) =>
          node.type === DropdownMenuItem &&
          elements(node).some((child) => child.props.children === label),
      );
      expect(item, label).toBeDefined();
      act(() => {
        invoke(item, "onSelect");
      });
      expect(callback).toHaveBeenCalledExactlyOnceWith();
    }
    const request = { agent: "codex", command: "codex", instances: 2 } as const;
    act(() => {
      invoke(
        nodes.find((node) => node.type === AgentLauncherPanel),
        "onLaunch",
        request,
      );
    });
    expect(bar.props.onLaunchAgents).toHaveBeenCalledExactlyOnceWith(request);
  });

  it("纵向主导wheel保持横滚且原生横向wheel不拦截", () => {
    const bar = setup();
    const vertical = Object.assign(new Event("wheel", { cancelable: true }), {
      deltaY: 30,
      deltaX: 4,
    });
    act(() => {
      bar.viewport.dispatchEvent(vertical);
    });
    expect(vertical.defaultPrevented).toBe(true);
    expect(bar.viewport.scrollLeft).toBe(30);
    const horizontal = Object.assign(new Event("wheel", { cancelable: true }), {
      deltaY: 4,
      deltaX: 30,
    });
    act(() => {
      bar.viewport.dispatchEvent(horizontal);
    });
    expect(horizontal.defaultPrevented).toBe(false);
    expect(bar.viewport.scrollLeft).toBe(30);
    bar.viewport.scrollWidth = 200;
    const noOverflow = Object.assign(new Event("wheel", { cancelable: true }), {
      deltaY: 30,
      deltaX: 0,
    });
    act(() => {
      bar.viewport.dispatchEvent(noOverflow);
    });
    expect(noOverflow.defaultPrevented).toBe(false);
    expect(bar.viewport.scrollLeft).toBe(30);
  });

  it("保留Tabs选择、非拖动点击、4px阈值与插入gap排序", () => {
    const bar = setup();
    Object.assign(document, { body: { style: { userSelect: "" } } });
    const tabs = () => bar.nodes().filter((node) => node.type === TabsTrigger);
    act(() => {
      invoke(
        bar.nodes().find((node) => node.type === Tabs),
        "onValueChange",
        "2",
      );
    });
    expect(bar.props.onSelect).toHaveBeenCalledExactlyOnceWith(2);
    const target = new ScrollElement();
    act(() => {
      invoke(tabs()[0], "onPointerDown", pointer(target, 100));
    });
    act(() => {
      invoke(tabs()[0], "onPointerUp", pointer(target, 100));
    });
    expect(bar.props.onSelect).toHaveBeenLastCalledWith(1);
    const first = new ScrollElement();
    const second = new ScrollElement();
    second.offsetLeft = 100;
    bar.viewport.tabs = [first, second];
    act(() => {
      invoke(tabs()[0], "onPointerDown", pointer(target, 100));
    });
    const smallMove = pointer(target, 103);
    act(() => {
      invoke(tabs()[0], "onPointerMove", smallMove);
    });
    expect(smallMove.preventDefault).not.toHaveBeenCalled();
    expect(document.body.style.userSelect).toBe("");
    const threshold = pointer(target, 104);
    act(() => {
      invoke(tabs()[0], "onPointerMove", threshold);
    });
    expect(threshold.preventDefault).toHaveBeenCalledOnce();
    expect(document.body.style.userSelect).toBe("none");
    act(() => {
      invoke(tabs()[0], "onPointerMove", pointer(target, 160));
    });
    act(() => {
      invoke(tabs()[0], "onPointerUp", pointer(target, 160));
    });
    expect(bar.props.onReorder).toHaveBeenCalledExactlyOnceWith(1, 2);
    expect(bar.props.onSelect).toHaveBeenCalledTimes(2);
    expect(target.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(document.body.style.userSelect).toBe("");
  });

  it("保留中键关闭、close原回调及preview双击pin", () => {
    const bar = setup();
    const tabs = bar.nodes().filter((node) => node.type === TabsTrigger);
    const middle = { ...pointer(), button: 1 };
    act(() => {
      invoke(tabs[0], "onAuxClick", middle);
    });
    expect(middle.preventDefault).toHaveBeenCalledOnce();
    expect(middle.stopPropagation).toHaveBeenCalledOnce();
    expect(bar.props.onClose).toHaveBeenCalledExactlyOnceWith(1);
    act(() => {
      invoke(tabs[0], "onDoubleClick");
      invoke(tabs[1], "onDoubleClick");
    });
    expect(bar.props.onPin).toHaveBeenCalledExactlyOnceWith(1);
    const close = elements(tabs[1]).find(
      (node) => node.props["aria-label"] === "Close tab",
    );
    act(() => {
      invoke(close, "onClick", pointer());
    });
    expect(bar.props.onClose).toHaveBeenLastCalledWith(2);
    expect(bar.props.onSelect).not.toHaveBeenCalled();
    expect(bar.props.onReorder).not.toHaveBeenCalled();
  });
});

function fileSetup(tab = fileTab()) {
  const props = tabBarProps();
  props.tabs[1] = tab;
  const bar = mountTabBar(props);
  cleanups.push(bar.unmount);
  return bar;
}
function context(bar: ReturnType<typeof mountTabBar>, id = 2) {
  return required(
    bar
      .nodes()
      .find(
        (node) =>
          node.type === ContextMenu &&
          elements(node).some(
            (child) =>
              child.type === TabsTrigger && child.props["data-tab-id"] === id,
          ),
      ),
  );
}
function openFileMenu(bar: ReturnType<typeof mountTabBar>, id = 2) {
  const menu = context(bar, id);
  // 旧菜单没有打开回调，仍检查真实返回树而非把缺回调当作 RED。
  if (typeof menu.props.onOpenChange === "function")
    act(() => invoke(menu, "onOpenChange", true));
}
function menuItem(bar: ReturnType<typeof mountTabBar>, label: string, id = 2) {
  return elements(context(bar, id)).find(
    (node) =>
      node.type === ContextMenuItem &&
      elements(node).some((child) => child.props.children === label),
  );
}
async function selectFileMenu(
  bar: ReturnType<typeof mountTabBar>,
  label: string,
) {
  const item = menuItem(bar, label);
  expect(item, `真实菜单缺少 ${label}`).toBeDefined();
  await act(async () => {
    invoke(item, "onSelect");
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
}
function assertNoNavigation(bar: ReturnType<typeof mountTabBar>) {
  for (const mutate of spaceMutations) expect(mutate).not.toHaveBeenCalled();
  expect(bar.props.onSelect).not.toHaveBeenCalled();
  expect(bar.props.onReorder).not.toHaveBeenCalled();
  expect(useSpaces.getState().activeId).toBe("one");
  expect(useSpaces.getState().spaces.map(({ id, root }) => [id, root])).toEqual(
    [
      ["one", "/one"],
      ["beta", "/beta"],
    ],
  );
}

describe("文件右键真实菜单", () => {
  it.each([
    "editor",
    "markdown",
    "ai-diff",
    "git-diff",
    "git-commit-file",
  ] as const)(
    "A active 右击 %s B，三个动作绑定 B 且保留 active/root",
    async (kind) => {
      const bar = fileSetup(
        fileTab(kind, kind.startsWith("git-") ? "src/b.ts" : "/beta/src/b.ts"),
      );
      openFileMenu(bar);
      for (const label of [
        "Copy File Name",
        "Copy File Path",
        "Reveal in File Explorer",
      ])
        expect(menuItem(bar, label), label).toBeDefined();
      await selectFileMenu(bar, "Copy File Name");
      await selectFileMenu(bar, "Copy File Path");
      await selectFileMenu(bar, "Reveal in File Explorer");
      expect(fileApi.native.mock.calls).toEqual([["b.ts"], ["/beta/src/b.ts"]]);
      expect(fileApi.invoke).toHaveBeenCalledExactlyOnceWith("fs_stat", {
        path: "/beta/src/b.ts",
        workspace: { kind: "local" },
      });
      expect(fileApi.reveal).toHaveBeenCalledExactlyOnceWith("/beta/src/b.ts");
      expect(fileApi.error).not.toHaveBeenCalled();
      assertNoNavigation(bar);
    },
  );
  it.each(["terminal", "preview", "git-history"] as const)(
    "%s 不展示文件动作，仍可关闭其他",
    (kind) => {
      const bar = fileSetup(fileTab(kind));
      openFileMenu(bar);
      expect(menuItem(bar, "Copy File Path")).toBeUndefined();
      expect(menuItem(bar, "Reveal in File Explorer")).toBeUndefined();
      act(() => invoke(menuItem(bar, "Close other tabs"), "onSelect"));
      expect(bar.props.onCloseOtherTabs).toHaveBeenCalledExactlyOnceWith(2);
      expect(fileApi.invoke).not.toHaveBeenCalled();
      expect(fileApi.native).not.toHaveBeenCalled();
    },
  );
  it("不明确相对文件没有可执行文件动作", () => {
    const bar = fileSetup(fileTab("editor", "relative.ts"));
    openFileMenu(bar);
    expect(menuItem(bar, "Copy File Path")).toBeUndefined();
    expect(fileApi.invoke).not.toHaveBeenCalled();
  });
  it("WSL 路径复制使用 B distro，reveal 禁用并在菜单内可见原因", async () => {
    useSpaces.setState({
      spaces: useSpaces
        .getState()
        .spaces.map((space) =>
          space.id === "beta"
            ? { ...space, env: { kind: "wsl", distro: "Ubuntu" } }
            : space,
        ),
    });
    const bar = fileSetup(
      fileTab("markdown", "//wsl.localhost/Ubuntu/home/user/b.md"),
    );
    openFileMenu(bar);
    const reveal = menuItem(bar, "Reveal in File Explorer");
    expect(reveal?.props.disabled).toBe(true);
    expect(
      elements(context(bar)).some(
        (node) =>
          node.type === "p" && /WSL|mapping/i.test(String(node.props.children)),
      ),
    ).toBe(true);
    await selectFileMenu(bar, "Copy File Path");
    expect(fileApi.native).toHaveBeenCalledExactlyOnceWith("/home/user/b.md");
    expect(fileApi.invoke).not.toHaveBeenCalled();
    expect(fileApi.reveal).not.toHaveBeenCalled();
  });
  it.each(["missing", "unhydrated", "failed"])(
    "owner %s 时三项禁用并显示原因，误调用仍不触碰系统",
    async (state) => {
      if (state === "missing")
        useSpaces.setState({
          spaces: useSpaces
            .getState()
            .spaces.filter((space) => space.id !== "beta"),
        });
      if (state === "unhydrated") useSpaces.setState({ hydrated: false });
      if (state === "failed")
        useSpaces.setState({ failedRootSpaceIds: new Set(["beta"]) });
      const bar = fileSetup();
      openFileMenu(bar);
      for (const label of [
        "Copy File Name",
        "Copy File Path",
        "Reveal in File Explorer",
      ])
        expect(menuItem(bar, label)?.props.disabled).toBe(true);
      expect(
        elements(context(bar)).some(
          (node) =>
            node.type === "p" &&
            /space|environment|loaded|unavailable/i.test(
              String(node.props.children),
            ),
        ),
      ).toBe(true);
      await selectFileMenu(bar, "Copy File Path");
      expect(fileApi.native).not.toHaveBeenCalled();
      expect(fileApi.invoke).not.toHaveBeenCalled();
      expect(fileApi.reveal).not.toHaveBeenCalled();
      expect(fileApi.error).toHaveBeenCalledOnce();
    },
  );
  it.each(["native", "browser", "unavailable", "stat", "opener"])(
    "%s 拒绝仅一次 toast，不回退其他 API",
    async (failure) => {
      if (failure === "native")
        fileApi.native.mockRejectedValue(new Error("native denied"));
      if (failure === "browser") {
        fileApi.desktop = false;
        fileApi.browser.mockRejectedValue(new Error("browser denied"));
      }
      if (failure === "unavailable") {
        fileApi.desktop = false;
        vi.stubGlobal("navigator", {});
      }
      if (failure === "stat")
        fileApi.invoke.mockRejectedValue(new Error("file missing"));
      if (failure === "opener")
        fileApi.reveal.mockRejectedValue(new Error("opener denied"));
      const bar = fileSetup();
      openFileMenu(bar);
      const reveal = failure === "stat" || failure === "opener";
      await selectFileMenu(
        bar,
        reveal ? "Reveal in File Explorer" : "Copy File Path",
      );
      expect(fileApi.error).toHaveBeenCalledOnce();
      if (reveal) {
        expect(menuItem(bar, "Reveal in File Explorer")?.props.disabled).toBe(
          true,
        );
        expect(
          elements(context(bar)).some(
            (node) =>
              node.type === "p" &&
              /missing|denied/i.test(String(node.props.children)),
          ),
        ).toBe(true);
        expect(menuItem(bar, "Copy File Path")?.props.disabled).toBeFalsy();
      } else {
        expect(fileApi.invoke).not.toHaveBeenCalled();
        expect(fileApi.reveal).not.toHaveBeenCalled();
      }
      expect(
        fileApi.invoke.mock.calls.every(([command]) => command === "fs_stat"),
      ).toBe(true);
      if (failure === "stat") expect(fileApi.reveal).not.toHaveBeenCalled();
      assertNoNavigation(bar);
    },
  );
  it("同一目标 reveal 失败后重选不再发 stat", async () => {
    fileApi.invoke.mockRejectedValue(new Error("missing"));
    const bar = fileSetup();
    openFileMenu(bar);
    await selectFileMenu(bar, "Reveal in File Explorer");
    await selectFileMenu(bar, "Reveal in File Explorer");
    expect(fileApi.invoke).toHaveBeenCalledTimes(1);
    expect(fileApi.reveal).not.toHaveBeenCalled();
  });
  it("owner 开始前失效时取消，零系统请求", async () => {
    const bar = fileSetup();
    openFileMenu(bar);
    const selected = menuItem(bar, "Reveal in File Explorer");
    useSpaces.setState({ failedRootSpaceIds: new Set(["beta"]) });
    await act(async () => {
      invoke(selected, "onSelect");
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    expect(fileApi.invoke).not.toHaveBeenCalled();
    expect(fileApi.reveal).not.toHaveBeenCalled();
    expect(fileApi.error).toHaveBeenCalledOnce();
  });
  it("stat 未完成期间 active 与环境切换，不把捕获 B 请求重定位", async () => {
    const stat = deferred<{ kind: string; size: number; mtime: number }>();
    fileApi.invoke.mockReturnValue(stat.promise);
    const bar = fileSetup();
    openFileMenu(bar);
    act(() => invoke(menuItem(bar, "Reveal in File Explorer"), "onSelect"));
    act(() => {
      useSpaces.setState({
        activeId: "gamma",
        spaces: [
          ...useSpaces.getState().spaces,
          {
            id: "gamma",
            name: "WSL",
            root: "/home/user",
            env: { kind: "wsl", distro: "Debian" },
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      });
      bar.render({
        ...bar.props,
        tabs: [
          ...bar.props.tabs,
          { ...fileTab("editor", "/home/user/a.ts"), id: 3, spaceId: "gamma" },
        ],
        activeId: 3,
      });
    });
    await act(async () => {
      stat.resolve({ kind: "file", size: 1, mtime: 1 });
      await stat.promise;
    });
    expect(fileApi.invoke).toHaveBeenCalledExactlyOnceWith("fs_stat", {
      path: "/beta/src/b.ts",
      workspace: { kind: "local" },
    });
    expect(fileApi.reveal).toHaveBeenCalledExactlyOnceWith("/beta/src/b.ts");
    expect(bar.props.onSelect).not.toHaveBeenCalled();
    expect(bar.props.onReorder).not.toHaveBeenCalled();
    expect(useSpaces.getState().activeId).toBe("gamma");
  });
  it.each([
    ["stat", "new-menu"],
    ["stat", "owner-env"],
    ["stat", "same-tab-path"],
    ["opener", "new-menu"],
    ["opener", "owner-env"],
  ])("旧 %s reject 不污染 %s 的菜单目标", async (phase, change) => {
    const pending = deferred<{ kind: string; size: number; mtime: number }>();
    if (phase === "stat") fileApi.invoke.mockReturnValue(pending.promise);
    else fileApi.reveal.mockReturnValue(pending.promise);
    const bar = fileSetup();
    openFileMenu(bar);
    await act(async () => {
      invoke(menuItem(bar, "Reveal in File Explorer"), "onSelect");
      await Promise.resolve();
    });
    if (change === "new-menu") {
      const props = {
        ...bar.props,
        tabs: [
          ...bar.props.tabs,
          { ...fileTab("editor", "/beta/c.ts"), id: 3 },
        ],
      };
      act(() => bar.render(props));
      openFileMenu(bar, 3);
    } else if (change === "same-tab-path") {
      act(() =>
        bar.render({
          ...bar.props,
          tabs: [bar.props.tabs[0], fileTab("editor", "/beta/c.ts")],
        }),
      );
      openFileMenu(bar);
    } else {
      act(() =>
        useSpaces.setState({
          spaces: useSpaces
            .getState()
            .spaces.map((space) =>
              space.id === "beta"
                ? { ...space, env: { kind: "wsl", distro: "Ubuntu" } }
                : space,
            ),
        }),
      );
      openFileMenu(bar);
    }
    await act(async () => {
      pending.reject(new Error("old target missing"));
      await pending.promise.catch(() => {});
    });
    expect(fileApi.error).toHaveBeenCalledOnce();
    const id = change === "new-menu" ? 3 : 2;
    expect(
      elements(context(bar, id)).some(
        (node) =>
          node.type === "p" &&
          String(node.props.children).includes("old target missing"),
      ),
    ).toBe(false);
    if (change !== "owner-env")
      expect(
        menuItem(bar, "Reveal in File Explorer", id)?.props.disabled,
      ).toBeFalsy();
    if (phase === "stat") expect(fileApi.reveal).not.toHaveBeenCalled();
    else
      expect(fileApi.reveal).toHaveBeenCalledExactlyOnceWith("/beta/src/b.ts");
  });
  it("已发剪贴板完成不会写入新的 active/owner", async () => {
    const clipboard = deferred<void>();
    fileApi.native.mockReturnValue(clipboard.promise);
    const bar = fileSetup();
    openFileMenu(bar);
    act(() => invoke(menuItem(bar, "Copy File Path"), "onSelect"));
    act(() => useSpaces.setState({ activeId: "beta" }));
    await act(async () => {
      clipboard.resolve();
      await clipboard.promise;
    });
    expect(fileApi.native).toHaveBeenCalledExactlyOnceWith("/beta/src/b.ts");
    expect(useSpaces.getState().activeId).toBe("beta");
    expect(bar.props.onSelect).not.toHaveBeenCalled();
  });
  it("菜单内容 pointer/click 隔离，自动聚焦保留原 preventDefault", () => {
    const bar = fileSetup();
    openFileMenu(bar);
    const content = required(
      elements(context(bar)).find((node) => node.type === ContextMenuContent),
    );
    for (const name of ["onPointerDown", "onPointerUp", "onClick"]) {
      const event = pointer();
      act(() => invoke(content, name, event));
      expect(event.stopPropagation).toHaveBeenCalledOnce();
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    const focus = pointer();
    act(() => invoke(content, "onCloseAutoFocus", focus));
    expect(focus.preventDefault).toHaveBeenCalledOnce();
    expect(bar.props.onSelect).not.toHaveBeenCalled();
    expect(bar.props.onReorder).not.toHaveBeenCalled();
  });
  it("原关闭右侧/其他精确委托 dirty B，terminal Rename/Close 仍传 B id", () => {
    const props = tabBarProps();
    props.tabs = [props.tabs[0], fileTab(), { ...fileTab(), id: 3 }];
    const bar = mountTabBar(props);
    cleanups.push(bar.unmount);
    openFileMenu(bar);
    act(() => {
      invoke(menuItem(bar, "Close tabs to the right"), "onSelect");
      invoke(menuItem(bar, "Close other tabs"), "onSelect");
    });
    expect(props.onCloseTabsToRight).toHaveBeenCalledExactlyOnceWith(2);
    expect(props.onCloseOtherTabs).toHaveBeenCalledExactlyOnceWith(2);
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.tabs).toHaveLength(3);
    act(() =>
      bar.render({ ...props, tabs: [props.tabs[0], fileTab("terminal")] }),
    );
    openFileMenu(bar);
    act(() => invoke(menuItem(bar, "Close"), "onSelect"));
    expect(props.onClose).toHaveBeenCalledExactlyOnceWith(2);
    act(() => invoke(menuItem(bar, "Rename"), "onSelect"));
    const rename = required(
      bar
        .nodes()
        .find(
          (node) =>
            typeof node.type === "function" &&
            node.type.name === "TabRenameInput",
        ),
    );
    act(() => invoke(rename, "onCommit", "new name"));
    expect(props.onRename).toHaveBeenCalledExactlyOnceWith(2, "new name");
    expect(props.onSelect).not.toHaveBeenCalled();
  });
});
