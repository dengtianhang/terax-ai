import { describe, expect, it, vi, beforeEach } from "vitest";
import { native, type GitRepositorySnapshot, type GitStatusSnapshot } from "@/modules/ai/lib/native";
import * as adapter from "./useRepositorySourceControl";

vi.mock("@/modules/ai/lib/native", () => ({ native: {
  gitStatus: vi.fn(), gitFetch: vi.fn(), gitPullFfOnly: vi.fn(), gitPush: vi.fn(),
} }));

function snapshot(root: string, ahead = 0, behind = 0): GitRepositorySnapshot {
  return {
    repo: { repoRoot: root, branch: root, upstream: "origin/main", isDetached: false },
    status: { repoRoot: root, branch: root, upstream: "origin/main", ahead, behind,
      isDetached: false, truncated: false, changedFiles: [] },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function create(root = "/a", ahead = 0, behind = 0) {
  expect(adapter.createRepositorySourceControl).toBeTypeOf("function");
  return adapter.createRepositorySourceControl(root, snapshot(root, ahead, behind));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(native.gitFetch).mockResolvedValue(undefined);
  vi.mocked(native.gitPullFfOnly).mockResolvedValue(undefined);
  vi.mocked(native.gitPush).mockResolvedValue({ remote: "origin", branch: "main", pushed: true });
});

describe("repository source-control sessions", () => {
  it("selects a fresh B session synchronously and invalidates the actual A callbacks", async () => {
    const selectedA = adapter.selectRepositorySourceControl(null, "local", "/a", snapshot("/a"));
    const pending = deferred<GitStatusSnapshot>();
    vi.mocked(native.gitStatus).mockReturnValueOnce(pending.promise);
    const refreshingA = selectedA.control.refresh();
    const selectedB = adapter.selectRepositorySourceControl(selectedA, "local", "/b", snapshot("/b", 6));
    expect(selectedB.control.getSnapshot()).toMatchObject({ status: { repoRoot: "/b", ahead: 6 }, isLoading: false, busyAction: null, lastRemoteError: null });
    pending.resolve(snapshot("/a", 99).status);
    await refreshingA;
    await selectedA.control.runRemoteAction("push");
    expect(native.gitPush).not.toHaveBeenCalled();
    expect(selectedB.control.getSnapshot().status?.ahead).toBe(6);
  });

  it.each([
    { middleWorkspace: "local", middleRoot: "/b" },
    { middleWorkspace: "wsl:Ubuntu", middleRoot: "/a" },
  ])("retired callbacks stay dead after returning from $middleWorkspace/$middleRoot", async ({ middleWorkspace, middleRoot }) => {
    const first = adapter.selectRepositorySourceControl(null, "local", "/a", snapshot("/a"));
    const middle = adapter.selectRepositorySourceControl(first, middleWorkspace, middleRoot, snapshot(middleRoot));
    const latest = adapter.selectRepositorySourceControl(middle, "local", "/a", snapshot("/a", 7));
    expect(latest).not.toBe(first);
    first.control.applyStatus((status) => ({ ...status, ahead: 50 }));
    await first.control.refresh();
    await first.control.runRemoteAction("push");
    expect(native.gitStatus).not.toHaveBeenCalled();
    expect(native.gitPush).not.toHaveBeenCalled();
    expect(latest.control.getSnapshot().status?.ahead).toBe(7);
  });

  it("returns B status and no A busy/error immediately when scope changes", async () => {
    const old = create();
    vi.mocked(native.gitFetch).mockRejectedValueOnce(new Error("A remote failed"));
    await old.runRemoteAction("fetch");
    old.dispose();
    const current = create("/b", 2);
    expect(current.getSnapshot()).toMatchObject({ status: { repoRoot: "/b", ahead: 2 }, busyAction: null, lastRemoteError: null, isLoading: false });
  });

  it("rejects A completion after B and does not mix returned status", async () => {
    const pendingA = deferred<GitStatusSnapshot>();
    const old = create();
    vi.mocked(native.gitStatus).mockReturnValueOnce(pendingA.promise);
    const refreshingA = old.refresh();
    old.dispose();
    const current = create("/b");
    vi.mocked(native.gitStatus).mockResolvedValueOnce(snapshot("/b", 3).status);
    await current.refresh();
    pendingA.resolve(snapshot("/a", 9).status);
    await refreshingA;
    expect(current.getSnapshot().status).toMatchObject({ repoRoot: "/b", ahead: 3 });
  });

  it("keeps the newest refresh when the same scope completes in reverse", async () => {
    const current = create();
    const first = deferred<GitStatusSnapshot>();
    const second = deferred<GitStatusSnapshot>();
    vi.mocked(native.gitStatus).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const one = current.refresh();
    const two = current.refresh();
    second.resolve(snapshot("/a", 2).status);
    await two;
    first.resolve(snapshot("/a", 1).status);
    await one;
    expect(current.getSnapshot()).toMatchObject({ status: { ahead: 2 }, isLoading: false });
  });

  it("does not let old refresh finally end a newer loading state", async () => {
    const current = create();
    const first = deferred<GitStatusSnapshot>();
    const second = deferred<GitStatusSnapshot>();
    vi.mocked(native.gitStatus).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const one = current.refresh();
    const two = current.refresh();
    first.reject(new Error("old failed"));
    await one;
    expect(current.getSnapshot().isLoading).toBe(true);
    second.resolve(snapshot("/a", 2).status);
    await two;
  });

  it("ignores an old remote catch/finally while a newer remote is busy", async () => {
    const current = create();
    const first = deferred<void>();
    const second = deferred<{ remote: string | null; branch: string | null; pushed: boolean }>();
    vi.mocked(native.gitFetch).mockReturnValueOnce(first.promise);
    vi.mocked(native.gitPush).mockReturnValueOnce(second.promise);
    vi.mocked(native.gitStatus).mockResolvedValue(snapshot("/a", 2).status);
    const one = current.runRemoteAction("fetch");
    const two = current.runRemoteAction("push");
    first.reject(new Error("stale remote error"));
    await one;
    expect(current.getSnapshot()).toMatchObject({ busyAction: "push", lastRemoteError: null });
    second.resolve({ remote: "origin", branch: "main", pushed: true });
    await two;
    expect(current.getSnapshot()).toMatchObject({ busyAction: null, status: { ahead: 2 } });
  });

  it.each(["dispose", "refresh", "remote"])("does not pull or read status after a fetch is invalidated by %s", async (invalidation) => {
    const current = create("/a", 0, 1);
    const fetch = deferred<void>();
    const newer = deferred<GitStatusSnapshot>();
    vi.mocked(native.gitFetch).mockReturnValueOnce(fetch.promise);
    vi.mocked(native.gitStatus).mockReturnValue(newer.promise);
    const pulling = current.runRemoteAction("pull");
    let next: Promise<unknown> | undefined;
    if (invalidation === "dispose") current.dispose();
    else if (invalidation === "refresh") next = current.refresh();
    else next = current.runRemoteAction("push");
    await Promise.resolve();
    const statusCalls = vi.mocked(native.gitStatus).mock.calls.length;
    fetch.resolve();
    await pulling;
    expect(native.gitPullFfOnly).not.toHaveBeenCalled();
    expect(native.gitStatus).toHaveBeenCalledTimes(statusCalls);
    newer.resolve(snapshot("/a").status);
    await next;
  });

  it("does not read status after an always-refresh fetch loses its scope", async () => {
    const current = create();
    const fetch = deferred<void>();
    vi.mocked(native.gitFetch).mockReturnValueOnce(fetch.promise);
    const running = current.refresh({ remote: "always" });
    current.dispose();
    fetch.resolve();
    await running;
    expect(native.gitStatus).not.toHaveBeenCalled();
  });

  it("applies optimistic status only inside the active session", () => {
    const current = create();
    current.applyStatus((status) => ({ ...status, ahead: 5 }));
    expect(current.getSnapshot().status?.ahead).toBe(5);
    current.dispose();
    current.applyStatus((status) => ({ ...status, ahead: 10 }));
    expect(current.getSnapshot().status?.ahead).toBe(5);
  });

  it("uses canonical snapshot roots for every native command", async () => {
    const current = create("C:/repo", 0, 1);
    vi.mocked(native.gitStatus).mockResolvedValue(snapshot("C:/repo").status);
    await current.runRemoteAction("pull");
    expect(native.gitFetch).toHaveBeenCalledWith("C:/repo");
    expect(native.gitPullFfOnly).toHaveBeenCalledWith("C:/repo");
    expect(native.gitStatus).toHaveBeenCalledWith("C:/repo");
  });
});
