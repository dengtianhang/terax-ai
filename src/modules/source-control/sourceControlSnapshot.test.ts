import { describe, expect, it, vi } from "vitest";
import { native, type GitRepositorySnapshot } from "@/modules/ai/lib/native";
import * as snapshots from "./useSourceControl";
import * as overview from "./repositoryOverview";

vi.mock("@/modules/ai/lib/native", () => ({
  native: {
    gitRepositoriesSnapshot: vi.fn(),
    gitPanelSnapshot: vi.fn(),
    gitStatus: vi.fn(),
  },
}));

function repository(root: string): GitRepositorySnapshot {
  return {
    repo: { repoRoot: root, branch: "main", upstream: null, isDetached: false },
    status: {
      repoRoot: root, branch: "main", upstream: null, ahead: 0, behind: 0,
      isDetached: false, truncated: false, changedFiles: [],
    },
  };
}

const a = repository("/workspace/a");
const b = repository("/workspace/b");

function read(previousKey = "local\0/workspace", contextKey = "local\0/workspace") {
  expect(snapshots.readSourceControlSnapshot).toBeTypeOf("function");
  return snapshots.readSourceControlSnapshot({
    contextPath: "/workspace", contextKey, reusableRepo: null,
    previous: { contextKey: previousKey, repositories: [a] },
    isCurrent: () => true,
  });
}

describe("source-control discovery isolation", () => {
  it.each([0, 1, 2])("retains %i child snapshots without a current repository", async (count) => {
    const repositories = [a, b].slice(0, count);
    vi.mocked(native.gitRepositoriesSnapshot).mockResolvedValue({ repositories });
    vi.mocked(native.gitPanelSnapshot).mockResolvedValue({ repo: null, status: null });
    const result = await read();
    expect(result).toMatchObject({ repo: null, status: null, repositories, localError: null });
  });

  it("keeps healthy B when current A fails", async () => {
    vi.mocked(native.gitRepositoriesSnapshot).mockResolvedValue({ repositories: [b] });
    vi.mocked(native.gitPanelSnapshot).mockRejectedValue(new Error("A unreadable"));
    expect(await read()).toMatchObject({ repo: null, status: null, repositories: [b], localError: "A unreadable" });
  });

  it("retains the previous discovery only in the same workspace and context", async () => {
    vi.mocked(native.gitRepositoriesSnapshot).mockRejectedValue(new Error("discovery unavailable"));
    vi.mocked(native.gitPanelSnapshot).mockResolvedValue({ repo: null, status: null });
    expect(await read()).toMatchObject({ repositories: [a], localError: "discovery unavailable" });
    expect(await read("other-workspace\0/workspace")).toMatchObject({ repositories: [], localError: "discovery unavailable" });
    expect(await read("local\0/other-context")).toMatchObject({ repositories: [], localError: "discovery unavailable" });
  });

  it("does not start a current-repository read after invalidated discovery", async () => {
    vi.mocked(native.gitRepositoriesSnapshot).mockResolvedValue({ repositories: [b] });
    vi.mocked(native.gitPanelSnapshot).mockClear();
    expect(snapshots.readSourceControlSnapshot).toBeTypeOf("function");
    expect(await snapshots.readSourceControlSnapshot({
      contextPath: "/workspace", contextKey: "local\0/workspace", reusableRepo: null,
      previous: null, isCurrent: () => false,
    })).toBeNull();
    expect(native.gitPanelSnapshot).not.toHaveBeenCalled();
  });

  it("keeps stable-space discovery while an external target has no Git capability", async () => {
    vi.mocked(native.gitRepositoriesSnapshot).mockResolvedValue({ repositories: [a, b] });
    vi.mocked(native.gitPanelSnapshot).mockClear();
    const result = await snapshots.readSourceControlSnapshot({
      discoveryPath: "/workspace",
      contextPath: "/outside/project",
      contextKey: "local\\0/workspace\\0/outside/project",
      reusableRepo: null,
      previous: null,
      enabled: false,
      isCurrent: () => true,
    });
    expect(result).toMatchObject({ repo: null, status: null, repositories: [a, b] });
    expect(native.gitRepositoriesSnapshot).toHaveBeenCalledWith("/workspace");
    expect(native.gitPanelSnapshot).not.toHaveBeenCalled();
  });
});

describe("valid panel repository selection", () => {
  it.each([
    { repositories: [], selected: "/old", context: "/old", expected: undefined },
    { repositories: [b], selected: null, context: null, expected: b },
    { repositories: [a, b], selected: "/missing", context: b.repo.repoRoot, expected: b },
    { repositories: [a, b], selected: "/missing", context: "/old", expected: a },
    { repositories: [a, b], selected: b.repo.repoRoot, context: a.repo.repoRoot, expected: b },
  ])("uses only an available snapshot: $selected / $context", ({ repositories, selected, context, expected }) => {
    expect(overview.selectedRepositorySnapshot).toBeTypeOf("function");
    expect(overview.selectedRepositorySnapshot(repositories, selected, context)).toEqual(expected);
  });
});
