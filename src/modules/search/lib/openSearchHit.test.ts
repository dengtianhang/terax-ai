import { describe, expect, it, vi } from "vitest";
import { openSearchHitSafely, type OpenSearchHitInput } from "./openSearchHit";
import type { SearchHit, SearchScope } from "../types";

vi.mock("@/modules/settings/store", () => ({ setLastWslDistro: vi.fn() }));
const scope: SearchScope = { spaceId: "one", root: "/project", workspace: { kind: "local" } };
const hit: SearchHit = { path: "/project/a.ts", rel: "../../untrusted.ts", line: 42, text: "preview", ranges: [[900, 950]], preview_truncated: true };
function setup(overrides: Partial<OpenSearchHitInput> = {}) {
  const opened: [string, number][] = [];
  const input: OpenSearchHitInput = {
    scope, hit, getScope: () => scope, getGeneration: () => 1,
    canonicalize: async (path) => path,
    open: (path, line) => { opened.push([path, line]); }, ...overrides,
  };
  return { input, opened };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("safe search hit opening", () => {
  it("opens the validated absolute path and original line, never preview columns or untrusted rel", async () => {
    const { input, opened } = setup();
    expect(await openSearchHitSafely(input)).toBe("opened");
    expect(opened).toEqual([["/project/a.ts", 42]]);
  });
  it.each(["a:b.ts", "readme.", "report "])("opens legitimate POSIX file name %s without applying Windows syntax", async (name) => {
    const { input, opened } = setup({ hit: { ...hit, path: `/project/${name}` } });
    expect(await openSearchHitSafely(input)).toBe("opened");
    expect(opened).toEqual([[`/project/${name}`, 42]]);
  });
  it.each(["/project:notes", "/project.", "/project "])("opens a legitimate POSIX root %s", async (root) => {
    const posixScope = { ...scope, root };
    const { input, opened } = setup({ scope: posixScope, getScope: () => posixScope, hit: { ...hit, path: `${root}/file.ts` } });
    expect(await openSearchHitSafely(input)).toBe("opened");
    expect(opened).toEqual([[`${root}/file.ts`, 42]]);
  });
  it.each(["C:/Project/a:stream", "C:/Project/readme.", "C:/Project/report ", "//?/C:/Project/a:stream", "//server/share/Project/readme.", "//?/UNC/server/share/Project/report "])("continues to refuse Windows ADS and trailing dot or space: %s", async (path) => {
    const root = path.includes("share") ? "//server/share/Project" : "C:/Project";
    const windowsScope = { ...scope, root };
    const { input, opened } = setup({ scope: windowsScope, getScope: () => windowsScope, hit: { ...hit, path } });
    expect(await openSearchHitSafely(input)).toBe("unavailable");
    expect(opened).toEqual([]);
  });
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid line %s before native checks", async (line) => {
    const canonicalize = vi.fn(async (path: string) => path);
    const { input, opened } = setup({ hit: { ...hit, line }, canonicalize });
    expect(await openSearchHitSafely(input)).toBe("unavailable");
    expect(opened).toEqual([]);
    expect(canonicalize).not.toHaveBeenCalled();
  });
  it.each(["/project/.env.local", "/project/.ssh/config", "/outside/a.ts", "/project-other/a.ts", "/project/../outside/a.ts", "https://host/a", "C:relative.ts", "a.ts", "/project/a\0.ts"])('rejects unsafe lexical path %s', async (path) => {
    const { input, opened } = setup({ hit: { ...hit, path } });
    expect(await openSearchHitSafely(input)).toBe("unavailable");
    expect(opened).toEqual([]);
  });
  it.each(["/outside/a.ts", "/project/.env.local", "/project/.ssh/config"])('rejects resolved escape or secret %s', async (target) => {
    const { input, opened } = setup({ canonicalize: async (path) => path === scope.root ? path : target });
    expect(await openSearchHitSafely(input)).toBe("unavailable");
    expect(opened).toEqual([]);
  });
  it("fails closed when canonicalization rejects instead of opening a deleted file", async () => {
    const { input, opened } = setup({ canonicalize: async () => { throw new Error("raw-private-path"); } });
    expect(await openSearchHitSafely(input)).toBe("unavailable");
    expect(opened).toEqual([]);
  });
  it("keeps a root-relative ordinary hardlink path without querying aliases", async () => {
    const { input, opened } = setup({ hit: { ...hit, path: "/project/ordinary.txt" } });
    expect(await openSearchHitSafely(input)).toBe("opened");
    expect(opened).toEqual([["/project/ordinary.txt", 42]]);
  });
  it.each([
    { root: "C:\\Project", path: "c:/project/a.ts", canonicalRoot: "C:/Project", canonicalFile: "\\\\?\\C:\\Project\\a.ts", want: "c:/project/a.ts" },
    { root: "\\\\server\\share\\Project", path: "//SERVER/share/Project/a.ts", canonicalRoot: "//?/UNC/server/share/Project", canonicalFile: "//?/UNC/server/share/Project/a.ts", want: "//SERVER/share/Project/a.ts" },
    { root: "//?/C:/Project", path: "C:\\Project\\a.ts", canonicalRoot: "C:/Project", canonicalFile: "C:/Project/a.ts", want: "C:/Project/a.ts" },
  ])("supports Windows namespace separators with canonical containment: $root", async ({ root, path, canonicalRoot, canonicalFile, want }) => {
    const windowsScope = { ...scope, root };
    const { input, opened } = setup({ scope: windowsScope, getScope: () => windowsScope, hit: { ...hit, path }, canonicalize: async (p) => p === root ? canonicalRoot : canonicalFile });
    expect(await openSearchHitSafely(input)).toBe("opened");
    expect(opened).toEqual([[want, 42]]);
  });
  it.each(["C:/Project2/a.ts", "C:/Project/.env::$DATA", "C:/Project./a.ts", "//./C:/Project/a.ts", "//?/GLOBALROOT/Device/a.ts"])('rejects Windows namespace escape %s', async (path) => {
    const windowsScope = { ...scope, root: "C:/Project" };
    const { input, opened } = setup({ scope: windowsScope, getScope: () => windowsScope, hit: { ...hit, path } });
    expect(await openSearchHitSafely(input)).toBe("unavailable");
    expect(opened).toEqual([]);
  });
  it("does not use arbitrary case folding to accept a distinct canonical directory", async () => {
    const windowsScope = { ...scope, root: "C:/Project" };
    const { input, opened } = setup({ scope: windowsScope, getScope: () => windowsScope, hit: { ...hit, path: "C:/Project/a.ts" }, canonicalize: async (p) => p === windowsScope.root ? p : "C:/PROJECT/a.ts" });
    expect(await openSearchHitSafely(input)).toBe("unavailable");
    expect(opened).toEqual([]);
  });
  it("passes the captured WSL workspace and preserves the guest path's case", async () => {
    const wslScope: SearchScope = { ...scope, root: "/home/Me/Project", workspace: { kind: "wsl", distro: "Ubuntu" } };
    const calls: unknown[] = [];
    const { input, opened } = setup({ scope: wslScope, getScope: () => wslScope, hit: { ...hit, path: "/home/Me/Project/A.ts" }, canonicalize: async (p, workspace) => { calls.push([p, workspace]); return `//wsl.localhost/Ubuntu${p}`; } });
    expect(await openSearchHitSafely(input)).toBe("opened");
    expect(opened).toEqual([["/home/Me/Project/A.ts", 42]]);
    expect(calls).toEqual([["/home/Me/Project", { kind: "wsl", distro: "Ubuntu" }], ["/home/Me/Project/A.ts", { kind: "wsl", distro: "Ubuntu" }]]);
  });
  it.each(["/home/me/Project/A.ts", "//wsl.localhost/Ubuntu/home/Me/Project/A.ts", "C:/home/Me/Project/A.ts"])('never treats a WSL host or different-case path as a guest hit: %s', async (path) => {
    const wslScope: SearchScope = { ...scope, root: "/home/Me/Project", workspace: { kind: "wsl", distro: "Ubuntu" } };
    const { input, opened } = setup({ scope: wslScope, getScope: () => wslScope, hit: { ...hit, path } });
    expect(await openSearchHitSafely(input)).toBe("unavailable");
    expect(opened).toEqual([]);
  });
  it.each(["root", "file"])("checks the navigation epoch immediately after awaited %s canonicalization, including ABA", async (stage) => {
    const gate = deferred<string>();
    let generation = 1;
    let current: SearchScope | null = scope;
    const calls: string[] = [];
    const { input, opened } = setup({ getGeneration: () => generation, getScope: () => current, canonicalize: (p) => { calls.push(p); return p === (stage === "root" ? scope.root : hit.path) ? gate.promise : Promise.resolve(p); } });
    const opening = openSearchHitSafely(input);
    await Promise.resolve(); await Promise.resolve();
    current = { ...scope, spaceId: "two" }; generation++;
    current = scope; generation++;
    gate.resolve(stage === "root" ? scope.root : hit.path);
    expect(await opening).toBe("stale");
    expect(opened).toEqual([]);
    if (stage === "root") expect(calls).toEqual([scope.root]);
  });
  it.each([
    null, { ...scope, spaceId: "two" }, { ...scope, workspace: { kind: "wsl", distro: "Ubuntu" } },
  ] satisfies (SearchScope | null)[])("rejects obsolete scope even without a navigation change: %j", async (current) => {
    const { input, opened } = setup({ getScope: () => current });
    expect(await openSearchHitSafely(input)).toBe("stale");
    expect(opened).toEqual([]);
  });
  it("snapshots mutable scope and hit fields before awaits", async () => {
    const mutableScope = { ...scope, workspace: { kind: "local" as const } };
    const mutableHit = { ...hit };
    const gate = deferred<string>();
    const { input, opened } = setup({ scope: mutableScope, getScope: () => scope, hit: mutableHit, canonicalize: (p) => p === scope.root ? gate.promise : Promise.resolve(p) });
    const opening = openSearchHitSafely(input);
    mutableScope.root = "/outside"; mutableHit.path = "/outside/secret.ts"; mutableHit.line = 7;
    gate.resolve(scope.root);
    expect(await opening).toBe("opened");
    expect(opened).toEqual([["/project/a.ts", 42]]);
  });
});
