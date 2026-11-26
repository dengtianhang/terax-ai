import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tab } from "@/modules/tabs";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import { GitDiffStack } from "@/modules/editor/GitDiffStack";
import { GitHistoryStack } from "@/modules/git-history/GitHistoryStack";

vi.mock("@/modules/editor/GitDiffPane", () => ({
  GitDiffPane: () => <div data-reader="git-diff" />,
}));
vi.mock("@/modules/git-history/GitHistoryPane", () => ({
  GitHistoryPane: () => <div data-reader="git-history" />,
}));

const space = {
  id: "space-a", name: "A", root: "/P", env: { kind: "local" } as const,
  createdAt: 1, updatedAt: 1,
};
const diff = (repoRoot: string): Tab => ({
  id: 1, kind: "git-diff", spaceId: space.id, title: "diff", path: "src/a.ts",
  repoRoot, mode: "+", originalPath: null, preview: false,
});
const history = (repoRoot: string): Tab => ({
  id: 2, kind: "git-history", spaceId: space.id, title: "history", repoRoot,
});

beforeEach(() => {
  useWorkspaceEnvStore.setState({ env: { kind: "local" } });
  useSpaces.setState({ spaces: [space], activeId: space.id, hydrated: true, failedRootSpaceIds: new Set() });
});

describe("opened Git reader workspace gate", () => {
  it.each([
    ["diff", () => renderToStaticMarkup(<GitDiffStack tabs={[diff("/outside")] } activeId={1} />)],
    ["history", () => renderToStaticMarkup(<GitHistoryStack tabs={[history("/outside")] } activeId={2} onOpenCommitFile={vi.fn()} />)],
  ])("does not mount an external %s reader", (_kind, render) => {
    expect(render()).toBe("");
  });
});
