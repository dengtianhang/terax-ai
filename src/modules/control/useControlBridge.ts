import { filePathKey } from "@/modules/lsp/lib/uri";
import type { SpaceMeta } from "@/modules/spaces/lib/store";
import { useSpaces } from "@/modules/spaces/lib/useSpaces";
import { DEFAULT_SPACE_ID, type Tab } from "@/modules/tabs/lib/useTabs";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { workspaceCanonicalToLogical } from "@/modules/workspace/env";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type RefObject, useEffect } from "react";
import { resolveControlContext } from "./lib/context";
import { createReadinessQueue } from "./lib/readiness";

type ControlError = {
  code: string;
  message: string;
};

type ControlRequest = {
  id: string;
  method: string;
  params: unknown;
  caller: {
    pane_id?: number;
  };
};

type FrontendResponse = {
  ok: boolean;
  result?: unknown;
  error?: ControlError;
};

type OpenRequest = {
  path: string;
  line?: number;
  focus: boolean;
};

type UseControlBridgeOptions = {
  ready: boolean;
  tabsRef: RefObject<Tab[]>;
  activeTabIdRef: RefObject<number>;
  activeSpaceIdRef: RefObject<string | null>;
  onOpen: (request: OpenRequest & { spaceId: string }) => number | null;
  onLaunchFiles?: (
    paths: string[],
    target?: Pick<SpaceMeta, "id" | "env">,
  ) => void;
};

class RequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function parseOpenRequest(params: unknown): OpenRequest {
  if (typeof params !== "object" || params === null) {
    throw new RequestError("invalid_params", "open parameters are required");
  }
  const value = params as Record<string, unknown>;
  if (typeof value.path !== "string" || value.path.length === 0) {
    throw new RequestError("invalid_params", "open path is required");
  }
  if (
    value.line !== undefined &&
    (!Number.isSafeInteger(value.line) || (value.line as number) < 1)
  ) {
    throw new RequestError("invalid_params", "line must be a positive integer");
  }
  if (value.column !== undefined) {
    throw new RequestError(
      "unsupported_parameter",
      "column targeting is not supported yet",
    );
  }
  if (value.focus !== undefined && typeof value.focus !== "boolean") {
    throw new RequestError("invalid_params", "focus must be a boolean");
  }
  return {
    path: value.path,
    line: value.line as number | undefined,
    focus: (value.focus as boolean | undefined) ?? true,
  };
}

export function findLaunchWorkspace(
  directory: string,
  state: Pick<
    ReturnType<typeof useSpaces.getState>,
    "spaces" | "activeId" | "failedRootSpaceIds"
  >,
): SpaceMeta | undefined {
  const space = state.spaces.find((space) => space.id === state.activeId);
  if (!space?.root || state.failedRootSpaceIds.has(space.id)) return undefined;
  const logical = workspaceCanonicalToLogical(directory, space.env);
  return logical !== null && filePathKey(logical) === filePathKey(space.root)
    ? space
    : undefined;
}

const setFrontendReady = createReadinessQueue((ready) =>
  invoke("control_frontend_ready", { ready }),
);

async function respond(
  requestId: string,
  response: FrontendResponse,
): Promise<void> {
  const delivered = await invoke<boolean>("control_respond", {
    requestId,
    response,
  });
  if (!delivered) {
    console.warn(`[terax] control response expired: ${requestId}`);
  }
}

export function useControlBridge({
  ready,
  tabsRef,
  activeTabIdRef,
  activeSpaceIdRef,
  onOpen,
  onLaunchFiles,
}: UseControlBridgeOptions): void {
  useEffect(() => {
    if (!ready) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const handleRequest = async (request: ControlRequest) => {
      try {
        if (request.method === "launch_workspace") {
          const params = request.params as {
            directory?: unknown;
            files?: unknown;
          } | null;
          const directory = params?.directory;
          const files = params?.files;
          if (
            (directory !== null && typeof directory !== "string") ||
            !Array.isArray(files) ||
            !files.every((file): file is string => typeof file === "string")
          ) {
            throw new RequestError(
              "invalid_params",
              "expected a directory and file list",
            );
          }
          const spaces = useSpaces.getState();
          const target =
            directory === null ? undefined : findLaunchWorkspace(directory, spaces);
          if (directory !== null && !target) {
            throw new RequestError(
              "workspace_not_open",
              "Terax has no space for this directory",
            );
          }
          if (files.length > 0) onLaunchFiles?.(files, target);
          await respond(request.id, { ok: true });
          return;
        }
        if (request.method === "launch_files") {
          const paths = request.params;
          if (!onLaunchFiles || currentWorkspaceEnv().kind !== "local" ||
              !Array.isArray(paths) || paths.length === 0 ||
              !paths.every((path): path is string => typeof path === "string")) {
            throw new RequestError("open_failed", "This workspace cannot open the launch files");
          }
          onLaunchFiles(paths);
          await respond(request.id, { ok: true });
          const window = getCurrentWindow();
          await window.show().then(() => window.setFocus()).catch(() => {});
          return;
        }
        const context = resolveControlContext(
          tabsRef.current ?? [],
          activeTabIdRef.current ?? 0,
          activeSpaceIdRef.current ?? DEFAULT_SPACE_ID,
          request.caller.pane_id,
        );
        if (request.method === "identify") {
          await respond(request.id, { ok: true, result: context });
          return;
        }
        if (request.method === "open") {
          const open = parseOpenRequest(request.params);
          let focused = false;
          if (open.focus) {
            const window = getCurrentWindow();
            try {
              await window.show();
              await window.setFocus();
              focused = true;
            } catch (error) {
              console.warn("[terax] could not focus control target:", error);
            }
          }
          const tabId = onOpen({ ...open, spaceId: context.space_id });
          if (tabId === null) {
            throw new RequestError(
              "open_failed",
              "Terax could not create an editor tab",
            );
          }
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
          await respond(request.id, {
            ok: true,
            result: {
              path: open.path,
              line: open.line ?? null,
              tab_id: tabId,
              space_id: context.space_id,
              focus_requested: open.focus,
              focused,
            },
          });
          return;
        }
        throw new RequestError(
          "unknown_method",
          `unsupported frontend method '${request.method}'`,
        );
      } catch (error) {
        const responseError =
          error instanceof RequestError
            ? { code: error.code, message: error.message }
            : { code: "frontend_error", message: String(error) };
        await respond(request.id, { ok: false, error: responseError }).catch(
          (responseError) => {
            console.error("[terax] control response failed:", responseError);
          },
        );
      }
    };

    void listen<ControlRequest>("terax:control-request", (event) => {
      void handleRequest(event.payload);
    })
      .then((stop) => {
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
        return setFrontendReady(true);
      })
      .catch((error) => {
        console.error("[terax] control bridge setup failed:", error);
      });

    return () => {
      disposed = true;
      unlisten?.();
      void setFrontendReady(false).catch((error) => {
        console.error("[terax] control bridge cleanup failed:", error);
      });
    };
  }, [ready, tabsRef, activeTabIdRef, activeSpaceIdRef, onOpen, onLaunchFiles]);
}
