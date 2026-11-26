import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { native, type GitRepositorySnapshot } from "@/modules/ai/lib/native";
import type { SourceControlSummary } from "./useSourceControl";
import { SourceControlPanel, sourceControlReadOnlySnapshot } from "./SourceControlPanel";
import { useSourceControlPanel } from "./useSourceControlPanel";

vi.mock("@/modules/settings/store", () => ({ setLastWslDistro: vi.fn() }));
vi.mock("@/modules/ai/store/chatStore", () => ({
  useChatStore: (select: (state: unknown) => unknown) => select({
    selectedModelId: "fixture", agentMeta: { status: "idle" }, apiKeys: {},
  }),
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: (select: (state: unknown) => unknown) => select({ locale: "en-US" }),
}));
vi.mock("@/modules/ai/config", () => ({
  resolveModel: () => ({ provider: "openai", id: "fixture" }),
  providerNeedsKey: () => false,
  modelSupportsTemperature: () => false,
}));
vi.mock("@/modules/ai/lib/native", () => ({ native: {
  gitStage: vi.fn(), gitUnstage: vi.fn(), gitDiscard: vi.fn(), gitCommit: vi.fn(),
  gitDiff: vi.fn(), gitFetch: vi.fn(), gitPullFfOnly: vi.fn(), gitPush: vi.fn(),
  gitListBranches: vi.fn(), gitCheckoutBranch: vi.fn(),
} }));
vi.mock("@/modules/explorer/FileIcon", () => ({ FileIcon: () => null }));
vi.mock("@tanstack/react-virtual", () => ({ useVirtualizer: (input: { count: number }) => ({
  getTotalSize: () => input.count * 30,
  getVirtualItems: () => Array.from({ length: input.count }, (_, index) => ({ key: index, index, size: 30, start: index * 30 })),
}) }));

const snapshot: GitRepositorySnapshot = {
  repo: { repoRoot: "/P/alpha", branch: "main", upstream: "origin/main", isDetached: false },
  status: { repoRoot: "/P/alpha", branch: "main", upstream: "origin/main", ahead: 1, behind: 0,
    isDetached: false, truncated: false, changedFiles: [{ path: "src/a.ts", originalPath: null,
      indexStatus: "M", worktreeStatus: "M", staged: true, unstaged: true, untracked: false,
      statusLabel: "modified" }] },
};
const beta: GitRepositorySnapshot = {
  repo: { ...snapshot.repo, repoRoot: "/P/beta", branch: "feature" },
  status: { ...snapshot.status, repoRoot: "/P/beta", branch: "feature", changedFiles: [
    { ...snapshot.status.changedFiles[0], path: "b.ts" },
    { ...snapshot.status.changedFiles[0], path: "c.ts" },
  ] },
};
const external: SourceControlSummary = {
  contextPath: null, repo: null, status: null, repositories: [snapshot, beta], changedCount: 0,
  upstream: null, ahead: 0, behind: 0, hasRepo: false, isLoading: false,
  localError: null, busyAction: null, lastRemoteError: null, actionsAllowed: false,
  disabledReason: "File is outside current workspace", scopeKey: "external",
  scopeIdentity: "space-a", allowRepositoryFallback: false, isCurrent: () => false,
  applyStatus: vi.fn(), refresh: vi.fn(), runRemoteAction: vi.fn(),
};

beforeEach(() => vi.clearAllMocks());

describe("external source-control readonly display (SSR, not GUI)", () => {
  it.each([
    { target: { mode: "follow-context" } as const, files: ["a.ts"] },
    { target: { mode: "fixed", repoRoot: "/P/beta" } as const, files: ["b.ts", "c.ts"] },
  ])("renders space status readonly for $target.mode", ({ target, files }) => {
    const html = renderToStaticMarkup(<SourceControlPanel open sourceControl={external}
      onOpenDiff={vi.fn()} onOpenGitGraph={vi.fn()}
      repositoryTarget={target} onFollowRepositoryContext={vi.fn()}
    />);
    expect(html).toContain("Repositories (2)");
    expect(html).toContain("alpha");
    expect(html).toContain("beta");
    expect(html).toContain("feature");
    for (const file of files) expect(html).toContain(file);
    expect(html).toContain('text-muted-foreground">1</span>');
    expect(html).toContain('text-muted-foreground">2</span>');
    expect(html).toContain("Changed files");
    expect(html).toContain("File is outside current workspace");
    for (const label of ["Stage all changes", "Fetch from remote"]) {
      const element = html.match(new RegExp(`<[^>]*aria-label="${label}"[^>]*>`))?.[0];
      expect(element, label).toMatch(/\sdisabled(?:=|\s|>)/);
    }
    const buttons = Array.from(html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g), (match) => match[0]);
    const graph = buttons.find((button) => button.includes("Commit Graph"))?.split(">")[0];
    expect(graph).toMatch(/\sdisabled(?:=|\s|$)/);
    const push = buttons.find((button) => button.endsWith(">Push</button>"))?.split(">")[0];
    expect(push).toMatch(/\sdisabled(?:=|\s|$)/);
    expect(native.gitListBranches).not.toHaveBeenCalled();
  });

  it("keeps readonly status but rejects actual diff/mutation/AI/commit callbacks", async () => {
    const opened = vi.fn();
    const draft = vi.fn();
    let panel!: ReturnType<typeof useSourceControlPanel>;
    renderToStaticMarkup(createElement(() => {
      panel = useSourceControlPanel(true, sourceControlReadOnlySnapshot(external, snapshot), opened, ["keep draft", draft]);
      return null;
    }));
    expect(panel.fileEntries).toHaveLength(1);
    expect(panel.status?.repoRoot).toBe("/P/alpha");
    expect(panel.canPush).toBe(false);
    expect(panel.canGenerateCommitMessage).toBe(false);
    await panel.selectFile(panel.fileEntries[0]);
    await panel.selectEntry(panel.unstagedEntries[0]);
    await panel.toggleAll();
    await panel.toggleStageFile(panel.fileEntries[0]);
    await panel.stageAllEntries();
    await panel.unstageAllEntries();
    panel.requestDiscardFile(panel.fileEntries[0]);
    await panel.confirmPendingDiscard();
    await panel.generateCommitMessage();
    await panel.commit();
    await panel.push();
    expect(opened).not.toHaveBeenCalled();
    expect(draft).not.toHaveBeenCalled();
    for (const call of Object.values(native)) expect(call).not.toHaveBeenCalled();
    expect(external.runRemoteAction).not.toHaveBeenCalled();
  });
});
