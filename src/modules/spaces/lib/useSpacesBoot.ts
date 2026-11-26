import { usePreferencesStore } from "@/modules/settings/preferences";
import type { Tab } from "@/modules/tabs";
import { DEFAULT_SPACE_ID } from "@/modules/tabs/lib/useTabs";
import {
  findLeafCwd,
  isLeaf,
  type PaneNode,
} from "@/modules/terminal/lib/panes";
import {
  LOCAL_WORKSPACE,
  parseWorkspaceScopeKey,
  type WorkspaceEnv,
} from "@/modules/workspace";
import {
  workspaceCanonicalToLogical,
  wslWorkspaceFromUncPath,
} from "@/modules/workspace/env";
import { useEffect, useRef, useState } from "react";
import { findActiveSpace } from "./activeSpace";
import { hydrateTabs } from "./serialize";
import { loadAll, newSpaceId, type SpaceMeta, saveActiveId, saveSpacesList } from "./store";
import { useSpaces } from "./useSpaces";

type Params = {
  ready: boolean;
  launchCwd: string | null;
  explicitLaunchDir?: string;
  home: string | null;
  allocId: () => number;
  replaceTabs: (tabs: Tab[], activeId: number) => void;
  markBooted: () => void;
  setActiveSpaceForNewTabs: (id: string) => void;
  adoptWorkspaceEnv: (env: WorkspaceEnv) => Promise<string | null>;
  authorizeWorkspacePath: (
    path: string,
    env: WorkspaceEnv,
  ) => Promise<string | null>;
  scopeKey?: string;
};

function uniqueCwds(tabs: Tab[]): string[] {
  const cwds = new Set<string>();
  const walk = (node: PaneNode) => {
    if (isLeaf(node)) {
      if (node.cwd) cwds.add(node.cwd);
    } else {
      for (const child of node.children) walk(child);
    }
  };
  for (const tab of tabs) if (tab.kind === "terminal") walk(tab.paneTree);
  return [...cwds];
}

export async function authorizeSpaceRoots(
  spaces: SpaceMeta[],
  authorize: (path: string, env: WorkspaceEnv) => Promise<string | null>,
) {
  const canonicalRoots = await Promise.all(
    spaces.map(async (space) =>
      space.root ? authorize(space.root, space.env).catch(() => null) : null,
    ),
  );
  const failedRootSpaceIds = new Set<string>();
  const authorizedSpaces = spaces.map((space, index) => {
    const root = canonicalRoots[index];
    if (space.root && !root) failedRootSpaceIds.add(space.id);
    return root ? { ...space, root, updatedAt: Date.now() } : space;
  });
  return { spaces: authorizedSpaces, failedRootSpaceIds };
}

async function defaultWorkspaceEnv(): Promise<WorkspaceEnv> {
  await usePreferencesStore.getState().init().catch(() => {});
  return parseWorkspaceScopeKey(
    usePreferencesStore.getState().defaultWorkspaceEnv,
  );
}

async function resolveLaunchSpace(
  path: string,
  spaces: SpaceMeta[],
  activeSpace: SpaceMeta | null,
  failedRootSpaceIds: ReadonlySet<string>,
  authorize: Params["authorizeWorkspacePath"],
): Promise<SpaceMeta | null> {
  const wslEnv = wslWorkspaceFromUncPath(path);
  const windowsDrive = /^[a-z]:\//i.test(path);
  // Saved roots use the Space's path format. The launch IPC returns a host path.
  const rootIn = (env: WorkspaceEnv) => {
    const compatible =
      env.kind === "wsl" ? wslEnv !== null || windowsDrive : wslEnv === null;
    return compatible ? workspaceCanonicalToLogical(path, env) : null;
  };
  const matches = (space: SpaceMeta) =>
    space.root !== null &&
    !failedRootSpaceIds.has(space.id) &&
    space.root === rootIn(space.env);
  const existing =
    activeSpace && matches(activeSpace) ? activeSpace : spaces.find(matches);
  if (existing) return existing;

  const preferredEnv = wslEnv ?? (await defaultWorkspaceEnv());
  const env = rootIn(preferredEnv) === null ? LOCAL_WORKSPACE : preferredEnv;
  const target = rootIn(env);
  const root = target ? await authorize(target, env).catch(() => null) : null;
  if (!root) return null;

  const initial = spaces.length === 0;
  const now = Date.now();
  return {
    id: initial ? DEFAULT_SPACE_ID : newSpaceId(),
    name: initial ? "Default" : (root.split("/").filter(Boolean).pop() ?? root),
    root,
    env,
    createdAt: now,
    updatedAt: now,
  };
}

