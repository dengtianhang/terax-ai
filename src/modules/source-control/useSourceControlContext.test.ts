import { beforeEach, describe, expect, it, vi } from "vitest";
import { native } from "@/modules/ai/lib/native";
import * as context from "./useSourceControlContext";
import { gitGraphRepositoryPath } from "./repositoryTarget";

vi.mock("@/modules/ai/lib/native", () => ({ native: { gitResolveRepo: vi.fn() } }));
const a = { repoRoot: "/a", branch: "branch-a", upstream: null, isDetached: false };
const b = { repoRoot: "/b", branch: "branch-b", upstream: null, isDetached: false };

beforeEach(() => vi.clearAllMocks());
function open(explicitRoot?: unknown, overrides: Record<string, unknown> = {}) {
  const opened = vi.fn();
  expect(context.openSourceControlGraph).toBeTypeOf("function");
  const result = context.openSourceControlGraph({
    explicitRoot, contextPath: "/a", known: a, knownBranch: "branch-a",
    open: opened, isCurrent: () => true, ...overrides,
  });
  return { opened, result };
}

describe("source-control graph target", () => {
  it("opens only selected B even though live context is A", async () => {
    vi.mocked(native.gitResolveRepo).mockResolvedValue(b);
    const { opened, result } = open("/b");
    await result;
    expect(native.gitResolveRepo).toHaveBeenCalledWith("/b");
    expect(opened.mock.calls).toEqual([[{ repoRoot: "/b", branch: "branch-b" }]]);
  });

  it.each(["null", "throw"])("never falls back to known A when explicit B fails: %s", async (mode) => {
    if (mode === "null") vi.mocked(native.gitResolveRepo).mockResolvedValue(null);
    else vi.mocked(native.gitResolveRepo).mockRejectedValue(new Error("B unreadable"));
    const { opened, result } = open("/b");
    expect(await result).toBeTypeOf("string");
    expect(opened).not.toHaveBeenCalled();
  });

  it("does not fall back to A for an explicitly empty target", async () => {
    const { opened, result } = open("");
    expect(await result).toBeTypeOf("string");
    expect(opened).not.toHaveBeenCalled();
    expect(native.gitResolveRepo).not.toHaveBeenCalled();
  });

  it("retains the zero-argument live-context fast path", async () => {
    const { opened, result } = open();
    await result;
    expect(opened.mock.calls).toEqual([[{ repoRoot: "/a", branch: "branch-a" }]]);
    expect(native.gitResolveRepo).not.toHaveBeenCalled();
  });

  it.each([
    { mode: "follow-context" as const, root: "/a" },
    { mode: "fixed" as const, repoRoot: "/b", root: "/b" },
  ])("resolves the original zero-argument $mode target when no live data exists", async (target) => {
    const path = gitGraphRepositoryPath({ contextPath: "/a", sidebarView: "source-control", target });
    vi.mocked(native.gitResolveRepo).mockResolvedValue(target.root === "/b" ? b : a);
    const { opened, result } = open(undefined, { contextPath: path, known: null });
    await result;
    expect(native.gitResolveRepo).toHaveBeenCalledWith(target.root);
    expect(opened.mock.calls[0][0].repoRoot).toBe(target.root);
  });

  it("never treats an event object as a repository path", async () => {
    vi.mocked(native.gitResolveRepo).mockResolvedValue(a);
    const event = { type: "select", preventDefault: vi.fn() };
    const { opened, result } = open(event, { known: null });
    await result;
    expect(native.gitResolveRepo).toHaveBeenCalledWith("/a");
    expect(opened.mock.calls[0][0].repoRoot).toBe("/a");
  });

  it("does not open a resolved target after its scope became stale", async () => {
    let resolve!: (repo: typeof b) => void;
    vi.mocked(native.gitResolveRepo).mockReturnValue(new Promise((yes) => { resolve = yes; }));
    let current = true;
    const { opened, result } = open("/b", { isCurrent: () => current });
    current = false;
    resolve(b);
    await result;
    expect(opened).not.toHaveBeenCalled();
  });
});
