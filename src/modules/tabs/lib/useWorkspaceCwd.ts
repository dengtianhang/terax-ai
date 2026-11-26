import { useCallback, useRef } from "react";
import type { Tab } from "./useTabs";

type Result = {
  explorerRoot: string | null;
  inheritedCwdForNewTab: () => string | undefined;
};

export function useWorkspaceCwd(
  activeTab: Tab | undefined,
  tabs: Tab[],
  fallbackRoot: string | null,
  scopeKey?: string,
  resolveCwd?: (cwd: string) => string | null,
): Result {
  const lastTerminalCwd = useRef({ scopeKey, cwd: null as string | null });
  if (lastTerminalCwd.current.scopeKey !== scopeKey) {
    lastTerminalCwd.current = { scopeKey, cwd: null };
  }
  const scopedActive = tabs.find((tab) => tab.id === activeTab?.id);
  if (scopedActive?.kind === "terminal" && scopedActive.cwd) {
    lastTerminalCwd.current.cwd = scopedActive.cwd;
  }
  const scope = lastTerminalCwd.current;
  const inheritedCwdForNewTab = useCallback((): string | undefined => {
    if (scope !== lastTerminalCwd.current) return undefined;
    const terminal = tabs.find((tab) => tab.kind === "terminal" && tab.cwd);
    const candidate =
      scope.cwd ??
      (terminal?.kind === "terminal" ? terminal.cwd : undefined) ??
      fallbackRoot ??
      undefined;
    return candidate && resolveCwd ? (resolveCwd(candidate) ?? fallbackRoot ?? undefined) : candidate;
  }, [scope, tabs, fallbackRoot, resolveCwd]);

  return { explorerRoot: fallbackRoot, inheritedCwdForNewTab };
}
