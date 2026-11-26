import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { mountHook } from "@/test/nullHookHost";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { useSpacesBoot } from "@/modules/spaces/lib/useSpacesBoot";
import { isWorkspaceReady, newTabInReadySpace, workspaceSurfaceTabs } from "@/modules/spaces/lib/workspaceReady";
import { useTabs, type Tab } from "@/modules/tabs/lib/useTabs";
import { selectLiveTerminals } from "@/modules/terminal/lib/liveTerminals";
import { useWorkspaceEnvStore, workspaceScopeKey } from "@/modules/workspace";
import { useWorkspaceSwitcher } from "./useWorkspaceSwitcher";

vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn().mockResolvedValue("C:/home") }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/modules/ai/lib/native", () => ({ native: {
  workspaceAuthorize: vi.fn().mockResolvedValue("C:/home"), workspaceCurrentDir: vi.fn().mockResolvedValue("C:/launch"),
} }));
const bootFixture = vi.hoisted(() => ({ env: "local", loadAll: vi.fn() }));
vi.mock("@/modules/settings/preferences", () => ({ usePreferencesStore: { getState: () => ({
  defaultWorkspaceEnv: bootFixture.env, init: vi.fn().mockResolvedValue(undefined),
}) } }));
vi.mock("@/modules/settings/store", () => ({ setLastWslDistro: vi.fn() }));
vi.mock("@/modules/spaces/lib/store", () => ({
  saveActiveId: vi.fn(), saveSpacesList: vi.fn().mockResolvedValue(undefined), loadAll: bootFixture.loadAll,
}));
vi.mock("@/modules/terminal/lib/terminalSessionApi", () => ({ disposeSession: vi.fn() }));
const local = { kind: "local" } as const;
const wsl = { kind: "wsl", distro: "Ubuntu" } as const;
const mounted: Array<{ unmount: () => void }> = [];
const spawned: Array<{ id: number; cwd?: string; env: unknown }> = [];
const mounts = new Map<number, number>();
let draft = "";
let edit!: (value: string) => void;
function Owner({ tab }: { tab: Tab }) {
  const [text, setText] = useState("disk");
  if (tab.kind === "editor") { draft = text; edit = setText; }
  useEffect(() => {
    mounts.set(tab.id, (mounts.get(tab.id) ?? 0) + 1);
    if (tab.kind === "terminal") spawned.push({ id: tab.id, cwd: tab.cwd, env: useWorkspaceEnvStore.getState().env });
  }, [tab]);
  return null;
}
function useChain() {
  const state = useSpaces();
  const runtimeEnv = useWorkspaceEnvStore((s) => s.env);
  const canWarm = useCallback((tab: Tab) => tab.spaceId === state.activeId && isWorkspaceReady(
    state.hydrated, state.spaces.find((space) => space.id === tab.spaceId), runtimeEnv, state.failedRootSpaceIds,
  ), [state, runtimeEnv]);
  const tabs = useTabs({ cwd: "C:/launch" }, canWarm);
  const tabsRef = useRef(tabs.tabs);
  tabsRef.current = tabs.tabs;
  const workspace = useWorkspaceSwitcher({
    tabsRef, workspaceEnv: runtimeEnv, setWorkspaceEnv: useWorkspaceEnvStore.getState().setEnv,
    resetWorkspace: tabs.resetWorkspace, clearWorkspaceState: vi.fn(),
  });
  const meta = state.spaces.find((space) => space.id === state.activeId);
  useEffect(() => {
    if (!meta || workspaceScopeKey(meta.env) === workspaceScopeKey(runtimeEnv)) return;
    let current = true;
    void workspace.adoptWorkspaceEnv(meta.env, () => current && useSpaces.getState().activeId === meta.id &&
      useSpaces.getState().spaces.find((space) => space.id === meta.id) === meta);
    return () => { current = false; };
  }, [meta, runtimeEnv, workspace.adoptWorkspaceEnv]);
  const surface = workspaceSurfaceTabs(tabs.tabs, state, new Set());
  return { ...tabs, ...workspace, live: selectLiveTerminals(surface), owners: surface.filter((tab) => !tab.cold) };
}
async function settled() {
  await new Promise<void>((resolve) => setImmediate(resolve));
  flushSync(() => {});
}
async function setup() {
  const host = mountHook(useChain, (value) => value.owners.map((tab) => createElement(Owner, { key: tab.id, tab })));
  mounted.push(host);
  host.render(undefined);
  await settled();
  flushSync(() => {
    host.value().replaceTabs([
      { id: 10, spaceId: "a", kind: "editor", title: "draft", path: "C:/a/file", dirty: true, preview: false },
      { id: 11, spaceId: "a", kind: "terminal", title: "healthy", cwd: "C:/a", paneTree: { kind: "leaf", id: 111, cwd: "C:/a" }, activeLeafId: 111 },
      { id: 20, spaceId: "b", kind: "terminal", cold: true, title: "wsl", cwd: "/project", paneTree: { kind: "leaf", id: 222, cwd: "/project" }, activeLeafId: 222 },
    ], 10);
    host.value().markBooted();
  });
  flushSync(() => edit("unsaved A"));
  return host;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.clearAllMocks(); spawned.length = 0; mounts.clear();
  bootFixture.env = "local";
  useWorkspaceEnvStore.setState({ env: local });
  useSpaces.getState().hydrate([
    { id: "a", name: "A", root: "C:/a", env: local, createdAt: 1, updatedAt: 1 },
    { id: "b", name: "B", root: "/project", env: wsl, createdAt: 1, updatedAt: 1 },
    { id: "c", name: "C", root: "C:/c", env: local, createdAt: 1, updatedAt: 1 },
  ], "a");
  vi.mocked(invoke).mockImplementation(async (command, args) => command === "wsl_home" ? "/home/wsl" : (args as { path: string }).path);
});
afterEach(async () => {
  for (const host of mounted.splice(0)) host.unmount();
  await settled(); vi.unstubAllGlobals();
});

