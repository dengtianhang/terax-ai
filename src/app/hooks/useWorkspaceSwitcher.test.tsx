import { flushSync } from "react-dom";
import { useRef } from "react";
import { useWorkspaceCwd } from "@/modules/tabs/lib/useWorkspaceCwd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { native } from "@/modules/ai/lib/native";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import type { WorkspaceEnv } from "@/modules/workspace";
import { mountHook } from "@/test/nullHookHost";
import { useTabs } from "@/modules/tabs/lib/useTabs";
import * as readiness from "@/modules/spaces/lib/workspaceReady";
import * as switcher from "./useWorkspaceSwitcher";

const platform = vi.hoisted(() => ({ windows: false }));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  get IS_WINDOWS() {
    return platform.windows;
  },
}));

vi.mock("@/modules/terminal/lib/terminalSessionApi", () => ({ disposeSession: vi.fn() }));

vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn().mockResolvedValue("C:\\Users\\test"),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue("authorized"),
}));
vi.mock("@/modules/ai/lib/native", () => ({
  native: {
    workspaceAuthorize: vi.fn().mockResolvedValue("authorized"),
    workspaceCurrentDir: vi.fn().mockResolvedValue("/launch"),
  },
}));
vi.mock("@/modules/workspace", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/modules/workspace")>(),
  LOCAL_WORKSPACE: { kind: "local" },
  getWslHome: vi.fn().mockResolvedValue("/home/test"),
  parseWorkspaceScopeKey: () => ({ kind: "local" }),
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: { getState: () => ({ defaultWorkspaceEnv: "local" }) },
}));
vi.mock("@/modules/spaces/lib/store", () => ({
  saveSpacesList: vi.fn().mockResolvedValue(undefined),
  saveActiveId: vi.fn(),
  deleteSpaceData: vi.fn(),
  newSpaceId: () => "new",
}));
const local: WorkspaceEnv = { kind: "local" };
const wsl: WorkspaceEnv = { kind: "wsl", distro: "Ubuntu" };
const mounted: Array<{ unmount: () => void }> = [];
function setup(tabs: Tab[] = [], initialEnv: WorkspaceEnv = local) {
  const cleared: string[] = [];
  const reset: string[] = [];
  let env = initialEnv;
  const host = mountHook(() =>
    switcher.useWorkspaceSwitcher({
      tabsRef: { current: tabs },
      workspaceEnv: env,
      setWorkspaceEnv: (next) => {
        env = next;
      },
      clearWorkspaceState: () => {
        cleared.push("clear");
      },
      resetWorkspace: (root) => {
        if (root) reset.push(root);
      },
    }),
  );
  mounted.push(host);
  host.render(undefined);
  return { host, cleared, reset, env: () => env };
}
function meta() {
  return useSpaces.getState().spaces[0];
}
beforeEach(() => {
  vi.clearAllMocks();
  platform.windows = false;
  useWorkspaceEnvStore.setState({ env: local });
  vi.mocked(native.workspaceAuthorize)
    .mockReset()
    .mockImplementation(async (path) => path.replace(/\\/g, "/"));
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (_command, args) => {
      const path = (args as { path?: string } | undefined)?.path;
      return path?.replace(/\\/g, "/") ?? "authorized";
    });
  useSpaces.getState().hydrate(
    [
      {
        id: "a",
        name: "A",
        root: "/p",
        env: local,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    "a",
  );
});
afterEach(async () => {
  for (const host of mounted.splice(0)) host.unmount();
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("显式空间环境切换", () => {
  it("成功返回解析home，owner原子提交同空间root/env", async () => {
    const { host, cleared, reset, env } = setup();
    const nextHome = await host.value().switchWorkspace(wsl);
    expect(nextHome).toBe("/home/test");
    useSpaces.getState().setEnv("a", wsl, nextHome);
    expect(meta()).toMatchObject({ root: "/home/test", env: wsl });
    expect(env()).toEqual(wsl);
    expect(cleared).toEqual(["clear"]);
    expect(reset).toEqual(["/home/test"]);
    expect(invoke).toHaveBeenCalledWith("workspace_authorize", {
      path: "/home/test",
      workspace: wsl,
    });
  });

  it("显式回到Local使用规范化local home而非旧WSL root", async () => {
    const { host, env, reset } = setup([], wsl);
    const root = await host.value().switchWorkspace(local);
    expect(root).toBe("C:/Users/test");
    expect(reset).toEqual(["C:/Users/test"]);
    expect(env()).toEqual(local);
    expect(invoke).toHaveBeenCalledWith("workspace_authorize", {
      path: "C:/Users/test",
      workspace: local,
    });
  });

  it.each([
    {
      canonical: "//wsl.localhost/Ubuntu/home/canonical",
      want: "/home/canonical",
    },
    { canonical: "C:/Users/canonical", want: "/mnt/c/Users/canonical" },
    { canonical: "//wsl.localhost/Debian/home/test", want: null },
  ])("环境切换只提交可回映的$canonical", async ({ canonical, want }) => {
    const { host, cleared, reset, env } = setup();
    vi.mocked(invoke).mockResolvedValueOnce(canonical);
    expect(await host.value().switchWorkspace(wsl)).toBe(want);
    expect(reset).toEqual(want ? [want] : []);
    expect(cleared).toEqual(want ? ["clear"] : []);
    expect(env()).toEqual(want ? wsl : local);
  });

  it("同环境选择不清理现存session", async () => {
    const { host, cleared, reset } = setup();
    expect(await host.value().switchWorkspace(local)).toBeNull();
    expect(cleared).toEqual([]);
    expect(reset).toEqual([]);
  });

  it("root/env一起通知订阅者，不出现新env配旧root", () => {
    const seen: Array<{ root: string | null; env: WorkspaceEnv }> = [];
    const unsubscribe = useSpaces.subscribe((state) => {
      seen.push({ root: state.spaces[0].root, env: state.spaces[0].env });
    });
    useSpaces.getState().setEnv("a", wsl, "/home/test");
    unsubscribe();
    expect(seen).toEqual([{ root: "/home/test", env: wsl }]);
  });

  it("授权失败不销毁session、不切env、不改root", async () => {
    const { host, cleared, reset, env } = setup();
    vi.mocked(invoke).mockRejectedValueOnce(new Error("denied"));
    const result = await host.value().switchWorkspace(wsl);
    expect(result).toBeNull();
    expect(cleared).toEqual([]);
    expect(reset).toEqual([]);
    expect(env()).toEqual(local);
    expect(meta().root).toBe("/p");
  });

  it("异步授权完成前失效不会清理新空间", async () => {
    const { host, cleared, reset, env } = setup();
    const pending = deferred<string>();
    vi.mocked(invoke).mockReturnValueOnce(pending.promise);
    let current = true;
    const running = host.value().switchWorkspace(wsl, () => current);
    await Promise.resolve();
    current = false;
    pending.resolve("authorized");
    expect(await running).toBeNull();
    expect(cleared).toEqual([]);
    expect(reset).toEqual([]);
    expect(env()).toEqual(local);
  });

  it("dirty editor guard仍阻止切换", async () => {
    const { host, cleared } = setup([
      {
        id: 1,
        spaceId: "a",
        kind: "editor",
        title: "dirty",
        path: "/p/file",
        preview: false,
        dirty: true,
      },
    ]);
    expect(await host.value().switchWorkspace(wsl)).toBeNull();
    expect(cleared).toEqual([]);
    expect(meta().root).toBe("/p");
  });

  it("同空间逆序请求让旧授权完成失效", async () => {
    const { host, cleared, env } = setup();
    const pending = deferred<string>();
    vi.mocked(invoke).mockReturnValueOnce(pending.promise);
    const first = host.value().switchWorkspace(wsl);
    await Promise.resolve();
    expect(await host.value().switchWorkspace(local)).toBeNull();
    pending.resolve("/home/test");
    expect(await first).toBeNull();
    expect(cleared).toEqual([]);
    expect(env()).toEqual(local);
  });

  it("授权等待期间新增dirty editor也不得丢失", async () => {
    const tabs: Tab[] = [];
    const { host, cleared, env } = setup(tabs);
    const pending = deferred<string>();
    vi.mocked(invoke).mockReturnValueOnce(pending.promise);
    const running = host.value().switchWorkspace(wsl);
    await Promise.resolve();
    tabs.push({
      id: 1,
      spaceId: "a",
      kind: "editor",
      title: "dirty",
      path: "/p/file",
      preview: false,
      dirty: true,
    });
    pending.resolve("authorized");
    expect(await running).toBeNull();
    expect(cleared).toEqual([]);
    expect(env()).toEqual(local);
  });

  it("恢复已有空间只采用env/home，不覆盖持久化root", async () => {
    const { host } = setup();
    await host.value().adoptWorkspaceEnv(wsl);
    expect(meta().root).toBe("/p");
  });
});

describe("目标空间新终端", () => {
  it("当前健康A不能放行失败B，健康B使用自己的root/env正常创建", async () => {
    const a = meta();
    const b = { ...a, id: "b", root: "/home/b", env: wsl };
    useSpaces.getState().hydrate([a, b], "a", {}, new Set(["b"]));
    const host = mountHook(() => useTabs());
    mounted.push(host);
    host.render(undefined);
    const initialCount = host.value().tabs.length;
    flushSync(() => readiness.newTabInReadySpace("b", useSpaces.getState(), host.value().newTabInSpace));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(host.value().tabs).toHaveLength(initialCount);
    useSpaces.getState().setRoot("b", "/home/b");
    flushSync(() => readiness.newTabInReadySpace("b", useSpaces.getState(), host.value().newTabInSpace));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(host.value().tabs).toHaveLength(initialCount + 1);
    expect(host.value().tabs[initialCount]).toMatchObject({ spaceId: "b", cwd: "/home/b" });
    expect(useSpaces.getState().spaces.find((space) => space.id === "b")?.env).toEqual(wsl);
  });
});

describe("后台terminal cwd所属环境授权", () => {
  it("同一路径按leaf所属space授权，未知leaf不借用全局env", async () => {
    expect(switcher.authorizeTerminalCwd).toBeTypeOf("function");
    const tabs: Tab[] = [
      {
        id: 1,
        spaceId: "local",
        kind: "terminal",
        title: "local",
        cwd: "/same",
        activeLeafId: 1,
        paneTree: { kind: "leaf", id: 1, cwd: "/same" },
      },
      {
        id: 2,
        spaceId: "wsl",
        kind: "terminal",
        title: "wsl",
        cwd: "/same",
        activeLeafId: 2,
        paneTree: { kind: "leaf", id: 2, cwd: "/same" },
      },
    ];
    const spaces = [
      {
        id: "local",
        name: "Local",
        root: "/same",
        env: local,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "wsl",
        name: "WSL",
        root: "/same",
        env: wsl,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const authorized = new Map<string, string>();
    const authorize = vi.fn(async (path: string) => path);
    for (const leafId of [1, 2, 1, 99]) {
      await switcher.authorizeTerminalCwd(
        tabs,
        spaces,
        leafId,
        "/same",
        authorized,
        authorize,
      );
    }
    expect(authorize.mock.calls).toEqual([
      ["/same", local],
      ["/same", wsl],
      ["/same", local],
    ]);
  });
});

describe("OSC7只提交已验证的可继承cwd", () => {
  const tab = (): Tab => ({
    id: 1, spaceId: "a", kind: "terminal", title: "terminal", cwd: "/p",
    activeLeafId: 1, paneTree: { kind: "leaf", id: 1, cwd: "/p" },
  });
  function setupCwd(authorize: (path: string, env: WorkspaceEnv) => Promise<string | null>) {
    expect(switcher.useTerminalCwdAuthorization).toBeTypeOf("function");
    const tabsRef = { current: [tab()] };
    const committed: Array<[number, string]> = [];
    const host = mountHook(() => switcher.useTerminalCwdAuthorization(
      tabsRef, (id, cwd) => committed.push([id, cwd]), authorize,
    ));
    mounted.push(host);
    host.render(undefined);
    return { host, tabsRef, committed };
  }

  it("authorize返回logical canonical，pending不是成功缓存，失败不缓存", async () => {
    const pending = deferred<string | null>();
    const authorize = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(null);
    const cache = new Map<string, string>();
    const running = switcher.authorizeTerminalCwd([tab()], useSpaces.getState().spaces, 1, "/reported", cache, authorize);
    expect(cache.size).toBe(0);
    expect(await switcher.authorizeTerminalCwd([tab()], useSpaces.getState().spaces, 1, "/reported", cache, authorize)).toBeNull();
    expect(cache.size).toBe(0);
    pending.resolve("/logical/canonical");
    expect(await running).toBe("/logical/canonical");
    expect(cache.size).toBe(0);
    const key = JSON.stringify(["a", local, "/p", "/reported"]);
    cache.set(key, "/logical/canonical");
    expect(await switcher.authorizeTerminalCwd([tab()], useSpaces.getState().spaces, 1, "/reported", cache, authorize)).toBe("/logical/canonical");
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  it("生产handler连接真实tabs/cwd hook：真实cwd保持shell报告且继承能力调用时生效", async () => {
    const pending = deferred<string | null>();
    const authorize = vi.fn().mockResolvedValueOnce(null).mockReturnValueOnce(pending.promise);
    const host = mountHook(() => {
      const state = useTabs();
      const tabsRef = useRef(state.tabs);
      tabsRef.current = state.tabs;
      const { authorizeCwd, resolveCwd } = switcher.useTerminalCwdAuthorization(tabsRef,
        (id, cwd) => flushSync(() => state.setLeafCwd(id, cwd)), authorize);
      const cwd = useWorkspaceCwd(state.tabs[0], state.tabs, "/p", "a:local", resolveCwd);
      return { state, onCwd: authorizeCwd, cwd, resolveCwd };
    });
    mounted.push(host);
    host.render(undefined);
    flushSync(() => host.value().state.replaceTabs([tab()], 1));
    await host.value().onCwd(1, "/denied");
    expect(host.value().state.tabs[0]).toMatchObject({ cwd: "/denied", paneTree: { cwd: "/denied" } });
    expect(host.value().cwd.inheritedCwdForNewTab()).toBe("/p");
    const running = host.value().onCwd(1, "/reported");
    const inherited = host.value().cwd.inheritedCwdForNewTab;
    expect(inherited()).toBe("/p");
    pending.resolve("/canonical");
    await running;
    expect(host.value().state.tabs[0]).toMatchObject({ cwd: "/reported", paneTree: { cwd: "/reported" } });
    expect(host.value().cwd.inheritedCwdForNewTab).toBe(inherited);
    expect(inherited()).toBe("/canonical");
    expect(host.value().resolveCwd("/reported")).toBe("/canonical");
  });

  it("未知space owner与未知leaf都不发送授权IPC", async () => {
    const authorize = vi.fn().mockResolvedValue("/unexpected");
    const { host, tabsRef, committed } = setupCwd(authorize);
    tabsRef.current = [{ ...tab(), spaceId: "missing" }];
    await host.value().authorizeCwd(1, "/unknown-owner");
    await host.value().authorizeCwd(99, "/unknown-leaf");
    expect(authorize).not.toHaveBeenCalled();
    expect(committed).toEqual([]);
  });

  it("授权失败保留真实shell cwd但不产生继承能力；成功只产生canonical继承能力", async () => {
    const authorize = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce("/canonical");
    const { host, committed } = setupCwd(authorize);
    await host.value().authorizeCwd(1, "/denied");
    expect(committed).toEqual([[1, "/denied"]]);
    expect(host.value().resolveCwd("/denied")).toBeNull();
    await host.value().authorizeCwd(1, "/reported");
    expect(committed).toEqual([[1, "/denied"], [1, "/reported"]]);
    expect(host.value().resolveCwd("/reported")).toBe("/canonical");
    await host.value().authorizeCwd(99, "/unknown");
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  it("同leaf逆序授权不能产生旧继承能力，最新失败仍保留真实报告", async () => {
    const old = deferred<string | null>();
    const latest = deferred<string | null>();
    const authorize = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    const { host, committed } = setupCwd(authorize);
    const first = host.value().authorizeCwd(1, "/old");
    const second = host.value().authorizeCwd(1, "/latest");
    latest.resolve("/canonical/latest");
    await second;
    old.resolve("/canonical/old");
    await first;
    expect(committed).toEqual([[1, "/old"], [1, "/latest"]]);
    expect(host.value().resolveCwd("/latest")).toBe("/canonical/latest");
    expect(host.value().resolveCwd("/old")).toBeNull();
    const delayed = deferred<string | null>();
    authorize.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(null);
    const third = host.value().authorizeCwd(1, "/delayed");
    await host.value().authorizeCwd(1, "/failure");
    delayed.resolve("/canonical/delayed");
    await third;
    expect(committed).toEqual([[1, "/old"], [1, "/latest"], [1, "/delayed"], [1, "/failure"]]);
    expect(host.value().resolveCwd("/delayed")).toBeNull();
    expect(host.value().resolveCwd("/failure")).toBeNull();
  });

  it.each(["hydrated", "failed", "runtime", "null-root"])("缓存成功后%s失效也不可继承", async (change) => {
    const { host } = setupCwd(vi.fn().mockResolvedValue("/canonical"));
    await host.value().authorizeCwd(1, "/reported");
    expect(host.value().resolveCwd("/reported")).toBe("/canonical");
    if (change === "hydrated") useSpaces.setState({ hydrated: false });
    if (change === "failed") useSpaces.setState({ failedRootSpaceIds: new Set(["a"]) });
    if (change === "runtime") useWorkspaceEnvStore.setState({ env: wsl });
    if (change === "null-root") useSpaces.getState().setRoot("a", null);
    expect(host.value().resolveCwd("/reported")).toBeNull();
  });

  it.each(["closed", "owner", "env", "runtime", "root"])("%s变化使旧授权结果无效", async (change) => {
    const pending = deferred<string | null>();
    const { host, tabsRef, committed } = setupCwd(vi.fn().mockReturnValue(pending.promise));
    const running = host.value().authorizeCwd(1, "/pending");
    if (change === "closed") tabsRef.current = [];
    if (change === "owner") tabsRef.current = [{ ...tab(), spaceId: "other" }];
    if (change === "env") useSpaces.getState().setEnv("a", wsl, "/home/test");
    if (change === "runtime") useWorkspaceEnvStore.setState({ env: wsl });
    if (change === "root") useSpaces.getState().setRoot("a", "/new-root");
    pending.resolve("/canonical/stale");
    await running;
    expect(committed).toEqual([[1, "/pending"]]);
    expect(host.value().resolveCwd("/pending")).toBeNull();
    if (change === "runtime") {
      useWorkspaceEnvStore.setState({ env: local });
      expect(host.value().resolveCwd("/pending")).toBeNull();
    }
  });
});

describe("显式目录选择", () => {
  it("root null且运行env未恢复时，仍可按meta.env授权目录后恢复ready", async () => {
    setup();
    const space = { ...meta(), root: null, env: wsl };
    useSpaces.getState().hydrate([space], "a");
    let runtimeEnv: WorkspaceEnv = local;
    vi.mocked(invoke).mockResolvedValueOnce("//wsl$/Ubuntu/home/recovered");
    await switcher.selectWorkspaceRoot("/home/recovered", space.env, () => true, (root) => {
      runtimeEnv = space.env;
      useSpaces.getState().setRoot("a", root);
    });
    const state = useSpaces.getState();
    expect(readiness.isWorkspaceReady(state.hydrated, state.spaces[0], runtimeEnv, state.failedRootSpaceIds)).toBe(true);
    expect(state.spaces[0]).toMatchObject({ root: "/home/recovered", env: wsl });
    expect(invoke).toHaveBeenCalledWith("workspace_authorize", { path: "/home/recovered", workspace: wsl });
  });

  it("仅采用环境不清失败标记，显式已授权root/env提交才清除", () => {
    const space = meta();
    useSpaces.getState().hydrate([space], "a", {}, new Set(["a"]));
    useSpaces.getState().setEnv("a", local);
    expect(useSpaces.getState().failedRootSpaceIds.has("a")).toBe(true);
    useSpaces.getState().setEnv("a", wsl, "/home/recovered");
    expect(useSpaces.getState().failedRootSpaceIds.has("a")).toBe(false);
  });

  it.each([
    { canonical: "//wsl$/Ubuntu/home/chosen", want: "/home/chosen" },
    { canonical: "D:/work/chosen", want: "/mnt/d/work/chosen" },
    { canonical: "//wsl$/Debian/home/chosen", want: null },
  ])("显式WSL导航回映$canonical且拒绝跨distro", async ({ canonical, want }) => {
    setup([], wsl);
    vi.mocked(invoke).mockResolvedValueOnce(canonical);
    const selected: string[] = [];
    await switcher.selectWorkspaceRoot(
      "/chosen",
      wsl,
      () => true,
      (root) => selected.push(root),
    );
    expect(selected).toEqual(want ? [want] : []);
    expect(invoke).toHaveBeenCalledWith("workspace_authorize", {
      path: "/chosen",
      workspace: wsl,
    });
  });

  it("授权成功且scope有效才更新root并执行显式导航回调", async () => {
    setup();
    expect(switcher.selectWorkspaceRoot).toBeTypeOf("function");
    const sent: string[] = [];
    await switcher.selectWorkspaceRoot(
      "/chosen",
      local,
      () => true,
      (path) => {
        useSpaces.getState().setRoot("a", path);
        sent.push(path);
      },
    );
    expect(meta().root).toBe("/chosen");
    expect(sent).toEqual(["/chosen"]);
    expect(invoke).toHaveBeenCalledWith("workspace_authorize", {
      path: "/chosen",
      workspace: local,
    });
  });

  it.each(["denied", "stale"])("%s选择不改root、不发送cd", async (mode) => {
    setup();
    expect(switcher.selectWorkspaceRoot).toBeTypeOf("function");
    const pending = deferred<string>();
    vi.mocked(invoke).mockReturnValueOnce(pending.promise);
    const sent: string[] = [];
    let current = true;
    const running = switcher.selectWorkspaceRoot(
      "/chosen",
      local,
      () => current,
      (path) => {
        useSpaces.getState().setRoot("a", path);
        sent.push(path);
      },
    );
    if (mode === "denied") {
      pending.reject(new Error("denied"));
    } else {
      current = false;
      pending.resolve("authorized");
    }
    await running;
    expect(meta().root).toBe("/p");
    expect(sent).toEqual([]);
  });
});

describe("recent directory selection", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { alert: vi.fn() });
  });

  it("applies the authorized logical path after checking the directory kind", async () => {
    platform.windows = true;
    vi.mocked(invoke)
      .mockResolvedValueOnce("D:\\Canonical")
      .mockResolvedValueOnce({ kind: "dir" });
    const apply = vi.fn();
    const onUnavailable = vi.fn();

    await switcher.selectWorkspaceRoot("D:\\Chosen\\", local, () => true, apply, {
      requireDirectory: true,
      onUnavailable,
    });

    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["workspace_authorize", { path: "D:/Chosen", workspace: local }],
      ["fs_stat", { path: "D:/Canonical", workspace: local }],
    ]);
    expect(apply).toHaveBeenCalledExactlyOnceWith("D:/Canonical");
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it.each([
    { path: "relative", env: local },
    { path: "//wsl$/Ubuntu/home", env: local },
    { path: "/home", env: wsl },
  ])("rejects $path outside the local history scope before IPC", async ({ path, env }) => {
    const apply = vi.fn();
    const onUnavailable = vi.fn();

    await switcher.selectWorkspaceRoot(path, env, () => true, apply, {
      requireDirectory: true,
      onUnavailable,
    });

    expect(invoke).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(onUnavailable).toHaveBeenCalledOnce();
  });

  it.each(["denied", "nonlocal", "file", "missing"] as const)(
    "reports a current %s directory selection without applying it",
    async (mode) => {
      platform.windows = true;
      const ipc = vi.mocked(invoke);
      if (mode === "denied") {
        ipc.mockRejectedValueOnce(new Error("denied"));
      } else {
        ipc.mockResolvedValueOnce(
          mode === "nonlocal" ? "//wsl$/Ubuntu/home" : "D:/Canonical",
        );
        if (mode === "file") ipc.mockResolvedValueOnce({ kind: "file" });
        if (mode === "missing") ipc.mockRejectedValueOnce(new Error("missing"));
      }
      const apply = vi.fn();
      const onUnavailable = vi.fn();

      await switcher.selectWorkspaceRoot("D:/Chosen", local, () => true, apply, {
        requireDirectory: true,
        onUnavailable,
      });

      expect(invoke).toHaveBeenCalledTimes(
        mode === "file" || mode === "missing" ? 2 : 1,
      );
      expect(apply).not.toHaveBeenCalled();
      expect(onUnavailable).toHaveBeenCalledOnce();
    },
  );

  it.each([true, false])("ignores a stale directory stat result (success %s)", async (success) => {
    const stat = deferred<{ kind: "dir" }>();
    const started = deferred<void>();
    vi.mocked(invoke)
      .mockResolvedValueOnce("/canonical")
      .mockImplementationOnce(() => {
        started.resolve(undefined);
        return stat.promise;
      });
    let current = true;
    const apply = vi.fn();
    const onUnavailable = vi.fn();
    const request = switcher.selectWorkspaceRoot(
      "/chosen",
      local,
      () => current,
      apply,
      { requireDirectory: true, onUnavailable },
    );

    expect(await Promise.race([
      started.promise.then(() => "stat"),
      request.then(() => "applied"),
    ])).toBe("stat");
    current = false;
    if (success) stat.resolve({ kind: "dir" });
    else stat.reject(new Error("missing"));
    await request;

    expect(apply).not.toHaveBeenCalled();
    expect(onUnavailable).not.toHaveBeenCalled();
  });
});
