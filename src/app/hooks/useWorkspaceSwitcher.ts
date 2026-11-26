import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { homeDir } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import { IS_WINDOWS } from "@/lib/platform";
import { native } from "@/modules/ai/lib/native";
import { workspaceCanonicalToLogical } from "@/modules/workspace/env";
import { normalizeRecentLocalPath } from "@/modules/workspace/recentDirectories";
import type { Tab } from "@/modules/tabs";
import type { SpaceMeta } from "@/modules/spaces/lib/store";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { isWorkspaceReady } from "@/modules/spaces/lib/workspaceReady";
import { hasLeaf } from "@/modules/terminal/lib/panes";
import {
  getWslHome,
  LOCAL_WORKSPACE,
  useWorkspaceEnvStore,
  workspaceScopeKey,
  type WorkspaceEnv,
} from "@/modules/workspace";

async function resolveEnvHome(env: WorkspaceEnv): Promise<string> {
  return env.kind === "wsl"
    ? getWslHome(env.distro)
    : (await homeDir()).replace(/\\/g, "/");
}

export async function authorizeWorkspacePath(
  path: string,
  env: WorkspaceEnv,
): Promise<string | null> {
  try {
    const canonical = await invoke<string>("workspace_authorize", {
      path,
      workspace: env,
    });
    return workspaceCanonicalToLogical(canonical, env);
  } catch {
    return null;
  }
}

function terminalOwner(tabs: Tab[], spaces: SpaceMeta[], leafId: number) {
  const tab = tabs.find(
    (candidate) => candidate.kind === "terminal" && hasLeaf(candidate.paneTree, leafId),
  );
  const space = spaces.find((candidate) => candidate.id === tab?.spaceId);
  return { tab, space };
}

export async function authorizeTerminalCwd(
  tabs: Tab[],
  spaces: SpaceMeta[],
  leafId: number,
  cwd: string,
  authorized: Map<string, string>,
  authorize: (path: string, env: WorkspaceEnv) => Promise<string | null>,
): Promise<string | null> {
  const { space } = terminalOwner(tabs, spaces, leafId);
  if (!space || !cwd) return null;
  const key = JSON.stringify([space.id, space.env, space.root, cwd]);
  const cached = authorized.get(key);
  if (cached !== undefined) return cached;
  try {
    return await authorize(cwd, space.env);
  } catch {
    return null;
  }
}

export function useTerminalCwdAuthorization(
  tabsRef: RefObject<Tab[]>,
  setLeafCwd: (leafId: number, cwd: string) => void,
  authorize: (path: string, env: WorkspaceEnv) => Promise<string | null>,
) {
  const authorized = useRef(new Map<string, string>());
  const latest = useRef(new Map<number, symbol>());
  useEffect(() => () => latest.current.clear(), []);
  const resolveCwd = useCallback((cwd: string): string | null => {
    const state = useSpaces.getState();
    const space = state.spaces.find((candidate) => candidate.id === state.activeId);
    if (!space || !isWorkspaceReady(state.hydrated, space, useWorkspaceEnvStore.getState().env, state.failedRootSpaceIds)) return null;
    return authorized.current.get(JSON.stringify([space.id, space.env, space.root, cwd])) ?? null;
  }, []);
  const authorizeCwd = useCallback(async (leafId: number, cwd: string) => {
    const spaces = useSpaces.getState().spaces;
    const owner = terminalOwner(tabsRef.current, spaces, leafId);
    if (!owner.space) return;
    const runtimeScope = workspaceScopeKey(useWorkspaceEnvStore.getState().env);
    const request = Symbol();
    latest.current.set(leafId, request);
    setLeafCwd(leafId, cwd);
    const isCurrent = () => {
      const current = terminalOwner(tabsRef.current, useSpaces.getState().spaces, leafId);
      return latest.current.get(leafId) === request &&
        workspaceScopeKey(useWorkspaceEnvStore.getState().env) === runtimeScope &&
        current.tab?.id === owner.tab?.id &&
        current.tab?.spaceId === owner.space?.id &&
        current.space === owner.space;
    };
    const canonical = await authorizeTerminalCwd(
      tabsRef.current, spaces, leafId, cwd, authorized.current, authorize,
    );
    if (canonical !== null && isCurrent()) {
      authorized.current.set(JSON.stringify([owner.space.id, owner.space.env, owner.space.root, cwd]), canonical);
    }
    if (latest.current.get(leafId) === request) latest.current.delete(leafId);
  }, [tabsRef, setLeafCwd, authorize]);
  return { authorizeCwd, resolveCwd };
}