async function authorizeRestoredTabs(
  tabs: Tab[],
  spaces: SpaceMeta[],
  authorize: (path: string, env: WorkspaceEnv) => Promise<string | null>,
) {
  const resultsBySpace = new Map<string, Map<string, string | null>>();
  await Promise.all(
    spaces.map(async (space) => {
      const entries = await Promise.all(
        uniqueCwds(tabs.filter((tab) => tab.spaceId === space.id)).map(
          async (cwd) =>
            [cwd, await authorize(cwd, space.env).catch(() => null)] as const,
        ),
      );
      resultsBySpace.set(space.id, new Map(entries));
    }),
  );
  const blocked = new Set<number>();
  const restored = tabs.map((tab) => {
    if (tab.kind !== "terminal") return tab;
    const results = resultsBySpace.get(tab.spaceId);
    const restore = (node: PaneNode): PaneNode => {
      if (!isLeaf(node))
        return { ...node, children: node.children.map(restore) };
      if (!node.cwd) return node;
      const cwd = results?.get(node.cwd);
      if (!cwd) {
        blocked.add(tab.id);
        return node;
      }
      return { ...node, cwd };
    };
    const paneTree = restore(tab.paneTree);
    return { ...tab, paneTree, cwd: findLeafCwd(paneTree, tab.activeLeafId) };
  });
  return { tabs: restored, blocked };
}

export function useSpacesBoot({
  ready,
  launchCwd,
  explicitLaunchDir,
  home,
  allocId,
  replaceTabs,
  markBooted,
  setActiveSpaceForNewTabs,
  adoptWorkspaceEnv,
  authorizeWorkspacePath,
}: Params) {
  const done = useRef(false);
  const [blockedTerminalTabIds, setBlockedTerminalTabIds] = useState<
    ReadonlySet<number>
  >(() => new Set());

  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;

    void (async () => {
      try {
        const { spaces, activeId, states } = await loadAll();

        const { spaces: authorizedSpaces, failedRootSpaceIds } =
          await authorizeSpaceRoots(spaces, authorizeWorkspacePath);
        const savedSpace = findActiveSpace(authorizedSpaces, activeId);
        let launchSpace = explicitLaunchDir
          ? await resolveLaunchSpace(
              explicitLaunchDir,
              authorizedSpaces,
              savedSpace,
              failedRootSpaceIds,
              authorizeWorkspacePath,
            )
          : null;
        if (launchSpace && !(await adoptWorkspaceEnv(launchSpace.env))) {
          launchSpace = null;
        }
        if (launchSpace && !authorizedSpaces.includes(launchSpace)) {
          authorizedSpaces.push(launchSpace);
        }
        const selectedSpace = launchSpace ?? savedSpace;

        if (!selectedSpace) {
          const env = await defaultWorkspaceEnv();
          const root =
            env.kind === "wsl"
              ? await adoptWorkspaceEnv(env)
              : (explicitLaunchDir ? home : (launchCwd ?? home));
          const meta: SpaceMeta = {
            id: DEFAULT_SPACE_ID,
            name: "Default",
            root,
            env,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          await saveSpacesList([meta]);
          await saveActiveId(DEFAULT_SPACE_ID);
          setActiveSpaceForNewTabs(DEFAULT_SPACE_ID);
          replaceTabs([], 0);
          useSpaces.getState().hydrate([meta], DEFAULT_SPACE_ID);
          return;
        }

        let restored: Tab[] = [];
        for (const space of spaces) {
          const st = states.get(space.id);
          if (!st) continue;
          restored.push(...hydrateTabs(st.tabs, space.id, allocId));
        }

        if (
          authorizedSpaces.length !== spaces.length ||
          authorizedSpaces.some(
            (space, index) => space.root !== spaces[index].root,
          )
        ) {
          await saveSpacesList(authorizedSpaces);
        }

        const active = selectedSpace.id;
        if (launchSpace && active !== activeId) await saveActiveId(active);
        setActiveSpaceForNewTabs(active);

        if (!launchSpace) await adoptWorkspaceEnv(selectedSpace.env);

        const authorizedTabs = await authorizeRestoredTabs(
          restored,
          authorizedSpaces,
          authorizeWorkspacePath,
        );
        restored = authorizedTabs.tabs;
        setBlockedTerminalTabIds(authorizedTabs.blocked);

        const initialActiveIndex: Record<string, number> = {};
        for (const [id, st] of states)
          initialActiveIndex[id] = st.activeTabIndex;
        useSpaces
          .getState()
          .hydrate(authorizedSpaces, active, initialActiveIndex, failedRootSpaceIds);

        const inActive = restored.filter((t) => t.spaceId === active);
        const idx = states.get(active)?.activeTabIndex ?? 0;
        const activeTab = inActive[idx] ?? inActive[0];
        replaceTabs(restored, activeTab?.id ?? 0);
      } catch (e) {
        console.error("[terax] spaces boot failed:", e);
      } finally {
        markBooted();
      }
    })();
  }, [
    ready,
    launchCwd,
    explicitLaunchDir,
    home,
    allocId,
    replaceTabs,
    markBooted,
    setActiveSpaceForNewTabs,
    adoptWorkspaceEnv,
    authorizeWorkspacePath,
  ]);
  return blockedTerminalTabIds;
}
