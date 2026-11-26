import type { ToolExecutionOptions } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { WorkspaceEnv } from "@/modules/workspace/env";
import type { ToolContext } from "./context";

const nativeMock = vi.hoisted(() => ({
  canonicalize: vi.fn(async (path: string) => path),
  glob: vi.fn(),
  grep: vi.fn(),
  invoke: vi.fn(),
  workspace: vi.fn((): WorkspaceEnv => ({ kind: "local" })),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: nativeMock.invoke }));
vi.mock("@/modules/workspace", () => ({
  currentWorkspaceEnv: nativeMock.workspace,
}));

import { native } from "../lib/native";
import { buildSearchTools } from "./search";

const toolOptions: ToolExecutionOptions = {
  toolCallId: "tool-call",
  messages: [],
};

function makeContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    getCwd: () => "/workspace",
    getWorkspaceRoot: () => "/workspace",
    getTerminalContext: () => null,
    isActiveTerminalPrivate: () => false,
    injectIntoActivePty: () => false,
    openPreview: () => false,
    spawnAgent: () => null,
    readAgentOutput: () => null,
    readCache: new Map(),
    getSessionId: () => "session",
    ...overrides,
  };
}

type GrepInput = Parameters<
  NonNullable<ReturnType<typeof buildSearchTools>["grep"]["execute"]>
>[0];

function runGrep(input: GrepInput, ctx = makeContext()) {
  const execute = buildSearchTools(ctx).grep.execute;
  if (!execute) throw new Error("grep tool execute missing");
  return execute(input, toolOptions);
}

beforeEach(() => {
  vi.clearAllMocks();
  nativeMock.canonicalize.mockReset().mockImplementation(async (path) => path);
  nativeMock.glob.mockReset();
  nativeMock.grep.mockReset().mockResolvedValue({
    hits: [],
    truncated: false,
    files_scanned: 0,
  });
  nativeMock.workspace.mockReset().mockReturnValue({ kind: "local" });
  nativeMock.invoke.mockReset().mockImplementation((command, args) => {
    if (command === "fs_canonicalize") return nativeMock.canonicalize(args.path);
    if (command === "fs_grep") return nativeMock.grep(args);
    if (command === "fs_glob") return nativeMock.glob(args);
    throw new Error(`Unexpected IPC command: ${command}`);
  });
});

type GrepToolResult = {
  hits: { path: string; rel: string; line: number; text: string }[];
};

type GlobToolResult = {
  hits: { path: string; rel: string }[];
};

