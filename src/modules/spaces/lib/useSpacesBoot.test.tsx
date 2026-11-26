import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSpaces } from "./useSpaces";
import { authorizeSpaceRoots, useSpacesBoot } from "./useSpacesBoot";
import { mountHook } from "@/test/nullHookHost";
import { saveActiveId, type SpaceMeta, type SpaceState } from "./store";
import type { WorkspaceEnv } from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";
import { authorizeWorkspacePath, selectWorkspaceRoot } from "@/app/hooks/useWorkspaceSwitcher";
import { isWorkspaceReady } from "./workspaceReady";
import { hydrateTabs } from "./serialize";
import type { Tab } from "@/modules/tabs/lib/useTabs";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/modules/ai/lib/native", () => ({ native: {} }));
const { loadAll, saveSpacesList, preferenceEnv } = vi.hoisted(() => ({
  loadAll: vi.fn(),
  saveSpacesList: vi.fn().mockResolvedValue(undefined),
  preferenceEnv: { value: "local" },
}));
vi.mock("./store", () => ({
  loadAll,
  newSpaceId: () => "launched-space",
  saveSpacesList,
  saveActiveId: vi.fn(),
}));
vi.mock("./serialize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./serialize")>();
  return { ...actual, hydrateTabs: vi.fn(actual.hydrateTabs) };
});
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: {
    getState: () => ({
      defaultWorkspaceEnv: preferenceEnv.value,
      init: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

const local = { kind: "local" } as const;
const wsl = { kind: "wsl", distro: "Ubuntu" } as const;
const spaces: SpaceMeta[] = [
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
  {
    id: "bad",
    name: "Bad",
    root: "/bad",
    env: local,
    createdAt: 1,
    updatedAt: 1,
  },
];

const mounted: Array<{ unmount: () => void }> = [];
afterEach(async () => {
  for (const host of mounted.splice(0)) host.unmount();
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.mocked(hydrateTabs).mockReset();
  preferenceEnv.value = "local";
  useSpaces.getState().hydrate([], null);
  loadAll.mockResolvedValue({ spaces, activeId: "local", states: new Map() });
});

describe("空间恢复授权", () => {
  it("失败root保留持久路径，但切空间仍不可ready；显式同路径重试成功才恢复", async () => {
    const authorize = vi.fn(async (path: string) => path === "/bad" ? null : path);
    const host = mountHook(() => useSpacesBoot({
      ready: true,
      launchCwd: "C:/launch",
      home: "C:/home",
      allocId: () => 1,
      replaceTabs: vi.fn(),
      markBooted: vi.fn(),
      setActiveSpaceForNewTabs: vi.fn(),
      adoptWorkspaceEnv: vi.fn().mockResolvedValue("C:/home"),
      authorizeWorkspacePath: authorize,
    }));
    mounted.push(host);
    host.render(undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const readiness = (id: string) => {
      const state = useSpaces.getState();
      const space = state.spaces.find((candidate) => candidate.id === id);
      return isWorkspaceReady(state.hydrated, space, space?.env ?? local, state.failedRootSpaceIds);
    };
    expect(readiness("local")).toBe(true);
    expect(readiness("bad")).toBe(false);
    expect(useSpaces.getState().spaces.find((space) => space.id === "bad")?.root).toBe("/bad");
    for (const id of ["bad", "local", "bad"]) useSpaces.getState().setActive(id);
    expect(readiness("bad")).toBe(false);
    vi.mocked(invoke).mockRejectedValueOnce(new Error("denied"));
    await selectWorkspaceRoot("/bad", local, () => true, (root) => useSpaces.getState().setRoot("bad", root));
    expect(readiness("bad")).toBe(false);
    vi.mocked(invoke).mockResolvedValueOnce("/bad");
    await selectWorkspaceRoot("/bad", local, () => true, (root) => useSpaces.getState().setRoot("bad", root));
    expect(readiness("bad")).toBe(true);
    expect(saveSpacesList).toHaveBeenLastCalledWith(expect.arrayContaining([expect.objectContaining({ id: "bad", root: "/bad" })]));
    expect(saveSpacesList.mock.calls.every(([saved]) => Array.isArray(saved))).toBe(true);
  });

  it("first_space_boots_without_shell：WSL默认环境使用已授权WSL home，不借用launch host cwd", async () => {
    preferenceEnv.value = "wsl:Ubuntu";
    loadAll.mockResolvedValue({
      spaces: [],
      activeId: null,
      states: new Map(),
    });
    const adoptWorkspaceEnv = vi.fn().mockResolvedValue("/home/ubuntu");
    const allocId = vi.fn(() => 1);
    const replaceTabs = vi.fn();
    const host = mountHook(() =>
      useSpacesBoot({
        ready: true,
        launchCwd: "C:/launch",
        home: "C:/home",
        allocId,
        replaceTabs,
        markBooted: vi.fn(),
        setActiveSpaceForNewTabs: vi.fn(),
        adoptWorkspaceEnv,
        authorizeWorkspacePath: vi.fn(),
      }),
    );
    mounted.push(host);
    host.render(undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(adoptWorkspaceEnv).toHaveBeenCalledWith(wsl);
    expect(useSpaces.getState().spaces[0]).toMatchObject({
      root: "/home/ubuntu",
      env: wsl,
    });
    expect(useSpaces.getState().spaces[0].root).not.toBe("C:/launch");
    expect(saveSpacesList).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ id: "default", root: "/home/ubuntu", env: wsl }),
    ]);
    expect(saveActiveId).toHaveBeenCalledExactlyOnceWith("default");
    expect(replaceTabs).toHaveBeenCalledExactlyOnceWith([], 0);
    expect(allocId).not.toHaveBeenCalled();
  });

  it("空存储的WSL home解析失败保持root null，供App阻断ready", async () => {
    preferenceEnv.value = "wsl:Ubuntu";
    loadAll.mockResolvedValue({
      spaces: [],
      activeId: null,
      states: new Map(),
    });
    const host = mountHook(() =>
      useSpacesBoot({
        ready: true,
        launchCwd: "C:/launch",
        home: "C:/home",
        allocId: () => 1,
        replaceTabs: vi.fn(),
        markBooted: vi.fn(),
        setActiveSpaceForNewTabs: vi.fn(),
        adoptWorkspaceEnv: vi.fn().mockResolvedValue(null),
        authorizeWorkspacePath: vi.fn(),
      }),
    );
    mounted.push(host);
    host.render(undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(useSpaces.getState().spaces[0].root).toBeNull();
  });

  it("按每个SpaceMeta.env授权root，保存canonical root并保留失败root", async () => {
    const authorize = vi.fn(async (path: string, env: WorkspaceEnv) =>
      path === "/bad"
        ? null
        : env.kind === "wsl"
          ? "/canonical/same"
          : "C:/same",
    );
    const result = await authorizeSpaceRoots(spaces, authorize);
    expect(authorize.mock.calls).toEqual([
      ["/same", local],
      ["/same", wsl],
      ["/bad", local],
    ]);
    expect(result.spaces.map((space) => space.root)).toEqual([
      "C:/same",
      "/canonical/same",
      "/bad",
    ]);
  });

  it("真实boot使用授权helper将WSL host canonical回映，空空间恢复不补终端", async () => {
    loadAll.mockResolvedValue({ spaces, activeId: "wsl", states: new Map() });
    vi.mocked(invoke).mockImplementation(async (_command, args) => {
      const { path, workspace } = args as {
        path: string;
        workspace: WorkspaceEnv;
      };
      if (path === "/bad") throw new Error("denied");
      return workspace.kind === "wsl"
        ? "//wsl.localhost/Ubuntu/canonical/project"
        : "C:/canonical/project";
    });
    const replaceTabs = vi.fn();
    const host = mountHook(() =>
      useSpacesBoot({
        ready: true,
        launchCwd: "C:/launch",
        home: "C:/home",
        allocId: () => 1,
        replaceTabs,
        markBooted: vi.fn(),
        setActiveSpaceForNewTabs: vi.fn(),
        adoptWorkspaceEnv: vi.fn().mockResolvedValue("/home/test"),
        authorizeWorkspacePath,
      }),
    );
    mounted.push(host);
    host.render(undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(useSpaces.getState().spaces.map((space) => space.root)).toEqual([
      "C:/canonical/project",
      "/canonical/project",
      "/bad",
    ]);
    expect(invoke).toHaveBeenCalledWith("workspace_authorize", {
      path: "/same",
      workspace: wsl,
    });
    expect(invoke).toHaveBeenCalledWith("workspace_authorize", {
      path: "/bad",
      workspace: local,
    });
    expect(replaceTabs).toHaveBeenCalledExactlyOnceWith([], 0);
  });

  it.each([
    { activePaths: [], expectedActiveId: 0 },
    { activePaths: ["/same/first.ts", "/same/second.ts"], expectedActiveId: 41 },
  ])(
    "empty_active_does_not_select_other_spaces: $activePaths",
    async ({ activePaths, expectedActiveId }) => {
      loadAll.mockResolvedValue({
        spaces: spaces.slice(0, 2),
        activeId: "wsl",
        states: new Map<string, SpaceState>([
          ["local", {
            tabs: [{ kind: "editor", path: "/same/other.ts" }],
            activeTabIndex: 0,
          }],
          ["wsl", {
            tabs: activePaths.map((path) => ({ kind: "editor", path })),
            activeTabIndex: 99,
          }],
        ]),
      });
      let nextId = 40;
      const replaceTabs = vi.fn();
      const host = mountHook(() =>
        useSpacesBoot({
          ready: true,
          launchCwd: "C:/launch",
          home: "C:/home",
          allocId: () => nextId++,
          replaceTabs,
          markBooted: vi.fn(),
          setActiveSpaceForNewTabs: vi.fn(),
          adoptWorkspaceEnv: vi.fn().mockResolvedValue("/home/test"),
          authorizeWorkspacePath: vi.fn(async (path: string) => path),
        }),
      );
      mounted.push(host);
      host.render(undefined);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(replaceTabs).toHaveBeenCalledExactlyOnceWith(
        [
          expect.objectContaining({ id: 40, spaceId: "local", path: "/same/other.ts" }),
          ...activePaths.map((path) => expect.objectContaining({ spaceId: "wsl", path })),
        ],
        expectedActiveId,
      );
    },
  );

  it("failed_load_does_not_write", async () => {
    loadAll.mockRejectedValueOnce(new Error("spaces read failed"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const replaceTabs = vi.fn();
    const markBooted = vi.fn();
    const host = mountHook(() =>
      useSpacesBoot({
        ready: true,
        launchCwd: "C:/launch",
        home: "C:/home",
        allocId: () => 1,
        replaceTabs,
        markBooted,
        setActiveSpaceForNewTabs: vi.fn(),
        adoptWorkspaceEnv: vi.fn(),
        authorizeWorkspacePath: vi.fn(),
      }),
    );
    mounted.push(host);
    host.render(undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(markBooted).toHaveBeenCalledTimes(1);
    expect(saveSpacesList).not.toHaveBeenCalled();
    expect(saveActiveId).not.toHaveBeenCalled();
    expect(replaceTabs).not.toHaveBeenCalled();
  });

  it("恢复split所有leaf cwd按所属space.env授权，不能只授权活动子目录", async () => {
    loadAll.mockResolvedValue({
      spaces: spaces.slice(0, 2),
      activeId: "local",
      states: new Map([
        ["local", { tabs: [], activeTabIndex: 0 }],
        ["wsl", { tabs: [], activeTabIndex: 0 }],
      ]),
    });
    const localTab: Tab = {
      id: 1,
      spaceId: "local",
      kind: "terminal",
      title: "terminal",
      cwd: "/same/active",
      activeLeafId: 1,
      paneTree: {
        kind: "split",
        id: 4,
        dir: "row",
        children: [
          { kind: "leaf", id: 1, cwd: "/same/active" },
          { kind: "leaf", id: 2, cwd: "/same/inactive" },
        ],
      },
    };
    const wslTab: Tab = {
      id: 3,
      spaceId: "wsl",
      kind: "terminal",
      title: "terminal",
      cwd: "/same/active",
      activeLeafId: 3,
      paneTree: { kind: "leaf", id: 3, cwd: "/same/active" },
    };
    vi.mocked(hydrateTabs)
      .mockReturnValueOnce([localTab])
      .mockReturnValueOnce([wslTab]);
    const authorize = vi.fn(async (path: string) => path);
    const host = mountHook(() =>
      useSpacesBoot({
        ready: true,
        launchCwd: "C:/launch",
        home: "C:/home",
        allocId: () => 1,
        replaceTabs: vi.fn(),
        markBooted: vi.fn(),
        setActiveSpaceForNewTabs: vi.fn(),
        adoptWorkspaceEnv: vi.fn().mockResolvedValue("C:/home"),
        authorizeWorkspacePath: authorize,
      }),
    );
    mounted.push(host);
    host.render(undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(authorize.mock.calls).toContainEqual(["/same", local]);
    expect(authorize.mock.calls).toContainEqual(["/same", wsl]);
    expect(authorize.mock.calls).toContainEqual(["/same/active", local]);
    expect(authorize.mock.calls).toContainEqual(["/same/inactive", local]);
    expect(authorize.mock.calls).toContainEqual(["/same/active", wsl]);
  });

  it.each([false, true])(
    "真实boot回写split canonical cwd并隔离授权失败：%s",
    async (failInactive) => {
      loadAll.mockResolvedValue({
        spaces: spaces.slice(0, 2),
        activeId: "wsl",
        states: new Map([
          ["local", { tabs: [], activeTabIndex: 0 }],
          ["wsl", { tabs: [], activeTabIndex: 0 }],
        ]),
      });
      const localTab: Tab = {
        id: 1,
        spaceId: "local",
        kind: "terminal",
        title: "local",
        cwd: "/same/active",
        activeLeafId: 1,
        paneTree: { kind: "leaf", id: 1, cwd: "/same/active" },
      };
      const wslTab: Tab = {
        id: 2,
        spaceId: "wsl",
        kind: "terminal",
        title: "wsl",
        cwd: "/same/active",
        activeLeafId: 2,
        paneTree: {
          kind: "split",
          id: 4,
          dir: "row",
          children: [
            { kind: "leaf", id: 2, cwd: "/same/active" },
            { kind: "leaf", id: 3, cwd: "/same/inactive" },
          ],
        },
      };
      vi.mocked(hydrateTabs)
        .mockReturnValueOnce([localTab])
        .mockReturnValueOnce([wslTab]);
      vi.mocked(invoke).mockImplementation(async (_command, args) => {
        const { path, workspace } = args as {
          path: string;
          workspace: WorkspaceEnv;
        };
        if (
          failInactive &&
          workspace.kind === "wsl" &&
          path === "/same/inactive"
        )
          throw new Error("denied");
        const suffix = path.split("/").slice(-1)[0];
        return workspace.kind === "wsl"
          ? `//wsl$/Ubuntu/canonical/${suffix}`
          : `C:/canonical/${suffix}`;
      });
      const replaced: Tab[][] = [];
      const host = mountHook(() =>
        useSpacesBoot({
          ready: true,
          launchCwd: "C:/launch",
          home: "C:/home",
          allocId: () => 9,
          replaceTabs: (tabs) => replaced.push(tabs),
          markBooted: vi.fn(),
          setActiveSpaceForNewTabs: vi.fn(),
          adoptWorkspaceEnv: vi.fn().mockResolvedValue("/home/test"),
          authorizeWorkspacePath,
        }),
      );
      mounted.push(host);
      host.render(undefined);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const blocked = host.value();
      expect(blocked).toBeInstanceOf(Set);
      expect(blocked.has(1)).toBe(false);
      expect(blocked.has(2)).toBe(failInactive);
      expect(replaced[0][0]).toMatchObject({
        cwd: "C:/canonical/active",
        paneTree: { cwd: "C:/canonical/active" },
      });
      expect(replaced[0][1]).toMatchObject({
        cwd: "/canonical/active",
        paneTree: {
          children: [
            { cwd: "/canonical/active" },
            { cwd: failInactive ? "/same/inactive" : "/canonical/inactive" },
          ],
        },
      });
    },
  );

  it("scope切换不会解除失败tab阻断，健康tab仍可用", async () => {
    loadAll.mockResolvedValue({
      spaces: spaces.slice(0, 2),
      activeId: "wsl",
      states: new Map([
        ["local", { tabs: [], activeTabIndex: 0 }],
        ["wsl", { tabs: [], activeTabIndex: 0 }],
      ]),
    });
    const localTab: Tab = {
      id: 1,
      spaceId: "local",
      kind: "terminal",
      title: "local",
      cwd: "/same/active",
      activeLeafId: 1,
      paneTree: { kind: "leaf", id: 1, cwd: "/same/active" },
    };
    const blockedTab: Tab = {
      id: 2,
      spaceId: "wsl",
      kind: "terminal",
      title: "wsl",
      cwd: "/same/inactive",
      activeLeafId: 2,
      paneTree: { kind: "leaf", id: 2, cwd: "/same/inactive" },
    };
    vi.mocked(hydrateTabs)
      .mockReturnValueOnce([localTab])
      .mockReturnValueOnce([blockedTab]);
    vi.mocked(invoke).mockImplementation(async (_command, args) => {
      const { path, workspace } = args as {
        path: string;
        workspace: WorkspaceEnv;
      };
      if (workspace.kind === "wsl" && path === "/same/inactive")
        throw new Error("denied");
      return path;
    });
    const params = {
      ready: true,
      launchCwd: "C:/launch",
      home: "C:/home",
      allocId: () => 9,
      replaceTabs: vi.fn(),
      markBooted: vi.fn(),
      setActiveSpaceForNewTabs: vi.fn(),
      adoptWorkspaceEnv: vi.fn().mockResolvedValue("/home/test"),
      authorizeWorkspacePath,
    } as const;
    const host = mountHook<
      Parameters<typeof useSpacesBoot>[0],
      ReturnType<typeof useSpacesBoot>
    >((input) => useSpacesBoot(input));
    mounted.push(host);
    host.render({ ...params, scopeKey: "wsl:Ubuntu" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(host.value()).toEqual(new Set([2]));

    host.render({ ...params, scopeKey: "local" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    host.render({ ...params, scopeKey: "wsl:Ubuntu" });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(host.value()).toEqual(new Set([2]));
    expect(host.value().has(1)).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(4);
  });

  it("真实boot按SpaceMeta.env授权恢复root后再hydrate", async () => {
    const authorize = vi.fn(async (path: string, env: WorkspaceEnv) =>
      path === "/bad"
        ? null
        : env.kind === "wsl"
          ? "/canonical/same"
          : "C:/same",
    );
    const replaced: unknown[] = [];
    const host = mountHook(() =>
      useSpacesBoot({
        ready: true,
        launchCwd: "C:/launch",
        home: "C:/home",
        allocId: () => 1,
        replaceTabs: (tabs) => replaced.push(tabs),
        markBooted: vi.fn(),
        setActiveSpaceForNewTabs: vi.fn(),
        adoptWorkspaceEnv: vi.fn().mockResolvedValue("C:/home"),
        authorizeWorkspacePath: authorize,
      }),
    );
    mounted.push(host);
    host.render(undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(authorize).toHaveBeenCalledWith("/same", local);
    expect(authorize).toHaveBeenCalledWith("/same", wsl);
    expect(authorize).toHaveBeenCalledWith("/bad", local);
    expect(saveSpacesList).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: "local", root: "C:/same" }),
        expect.objectContaining({
          id: "wsl",
          root: "/canonical/same",
        }),
        expect.objectContaining({ id: "bad", root: "/bad" }),
      ]),
    );
    expect(useSpaces.getState().spaces[0].root).toBe("C:/same");
    expect(replaced).toHaveLength(1);
  });
});

describe("显式目录启动", () => {
  async function boot(
    explicitLaunchDir?: string,
    options?: Partial<Parameters<typeof useSpacesBoot>[0]>,
  ) {
    let allocId = 0;
    let markBooted!: () => void;
    const booted = new Promise<void>((resolve) => { markBooted = resolve; });
    const replaceTabs = vi.fn();
    const host = mountHook(() => useSpacesBoot({
      ready: true,
      launchCwd: "C:/launch",
      explicitLaunchDir,
      home: "C:/home",
      allocId: () => ++allocId,
      replaceTabs,
      markBooted,
      setActiveSpaceForNewTabs: vi.fn(),
      adoptWorkspaceEnv: vi.fn().mockResolvedValue("C:/home"),
      authorizeWorkspacePath: async (path) => path,
      ...options,
    }));
    mounted.push(host);
    host.render(undefined);
    await booted;
    return { state: useSpaces.getState(), replaceTabs };
  }

  it.each([undefined, "C:/launch"])("恢复已保存标签页，显式目录为 %s", async (explicitLaunchDir) => {
    const projectA = { ...spaces[0], id: "a", root: "C:/a" };
    const projectB = { ...spaces[0], id: "b", root: "C:/launch" };
    loadAll.mockResolvedValue({
      spaces: [projectA, projectB],
      activeId: "a",
      states: new Map<string, SpaceState>([
        ["a", { tabs: [{ kind: "editor", path: "C:/a/one.ts" }], activeTabIndex: 0 }],
        ["b", { tabs: [{ kind: "editor", path: "C:/launch/two.ts" }], activeTabIndex: 0 }],
      ]),
    });
    const { state, replaceTabs } = await boot(explicitLaunchDir);
    expect(state.spaces.map((space) => space.id)).toEqual(["a", "b"]);
    expect(state.activeId).toBe(explicitLaunchDir ? "b" : "a");
    expect(replaceTabs).toHaveBeenCalledWith([
      expect.objectContaining({ spaceId: "a", path: "C:/a/one.ts" }),
      expect.objectContaining({ spaceId: "b", path: "C:/launch/two.ts" }),
    ], explicitLaunchDir ? 2 : 1);
    if (explicitLaunchDir) expect(saveActiveId).toHaveBeenCalledWith("b");
    else expect(saveActiveId).not.toHaveBeenCalled();
  });

  it("新建空间按默认 WSL 环境授权 Windows 盘路径", async () => {
    preferenceEnv.value = "wsl:Ubuntu";
    const authorize = vi.fn(async (path: string) => path);
    const { state, replaceTabs } = await boot("C:/launch", { authorizeWorkspacePath: authorize });
    expect(authorize).toHaveBeenCalledWith("/mnt/c/launch", wsl);
    expect(state.activeId).toBe("launched-space");
    expect(state.spaces.find((space) => space.id === state.activeId)).toMatchObject({
      id: "launched-space", name: "launch", root: "/mnt/c/launch", env: wsl,
    });
    expect(saveSpacesList).toHaveBeenCalledWith(state.spaces);
    expect(replaceTabs).toHaveBeenCalledWith([], 0);
  });

  it("启动 WSL 共享路径时复用对应发行版的空间", async () => {
    const adopt = vi.fn().mockResolvedValue("/home/user");
    const { state } = await boot("//wsl.localhost/ubuntu/same", { adoptWorkspaceEnv: adopt });
    expect(adopt).toHaveBeenCalledExactlyOnceWith(wsl);
    expect(state.activeId).toBe("wsl");
    expect(state.spaces).toHaveLength(spaces.length);
    expect(saveActiveId).toHaveBeenCalledWith("wsl");
  });

  it("启动目录授权失败时恢复原空间", async () => {
    const authorize = vi.fn(async (path: string) => {
      if (path === "C:/launch") throw new Error("unavailable");
      return path;
    });
    const { state } = await boot("C:/launch", { authorizeWorkspacePath: authorize });
    expect(authorize).toHaveBeenCalledWith("C:/launch", local);
    expect(state.activeId).toBe("local");
    expect(saveActiveId).not.toHaveBeenCalled();
    expect(saveSpacesList).not.toHaveBeenCalled();
  });

  it("首次显式启动使用授权后的目录且保持空标签页", async () => {
    loadAll.mockResolvedValue({ spaces: [], activeId: null, states: new Map() });
    const { state, replaceTabs } = await boot("C:/launch", {
      authorizeWorkspacePath: async () => "C:/canonical/launch",
    });
    expect(state.activeId).toBe("default");
    expect(state.spaces).toMatchObject([{ id: "default", root: "C:/canonical/launch", env: local }]);
    expect(replaceTabs).toHaveBeenCalledWith([], 0);
  });
});
