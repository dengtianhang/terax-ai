import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { IS_MAC, IS_WINDOWS } from "@/lib/platform";
import { writeTerminalClipboard } from "@/modules/terminal/lib/terminalClipboard";
import {
  workspaceCanonicalToLogical,
  type WorkspaceEnv,
} from "@/modules/workspace/env";
import type { Tab } from "./useTabs";

export type TabFileTarget = {
  tabId: number;
  spaceId: string;
  fileName: string;
  logicalPath: string;
  env: WorkspaceEnv | null;
};

function absolutePath(path: string): boolean {
  return (
    /^[a-z]:\//i.test(path) ||
    (path.startsWith("//")
      ? /^\/\/[^/]+\/[^/]+(?:\/|$)/.test(path)
      : path.startsWith("/"))
  );
}

export function resolveTabFileTarget(
  tab: Tab,
  env: WorkspaceEnv | null,
): TabFileTarget | null {
  if (
    !(
      tab.kind === "editor" ||
      tab.kind === "markdown" ||
      tab.kind === "ai-diff" ||
      tab.kind === "git-diff" ||
      tab.kind === "git-commit-file"
    )
  )
    return null;
  if (!tab.path || tab.path.includes("\0") || /^\\(?!\\)/.test(tab.path))
    return null;
  let path = tab.path.replace(/\\/g, "/");
  if (/^[a-z]:(?!\/)/i.test(path)) return null;
  if (!absolutePath(path)) {
    if (path.startsWith("/")) return null;
    if (!(tab.kind === "git-diff" || tab.kind === "git-commit-file"))
      return null;
    const root = tab.repoRoot?.replace(/\\/g, "/");
    if (
      !root ||
      root.includes("\0") ||
      /^\\(?!\\)/.test(tab.repoRoot) ||
      !absolutePath(root)
    )
      return null;
    path = `${root.replace(/\/+$/, "")}/${path}`;
  }
  const logicalPath = env ? workspaceCanonicalToLogical(path, env) : path;
  if (!logicalPath || !absolutePath(logicalPath) || logicalPath.endsWith("/"))
    return null;
  const segments = logicalPath.split("/");
  const fileName = segments[segments.length - 1];
  if (
    !fileName ||
    fileName === "." ||
    fileName === ".." ||
    (logicalPath.startsWith("//") && segments.length < 5)
  )
    return null;
  return {
    tabId: tab.id,
    spaceId: tab.spaceId,
    fileName,
    logicalPath,
    env: env ? { ...env } : null,
  };
}

export function tabFileRevealLabel(): string {
  return IS_MAC
    ? "Reveal in Finder"
    : IS_WINDOWS
      ? "Reveal in File Explorer"
      : "Reveal in File Manager";
}

export async function performTabFileAction(
  action: "copy-name" | "copy-path" | "reveal",
  target: TabFileTarget,
): Promise<void> {
  if (!target.env) throw new Error("File environment is unavailable");
  if (action !== "reveal") {
    await writeTerminalClipboard(
      action === "copy-name" ? target.fileName : target.logicalPath,
    );
    return;
  }
  if (target.env.kind !== "local")
    throw new Error("WSL host mapping is unavailable");
  const stat = await invoke<{ kind: string }>("fs_stat", {
    path: target.logicalPath,
    workspace: target.env,
  });
  if (stat.kind !== "file" && stat.kind !== "symlink")
    throw new Error("The target is not a file");
  await revealItemInDir(target.logicalPath);
}
