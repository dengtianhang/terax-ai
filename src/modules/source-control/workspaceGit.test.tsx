import { useState } from "react";
import { flushSync } from "react-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountHook } from "@/test/nullHookHost";
import { native, type GitRepositorySnapshot } from "@/modules/ai/lib/native";
import type { Tab } from "@/modules/tabs";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import { useSourceControlContext } from "./useSourceControlContext";

vi.mock("@/modules/settings/store", () => ({ setLastWslDistro: vi.fn() }));
vi.mock("@/modules/ai/lib/native", () => ({ native: {
  canonicalize: vi.fn(async (path: string) => path),
  gitRepositoriesSnapshot: vi.fn(), gitPanelSnapshot: vi.fn(), gitResolveRepo: vi.fn(),
  gitStatus: vi.fn(), gitFetch: vi.fn(), gitPush: vi.fn(), gitPullFfOnly: vi.fn(),
} }));

const repository = (root: string): GitRepositorySnapshot => ({
  repo: { repoRoot: root, branch: "main", upstream: "origin/main", isDetached: false },
  status: { repoRoot: root, branch: "main", upstream: "origin/main", ahead: 1, behind: 0,
    isDetached: false, truncated: false, changedFiles: [] },
});
const alpha = repository("/P/alpha");
const beta = repository("/P/beta");
const editor = (path = "/P/alpha/src/main.ts"): Tab => ({
  id: 1, kind: "editor", spaceId: "one", title: "main.ts", path, dirty: false, preview: false,
});
const history: Tab = { id: 2, kind: "git-history", spaceId: "one", title: "history", repoRoot: "/P/beta" };
const opened = vi.fn();
const focusListeners = new Set<() => void>();
type Input = { activeTab?: Tab; spaceId?: string; spaceRoot?: string; ready?: boolean; fixed?: string; autoRefresh?: boolean };
function useContext(input: Input) {
  Object.assign(window, {
    setTimeout,
    clearTimeout,
    addEventListener(type: string, listener: () => void) {
      if (type === "focus") focusListeners.add(listener);
    },
    removeEventListener(type: string, listener: () => void) {
      if (type === "focus") focusListeners.delete(listener);
    },
  });
  const [draft] = useState("unfinished draft");
  const result = useSourceControlContext({
    activeTab: input.activeTab, tabs: input.activeTab ? [input.activeTab] : [],
    activeTerminalLeafCwd: null, explorerRoot: input.spaceRoot ?? "/P",
    spaceId: input.spaceId ?? "one", spaceRoot: input.spaceRoot ?? "/P", workspaceReady: input.ready ?? true,
    launchCwd: "/OLD", launchCwdResolved: true, home: "/HOME",
    sidebarView: "source-control", sidebarCollapsed: false, explorerGitDecorations: false,
    autoRefresh: input.autoRefresh,
    repositoryTarget: input.fixed ? { mode: "fixed", repoRoot: input.fixed } : { mode: "follow-context" },
    cycleSidebarView: vi.fn(), openCommitHistoryTab: opened,
  });
  return { ...result, draft };
}
async function settled() {
  await new Promise<void>((resolve) => setImmediate(resolve));
  flushSync(() => {});
}
beforeEach(() => {
  vi.clearAllMocks();
  focusListeners.clear();
  useWorkspaceEnvStore.setState({ env: { kind: "local" } });
  vi.mocked(native.canonicalize).mockImplementation(async (path) => path);
  vi.mocked(native.gitRepositoriesSnapshot).mockResolvedValue({ repositories: [alpha, beta] });
  vi.mocked(native.gitResolveRepo).mockImplementation(async (path) =>
    path.startsWith("/P/beta") ? beta.repo : path.startsWith("/P/alpha") ? alpha.repo : null);
  vi.mocked(native.gitPanelSnapshot).mockResolvedValue({ repo: beta.repo, status: beta.status });
  vi.mocked(native.gitStatus).mockImplementation(async (path) => path === beta.repo.repoRoot ? beta.status : alpha.status);
});

