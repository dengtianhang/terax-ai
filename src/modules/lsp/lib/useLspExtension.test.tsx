import { usePreferencesStore } from "@/modules/settings/preferences";
import { LOCAL_WORKSPACE, useWorkspaceEnvStore } from "@/modules/workspace";
import { mountHook } from "@/test/nullHookHost";
import { invoke } from "@tauri-apps/api/core";
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { BASH_PRESET_ID, JDTLS_PRESET_ID, LSP_PRESETS, PYRIGHT_PRESET_ID } from "./presets";
import { useLspRuntimeStore } from "./runtimeStore";
import { useLspExtension } from "./useLspExtension";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceEnvStore.setState({ env: LOCAL_WORKSPACE });
  useLspRuntimeStore.setState({ detected: {} });
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "lsp_detect" ? "C:/bin/server.exe" : null,
  );
});

it.each([
  ["py", PYRIGHT_PRESET_ID, { fallbackRoot: "C:/project" }],
  ["sh", BASH_PRESET_ID, { fallbackRoot: "C:/project" }],
  ["java", JDTLS_PRESET_ID, { projectRoot: "C:/project" }],
  ["ts", "typescript", {}],
])("passes the workspace root with the right priority for %s", async (language, id, root) => {
  const preset = LSP_PRESETS.find((preset) => preset.id === id);
  expect(preset).toBeDefined();
  usePreferencesStore.setState({ lspCustomServers: [], lspActivation: { [id]: "enabled" } });
  const path = `C:/project/src/main.${language}`;
  const host = mountHook(() => useLspExtension(path, language, true, "C:/project"));
  await act(async () => {
    host.render(undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  expect(invoke).toHaveBeenCalledWith("lsp_resolve_root", {
    path,
    markers: preset?.rootMarkers,
    ...root,
  });
  act(() => host.unmount());
});
