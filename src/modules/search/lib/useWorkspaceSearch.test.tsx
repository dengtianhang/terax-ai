import { setImmediate } from "node:timers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement, StrictMode } from "react";
import { flushSync } from "react-dom";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { useWorkspaceEnvStore } from "@/modules/workspace/env";
import { resolveSearchScope } from "./searchScope";
import { invoke } from "@tauri-apps/api/core";
import { mountHook } from "@/test/nullHookHost";
import {
  useWorkspaceSearch,
  type WorkspaceSearchOptions,
} from "./useWorkspaceSearch";
import type { SearchConsumer, SearchResponse } from "../types";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/modules/spaces/lib/store", () => ({
  saveActiveId: vi.fn(),
  saveSpacesList: vi.fn(),
  deleteSpaceData: vi.fn(),
  newSpaceId: vi.fn(),
}));
vi.mock("@/modules/settings/store", () => ({ setLastWslDistro: vi.fn() }));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: { getState: () => ({ defaultWorkspaceEnv: "local" }) },
}));
const a = { spaceId: "a", root: "C:/a", workspace: { kind: "local" } as const };
const input: WorkspaceSearchOptions = {
  scope: a,
  query: "t",
  enabled: true,
  composing: false,
  consumer: "sidebar",
  minLength: 1,
  debounceMs: 200,
  maxResults: 2000,
};
const result: SearchResponse = {
  hits: [
    {
      path: "p",
      rel: "r",
      text: "current",
      line: 1,
      ranges: [[0, 1]],
      preview_truncated: false,
    },
  ],
  cancelled: false,
  incomplete: false,
  read_errors: 0,
  truncated: false,
  files_scanned: 1,
};
const hosts: Array<{ unmount(): void }> = [];
function useStoreScope() {
  const state = useSpaces();
  const workspace = useWorkspaceEnvStore((s) => s.env);
  return resolveSearchScope({
    hydrated: state.hydrated,
    activeSpace: state.spaces.find((s) => s.id === state.activeId),
    workspace,
    failedRootSpaceIds: state.failedRootSpaceIds,
  });
}
function storeHost(consumer: SearchConsumer = "sidebar", pageEpoch?: string) {
  const h = mountHook(() =>
    useWorkspaceSearch({
      ...input,
      pageEpoch,
      scope: useStoreScope(),
      consumer,
      query: "tt",
      ...(consumer === "palette"
        ? { minLength: 2, debounceMs: 140, maxResults: 80 }
        : {}),
    }),
  );
  hosts.push(h);
  h.render(undefined);
  return h;
}
function storeABA(kind: string) {
  const state = useSpaces.getState();
  if (kind === "space") {
    state.setActive("b");
    state.setActive("a");
  } else if (kind === "env") {
    useWorkspaceEnvStore.getState().setEnv({ kind: "wsl", distro: "Ubuntu" });
    useWorkspaceEnvStore.getState().setEnv({ kind: "local" });
  } else if (kind === "failed-root") {
    state.hydrate(state.spaces, "a", {}, new Set(["a"]));
    state.hydrate(state.spaces, "a");
  } else {
    useSpaces.setState({ hydrated: false });
    useSpaces.setState({ hydrated: true });
  }
}
function host() {
  const h = mountHook(useWorkspaceSearch);
  hosts.push(h);
  return h;
}
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await new Promise<void>((resolve) => setImmediate(resolve));
  flushSync(() => {});
}
beforeEach(() => {
  useSpaces.getState().hydrate(
    ["a", "b"].map((id) => ({
      id,
      name: id,
      root: "C:/a",
      env: { kind: "local" },
      createdAt: 1,
      updatedAt: 1,
    })),
    "a",
  );
  useWorkspaceEnvStore.getState().setEnv({ kind: "local" });
  vi.useFakeTimers();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue(result);
  const counters = { sidebar: 0, palette: 0 };
  globalThis.__teraxSearchPage = {
    bind: vi.fn().mockResolvedValue("1"),
    next: (consumer: SearchConsumer) => ({
      pageEpoch: "1",
      consumer,
      requestId: ++counters[consumer],
    }),
  };
});
afterEach(async () => {
  hosts.splice(0).forEach((h) => {
    h.unmount();
  });
  vi.useRealTimers();
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
  delete globalThis.__teraxSearchPage;
});
it.each([
  { enabled: false },
  { scope: null },
  { query: "" },
  { query: "  " },
  { composing: true },
  { pageEpoch: null },
])("无有效搜索条件时不假报页绑定loading", async (change) => {
  const h = host();
  h.render({ ...input, ...change });
  await advance(0);
  expect(h.value().status).not.toBe("searching");
  expect(h.value().status).not.toBe("debouncing");
  expect(globalThis.__teraxSearchPage?.bind).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});