it.each([true, false])("WSL adopt pending保持cold且保留A owner，成功=%s后自动复评", async (success) => {
  const host = await setup();
  const pending = deferred<string>();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "wsl_home") return "/home/wsl";
    if ((args as { workspace?: { kind: string } }).workspace?.kind === "wsl") return pending.promise;
    return (args as { path: string }).path;
  });
  flushSync(() => { useSpaces.getState().setActive("b"); host.value().setActiveId(20); });
  await settled();
  expect(host.value().live.map((tab) => tab.id)).toEqual([11]);
  expect(spawned.map((spawn) => spawn.id)).toEqual([11]);
  expect(draft).toBe("unsaved A");
  expect(mounts.get(10)).toBe(1); expect(mounts.get(11)).toBe(1);
  if (success) pending.resolve("//wsl.localhost/Ubuntu/home/wsl");
  else pending.reject(new Error("denied"));
  await settled(); await settled();
  expect(host.value().live.map((tab) => tab.id)).toEqual(success ? [11, 20] : [11]);
  expect(spawned).toEqual(success ? [
    { id: 11, cwd: "C:/a", env: local }, { id: 20, cwd: "/project", env: wsl },
  ] : [{ id: 11, cwd: "C:/a", env: local }]);
  expect(useWorkspaceEnvStore.getState().env).toEqual(success ? wsl : local);
  expect(host.value().home).toBe(success ? "/home/wsl" : "C:/home");
  expect(draft).toBe("unsaved A"); expect(mounts.get(10)).toBe(1); expect(mounts.get(11)).toBe(1);
});

it.each([true, false])("默认WSL空存储保持空白，显式新建不得继承host cwd，boot成功=%s", async (success) => {
  bootFixture.env = "wsl:Ubuntu";
  bootFixture.loadAll.mockResolvedValue({ spaces: [], activeId: null, states: new Map() });
  useSpaces.setState({ spaces: [], activeId: null, hydrated: false });
  if (!success) vi.mocked(invoke).mockRejectedValue(new Error("denied"));
  const host = mountHook(() => {
    const chain = useChain();
    useSpacesBoot({
      ready: chain.launchCwdResolved, launchCwd: chain.launchCwd, home: chain.home,
      allocId: chain.allocId, replaceTabs: chain.replaceTabs, markBooted: chain.markBooted,
      setActiveSpaceForNewTabs: chain.setActiveSpaceForNewTabs,
      adoptWorkspaceEnv: chain.adoptWorkspaceEnv, authorizeWorkspacePath: chain.authorizeWorkspacePath,
    });
    return chain;
  }, (value) => value.owners.map((tab) => createElement(Owner, { key: tab.id, tab })));
  mounted.push(host);
  host.render(undefined);
  await settled(); await settled(); await settled();
  host.render(undefined);
  await settled();
  const space = useSpaces.getState().spaces[0];
  expect(space).toMatchObject({ root: success ? "/home/wsl" : null, env: wsl });
  expect(host.value()).toMatchObject({ booted: true, tabs: [], activeId: 0, live: [] });
  expect(spawned).toEqual([]);

  let id: number | undefined;
  flushSync(() => {
    const chain = host.value();
    id = newTabInReadySpace(space.id, useSpaces.getState(), chain.newTabInSpace);
  });
  if (success) {
    assert(id !== undefined);
    expect(host.value().tabs[0]).toMatchObject({ id, cold: true });
    expect(spawned).toEqual([]);
    const tabId = id;
    flushSync(() => host.value().setActiveId(tabId));
    await settled(); await settled();
    expect(host.value().tabs[0]).toMatchObject({ id, cold: false });
    expect(host.value().live).toHaveLength(1);
    expect(host.value().live[0].cwd).toBe("/home/wsl");
  } else {
    expect(id).toBeUndefined();
    expect(host.value()).toMatchObject({ tabs: [], activeId: 0, live: [] });
  }
  expect(spawned).toEqual(success ? [{ id, cwd: "/home/wsl", env: wsl }] : []);
  expect(host.value().live.every((tab) => tab.cwd !== "C:/launch")).toBe(true);
});

it.each(["home", "authorize"])("A到pending B到C逆序完成不能提交旧WSL env/home或启动B，pending=%s", async (stage) => {
  const host = await setup();
  const pending = deferred<string>();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "wsl_home") return stage === "home" ? pending.promise : "/home/obsolete";
    if (stage === "authorize" && (args as { workspace?: { kind: string } }).workspace?.kind === "wsl") return pending.promise;
    return (args as { path: string }).path;
  });
  flushSync(() => { useSpaces.getState().setActive("b"); host.value().setActiveId(20); });
  await settled();
  flushSync(() => { useSpaces.getState().setActive("c"); host.value().setActiveId(10); });
  await settled();
  pending.resolve("/home/obsolete");
  await settled(); await settled();
  expect(useWorkspaceEnvStore.getState().env).toEqual(local);
  expect(host.value().home).toBe("C:/home");
  expect(spawned.map((spawn) => spawn.id)).toEqual([11]);
  expect(vi.mocked(invoke).mock.calls.some(([command, args]) => command === "workspace_authorize" && (args as { path: string }).path === "/home/obsolete")).toBe(stage === "authorize");
});
