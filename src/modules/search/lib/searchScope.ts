import type { SpaceMeta } from "@/modules/spaces/lib/store";
import { isWorkspaceReady } from "@/modules/spaces/lib/workspaceReady";
import type { WorkspaceEnv } from "@/modules/workspace";
import type { SearchScope } from "../types";

export function resolveSearchScope(input: {
  hydrated: boolean;
  activeSpace: SpaceMeta | undefined;
  workspace: WorkspaceEnv;
  failedRootSpaceIds: ReadonlySet<string>;
}): SearchScope | null {
  const { activeSpace, workspace, hydrated, failedRootSpaceIds } = input;
  if (
    !activeSpace?.root ||
    !isWorkspaceReady(hydrated, activeSpace, workspace, failedRootSpaceIds)
  )
    return null;
  return {
    spaceId: activeSpace.id,
    root: activeSpace.root,
    workspace: { ...activeSpace.env },
  };
}