describe("mounted stable-space Git context (createRoot, not GUI)", () => {
  it("honors the auto-refresh preference while preserving manual refresh and repository scope", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const host = mountHook(useContext);
    try {
      host.render({ activeTab: editor(), autoRefresh: false });
      await vi.advanceTimersByTimeAsync(1);
      await settled();
      expect(native.gitRepositoriesSnapshot).not.toHaveBeenCalled();
      expect(focusListeners.size).toBe(0);

      await host.value().sourceControl.refresh({ remote: "never" });
      await settled();
      expect(native.gitRepositoriesSnapshot).toHaveBeenCalledWith("/P");
      expect(host.value().sourceControl.repo?.repoRoot).toBe("/P/alpha");

      vi.clearAllMocks();
      host.render({ activeTab: editor(), fixed: "/P/beta", autoRefresh: false });
      await vi.advanceTimersByTimeAsync(1);
      await settled();
      expect(native.gitRepositoriesSnapshot).not.toHaveBeenCalled();
      expect(host.value().sourceControl.repo).toBeNull();
      expect(host.value().sourceControl.isLoading).toBe(false);
      await host.value().sourceControl.refresh({ remote: "never" });
      await settled();
      expect(host.value().sourceControl.repo?.repoRoot).toBe("/P/beta");

      host.render({ activeTab: editor(), autoRefresh: true });
      await vi.advanceTimersByTimeAsync(1);
      await settled();
      expect(host.value().sourceControl.repo?.repoRoot).toBe("/P/alpha");
      expect(focusListeners.size).toBe(1);

      vi.clearAllMocks();
      await vi.advanceTimersByTimeAsync(2000);
      for (const focus of focusListeners) focus();
      await vi.advanceTimersByTimeAsync(400);
      await settled();
      expect(native.gitRepositoriesSnapshot).toHaveBeenCalledWith("/P");
      expect(native.gitFetch).not.toHaveBeenCalled();

      vi.clearAllMocks();
      await vi.advanceTimersByTimeAsync(2000);
      for (const focus of focusListeners) focus();
      host.render({ activeTab: editor(), autoRefresh: false });
      await vi.advanceTimersByTimeAsync(400);
      await settled();
      expect(focusListeners.size).toBe(0);
      expect(native.gitRepositoriesSnapshot).not.toHaveBeenCalled();
    } finally {
      host.unmount();
      vi.useRealTimers();
    }
  });

  it("keeps alpha/beta discovery on P when beta history becomes active", async () => {
    const host = mountHook(useContext);
    try {
      host.render({ activeTab: editor() });
      await settled();
      vi.mocked(native.gitRepositoriesSnapshot).mockClear();
      host.render({ activeTab: history });
      await settled();
      expect(native.gitRepositoriesSnapshot).toHaveBeenCalledWith("/P");
      expect(native.gitRepositoriesSnapshot).not.toHaveBeenCalledWith("/P/beta");
      expect(host.value().sourceControl.repositories).toEqual([alpha, beta]);
      expect(host.value().sourceControl.repo?.repoRoot).toBe("/P/beta");
    } finally { host.unmount(); }
  });

  it.each(["editor", "markdown", "ai-diff", "git-diff", "git-history", "git-commit-file"] as const)(
    "retains P list but blocks external %s, fixed target, graph and retired callbacks", async (kind) => {
      const host = mountHook(useContext);
      try {
        host.render({ activeTab: editor() });
        await settled();
        const old = host.value();
        vi.clearAllMocks();
        const outside = { ...editor("/outside/file.md"), kind, repoRoot: "/outside" } as Tab;
        const first = host.render({ activeTab: outside, fixed: "/P/alpha" });
        expect(first.sourceControl.actionsAllowed).toBe(false);
        expect(first.sourceControl.repositories).toEqual([alpha, beta]);
        await settled();
        await host.value().sourceControl.runRemoteAction("push");
        await host.value().openGitGraphFromContext("/P/alpha");
        await old.sourceControl.runRemoteAction("push");
        await old.openGitGraphFromContext();
        expect(native.gitPush).not.toHaveBeenCalled();
        expect(native.gitFetch).not.toHaveBeenCalled();
        expect(native.gitResolveRepo).not.toHaveBeenCalled();
        expect(opened).not.toHaveBeenCalled();
        expect(host.value().sourceControl.disabledReason).toContain("outside current workspace");
        host.render({ activeTab: editor() });
        await settled();
        vi.clearAllMocks();
        await old.sourceControl.refresh({ remote: "always" });
        await old.sourceControl.runRemoteAction("push");
        expect(native.gitStatus).not.toHaveBeenCalled();
        expect(native.gitPush).not.toHaveBeenCalled();
        expect(host.value().draft).toBe("unfinished draft");
      } finally { host.unmount(); }
    },
  );

  it("resolves the nearest nested repository rather than reusing outer TTL status", async () => {
    const host = mountHook(useContext);
    const nested = repository("/P/alpha/nested");
    try {
      host.render({ activeTab: editor() });
      await settled();
      vi.mocked(native.gitResolveRepo).mockResolvedValue(nested.repo);
      vi.mocked(native.gitStatus).mockResolvedValue(nested.status);
      host.render({ activeTab: editor("/P/alpha/nested/src/index.ts") });
      await settled();
      expect(native.gitResolveRepo).toHaveBeenCalledWith("/P/alpha/nested/src");
      expect(host.value().sourceControl.repo?.repoRoot).toBe(nested.repo.repoRoot);
    } finally { host.unmount(); }
  });

  it("does not read a space-external ancestor repository or a symlink escape", async () => {
    const host = mountHook(useContext);
    try {
      vi.mocked(native.gitResolveRepo).mockResolvedValue(repository("/").repo);
      host.render({ activeTab: editor("/P/readme.md") });
      await settled();
      expect(host.value().sourceControl.repo).toBeNull();
      expect(native.gitStatus).not.toHaveBeenCalled();
      vi.clearAllMocks();
      vi.mocked(native.canonicalize).mockResolvedValue("/outside");
      host.render({ activeTab: editor("/P/link/file.ts") });
      await settled();
      expect(native.gitResolveRepo).not.toHaveBeenCalled();
      expect(host.value().sourceControl.actionsAllowed).toBe(false);
    } finally { host.unmount(); }
  });

  it("invalidates old callbacks for different spaces sharing root and environment", async () => {
    const host = mountHook(useContext);
    try {
      host.render({ activeTab: editor() });
      await settled();
      const old = host.value();
      const first = host.render({ activeTab: { ...editor(), spaceId: "two" }, spaceId: "two" });
      expect(first.sourceControl.repositories).toEqual([]);
      expect(first.sourceControl.repo).toBeNull();
      await settled();
      vi.clearAllMocks();
      await old.sourceControl.runRemoteAction("push");
      await old.openGitGraphFromContext("/P/alpha");
      expect(native.gitPush).not.toHaveBeenCalled();
      expect(native.gitResolveRepo).not.toHaveBeenCalled();
    } finally { host.unmount(); }
  });

  it("does not use an old launch/home root while the space is not ready", async () => {
    const host = mountHook(useContext);
    try {
      host.render({ activeTab: editor(), ready: false });
      await settled();
      expect(native.gitRepositoriesSnapshot).not.toHaveBeenCalled();
      expect(native.gitResolveRepo).not.toHaveBeenCalled();
    } finally { host.unmount(); }
  });
});
