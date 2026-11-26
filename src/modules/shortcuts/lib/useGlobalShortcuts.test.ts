import { setImmediate } from "node:timers";
import { afterEach, expect, it, vi } from "vitest";
import { mountHook } from "@/test/nullHookHost";
import {
  useGlobalShortcuts,
  type ShortcutHandlers,
} from "./useGlobalShortcuts";
import { MOD_PROP } from "@/lib/platform";
import { useExplorerSearchShortcut } from "@/modules/explorer/lib/useExplorerSearchShortcut";
import { useSidebarPanel } from "@/modules/sidebar/useSidebarPanel";
import { SHORTCUTS, type KeyBinding } from "../shortcuts";

const settings = vi.hoisted(() => ({
  shortcuts: {} as Record<string, KeyBinding[]>,
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: (select: (state: typeof settings) => unknown) =>
    select(settings),
}));
afterEach(async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
  settings.shortcuts = {};
});
it.each([false, true])(
  "真实全局dispatch在旧显式绑定=%s时单键只执行预期动作",
  (legacy) => {
    if (legacy)
      settings.shortcuts = {
        "explorer.search": [{ [MOD_PROP]: true, shift: true, key: "f" }],
      };
    const calls: string[] = [];
    const h = mountHook(useGlobalShortcuts);
    const listeners = new Set<(e: KeyboardEvent) => void>();
    window.addEventListener = vi.fn((name, cb) => {
      if (name === "keydown") listeners.add(cb as (e: KeyboardEvent) => void);
    });
    window.removeEventListener = vi.fn((_name, cb) => {
      listeners.delete(cb as (e: KeyboardEvent) => void);
    });
    try {
      h.render({
        "explorer.search": () => calls.push("explorer"),
        ...{ "workspace.search": () => calls.push("workspace") },
      });
      const event = {
        key: "F",
        code: "KeyF",
        ctrlKey: MOD_PROP === "ctrl",
        metaKey: MOD_PROP === "meta",
        shiftKey: true,
        altKey: false,
        repeat: false,
        preventDefault: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      } as unknown as KeyboardEvent;
      for (const listener of listeners) listener(event);
      expect(calls).toEqual([legacy ? "explorer" : "workspace"]);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(event.stopImmediatePropagation).toHaveBeenCalledOnce();
    } finally {
      h.unmount();
    }
  },
);
it.each([false, true])(
  "App和FileExplorer双注册仍保持默认新动作/旧显式动作各一次 legacy=%s",
  (legacy) => {
    settings.shortcuts = legacy
      ? { "explorer.search": [{ [MOD_PROP]: true, shift: true, key: "f" }] }
      : {};
    const calls: string[] = [];
    const h = mountHook((handlers: ShortcutHandlers[]) => {
      useGlobalShortcuts(handlers[0]);
      useGlobalShortcuts(handlers[1]);
    });
    const listeners = new Set<(e: KeyboardEvent) => void>();
    window.addEventListener = vi.fn((_name, cb) => {
      listeners.add(cb as (e: KeyboardEvent) => void);
    });
    window.removeEventListener = vi.fn((_name, cb) => {
      listeners.delete(cb as (e: KeyboardEvent) => void);
    });
    try {
      h.render([
        { "workspace.search": () => calls.push("workspace") },
        { "explorer.search": () => calls.push("explorer") },
      ]);
      let stopped = false;
      const event = {
        key: "f",
        code: "KeyF",
        ctrlKey: MOD_PROP === "ctrl",
        metaKey: MOD_PROP === "meta",
        shiftKey: true,
        altKey: false,
        preventDefault: vi.fn(),
        stopImmediatePropagation: () => {
          stopped = true;
        },
      } as unknown as KeyboardEvent;
      for (const listener of listeners) {
        if (stopped) break;
        listener(event);
      }
      expect(calls).toEqual([legacy ? "explorer" : "workspace"]);
      expect(event.preventDefault).toHaveBeenCalledOnce();
    } finally {
      h.unmount();
    }
  },
);
it.each(["explorer", "search", "source-control", "collapsed"].flatMap(mode => ["child-first", "app-first"].map(order => ({ mode, order }))))(
  "真实生产协调分派：$mode/$order 默认新动作与旧显式动作各一次",
  async ({ mode, order }) => {
    for (const legacy of [false, true]) {
      settings.shortcuts = legacy
        ? { "explorer.search": [{ [MOD_PROP]: true, shift: true, key: "f" }] }
        : {};
      const calls: string[] = [];
      let collapsed = mode === "collapsed";
      const explorerRef = {
        current: {
          focus: () => {},
          isFocused: () => false,
          focusSearch: () => calls.push("explorer"),
        },
      };
      const searchRef = {
        current: { focus: () => {}, isFocused: () => false },
      };
      const h = mountHook((_input: null) => {
        const sidebar = useSidebarPanel(explorerRef);
        const visible = sidebar.sidebarView === "explorer" && !sidebar.sidebarCollapsed;
        const handlers: ShortcutHandlers = { "workspace.search": () => calls.push("workspace"), ...sidebar.explorerSearchShortcut };
        useGlobalShortcuts(order === "app-first" ? handlers : {});
        useExplorerSearchShortcut(visible, searchRef, () => calls.push("explorer"));
        useGlobalShortcuts(order === "child-first" ? handlers : {});
        return sidebar;
      });
      const listeners = new Set<(e: KeyboardEvent) => void>();
      window.addEventListener = vi.fn((_name, cb) => {
        listeners.add(cb as (e: KeyboardEvent) => void);
      });
      window.removeEventListener = vi.fn((_name, cb) => {
        listeners.delete(cb as (e: KeyboardEvent) => void);
      });
      window.localStorage = {
        getItem: (key: string) =>
          key === "terax.sidebar.view"
            ? mode === "collapsed"
              ? "explorer"
              : mode
            : key === "terax.sidebar.collapsed" && collapsed
              ? "1"
              : null,
        setItem: vi.fn(),
      } as unknown as Storage;
      try {
        h.render(null);
        h.value().sidebarRef.current = {
          getSize: () => ({ asPercentage: collapsed ? 0 : 20 }),
          resize: () => {
            collapsed = false;
            h.value().persistSidebarCollapsed(false);
          },
        } as never;
        let stopped = false;
        let defaultPrevented = false;
        const event = {
          key: "f",
          code: "KeyF",
          ctrlKey: MOD_PROP === "ctrl",
          metaKey: MOD_PROP === "meta",
          shiftKey: true,
          altKey: false,
          get defaultPrevented() { return defaultPrevented; },
          preventDefault: vi.fn(() => { defaultPrevented = true; }),
          stopImmediatePropagation: () => {
            stopped = true;
          },
        } as unknown as KeyboardEvent;
        for (const listener of [...listeners]) {
          if (stopped) break;
          listener(event);
        }
        await new Promise<void>((r) => setImmediate(r));
        expect(calls).toEqual([legacy ? "explorer" : "workspace"]);
        expect(event.preventDefault).toHaveBeenCalledOnce();
        expect(event.defaultPrevented).toBe(true);
        expect(stopped).toBe(true);
        if (legacy) {
          expect(h.value().sidebarView).toBe("explorer");
          expect(h.value().sidebarCollapsed).toBe(false);
        }
      } finally {
        h.unmount();
        await new Promise<void>((r) => setImmediate(r));
      }
    }
  },
);
it.each([true, false])("Explorer可见=%s保持原toggle且不认领无关键", visible => {
  settings.shortcuts = { "explorer.search": [{ [MOD_PROP]: true, shift: true, key: "f" }] };
  const setOpen = vi.fn(); const focus = vi.fn();
  const h = mountHook((_input: null) => useExplorerSearchShortcut(visible, { current: { focus, isFocused: () => true } }, setOpen));
  const listeners = new Set<(event: KeyboardEvent) => void>();
  window.addEventListener = vi.fn((_name, cb) => { listeners.add(cb as (event: KeyboardEvent) => void); });
  window.removeEventListener = vi.fn((_name, cb) => { listeners.delete(cb as (event: KeyboardEvent) => void); });
  try {
    h.render(null);
    const event = { key:"f",code:"KeyF",ctrlKey:MOD_PROP==="ctrl",metaKey:MOD_PROP==="meta",shiftKey:true,altKey:false,preventDefault:vi.fn(),stopImmediatePropagation:vi.fn() } as unknown as KeyboardEvent;
    listeners.forEach(listener => { listener(event); });
    if (visible) { expect(setOpen).toHaveBeenCalledExactlyOnceWith(false); expect(event.preventDefault).toHaveBeenCalledOnce(); }
    else { expect(setOpen).not.toHaveBeenCalled(); expect(event.preventDefault).not.toHaveBeenCalled(); }
    expect(focus).not.toHaveBeenCalled();
    const other = {...event,key:"g",code:"KeyG",preventDefault:vi.fn(),stopImmediatePropagation:vi.fn()};
    listeners.forEach(listener => { listener(other); });
    expect(other.preventDefault).not.toHaveBeenCalled(); expect(other.stopImmediatePropagation).not.toHaveBeenCalled();
  } finally { h.unmount(); }
});
it("ModShiftF默认仅属于workspace，旧动作无默认绑定且palette保留", () => {
  expect(
    SHORTCUTS.find((s) => s.id === "explorer.search")?.defaultBindings,
  ).toEqual([]);
  const event = {
    key: "f",
    code: "KeyF",
    ctrlKey: MOD_PROP === "ctrl",
    metaKey: MOD_PROP === "meta",
    shiftKey: true,
    altKey: false,
  } as KeyboardEvent;
  const binding = SHORTCUTS.filter((s) =>
    s.defaultBindings.some(
      (b) => b.key === event.key && b.shift && b[MOD_PROP],
    ),
  );
  expect(binding.map((s) => s.id)).toEqual(["workspace.search"]);
  expect(
    SHORTCUTS.find((s) => s.id === "commandPalette.open")?.defaultBindings,
  ).toEqual([{ [MOD_PROP]: true, key: "p" }]);
  expect(
    SHORTCUTS.find((s) => s.id === "commandPalette.content")?.defaultBindings,
  ).toEqual([{ [MOD_PROP]: true, shift: true, key: "p" }]);
});
