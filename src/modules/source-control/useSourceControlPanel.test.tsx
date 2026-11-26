import { createElement, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { native } from "@/modules/ai/lib/native";
import { mountHook } from "@/test/nullHookHost";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { GitStatusSnapshot } from "@/modules/ai/lib/native";
import type { SourceControlSummary } from "./useSourceControl";
import * as panel from "./useSourceControlPanel";

vi.mock("@/modules/settings/store", () => ({ setLastWslDistro: vi.fn() }));
vi.mock("@/modules/ai/store/chatStore", () => ({
  useChatStore: (select: (state: unknown) => unknown) => select({
    selectedModelId: "fixture", agentMeta: { status: "idle" }, apiKeys: {},
  }),
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: (select: (state: unknown) => unknown) => select({}),
}));
vi.mock("@/modules/ai/config", () => ({
  resolveModel: () => ({ provider: "openai", id: "fixture" }),
  providerNeedsKey: () => true,
  modelSupportsTemperature: () => false,
}));

function summary(root: string): SourceControlSummary & { status: GitStatusSnapshot } {
  return {
    contextPath: root,
    repo: { repoRoot: root, branch: root, upstream: null, isDetached: false },
    status: { repoRoot: root, branch: root, upstream: null, isDetached: false,
      ahead: 0, behind: 0, truncated: false, changedFiles: [] },
    repositories: [], changedCount: 0, upstream: null, ahead: 0, behind: 0,
    hasRepo: true, isLoading: false, localError: null, busyAction: null, lastRemoteError: null,
    applyStatus: vi.fn(), refresh: vi.fn().mockResolvedValue(undefined), runRemoteAction: vi.fn(),
  };
}
function createNullHost() {
  class Host {
    nodeType = 1;
    nodeName = "DIV";
    localName = "div";
    tagName = "DIV";
    namespaceURI = "http://www.w3.org/1999/xhtml";
    childNodes: Host[] = [];
    ownerDocument!: Document;
    addEventListener() {}
    removeEventListener() {}
  }
  const documentLike = {
    nodeType: 9,
    createElement: () => new Host(),
    createElementNS: () => new Host(),
    createTextNode: () => ({ nodeType: 3 }),
    createComment: () => ({ nodeType: 8 }),
    addEventListener() {},
    removeEventListener() {},
    documentElement: null as unknown,
    defaultView: null as unknown,
  };
  const windowLike = {
    document: documentLike,
    addEventListener() {},
    removeEventListener() {},
    HTMLIFrameElement: class {},
    SVGElement: class {},
  };
  const document = documentLike as unknown as Document;
  const window = windowLike as unknown as Window;
  documentLike.defaultView = windowLike;
  documentLike.documentElement = new Host();
  const container = new Host();
  container.ownerDocument = document;
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("Node", Host);
  vi.stubGlobal("HTMLElement", Host);
  vi.stubGlobal("HTMLIFrameElement", windowLike.HTMLIFrameElement);
  vi.stubGlobal("SVGElement", windowLike.SVGElement);
  return container;
}

function summaryWithUnstaged(root: string) {
  const value = summary(root);
  value.status.changedFiles = [{
    path: "file.ts",
    originalPath: null,
    indexStatus: " ",
    worktreeStatus: "M",
    statusLabel: "modified",
    staged: false,
    unstaged: true,
    untracked: false,
  }];
  return value;
}

type MountedPanelProps = {
  value: SourceControlSummary;
  onLayout?: () => void;
};

function MountedPanel({ value, onLayout }: MountedPanelProps) {
  const panelValue = panel.useSourceControlPanel(true, value, null, ["", vi.fn()]);
  mountedPanel = panelValue;
  useLayoutEffect(() => onLayout?.(), [onLayout]);
  return null;
}

type OwnedPanelContentProps = {
  value: SourceControlSummary;
  commitDraft: [string, (value: string) => void];
};

function OwnedPanel({ workspace, repo }: { workspace: string; repo: string }) {
  const commitDraft = useState("");
  return createElement(OwnedPanelContent, {
    key: `${workspace}\0${repo}`,
    value: summary(repo),
    commitDraft,
  });
}

let ownedPanel!: ReturnType<typeof panel.useSourceControlPanel>;

function OwnedPanelContent({ value, commitDraft }: OwnedPanelContentProps) {
  ownedPanel = panel.useSourceControlPanel(true, value, null, commitDraft);
  return null;
}

let mountedPanel!: ReturnType<typeof panel.useSourceControlPanel>;

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function callbacks() {
  return { reconcile: vi.fn(), refresh: vi.fn().mockResolvedValue(undefined), fail: vi.fn(), finish: vi.fn() };
}

describe("commit and push", () => {
  const result = { commitSha: "abcd1234", summary: "new commit" };
  const setup = (upstream: string | null) => {
    const value = summaryWithUnstaged("/selected");
    value.status.changedFiles[0].staged = true;
    value.status.upstream = upstream;
    const clear = vi.fn();
    const host = mountHook((current: SourceControlSummary) =>
      panel.useSourceControlPanel(true, current, null, ["new commit", clear]),
    );
    host.render(value);
    return { host, value, clear };
  };

  it.each(["success", "push-failure", "no-upstream"] as const)("keeps the commit result for %s", async (outcome) => {
    const upstream = outcome === "no-upstream" ? null : "origin/main";
    const commit = vi.spyOn(native, "gitCommit").mockResolvedValue(result);
    const { host, value, clear } = setup(upstream);
    vi.mocked(value.runRemoteAction).mockResolvedValue({
      ok: outcome === "success", action: "push",
      ...(outcome === "push-failure" && { error: "remote rejected push" }),
    });
    try {
      await act(async () => { await host.value().commit("commit-and-push"); });
      expect(commit).toHaveBeenCalledExactlyOnceWith("/selected", "new commit");
      expect(clear).toHaveBeenCalledWith("");
      if (upstream) expect(value.runRemoteAction).toHaveBeenCalledExactlyOnceWith("push");
      else expect(value.runRemoteAction).not.toHaveBeenCalled();
      if (outcome === "success") expect(host.value().actionMessage).toContain("Pushed to origin/main");
      else if (outcome === "push-failure") expect(host.value().actionError).toContain("Committed abcd123 new commit. Push failed.");
      else expect(host.value().actionMessage).toContain("Push skipped");
    } finally {
      host.unmount();
      vi.unstubAllGlobals();
      commit.mockRestore();
    }
  });

  it("stops before pushing when another repository becomes active during commit", async () => {
    const pending = deferred();
    const commit = vi.spyOn(native, "gitCommit").mockImplementation(async () => {
      await pending.promise;
      return result;
    });
    const { host, value } = setup("origin/main");
    try {
      const running = host.value().commit("commit-and-push");
      host.render(summary("/other"));
      pending.resolve();
      await running;
      expect(commit).toHaveBeenCalledExactlyOnceWith("/selected", "new commit");
      expect(value.runRemoteAction).not.toHaveBeenCalled();
    } finally {
      host.unmount();
      vi.unstubAllGlobals();
      commit.mockRestore();
    }
  });
});

it("returns B's repository/status on the initial real hook SSR render instead of effect-mirrored state", () => {
  let result!: ReturnType<typeof panel.useSourceControlPanel>;
  renderToStaticMarkup(createElement(() => {
    result = panel.useSourceControlPanel(true, summary("/b"), null, ["", vi.fn()]);
    return null;
  }));
  expect(result.repo?.repoRoot).toBe("/b");
  expect(result.status?.repoRoot).toBe("/b");
  expect(result.panelState).toBe("ready");
});

it("keeps the existing controlled commit draft available across operation scopes", () => {
  let value = "keep this unfinished subject";
  let result!: ReturnType<typeof panel.useSourceControlPanel>;
  const draft: [string, (value: string) => void] = [value, (next) => { value = next; }];
  for (const root of ["/a", "/b"]) {
    renderToStaticMarkup(createElement(() => {
      result = panel.useSourceControlPanel(true, summary(root), null, draft);
      return null;
    }));
    expect(result.commitMessage).toBe("keep this unfinished subject");
  }
  result.setCommitMessage("edited subject");
  expect(value).toBe("edited subject");
});

describe("panel action scope and mutation follow-up", () => {
  it("keeps the owner commit draft across a workspace/repository keyed remount", () => {
    const host = createNullHost();
    const root = createRoot(host as unknown as HTMLElement);
    flushSync(() => root.render(createElement(OwnedPanel, { workspace: "a", repo: "/a" })));
    flushSync(() => ownedPanel.setCommitMessage("draft from A"));
    expect(ownedPanel.commitMessage).toBe("draft from A");
    flushSync(() => root.render(createElement(OwnedPanel, { workspace: "b", repo: "/b" })));
    expect(ownedPanel.commitMessage).toBe("draft from A");
    root.unmount();
  });

  it("invalidates an old action during keyed remount before passive cleanup", async () => {
    const host = createNullHost();
    const first = summaryWithUnstaged("/a");
    const second = summary("/b");
    const pending = deferred();
    const stage = vi.spyOn(native, "gitStage").mockReturnValue(pending.promise);
    const root = createRoot(host as unknown as HTMLElement);
    flushSync(() => root.render(createElement(MountedPanel, { value: first, key: "a" })));
    const running = mountedPanel.stageEntry(mountedPanel.unstagedEntries[0]);
    await Promise.resolve();
    root.render(createElement(MountedPanel, {
      value: second,
      key: "b",
      onLayout: () => pending.reject(new Error("old action failed")),
    }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    await running;
    expect(first.refresh).not.toHaveBeenCalled();
    stage.mockRestore();
    root.unmount();
  });

  it("invalidates an old action when the active context changes without a keyed remount", async () => {
    const host = createNullHost();
    const first = summaryWithUnstaged("/a");
    first.scopeKey = "first-context";
    first.isCurrent = () => true;
    const second = summaryWithUnstaged("/a");
    second.scopeKey = "second-context";
    second.isCurrent = () => true;
    const pending = deferred();
    const stage = vi.spyOn(native, "gitStage").mockReturnValue(pending.promise);
    first.status.changedFiles[0].staged = true;
    second.status.changedFiles[0].staged = true;
    const root = createRoot(host as unknown as HTMLElement);
    flushSync(() => root.render(createElement(MountedPanel, { value: first, key: "same" })));
    flushSync(() => { void mountedPanel.selectEntry(mountedPanel.unstagedEntries[0]); });
    expect(mountedPanel.selected).not.toBeNull();
    const running = mountedPanel.stageEntry(mountedPanel.unstagedEntries[0]);
    await Promise.resolve();
    flushSync(() => root.render(createElement(MountedPanel, { value: second, key: "same" })));
    expect(mountedPanel.actionBusy).toBeNull();
    expect(mountedPanel.selected).toBeNull();
    expect(mountedPanel.canGenerateCommitMessage).toBe(true);
    pending.resolve();
    await running;
    expect(mountedPanel.actionBusy).toBeNull();
    expect(first.refresh).not.toHaveBeenCalled();
    stage.mockResolvedValue(undefined);
    await mountedPanel.stageEntry(mountedPanel.unstagedEntries[0]);
    expect(stage).toHaveBeenCalledTimes(2);
    stage.mockRestore();
    root.unmount();
  });

  it("does not reconcile or clear state after old A's mutation succeeds following scope disposal", async () => {
    expect(panel.createSourceControlPanelActionScope).toBeTypeOf("function");
    const a = panel.createSourceControlPanelActionScope();
    const pending = deferred();
    const after = callbacks();
    const running = panel.finishSourceControlPanelMutation(() => pending.promise, a.begin(), after);
    a.setMounted(false);
    const b = panel.createSourceControlPanelActionScope();
    const bAction = b.begin();
    pending.resolve();
    await running;
    expect(after.reconcile).not.toHaveBeenCalled();
    expect(after.refresh).not.toHaveBeenCalled();
    expect(after.finish).not.toHaveBeenCalled();
    expect(bAction()).toBe(true);
  });

  it("does not report old A's error or refresh after scope disposal", async () => {
    expect(panel.createSourceControlPanelActionScope).toBeTypeOf("function");
    const a = panel.createSourceControlPanelActionScope();
    const pending = deferred();
    const after = callbacks();
    const running = panel.finishSourceControlPanelMutation(() => pending.promise, a.begin(), after);
    a.setMounted(false);
    pending.reject(new Error("A mutation failed"));
    await running;
    expect(after.fail).not.toHaveBeenCalled();
    expect(after.refresh).not.toHaveBeenCalled();
    expect(after.finish).not.toHaveBeenCalled();
  });

  it("does not let an older same-scope mutation finish a newer action", async () => {
    expect(panel.createSourceControlPanelActionScope).toBeTypeOf("function");
    const scope = panel.createSourceControlPanelActionScope();
    const pending = deferred();
    const after = callbacks();
    const running = panel.finishSourceControlPanelMutation(() => pending.promise, scope.begin(), after);
    const newer = scope.begin();
    pending.reject(new Error("old failed"));
    await running;
    expect(after.fail).not.toHaveBeenCalled();
    expect(after.finish).not.toHaveBeenCalled();
    expect(newer()).toBe(true);
  });

  it("never revives a completion predicate after effect cleanup/setup", () => {
    expect(panel.createSourceControlPanelActionScope).toBeTypeOf("function");
    const scope = panel.createSourceControlPanelActionScope();
    const old = scope.begin();
    scope.setMounted(false);
    scope.setMounted(true);
    expect(old()).toBe(false);
    expect(scope.begin()()).toBe(true);
  });

  it("preserves current success reconciliation and failure recovery", async () => {
    expect(panel.createSourceControlPanelActionScope).toBeTypeOf("function");
    const scope = panel.createSourceControlPanelActionScope();
    const success = callbacks();
    await panel.finishSourceControlPanelMutation(() => Promise.resolve(), scope.begin(), success);
    expect(success.reconcile).toHaveBeenCalledOnce();
    expect(success.finish).toHaveBeenCalledOnce();
    expect(success.fail).not.toHaveBeenCalled();
    const failure = callbacks();
    const error = new Error("current mutation failed");
    await panel.finishSourceControlPanelMutation(() => Promise.reject(error), scope.begin(), failure);
    expect(failure.fail).toHaveBeenCalledWith(error);
    expect(failure.refresh).toHaveBeenCalledOnce();
    expect(failure.finish).toHaveBeenCalledOnce();
  });
});

it("does not expose a mismatched status as an actionable panel snapshot", () => {
  const b = summary("/b");
  b.status = { ...b.status, repoRoot: "/a" };
  expect(panel.sourceControlPanelSnapshot).toBeTypeOf("function");
  expect(panel.sourceControlPanelSnapshot(true, b)).toMatchObject({ repo: b.repo, status: null, panelState: "loading" });
});