export async function selectWorkspaceRoot(
  path: string,
  env: WorkspaceEnv,
  isCurrent: () => boolean,
  apply: (path: string) => void,
  options?: { requireDirectory?: boolean; onUnavailable?: () => void },
): Promise<void> {
  if (!isCurrent()) return;
  const unavailable =
    options?.onUnavailable ??
    (() => window.alert("Could not authorize the selected workspace directory."));
  let target = path.replace(/\\/g, "/");
  if (options?.requireDirectory) {
    const localPath =
      env.kind === "local" && normalizeRecentLocalPath(path, IS_WINDOWS);
    if (!localPath) {
      unavailable();
      return;
    }
    target = localPath;
  }
  const root = await authorizeWorkspacePath(target, env);
  if (!isCurrent()) return;
  if (root === null) {
    unavailable();
    return;
  }
  if (options?.requireDirectory) {
    const localRoot = normalizeRecentLocalPath(root, IS_WINDOWS);
    if (localRoot === null) {
      unavailable();
      return;
    }
    const stat = await invoke<{ kind: string }>("fs_stat", {
      path: localRoot,
      workspace: env,
    }).catch(() => null);
    if (!isCurrent()) return;
    if (stat?.kind !== "dir") {
      unavailable();
      return;
    }
  }
  apply(root);
}

type Params = {
  tabsRef: RefObject<Tab[]>;
  workspaceEnv: WorkspaceEnv;
  setWorkspaceEnv: (env: WorkspaceEnv) => void;
  resetWorkspace: (home?: string) => void;
  /** Dispose live sessions and clear App-owned pane/handle ref maps. */
  clearWorkspaceState: () => void;
};

/**
 * Owns the resolved home / launch cwd. switchWorkspace runs an interactive
 * local⇄WSL switch (tears down sessions, re-authorizes home, resets tabs);
 * adoptWorkspaceEnv applies a space's env + home on restore, without teardown.
 */
export function useWorkspaceSwitcher({
  tabsRef,
  workspaceEnv,
  setWorkspaceEnv,
  resetWorkspace,
  clearWorkspaceState,
}: Params) {
  const [home, setHome] = useState<string | null>(null);
  const [launchCwd, setLaunchCwd] = useState<string | null>(null);
  const [launchCwdResolved, setLaunchCwdResolved] = useState(false);
  const switchGeneration = useRef(0);

  useEffect(() => {
    homeDir()
      .then(async (p) => {
        const normalized = p.replace(/\\/g, "/");
        setHome(normalized);
        try {
          await native.workspaceAuthorize(normalized);
        } catch {
          // Bootstrap already authorizes home from Rust; ignore.
        }
      })
      .catch(() => setHome(null));
  }, []);

  useEffect(() => {
    native
      .workspaceCurrentDir()
      .then(setLaunchCwd)
      .catch(() => setLaunchCwd(null))
      .finally(() => setLaunchCwdResolved(true));
  }, []);

  const switchWorkspace = useCallback(
    async (
      env: WorkspaceEnv,
      isCurrent: () => boolean = () => true,
    ): Promise<string | null> => {
      const generation = ++switchGeneration.current;
      const current = () =>
        generation === switchGeneration.current && isCurrent();
      if (
        env.kind === workspaceEnv.kind &&
        (env.kind === "local" ||
          (workspaceEnv.kind === "wsl" && env.distro === workspaceEnv.distro))
      ) {
        return null;
      }
      const hasDirtyEditors = () => {
        const dirty = tabsRef.current.some(
          (t) => t.kind === "editor" && t.dirty,
        );
        if (dirty) {
          window.alert(
            "Save or close unsaved editor tabs before switching workspace.",
          );
        }
        return dirty;
      };
      if (hasDirtyEditors()) return null;

      let nextHome: string;
      try {
        nextHome = await resolveEnvHome(env);
        if (!current()) return null;
        nextHome = await invoke<string>("workspace_authorize", {
          path: nextHome,
          workspace: env,
        });
      } catch (e) {
        if (current()) window.alert(String(e));
        return null;
      }
      if (!current() || hasDirtyEditors()) return null;
      const canonicalHome = workspaceCanonicalToLogical(nextHome, env);
      if (canonicalHome === null) {
        window.alert("Could not resolve the authorized workspace directory.");
        return null;
      }

      clearWorkspaceState();
      setWorkspaceEnv(env.kind === "local" ? LOCAL_WORKSPACE : env);
      setHome(canonicalHome);
      setLaunchCwd(canonicalHome);
      resetWorkspace(canonicalHome);
      return canonicalHome;
    },
    [
      workspaceEnv,
      setWorkspaceEnv,
      resetWorkspace,
      tabsRef,
      clearWorkspaceState,
    ],
  );

  const adoptWorkspaceEnv = useCallback(
    async (
      env: WorkspaceEnv,
      isCurrent: () => boolean = () => true,
    ): Promise<string | null> => {
      const generation = ++switchGeneration.current;
      const current = () => generation === switchGeneration.current && isCurrent();
      if (!current()) return null;
      let nextHome: string;
      try {
        nextHome = await resolveEnvHome(env);
      } catch {
        return null;
      }
      if (!current()) return null;
      const canonical = await authorizeWorkspacePath(nextHome, env);
      if (!canonical || !current()) return null;
      setWorkspaceEnv(env.kind === "local" ? LOCAL_WORKSPACE : env);
      setHome(canonical);
      setLaunchCwd(canonical);
      return canonical;
    },
    [setWorkspaceEnv],
  );

  return {
    home,
    launchCwd,
    launchCwdResolved,
    switchWorkspace,
    adoptWorkspaceEnv,
    authorizeWorkspacePath,
  };
}
