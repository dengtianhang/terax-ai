import type { GitChangedFile } from "@/modules/ai/lib/native";
import { describe, expect, it } from "vitest";
import { gitChangeRows, resolveAdjacentGitDiffFile } from "./gitDiffFileNavigation";

function changed(
  path: string,
  options: Partial<GitChangedFile> = {},
): GitChangedFile {
  return {
    path,
    originalPath: null,
    indexStatus: " ",
    worktreeStatus: "M",
    staged: false,
    unstaged: true,
    untracked: false,
    statusLabel: "Modified",
    ...options,
  };
}

describe("resolveAdjacentGitDiffFile", () => {
  const files = [
    changed("a.ts"),
    changed("b.ts", { staged: true, unstaged: false, indexStatus: "M" }),
    changed("c.ts", { staged: true }),
  ];

  it("keeps navigation within the current diff mode and source order", () => {
    expect(
      resolveAdjacentGitDiffFile(files, { path: "a.ts", mode: "-" }),
    ).toEqual({
      previous: null,
      next: {
        path: "c.ts",
        mode: "-",
        originalPath: null,
        untracked: false,
      },
    });
    expect(
      resolveAdjacentGitDiffFile(files, { path: "c.ts", mode: "+" }),
    ).toEqual({
      previous: {
        path: "b.ts",
        mode: "+",
        originalPath: null,
        untracked: false,
      },
      next: null,
    });
  });

  it("returns disabled boundaries when the current file is missing", () => {
    expect(
      resolveAdjacentGitDiffFile(files, { path: "missing.ts", mode: "-" }),
    ).toEqual({
      previous: null,
      next: null,
    });
  });

  it("follows the directory-first tree order instead of git status order", () => {
    const navigation = resolveAdjacentGitDiffFile(
      [
        changed("docs/REQUIREMENTS.md"),
        changed("src/app/App.tsx"),
        changed(".omc/state/cache.json"),
      ],
      { path: "docs/REQUIREMENTS.md", mode: "-" },
    );

    expect(navigation.previous?.path).toBe(".omc/state/cache.json");
    expect(navigation.next?.path).toBe("src/app/App.tsx");
  });

  it("shares each layout and collapsed folder with Diff navigation", () => {
    const files = [changed("docs/a.txt"), changed("b.txt"), changed("src/a.txt")];
    const current = { path: "b.txt", mode: "-" } as const;
    expect(resolveAdjacentGitDiffFile(files, current, "list").next?.path).toBe("src/a.txt");
    const collapsed = new Set(["docs"]);
    expect(gitChangeRows(files, "tree", collapsed).map((row) => row.kind === "file" ? row.file.path : row.path))
      .toEqual(["docs", "src", "src/a.txt", "b.txt"]);
    expect(resolveAdjacentGitDiffFile(files, current, "tree", collapsed).previous?.path).toBe("src/a.txt");
  });
});
