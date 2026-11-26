import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GitRepositorySnapshot } from "@/modules/ai/lib/native";
import type { SourceControlSummary } from "./useSourceControl";
import { SourceControlPanel, sourceControlFixedTargetPending } from "./SourceControlPanel";
import type { SourceControlRepositoryTarget } from "./repositoryTarget";

type CapturedButton = { children?: unknown; disabled?: boolean; onClick?: () => void };
const captured = vi.hoisted(() => ({
  buttons: [] as CapturedButton[],
  summary: null as SourceControlSummary | null,
  keys: [] as string[],
  draft: null as [string, (value: string) => void] | null,
  env: { kind: "local" } as { kind: "local" } | { kind: "wsl"; distro: string },
}));
vi.mock("@/modules/workspace", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/modules/workspace")>(),
  useWorkspaceEnvStore: (select: (state: { env: typeof captured.env }) => unknown) => select({ env: captured.env }),
}));
vi.mock("react/jsx-runtime", async (importOriginal) => {
  const original = await importOriginal<typeof import("react/jsx-runtime")>();
  const wrap = (factory: typeof original.jsx) => (...args: Parameters<typeof original.jsx>) => {
    if (args[0] === "button") captured.buttons.push(args[1] as CapturedButton);
    if (args[1] && typeof args[1] === "object" && "panelSourceControl" in args[1]) captured.keys.push(String(args[2]));
    return factory(...args);
  };
  return { ...original, jsx: wrap(original.jsx), jsxs: wrap(original.jsxs) };
});
vi.mock("react/jsx-dev-runtime", async (importOriginal) => {
  const original = await importOriginal<typeof import("react/jsx-dev-runtime")>();
  return {
    ...original,
    jsxDEV: (...args: Parameters<typeof original.jsxDEV>) => {
      if (args[0] === "button") captured.buttons.push(args[1] as CapturedButton);
      if (args[1] && typeof args[1] === "object" && "panelSourceControl" in args[1]) captured.keys.push(String(args[2]));
      return original.jsxDEV(...args);
    },
  };
});
vi.mock("./useSourceControlPanel", () => ({
  useSourceControlPanel: (_open: boolean, summary: SourceControlSummary, _diff: unknown, draft: [string, (value: string) => void]) => {
    captured.summary = summary;
    captured.draft = draft;
    return {
      repo: summary.repo, status: summary.status, stagedEntries: [], fileEntries: [],
      commitMessage: draft?.[0] ?? "", panelState: "closed", actionBusy: null, pendingDiscard: null,
    };
  },
}));
vi.mock("./useRepositorySourceControl", () => ({
  useRepositorySourceControl: (_root: string, snapshot: GitRepositorySnapshot | undefined, _all: GitRepositorySnapshot[], parent: SourceControlSummary) => ({
    ...parent,
    repo: snapshot?.repo ?? null,
    status: snapshot?.status ?? null,
    hasRepo: !!snapshot,
  }),
}));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: () => ({
    getTotalSize: () => 0,
    getVirtualItems: () => [],
    scrollToIndex: vi.fn(),
  }),
}));

function repository(root: string): GitRepositorySnapshot {
  return {
    repo: { repoRoot: root, branch: "main", upstream: null, isDetached: false },
    status: { repoRoot: root, branch: "main", upstream: null, ahead: 0, behind: 0,
      isDetached: false, truncated: false, changedFiles: [] },
  };
}
function render(repositories: GitRepositorySnapshot[], hasRepo = true, repositoryTarget: SourceControlRepositoryTarget = { mode: "follow-context" }) {
  captured.buttons = [];
  captured.keys = [];
  captured.summary = null;
  const a = repository("/a");
  const opened = vi.fn();
  const summary: SourceControlSummary = {
    contextPath: "/workspace", repo: hasRepo ? a.repo : null, status: hasRepo ? a.status : null, repositories,
    hasRepo, changedCount: 0, upstream: null, ahead: 0, behind: 0,
    isLoading: false, busyAction: null, localError: null, lastRemoteError: null,
    applyStatus: vi.fn(), refresh: vi.fn(), runRemoteAction: vi.fn(),
  };
  const html = renderToStaticMarkup(<SourceControlPanel
    open sourceControl={summary} onOpenGitGraph={opened} onOpenDiff={vi.fn()}
    repositoryTarget={repositoryTarget} onFollowRepositoryContext={vi.fn()}
  />);
  return { opened, html };
}
function mountedSummary(root: string, scopeIdentity: string, actionsAllowed = true): SourceControlSummary {
  const value = repository(root);
  return {
    contextPath: root, repo: value.repo, status: value.status, repositories: [repository("/a"), repository("/b")],
    hasRepo: true, changedCount: 0, upstream: null, ahead: 0, behind: 0,
    isLoading: false, busyAction: null, localError: null, lastRemoteError: null,
    actionsAllowed, disabledReason: actionsAllowed ? null : "File is outside current workspace",
    scopeIdentity, applyStatus: vi.fn(), refresh: vi.fn().mockResolvedValue(undefined), runRemoteAction: vi.fn(),
  };
}

