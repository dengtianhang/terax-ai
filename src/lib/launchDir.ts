import { invoke } from "@tauri-apps/api/core";

let cached: string | undefined;
let explicit: string | undefined;
let temporaryWindow = false;

export async function initLaunchDir(): Promise<void> {
  const launch = await invoke<{ dir: string | null; temporaryWindow: boolean }>("get_launch_dir").catch(
    () => null,
  );
  const cliDir = launch?.dir;
  temporaryWindow = launch?.temporaryWindow === true;
  explicit = cliDir ? cliDir.replace(/\\/g, "/") : undefined;
  const dir =
    cliDir ?? (await invoke<string>("workspace_current_dir").catch(() => null));
  cached = dir ? dir.replace(/\\/g, "/") : undefined;
}

export function isTemporaryWorkspaceWindow(): boolean {
  return temporaryWindow;
}

export function getExplicitLaunchDir(): string | undefined {
  return explicit;
}

export function getLaunchDir(): string | undefined {
  return cached;
}

/**
 * Drains the files passed via the OS "Open With" action (CLI args on
 * Linux/Windows, macOS open-files event). Drained once so HMR / re-mounts
 * can't replay them. Returns [] when the app wasn't launched with a file.
 */
export async function consumeLaunchFiles(): Promise<string[]> {
  const files = await invoke<string[]>("get_launch_files").catch(() => []);
  return files.map((f) => f.replace(/\\/g, "/"));
}
