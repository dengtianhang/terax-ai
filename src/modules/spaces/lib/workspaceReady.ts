import type { SpaceMeta } from "./store";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import { workspaceScopeKey, type WorkspaceEnv } from "@/modules/workspace";

export function isWorkspaceReady(
  hydrated: boolean,
  activeSpace: SpaceMeta | undefined,
  workspaceEnv: WorkspaceEnv,
  failedRootSpaceIds?: ReadonlySet<string>,
): boolean {
  return (
    hydrated &&
    activeSpace?.root !== null &&
    activeSpace !== undefined &&
    !failedRootSpaceIds?.has(activeSpace.id) &&
    workspaceScopeKey(activeSpace.env) === workspaceScopeKey(workspaceEnv)
  );
}

type SpaceReadiness = { spaces: SpaceMeta[]; hydrated: boolean; failedRootSpaceIds: ReadonlySet<string> };

export function workspaceSurfaceTabs(
  tabs: Tab[],
  state: SpaceReadiness,
  blockedTerminalTabIds: ReadonlySet<number>,
): Tab[] {
  const readySpaceIds = new Set(state.spaces.filter((space) =>
    isWorkspaceReady(state.hydrated, space, space.env, state.failedRootSpaceIds),
  ).map((space) => space.id));
  return tabs.filter((tab) => readySpaceIds.has(tab.spaceId) && !blockedTerminalTabIds.has(tab.id));
}

export function newTabInReadySpace(
  spaceId: string,
  state: SpaceReadiness,
  create: (spaceId: string, cwd: string) => number,
): number | undefined {
  const space = state.spaces.find((candidate) => candidate.id === spaceId);
  if (!space?.root || !isWorkspaceReady(state.hydrated, space, space.env, state.failedRootSpaceIds)) return;
  return create(space.id, space.root);
}
