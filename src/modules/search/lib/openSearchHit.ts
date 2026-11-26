import { checkReadable, checkReadableCanonical } from "@/modules/ai/lib/security";
import { workspaceCanonicalToLogical, type WorkspaceEnv } from "@/modules/workspace";
import type { SearchHit, SearchScope } from "../types";

export type OpenSearchHitInput = {
  scope: SearchScope;
  hit: SearchHit;
  getScope: () => SearchScope | null;
  getGeneration: () => number;
  canonicalize: (path: string, workspace: WorkspaceEnv) => Promise<string>;
  open: (path: string, line: number) => void;
};

function absolutePath(path: string, workspace: WorkspaceEnv): string | null {
  if (!checkReadable(path).ok) return null;
  if (workspace.kind === "wsl") {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return null;
  } else {
    path = path.replace(/\\/g, "/").replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/\?\/([a-z]:\/)/i, "$1");
    if (path.startsWith("//") ? !/^\/\/[^/?.][^/]*\/[^/]+(?:\/|$)/.test(path) : !/^(?:[a-z]:\/|\/)/i.test(path)) return null;
    if (/^(?:[a-z]:|\/\/)/i.test(path) && path.split("/").some((segment, index) => (segment.includes(":") && !(index === 0 && /^[a-z]:$/i.test(segment))) || /[.\s]$/.test(segment) && segment !== "")) return null;
  }
  if (path.split("/").some((segment) => segment === "." || segment === "..")) return null;
  return path.replace(/\/+$/, "") || "/";
}

function contains(root: string, path: string, foldCase: boolean): boolean {
  if (foldCase) { root = root.toLowerCase(); path = path.toLowerCase(); }
  return path.startsWith(root === "/" ? root : `${root}/`);
}

export async function openSearchHitSafely(
  input: OpenSearchHitInput,
): Promise<"opened" | "stale" | "unavailable"> {
  const scope = { ...input.scope, workspace: { ...input.scope.workspace } };
  const { path, line } = input.hit;
  const generation = input.getGeneration();
  const current = () => {
    const now = input.getScope();
    return input.getGeneration() === generation && now?.spaceId === scope.spaceId && now.root === scope.root && now.workspace.kind === scope.workspace.kind && (now.workspace.kind !== "wsl" || scope.workspace.kind === "wsl" && now.workspace.distro === scope.workspace.distro);
  };
  if (!current()) return "stale";
  if (!Number.isSafeInteger(line) || line < 1) return "unavailable";
  const root = absolutePath(scope.root, scope.workspace);
  const target = absolutePath(path, scope.workspace);
  if (!root || !target || !contains(root, target, scope.workspace.kind === "local" && /^(?:[a-z]:|\/\/)/i.test(root))) return "unavailable";
  try {
    const resolvedRoot = await input.canonicalize(scope.root, scope.workspace);
    if (!current()) return "stale";
    const logicalRoot = workspaceCanonicalToLogical(resolvedRoot, scope.workspace);
    const canonicalRoot = logicalRoot && absolutePath(logicalRoot, scope.workspace);
    if (!canonicalRoot) return "unavailable";
    let failed = false;
    const checked = await checkReadableCanonical(target, async (p) => {
      try { return await input.canonicalize(p, scope.workspace); }
      catch (error) { failed = true; throw error; }
    });
    if (!current()) return "stale";
    if (failed || !checked.ok) return "unavailable";
    const logicalFile = workspaceCanonicalToLogical(checked.canonical, scope.workspace);
    const canonicalFile = logicalFile && absolutePath(logicalFile, scope.workspace);
    // canonical 返回对象的实际拼写，不能用大小写折叠合并不同目录。
    if (!canonicalFile || !contains(canonicalRoot, canonicalFile, false)) return "unavailable";
    input.open(target, line);
    return "opened";
  } catch {
    return current() ? "unavailable" : "stale";
  }
}
