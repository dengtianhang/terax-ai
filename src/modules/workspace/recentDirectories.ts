import { IS_WINDOWS } from "@/lib/platform";
import { invoke } from "@tauri-apps/api/core";

export type RecentDirectory = { path: string; accessedAt: number };

const LIMIT = 10;
const WINDOWS_DEVICE =
  /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?: *\.|$)/i;

export function normalizeRecentLocalPath(
  path: unknown,
  isWindows: boolean,
): string | null {
  if (typeof path !== "string" || /\p{Cc}/u.test(path)) return null;
  if (!isWindows) {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
      return null;
    }
    return path.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
  }

  const normalized = path.replace(/[\\/]+/g, "/");
  if (!/^[a-z]:\//i.test(normalized)) return null;
  const rest = normalized.slice(3).replace(/\/$/, "");
  if (
    /[<>:"|?*]/.test(rest) ||
    rest
      .split("/")
      .some(
        (part) =>
          WINDOWS_DEVICE.test(part) ||
          (part !== "." && part !== ".." && /[. ]$/.test(part)),
      )
  ) {
    return null;
  }
  return normalized.slice(0, 3) + rest;
}

function comparisonKey(path: string): string {
  return IS_WINDOWS ? path.toLowerCase() : path;
}

function parseEntries(value: unknown): RecentDirectory[] {
  if (!Array.isArray(value)) return [];
  const entries: RecentDirectory[] = [];
  for (const entry of value as unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const { path, accessedAt } = entry as Partial<RecentDirectory>;
    const normalized = normalizeRecentLocalPath(path, IS_WINDOWS);
    if (
      normalized !== null &&
      typeof accessedAt === "number" &&
      Number.isFinite(accessedAt) &&
      accessedAt >= 0
    ) {
      entries.push({ path: normalized, accessedAt });
    }
  }
  const seen = new Set<string>();
  const recent: RecentDirectory[] = [];
  for (const entry of entries.sort((a, b) => b.accessedAt - a.accessedAt)) {
    const key = comparisonKey(entry.path);
    if (seen.has(key)) continue;
    seen.add(key);
    recent.push(entry);
    if (recent.length === LIMIT) break;
  }
  return recent;
}

let pending = Promise.resolve();

function serial<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation);
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function readStored(): Promise<unknown> {
  return invoke("recent_directories_read");
}

export function readRecentDirectories(): Promise<RecentDirectory[]> {
  return serial(async () => parseEntries(await readStored()));
}

async function update(
  path: string,
  record: boolean,
): Promise<RecentDirectory[]> {
  const normalized = normalizeRecentLocalPath(path, IS_WINDOWS);
  if (normalized === null) throw new Error("Invalid local directory path");
  return serial(async () => {
    const entries = parseEntries(await readStored());
    const key = comparisonKey(normalized);
    const next = entries.filter((entry) => comparisonKey(entry.path) !== key);
    if (record) {
      next.unshift({
        path: normalized,
        accessedAt: Math.max(Date.now(), entries[0]?.accessedAt ?? 0),
      });
      if (next.length > LIMIT) next.pop();
    }
    await invoke<void>("recent_directories_write", { directories: next });
    return next;
  });
}

export function recordRecentDirectory(
  path: string,
): Promise<RecentDirectory[]> {
  return update(path, true);
}

export function removeRecentDirectory(
  path: string,
): Promise<RecentDirectory[]> {
  return update(path, false);
}
