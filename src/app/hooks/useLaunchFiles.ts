import { consumeLaunchFiles } from "@/lib/launchDir";
import { isMarkdownPath } from "@/lib/utils";
import type { SpaceMeta } from "@/modules/spaces/lib/store";
import {
  currentWorkspaceEnv,
  workspaceCanonicalToLogical,
} from "@/modules/workspace/env";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect } from "react";

export function useLaunchFiles(
  booted: boolean,
  openFileTab: (path: string, pin: boolean, options?: { spaceId?: string }) => void,
  newMarkdownTab: (path: string, spaceId?: string) => void,
) {
  const handleOpenFile = useCallback(
    (path: string, pin?: boolean, spaceId?: string) => {
      // Markdown starts in rendered view; other files default to preview.
      if (isMarkdownPath(path)) newMarkdownTab(path, spaceId);
      else openFileTab(path, pin ?? false, { spaceId });
    },
    [openFileTab, newMarkdownTab],
  );
  const openLaunchFiles = useCallback(
    (paths: string[], target?: Pick<SpaceMeta, "id" | "env">) => {
      const env = target?.env ?? currentWorkspaceEnv();
      for (const path of paths) {
        const logical =
          env.kind === "wsl" ? workspaceCanonicalToLogical(path, env) : path;
        if (logical !== null) handleOpenFile(logical, true, target?.id);
      }
    },
    [handleOpenFile],
  );

  // Warm open can arrive mid-restore; the backend also seeds the cold drain.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    (async () => {
      const off = await listen<string[]>("terax:open-file", (e) => {
        openLaunchFiles(e.payload);
      });
      if (disposed) off();
      else unlisten = off;
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openLaunchFiles]);

  // Wait for replaceTabs and the restored owner before draining the native queue.
  useEffect(() => {
    if (!booted) return;
    void (async () => {
      openLaunchFiles(await consumeLaunchFiles());
    })();
  }, [booted, openLaunchFiles]);

  return { handleOpenFile, openLaunchFiles };
}