describe("AI grep compatibility through native IPC", () => {
  it.each([
    ["explicit root", "/explicit", "/workspace", "/cwd", "/explicit"],
    ["relative explicit root", "src", "/workspace", "/cwd", "/cwd/src"],
    ["workspace before cwd", undefined, "/workspace", "/cwd", "/workspace"],
    ["blank root uses workspace", "  ", "/workspace", "/cwd", "/workspace"],
    ["cwd without workspace", undefined, null, "/cwd", "/cwd"],
  ])("resolves %s", async (_label, root, workspace, cwd, expectedRoot) => {
    await runGrep(
      { pattern: "^fixture\\w+$", root },
      makeContext({ getWorkspaceRoot: () => workspace, getCwd: () => cwd }),
    );

    expect(nativeMock.canonicalize).toHaveBeenCalledExactlyOnceWith(expectedRoot);
    expect(nativeMock.invoke).toHaveBeenCalledWith("fs_grep", {
      pattern: "^fixture\\w+$",
      root: expectedRoot,
      glob: null,
      caseInsensitive: null,
      maxResults: 30,
      workspace: { kind: "local" },
    });
  });

  it("returns the existing error without IPC when no root is available", async () => {
    await expect(
      runGrep(
        { pattern: "fixture" },
        makeContext({ getWorkspaceRoot: () => null, getCwd: () => null }),
      ),
    ).resolves.toEqual({
      error: "no workspace root or active cwd; pass `root` explicitly.",
    });
    expect(nativeMock.invoke).not.toHaveBeenCalled();
  });

  it("does not replace an unresolvable explicit root with the workspace", async () => {
    await expect(
      runGrep(
        { pattern: "fixture", root: "relative" },
        makeContext({ getCwd: () => null }),
      ),
    ).resolves.toEqual({
      error:
        'Error: cannot resolve relative path "relative": no active terminal cwd. Pass an absolute path.',
    });
    expect(nativeMock.invoke).not.toHaveBeenCalled();
  });

  it.each([
    ["literal", "/workspace/.ssh", undefined],
    ["canonical", "/workspace/alias", "/workspace/.ssh"],
  ])("refuses a %s protected root before grep", async (_label, root, canonical) => {
    if (canonical) nativeMock.canonicalize.mockResolvedValue(canonical);

    await expect(runGrep({ pattern: "fixture", root })).resolves.toEqual({
      error: "Refused: path is inside a protected directory (.ssh).",
      root,
    });
    expect(nativeMock.canonicalize).toHaveBeenCalledTimes(canonical ? 1 : 0);
    expect(nativeMock.grep).not.toHaveBeenCalled();
  });

  it("uses an allowed canonical root and preserves regex, glob, case and result limit", async () => {
    nativeMock.canonicalize.mockResolvedValue("/canonical/project");
    nativeMock.workspace.mockReturnValue({ kind: "wsl", distro: "FixtureDistro" });
    const input = {
      pattern: "^(Fixture|sample)\\s+\\d+$",
      root: "/workspace/alias",
      glob: ["**/*.ts", "src/**/*.tsx"],
      case_insensitive: true,
      max_results: 47,
    };

    await expect(runGrep(input)).resolves.toEqual({
      root: "/canonical/project",
      hits: [],
      truncated: false,
      files_scanned: 0,
    });
    expect(nativeMock.invoke.mock.calls).toEqual([
      [
        "fs_canonicalize",
        {
          path: "/workspace/alias",
          workspace: { kind: "wsl", distro: "FixtureDistro" },
        },
      ],
      [
        "fs_grep",
        {
          pattern: input.pattern,
          root: "/canonical/project",
          glob: input.glob,
          caseInsensitive: true,
          maxResults: 47,
          workspace: { kind: "wsl", distro: "FixtureDistro" },
        },
      ],
    ]);
  });

  it.each([
    [undefined, 30],
    [1, 1],
    [500, 500],
    [501, 500],
  ])("execute maps max_results %s to %s", async (max_results, expected) => {
    await runGrep({ pattern: "fixture", max_results });

    expect(nativeMock.grep).toHaveBeenCalledExactlyOnceWith({
      pattern: "fixture",
      root: "/workspace",
      glob: null,
      caseInsensitive: null,
      maxResults: expected,
      workspace: { kind: "local" },
    });
  });

  it("schema accepts 1 through 500 but rejects an oversized result limit before execute", () => {
    const schema = buildSearchTools(makeContext()).grep.inputSchema;
    if (!(schema instanceof z.ZodObject)) throw new Error("grep schema missing");

    for (const max_results of [undefined, 1, 30, 500]) {
      expect(schema.safeParse({ pattern: "fixture", max_results }).success).toBe(true);
    }
    expect(schema.safeParse({ pattern: "fixture", max_results: 501 }).success).toBe(false);
    expect(nativeMock.invoke).not.toHaveBeenCalled();
  });

  it("preserves paths, rel, line numbers, counts and truncation while clipping only after 160 characters", async () => {
    const prefix = `fixture-prefix:${"x".repeat(145)}`;
    expect(prefix).toHaveLength(160);
    const hits = [159, 160, 161, 320].map((length, index) => ({
      path: `/workspace/src/fixture-${index}.ts`,
      rel: `src/fixture-${index}.ts`,
      line: index * 17 + 1,
      text: length < 160 ? prefix.slice(0, length) : prefix + "y".repeat(length - 160),
    }));
    nativeMock.grep.mockResolvedValue({
      hits,
      truncated: true,
      files_scanned: 19,
    });

    await expect(runGrep({ pattern: "fixture" })).resolves.toEqual({
      root: "/workspace",
      hits: [
        hits[0],
        hits[1],
        { ...hits[2], text: `${prefix}…[+1]` },
        { ...hits[3], text: `${prefix}…[+160]` },
      ],
      truncated: true,
      files_scanned: 19,
    });
  });

  it.each([false, true])("preserves empty results and counts with truncated=%s", async (truncated) => {
    nativeMock.grep.mockResolvedValue({ hits: [], truncated, files_scanned: 7 });

    await expect(runGrep({ pattern: "fixture" })).resolves.toEqual({
      root: "/workspace",
      hits: [],
      truncated,
      files_scanned: 7,
    });
  });

  it("native.grep sends null optional fields and the current workspace without interactive identity", async () => {
    const response = { hits: [], truncated: false, files_scanned: 3 };
    nativeMock.grep.mockResolvedValue(response);
    nativeMock.workspace.mockReturnValue({ kind: "local" });
    await expect(native.grep({ pattern: "^fixture$", root: "/first" })).resolves.toBe(response);
    nativeMock.workspace.mockReturnValue({ kind: "wsl", distro: "SecondFixture" });
    await native.grep({
      pattern: "fixture.+",
      root: "/second",
      glob: [],
      caseInsensitive: false,
      maxResults: 500,
    });

    expect(nativeMock.invoke.mock.calls).toEqual([
      ["fs_grep", {
        pattern: "^fixture$",
        root: "/first",
        glob: null,
        caseInsensitive: null,
        maxResults: null,
        workspace: { kind: "local" },
      }],
      ["fs_grep", {
        pattern: "fixture.+",
        root: "/second",
        glob: [],
        caseInsensitive: false,
        maxResults: 500,
        workspace: { kind: "wsl", distro: "SecondFixture" },
      }],
    ]);
  });
});