it.each(["hide", "clear", "scope", "unmount", "null"])(
  "页绑定pending期间%s使旧身份不复活",
  async (change) => {
    const pending: Array<{
      resolve: (epoch: string) => void;
      reject: (error: unknown) => void;
    }> = [];
    const bridge = globalThis.__teraxSearchPage;
    if (!bridge) throw new Error("missing fixture");
    bridge.bind = vi.fn(
      () =>
        new Promise<string>((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
    );
    const h = host();
    h.render(input);
    await advance(0);
    expect(pending).toHaveLength(1);
    expect(h.value().status).toBe("searching");
    expect(h.value().response).toBeNull();
    if (change === "unmount") {
      h.unmount();
      hosts.pop();
    } else
      h.render({
        ...input,
        ...(change === "hide"
          ? { enabled: false }
          : change === "clear"
            ? { query: "" }
            : change === "scope"
              ? { scope: { ...a, spaceId: "b", root: "C:/b" } }
              : { pageEpoch: null }),
      });
    pending[0].resolve("1");
    await advance(1000);
    expect(invoke).not.toHaveBeenCalled();
    if (change !== "unmount") {
      expect(h.value().response).toBeNull();
      expect(h.value().errorCode).toBeNull();
      if (change !== "scope") expect(h.value().status).toBe("idle");
    }
  },
);
it("显式null页身份立即停用已自动绑定请求，不与undefined混同", async () => {
  const h = host();
  h.render(input);
  await advance(0);
  await advance(200);
  expect(h.value().response).toEqual(result);
  h.render({ ...input, pageEpoch: null });
  await advance(0);
  expect(h.value().response).toBeNull();
  expect(h.value().status).toBe("idle");
});
it("真实hook开启到IPC，切scope/hide后旧成功失败不抢新状态", async () => {
  for (const fail of [false, true]) {
    let resolve!: (value: SearchResponse) => void,
      reject!: (error: unknown) => void;
    const old = new Promise<SearchResponse>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void old.catch(() => {});
    vi.mocked(invoke).mockImplementation((command) =>
      command === "fs_grep_cancel" ? Promise.resolve(undefined) : old,
    );
    const h = host();
    h.render(input);
    await advance(0);
    await advance(200);
    expect(invoke).toHaveBeenCalledWith(
      "fs_grep_interactive",
      expect.objectContaining({ root: "C:/a" }),
    );
    expect(h.value().status).toBe("searching");
    h.render({ ...input, scope: { ...a, spaceId: "b", root: "C:/b" } });
    h.render({ ...input, enabled: false });
    if (fail) reject("NOT_AUTHORIZED");
    else resolve(result);
    await advance(0);
    expect(h.value().status).toBe("idle");
    expect(h.value().response).toBeNull();
    expect(h.value().errorCode).toBeNull();
  }
});
it("bind挂起时scope ABA与卸载阻止发IPC", async () => {
  let resolve: (value: string) => void = () => {};
  if (!globalThis.__teraxSearchPage) throw new Error("missing fixture");
  globalThis.__teraxSearchPage.bind = () =>
    new Promise((yes) => {
      resolve = yes;
    });
  const h = host();
  h.render(input);
  h.render({ ...input, scope: { ...a, spaceId: "b" } });
  h.render(input);
  h.unmount();
  hosts.pop();
  resolve("1");
  await advance(1000);
  expect(invoke).not.toHaveBeenCalled();
});
it.each(
  ["space", "env", "failed-root", "hydrated"].flatMap((kind) =>
    [false, true].map((reject) => ({ kind, reject })),
  ),
)(
  "真实store同batch $kind ABA阻断旧$reject发布并重新调度两个consumer",
  async ({ kind, reject }) => {
    const pending: Array<{
      resolve(value: SearchResponse): void;
      reject(error: unknown): void;
    }> = [];
    vi.mocked(invoke).mockImplementation((command) =>
      command === "fs_grep_cancel"
        ? Promise.resolve(undefined)
        : new Promise<SearchResponse>((resolve, reject) =>
            pending.push({ resolve, reject }),
          ),
    );
    const sidebar = storeHost(),
      palette = storeHost("palette");
    await advance(0);
    await advance(200);
    expect(pending).toHaveLength(2);
    const bridge = globalThis.__teraxSearchPage;
    flushSync(() => {
      storeABA(kind);
      for (const old of pending.slice(0, 2)) {
        if (reject) old.reject("NOT_AUTHORIZED");
        else old.resolve(result);
      }
    });
    await advance(0);
    expect(sidebar.value().response).toBeNull();
    expect(palette.value().response).toBeNull();
    expect(sidebar.value().errorCode).toBeNull();
    expect(palette.value().errorCode).toBeNull();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([c]) => c === "fs_grep_cancel")
        .map(([, args]) => args),
    ).toEqual(
      expect.arrayContaining([
        { pageEpoch: "1", consumer: "sidebar", requestId: 1 },
        { pageEpoch: "1", consumer: "palette", requestId: 1 },
      ]),
    );
    expect(
      vi.mocked(invoke).mock.calls.filter(([c]) => c === "fs_grep_cancel"),
    ).toHaveLength(2);
    await advance(200);
    expect(pending).toHaveLength(4);
    expect(globalThis.__teraxSearchPage).toBe(bridge);
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([c]) => c === "fs_grep_interactive")
        .slice(2)
        .map(([, args]) => args),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          root: "C:/a",
          consumer: "sidebar",
          pageEpoch: "1",
          requestId: 2,
        }),
        expect.objectContaining({
          root: "C:/a",
          consumer: "palette",
          pageEpoch: "1",
          requestId: 2,
        }),
      ]),
    );
    pending.slice(2).forEach((p) => {
      p.resolve(result);
    });
    await advance(0);
    expect(sidebar.value().response).toEqual(result);
    expect(palette.value().response).toEqual(result);
  },
);
it.each(
  ["space", "env"].flatMap((kind) =>
    [undefined, "1"].map((pageEpoch) => ({ kind, pageEpoch })),
  ),
)(
  "真实store同batch $kind ABA在pending bind后不调用旧root，epoch=$pageEpoch",
  async ({ kind, pageEpoch }) => {
    const binds: Array<(epoch: string) => void> = [];
    const bridge = globalThis.__teraxSearchPage;
    if (!bridge) throw Error("missing fixture");
    bridge.bind = vi.fn(
      () => new Promise<string>((resolve) => binds.push(resolve)),
    );
    const h = storeHost("sidebar", pageEpoch);
    await advance(pageEpoch ? 200 : 0);
    expect(binds).toHaveLength(1);
    flushSync(() => {
      storeABA(kind);
      binds[0]("1");
    });
    await advance(1000);
    expect(invoke).not.toHaveBeenCalled();
    expect(binds).toHaveLength(2);
    bridge.bind = vi.fn().mockResolvedValue("1");
    binds[1]("1");
    await advance(200);
    expect(h.value().status).toBe("success");
    expect(
      vi.mocked(invoke).mock.calls.filter(([c]) => c === "fs_grep_interactive"),
    ).toHaveLength(1);
  },
);
it("真实store结构相同对象与无关元数据更新不重启请求，卸载移除订阅", async () => {
  let complete!: (value: SearchResponse) => void;
  vi.mocked(invoke).mockImplementation(
    () =>
      new Promise<SearchResponse>((resolve) => {
        complete = resolve;
      }),
  );
  const h = storeHost();
  await advance(200);
  flushSync(() => {
    useSpaces.getState().rename("a", "renamed");
    useWorkspaceEnvStore.getState().setEnv({ kind: "local" });
  });
  complete(result);
  await advance(0);
  expect(h.value().response).toEqual(result);
  expect(invoke).toHaveBeenCalledTimes(1);
  h.unmount();
  hosts.pop();
  flushSync(() => storeABA("space"));
  await advance(300);
  expect(invoke).toHaveBeenCalledTimes(1);
});
it("StrictMode订阅成对清理且同scope ABA只取消当前ticket一次", async () => {
  const subscriptions = { active: 0 };
  const originalSpaces = useSpaces.subscribe,
    originalEnv = useWorkspaceEnvStore.subscribe;
  const spacesSpy = vi
    .spyOn(useSpaces, "subscribe")
    .mockImplementation((listener) => {
      subscriptions.active++;
      const stop = originalSpaces(listener);
      return () => {
        subscriptions.active--;
        stop();
      };
    });
  const envSpy = vi
    .spyOn(useWorkspaceEnvStore, "subscribe")
    .mockImplementation((listener) => {
      subscriptions.active++;
      const stop = originalEnv(listener);
      return () => {
        subscriptions.active--;
        stop();
      };
    });
  vi.mocked(invoke).mockImplementation((command) =>
    command === "fs_grep_cancel"
      ? Promise.resolve(undefined)
      : new Promise(() => {}),
  );
  function Probe() {
    useWorkspaceSearch({ ...input, scope: useStoreScope() });
    return null;
  }
  const h = mountHook(
    () => null,
    () => createElement(StrictMode, null, createElement(Probe)),
  );
  hosts.push(h);
  h.render(undefined);
  await advance(200);
  expect(subscriptions.active).toBe(2);
  flushSync(() => storeABA("space"));
  await advance(0);
  expect(
    vi.mocked(invoke).mock.calls.filter(([c]) => c === "fs_grep_cancel"),
  ).toHaveLength(1);
  h.unmount();
  hosts.pop();
  expect(subscriptions.active).toBe(0);
  spacesSpy.mockRestore();
  envSpy.mockRestore();
});
it("无页桥不降级，失败可重试，隐藏时不初始化", async () => {
  const bridge = globalThis.__teraxSearchPage;
  if (!bridge) throw new Error("missing fixture");
  delete globalThis.__teraxSearchPage;
  const h = host();
  h.render({ ...input, enabled: false });
  await advance(500);
  expect(invoke).not.toHaveBeenCalled();
  h.render(input);
  await advance(0);
  expect(h.value().errorCode).toBe("CANCELLED");
  globalThis.__teraxSearchPage = bridge;
  flushSync(() => h.value().retry());
  await advance(0);
  await advance(200);
  expect(h.value().status).toBe("success");
});
it("卸载只取消该consumer的在途具体identity，另一个consumer仍可完成", async () => {
  let resolveSidebar!: (value: SearchResponse) => void,
    rejectPalette!: (error: unknown) => void;
  const sidebar = new Promise<SearchResponse>((yes) => {
    resolveSidebar = yes;
  });
  const palette = new Promise<SearchResponse>((_, no) => {
    rejectPalette = no;
  });
  void palette.catch(() => {});
  vi.mocked(invoke).mockImplementation((command, args) =>
    command === "fs_grep_cancel"
      ? Promise.resolve(undefined)
      : (args as { consumer: string }).consumer === "sidebar"
        ? sidebar
        : palette,
  );
  const s = host(),
    p = host();
  s.render(input);
  p.render({
    ...input,
    consumer: "palette",
    query: "tt",
    minLength: 2,
    debounceMs: 140,
    maxResults: 80,
  });
  await advance(0);
  await advance(200);
  p.unmount();
  hosts.pop();
  await advance(0);
  expect(invoke).toHaveBeenCalledWith("fs_grep_cancel", {
    pageEpoch: "1",
    consumer: "palette",
    requestId: 1,
  });
  expect(
    vi
      .mocked(invoke)
      .mock.calls.filter(
        ([command, args]) =>
          command === "fs_grep_cancel" &&
          (args as { consumer: string }).consumer === "sidebar",
      ),
  ).toHaveLength(0);
  rejectPalette("NOT_AUTHORIZED");
  resolveSidebar(result);
  await advance(0);
  expect(s.value().status).toBe("success");
  expect(s.value().response).toEqual(result);
});
it("两个真实consumer共享页级allocator且互不取消，IME结束一次", async () => {
  const s = host(),
    p = host();
  s.render(input);
  p.render({
    ...input,
    consumer: "palette",
    query: "tt",
    minLength: 2,
    debounceMs: 140,
    maxResults: 80,
    composing: true,
  });
  await advance(0);
  await advance(200);
  expect(
    vi.mocked(invoke).mock.calls.filter(([c]) => c === "fs_grep_interactive"),
  ).toHaveLength(1);
  p.render({
    ...input,
    consumer: "palette",
    query: "tt",
    minLength: 2,
    debounceMs: 140,
    maxResults: 80,
  });
  await advance(0);
  await advance(139);
  expect(
    vi.mocked(invoke).mock.calls.filter(([c]) => c === "fs_grep_interactive"),
  ).toHaveLength(1);
  await advance(1);
  expect(invoke).toHaveBeenCalledWith(
    "fs_grep_interactive",
    expect.objectContaining({
      consumer: "palette",
      requestId: 1,
      maxResults: 80,
    }),
  );
  expect(s.value().response).toEqual(result);
});
