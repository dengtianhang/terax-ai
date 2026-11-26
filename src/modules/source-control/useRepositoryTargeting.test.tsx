import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mountHook } from "@/test/nullHookHost";
import { native } from "@/modules/ai/lib/native";
import { useRepositoryTargeting } from "./useRepositoryTargeting";
import { repositoryContextKey } from "./repositoryTarget";

vi.mock("@/modules/ai/lib/native", () => ({ native: { gitResolveRepo: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { info: vi.fn(), error: vi.fn() } }));
const opened = vi.fn();
const panel = vi.fn();
const hosts: Array<{ unmount: () => void }> = [];
let root = "/A";
function setup() {
  const host = mountHook(({ path, ready = true }: { path: string; ready?: boolean }) => {
    root = path;
    return useRepositoryTargeting({
      spaceId: "one", workspaceKey: repositoryContextKey("one", "local", path), spaceRoot: path, ready,
      isContextCurrent: (_space, contextKey) => contextKey === repositoryContextKey("one", "local", root),
      openSourceControl: panel, openCommitHistoryTab: opened,
    });
  });
  hosts.push(host);
  host.render({ path: "/A" });
  return host;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(native.gitResolveRepo).mockImplementation(async (path) => ({ repoRoot: path, branch: "main", upstream: null, isDetached: false }));
});
afterEach(async () => {
  for (const host of hosts.splice(0)) host.unmount();
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
});

it("同space/env根A的fixed target不跟随根B，B可以独立固定", async () => {
  const host = setup();
  await host.value().openInSourceControl("/A/repo");
  flushSync(() => {});
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(host.value().repositoryTarget).toEqual({ mode: "fixed", repoRoot: "/A/repo" });
  host.render({ path: "/B" });
  expect(host.value().repositoryTarget).toEqual({ mode: "follow-context" });
  await host.value().openInSourceControl("/B/repo");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(host.value().repositoryTarget).toEqual({ mode: "fixed", repoRoot: "/B/repo" });
});

it.each([
  { action: "openInSourceControl", returnToA: false },
  { action: "openGitHistory", returnToA: false },
  { action: "openInSourceControl", returnToA: true },
  { action: "openGitHistory", returnToA: true },
] as const)("根A pending $action晚于B完成不提交，ABA=$returnToA旧closure不复活", async ({ action, returnToA }) => {
  const pending = deferred<Awaited<ReturnType<typeof native.gitResolveRepo>>>();
  vi.mocked(native.gitResolveRepo).mockReturnValueOnce(pending.promise);
  const host = setup();
  const old = host.value()[action];
  const request = old("/A/repo");
  host.render({ path: "/B" });
  if (returnToA) host.render({ path: "/A" });
  pending.resolve({ repoRoot: "/A/repo", branch: "main", upstream: null, isDetached: false });
  await request;
  expect(panel).not.toHaveBeenCalled();
  expect(opened).not.toHaveBeenCalled();
  vi.mocked(native.gitResolveRepo).mockClear();
  await old("/A/repo");
  expect(native.gitResolveRepo).not.toHaveBeenCalled();
  expect(panel).not.toHaveBeenCalled();
  expect(opened).not.toHaveBeenCalled();
});

it("根未ready时不发Git解析，恢复后新操作有效", async () => {
  const host = setup();
  host.render({ path: "/A", ready: false });
  await host.value().openInSourceControl("/A/repo");
  await host.value().openGitHistory("/A/repo");
  expect(native.gitResolveRepo).not.toHaveBeenCalled();
  host.render({ path: "/B", ready: true });
  await host.value().openGitHistory("/B/repo");
  expect(opened).toHaveBeenCalledWith({ repoRoot: "/B/repo", branch: "main" });
});
