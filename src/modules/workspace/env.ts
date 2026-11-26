import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { setLastWslDistro } from "@/modules/settings/store";

export type WorkspaceEnv = { kind: "local" } | { kind: "wsl"; distro: string };

export type WslDistro = {
  name: string;
  default: boolean;
  running: boolean;
};

type State = {
  env: WorkspaceEnv;
  distros: WslDistro[];
  loading: boolean;
  error: string | null;
  setEnv: (env: WorkspaceEnv) => void;
  refreshDistros: () => Promise<WslDistro[]>;
};

export const LOCAL_WORKSPACE: WorkspaceEnv = { kind: "local" };

export const useWorkspaceEnvStore = create<State>((set) => ({
  env: LOCAL_WORKSPACE,
  distros: [],
  loading: false,
  error: null,
  setEnv: (env) => {
    set({ env });
    if (env.kind === "wsl") void setLastWslDistro(env.distro);
  },
  refreshDistros: async () => {
    set({ loading: true, error: null });
    try {
      const distros = await invoke<WslDistro[]>("wsl_list_distros");
      set({ distros, loading: false });
      return distros;
    } catch (e) {
      set({ distros: [], loading: false, error: String(e) });
      return [];
    }
  },
}));

export function currentWorkspaceEnv(): WorkspaceEnv {
  return useWorkspaceEnvStore.getState().env;
}

export function workspaceScopeKey(env: WorkspaceEnv): string {
  return env.kind === "wsl" ? `wsl:${env.distro}` : "local";
}

export function parseWorkspaceScopeKey(key: string): WorkspaceEnv {
  return key.startsWith("wsl:")
    ? { kind: "wsl", distro: key.slice("wsl:".length) }
    : LOCAL_WORKSPACE;
}

const wslUncPath = /^\/\/(?:wsl\.localhost|wsl\$)\/([^/]+)(\/.*)?$/i;

export function wslWorkspaceFromUncPath(path: string): WorkspaceEnv | null {
  const match = wslUncPath.exec(path);
  return match ? { kind: "wsl", distro: match[1] } : null;
}

export function workspaceCanonicalToLogical(
  path: string,
  env: WorkspaceEnv,
): string | null {
  const normalized = path.replace(/\\/g, "/");
  if (!normalized || normalized.includes("\0")) return null;
  if (env.kind === "local") return normalized;
  if (normalized.startsWith("//")) {
    const unc = wslUncPath.exec(normalized);
    return unc && unc[1].toLowerCase() === env.distro.toLowerCase()
      ? unc[2] || "/"
      : null;
  }
  const drive = /^([a-z]):(\/.*)$/i.exec(normalized);
  if (drive) return `/mnt/${drive[1].toLowerCase()}${drive[2]}`;
  return normalized.startsWith("/") ? normalized : null;
}

export function currentWorkspaceScopeKey(): string {
  return workspaceScopeKey(currentWorkspaceEnv());
}

export async function getWslHome(distro: string): Promise<string> {
  return invoke<string>("wsl_home", { distro });
}
