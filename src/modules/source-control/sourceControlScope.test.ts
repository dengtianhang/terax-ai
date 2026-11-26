import { describe, expect, it } from "vitest";
import * as sourceControl from "./useSourceControl";

const scope = { contextKey: "local\0/a", workspaceKey: "local", enabled: true };
const state = {
  scope, scopeKey: scope.contextKey, contextPath: "/a",
  repo: { repoRoot: "/a", branch: "a", upstream: "origin/a", isDetached: false },
  status: { repoRoot: "/a", branch: "a", upstream: "origin/a", ahead: 4, behind: 0, isDetached: false, truncated: false, changedFiles: [] },
  repositories: [], hasRepo: true, isLoading: true, localError: null,
  busyAction: "fetch" as const, lastRemoteError: "A remote error",
};

describe("top-level source-control render scope", () => {
  it("never exposes old A data on the first B render", () => {
    expect(sourceControl.sourceControlStateForScope).toBeTypeOf("function");
    expect(sourceControl.sourceControlStateForScope(state, { ...scope, contextKey: "local\0/b" }, "/b"))
      .toMatchObject({ repo: null, status: null, repositories: [], busyAction: null, lastRemoteError: null });
  });

  it("does not reuse the same root across different workspace identities", () => {
    expect(sourceControl.sourceControlStateForScope).toBeTypeOf("function");
    expect(sourceControl.sourceControlStateForScope(state, { ...scope, workspaceKey: "wsl:Ubuntu", contextKey: "wsl:Ubuntu\0/a" }, "/a"))
      .toMatchObject({ repo: null, status: null, repositories: [], busyAction: null, lastRemoteError: null });
  });

  it("keeps same-repository status for TTL reuse without carrying request state or discovery to the new context", () => {
    expect(sourceControl.sourceControlStateForScope).toBeTypeOf("function");
    const nextScope = { ...scope, contextKey: "local\0/a/subdir" };
    expect(sourceControl.sourceControlStateForScope(state, nextScope, "/a/subdir"))
      .toMatchObject({ contextPath: "/a/subdir", status: { repoRoot: "/a", ahead: 4 }, scopeKey: undefined, repositories: [], isLoading: false, busyAction: null, lastRemoteError: null });
  });

  it("exposes only the current snapshot when disabled", () => {
    expect(sourceControl.sourceControlStateForScope).toBeTypeOf("function");
    expect(sourceControl.sourceControlStateForScope(state, { ...scope, enabled: false }, "/a"))
      .toMatchObject({ repo: null, status: null, hasRepo: false });
  });
});