describe("AI search tools path safety", () => {

  it("filters grep hits that read_file would refuse", async () => {
    nativeMock.grep.mockResolvedValue({
      hits: [
        {
          path: "/workspace/src/app.ts",
          rel: "workspace/src/app.ts",
          line: 7,
          text: "const tokenName = 'safe fixture';",
        },
        {
          path: "/workspace/secrets.json",
          rel: "workspace/secrets.json",
          line: 1,
          text: '{"token":"secret"}',
        },
        {
          path: "/workspace/server.pem",
          rel: "workspace/server.pem",
          line: 1,
          text: "BEGIN PRIVATE KEY",
        },
        {
          path: "/etc/passwd",
          rel: "etc/passwd",
          line: 1,
          text: "root:x:0:0:root:/root:/bin/sh",
        },
      ],
      truncated: false,
      files_scanned: 4,
    });

    const tools = buildSearchTools(makeContext());
    const execute = tools.grep.execute;
    if (!execute) throw new Error("grep tool execute missing");
    const result = (await execute(
      { pattern: "token|root|PRIVATE KEY", root: "/" },
      toolOptions,
    )) as GrepToolResult;

    expect(result.hits.map((h) => h.path)).toEqual(["/workspace/src/app.ts"]);
    expect(result.hits.map((h) => h.text)).toEqual([
      "const tokenName = 'safe fixture';",
    ]);
  });

  it("filters glob hits that enumerate sensitive paths", async () => {
    nativeMock.glob.mockResolvedValue({
      hits: [
        { path: "/home/me/project/src/index.ts", rel: "src/index.ts" },
        { path: "/home/me/project/id_rsa", rel: "id_rsa" },
        { path: "/home/me/project/.ssh/config", rel: ".ssh/config" },
        { path: "service-account-prod.json", rel: "service-account-prod.json" },
        { path: "/etc/passwd", rel: "../../etc/passwd" },
      ],
      truncated: false,
    });

    const tools = buildSearchTools(makeContext());
    const execute = tools.glob.execute;
    if (!execute) throw new Error("glob tool execute missing");
    const result = (await execute(
      { pattern: "**/*", root: "/home/me/project" },
      toolOptions,
    )) as GlobToolResult;

    expect(result.hits).toEqual([
      { path: "/home/me/project/src/index.ts", rel: "src/index.ts" },
    ]);
  });
});