function createPanelHost() {
  class Host {
    nodeType = 1;
    nodeName = "DIV";
    localName = "div";
    tagName = "DIV";
    namespaceURI = "http://www.w3.org/1999/xhtml";
    childNodes: Host[] = [];
    ownerDocument!: Document;
    parentNode: Host | null = null;
    setAttribute() {}
    removeAttribute() {}
    appendChild(node: Host) { node.parentNode = this; this.childNodes.push(node); return node; }
    removeChild(node: Host) { this.childNodes = this.childNodes.filter((child) => child !== node); return node; }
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
  const windowLike = { document: documentLike, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {}, SVGElement: class {} };
  documentLike.defaultView = windowLike;
  documentLike.documentElement = new Host();
  const container = new Host();
  container.ownerDocument = documentLike as unknown as Document;
  vi.stubGlobal("document", documentLike);
  vi.stubGlobal("window", windowLike);
  vi.stubGlobal("Node", Host);
  vi.stubGlobal("HTMLElement", Host);
  vi.stubGlobal("HTMLIFrameElement", windowLike.HTMLIFrameElement);
  vi.stubGlobal("SVGElement", windowLike.SVGElement);
  return container;
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "props" in value) {
    return text((value as { props: { children?: unknown } }).props.children);
  }
  return "";
}

describe("source-control panel callback wiring (SSR, not mounted UI)", () => {
  it("gives operation content a different identity for each workspace and repository", () => {
    render([repository("/b")], false);
    expect(captured.keys).toEqual(["local\0/b"]);
    try {
      captured.env = { kind: "wsl", distro: "Ubuntu" };
      render([repository("/b")], false);
      expect(captured.keys).toEqual(["wsl:Ubuntu\0/b"]);
      render([repository("/c")], false);
      expect(captured.keys).toEqual(["wsl:Ubuntu\0/c"]);
    } finally {
      captured.env = { kind: "local" };
    }
  });
  it.each([0, 1, 2])("uses only current discovery data for a non-Git root with %i children", (count) => {
    const { opened } = render([repository("/b"), repository("/c")].slice(0, count), false);
    expect(captured.summary?.repo?.repoRoot ?? null).toBe(count ? "/b" : null);
    expect(captured.summary?.hasRepo).toBe(count > 0);
    const graph = captured.buttons.find((button) => text(button.children) === "Commit Graph");
    expect(graph?.disabled).toBe(count === 0);
    graph?.onClick?.();
    expect(opened.mock.calls).toEqual(count ? [["/b"]] : []);
  });

  it("preserves the user draft within a stable space across repo and outside transitions", async () => {
    const host = createPanelHost();
    const root = createRoot(host as unknown as HTMLElement);
    const props = (summary: SourceControlSummary) => createElement(SourceControlPanel, {
      open: true,
      sourceControl: summary,
      onOpenDiff: vi.fn(),
      repositoryTarget: { mode: "follow-context" },
      onFollowRepositoryContext: vi.fn(),
    });
    try {
      flushSync(() => root.render(props(mountedSummary("/a", "space-a"))));
      flushSync(() => captured.draft?.[1]("draft from alpha"));
      expect(captured.draft?.[0]).toBe("draft from alpha");
      flushSync(() => root.render(props(mountedSummary("/b", "space-a"))));
      expect(captured.draft?.[0]).toBe("draft from alpha");
      flushSync(() => root.render(props(mountedSummary("/outside", "space-a", false))));
      expect(captured.draft?.[0]).toBe("draft from alpha");
      flushSync(() => root.render(props(mountedSummary("/a", "space-a"))));
      expect(captured.draft?.[0]).toBe("draft from alpha");
      flushSync(() => root.render(props(mountedSummary("/a", "space-b"))));
      expect(captured.draft?.[0]).toBe("");
      flushSync(() => root.render(props(mountedSummary("/a", "space-a"))));
      expect(captured.draft?.[0]).toBe("");
    } finally {
      root.unmount();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  });

  it("does not mark an external fixed target as pending", () => {
    expect(sourceControlFixedTargetPending({
      actionsAllowed: false,
      target: { mode: "fixed", repoRoot: "/pending" },
      loadedContextPath: null,
      loadedRepoRoot: null,
      isLoading: true,
    })).toBe(false);
  });

  it("does not fall back to the first repository while a fixed target is pending", () => {
    render([repository("/b")], true, { mode: "fixed", repoRoot: "/pending" });
    expect(captured.summary?.repo).toBeNull();
    expect(captured.summary?.actionsAllowed).toBe(false);
  });
});
