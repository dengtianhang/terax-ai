import type { GitChangedFile } from "@/modules/ai/lib/native";
import { create } from "zustand";

type ChangesLayout = "tree" | "list";
const emptyFolders: ReadonlySet<string> = new Set();

export const useGitChangesLayout = create<{
  layout: ChangesLayout;
  collapsed: ReadonlyMap<string, ReadonlySet<string>>;
  setLayout: (layout: ChangesLayout) => void;
  setCollapsed: (key: string, paths: ReadonlySet<string>) => void;
}>((set) => ({
  layout: "tree",
  collapsed: new Map(),
  setLayout: (layout) => set({ layout }),
  setCollapsed: (key, paths) => set((state) => {
    const collapsed = new Map(state.collapsed);
    collapsed.delete(key);
    if (paths.size) collapsed.set(key, paths);
    if (collapsed.size > 32) {
      const oldest = collapsed.keys().next().value;
      if (oldest !== undefined) collapsed.delete(oldest);
    }
    return { collapsed };
  }),
}));

export function gitChangesViewKey(workspace: string | undefined, root: string | null): string {
  return JSON.stringify([workspace ?? "", root]);
}

export type GitDiffFileTarget = {
  path: string;
  mode: "+" | "-";
  originalPath: string | null;
  untracked: boolean;
};

function compareTreePaths(left: string, right: string): number {
  const leftParts = left.replace(/\\/g, "/").split("/");
  const rightParts = right.replace(/\\/g, "/").split("/");
  const length = Math.min(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    if (leftParts[index] === rightParts[index]) continue;
    const leftIsDirectory = index < leftParts.length - 1;
    const rightIsDirectory = index < rightParts.length - 1;
    if (leftIsDirectory !== rightIsDirectory) return leftIsDirectory ? -1 : 1;
    return leftParts[index].localeCompare(rightParts[index]);
  }
  return leftParts.length - rightParts.length;
}

type ChangeRow<T> =
  | { kind: "directory"; path: string; name: string; depth: number }
  | { kind: "file"; file: T; depth: number };

export function gitChangeRows<T extends { path: string }>(
  files: readonly T[], layout: ChangesLayout, collapsed: ReadonlySet<string> = emptyFolders,
): ChangeRow<T>[] {
  if (layout === "list") return files.map((file) => ({ kind: "file", file, depth: 0 }));
  const rows: ChangeRow<T>[] = [];
  const directories = new Set<string>();
  for (const file of [...files].sort((left, right) => compareTreePaths(left.path, right.path))) {
    const parts = file.path.replace(/\\/g, "/").replace(/\/$/, "").split("/");
    let prefix = "";
    let depth = 0;
    for (; depth < parts.length - 1; depth++) {
      prefix += (depth === 0 ? "" : "/") + parts[depth];
      if (!directories.has(prefix)) {
        directories.add(prefix);
        rows.push({ kind: "directory", path: prefix, name: parts[depth], depth });
      }
      if (collapsed.has(prefix)) break;
    }
    if (depth === parts.length - 1) rows.push({ kind: "file", file, depth });
  }
  return rows;
}

export function resolveAdjacentGitDiffFile(
  files: GitChangedFile[],
  current: Pick<GitDiffFileTarget, "path" | "mode">,
  layout: ChangesLayout = "tree",
  collapsed?: ReadonlySet<string>,
): { previous: GitDiffFileTarget | null; next: GitDiffFileTarget | null } {
  const candidates = gitChangeRows(files, layout, collapsed).flatMap((row) =>
    row.kind === "file" && (current.mode === "+" ? row.file.staged : row.file.unstaged) ? [row.file] : [],
  );
  const index = candidates.findIndex((file) => file.path === current.path);
  const target = (
    file: GitChangedFile | undefined,
  ): GitDiffFileTarget | null =>
    file
      ? {
          path: file.path,
          mode: current.mode,
          originalPath: file.originalPath,
          untracked: file.untracked,
        }
      : null;

  return index < 0
    ? { previous: null, next: null }
    : {
        previous: target(candidates[index - 1]),
        next: target(candidates[index + 1]),
      };
}
