import type { Tab } from "./lib/useTabs";

export function fileTab(
  kind: Tab["kind"] = "editor",
  path = "/beta/src/b.ts",
): Tab {
  const base = { id: 2, spaceId: "beta", title: "展示标题", path };
  switch (kind) {
    case "editor":
      return { ...base, kind, dirty: true, preview: false };
    case "markdown":
      return { ...base, kind };
    case "ai-diff":
      return {
        ...base,
        kind,
        originalContent: "",
        proposedContent: "new",
        approvalId: "approval",
        status: "pending",
        isNewFile: true,
      };
    case "git-diff":
      return {
        ...base,
        kind,
        repoRoot: "/beta",
        originalPath: "old.ts",
        mode: "-",
        preview: false,
      };
    case "git-commit-file":
      return {
        ...base,
        kind,
        repoRoot: "/beta",
        originalPath: "old.ts",
        sha: "abc123",
        shortSha: "abc",
        subject: "提交主题",
      };
    case "preview":
      return { ...base, kind, url: "https://example.com" };
    case "git-history":
      return { ...base, kind, repoRoot: "/beta" };
    case "terminal":
      return {
        ...base,
        kind,
        customTitle: "终端",
        paneTree: { kind: "leaf", id: 20 },
        activeLeafId: 20,
      };
  }
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
