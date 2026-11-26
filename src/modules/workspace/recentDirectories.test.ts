import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  isWindows: true,
  invoke:
    vi.fn<
      (command: string, args?: { directories: unknown }) => Promise<unknown>
    >(),
  read: vi.fn<() => Promise<unknown>>(),
  write: vi.fn<(directories: unknown) => Promise<void>>(),
}));

vi.mock("@/lib/platform", () => ({
  get IS_WINDOWS() {
    return mock.isWindows;
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));

const entry = (path: string, accessedAt = 1) => ({ path, accessedAt });
let disk: unknown;
const load = () => import("@/modules/workspace/recentDirectories");

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  mock.isWindows = true;
  disk = undefined;
  mock.read.mockImplementation(async () => structuredClone(disk));
  mock.write.mockImplementation(async (directories) => {
    disk = structuredClone(directories);
  });
  mock.invoke.mockImplementation(async (command, args) => {
    if (command === "recent_directories_read" && args === undefined) {
      return mock.read();
    }
    if (command === "recent_directories_write" && args) {
      return mock.write(args.directories);
    }
    throw new Error(`Unexpected recent directories command: ${command}`);
  });
});

function seed(value: unknown) {
  disk = structuredClone(value);
}

describe("recent local directories", () => {
  it("reads_legacy_without_writing", async () => {
    const extra = Array.from({ length: 11 }, (_, i) => entry(`C:/p${i}`, i));
    const stored = [
      entry("c:/work/", 19),
      entry("C:\\", 18),
      entry("C:\\Work\\", 20),
      entry("C:relative", 30),
      entry("//wsl$/Ubuntu/home", 30),
      entry("//?/C:/work", 30),
      entry("C:/time", Infinity),
      entry("C:/time", NaN),
      entry("C:/time", -1),
      { path: "C:/time", accessedAt: "30" },
      null,
      {},
      ...extra,
    ];
    seed(stored);
    const { readRecentDirectories } = await load();
    expect(mock.invoke).not.toHaveBeenCalled();
    const expected = [
      entry("C:/Work", 20),
      entry("C:/", 18),
      ...extra.slice(3).reverse(),
    ];
    const result = await readRecentDirectories();
    expect(result).toEqual(expected);
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith(
      "recent_directories_read",
    );
    result[0].path = "D:/not-a-stored-path";
    result.pop();
    expect(await readRecentDirectories()).toEqual(expected);
    expect(disk).toEqual(stored);
    expect(mock.write).not.toHaveBeenCalled();
  });

  it("keeps Unix root, case, equal-time order and literal spaces", async () => {
    mock.isWindows = false;
    seed([
      entry("/work/A///", 2),
      entry("/work/a", 2),
      entry("/", 1),
      entry("/a ", 0),
      entry("/work\\sub", 3),
      entry("relative", 4),
    ]);
    const { readRecentDirectories } = await load();
    expect(await readRecentDirectories()).toEqual([
      entry("/work/A", 2),
      entry("/work/a", 2),
      entry("/", 1),
      entry("/a ", 0),
    ]);
    expect(mock.write).not.toHaveBeenCalled();
  });

  it("normalizes only recognized local absolute paths", async () => {
    const { normalizeRecentLocalPath } = await load();
    expect(normalizeRecentLocalPath("d:\\", true)).toBe("d:/");
    expect(normalizeRecentLocalPath("d:\\Work//子目录\\", true)).toBe(
      "d:/Work/子目录",
    );
    expect(normalizeRecentLocalPath("/", false)).toBe("/");
    expect(normalizeRecentLocalPath("/work//子目录/", false)).toBe(
      "/work/子目录",
    );
    for (const path of [
      "C:",
      "C:relative",
      "/work",
      "\\work",
      "\\\\server\\share",
      "//wsl.localhost/Ubuntu/home",
      "\\\\.\\C:\\work",
      "//?/C:/work",
      "C:/NUL.txt",
      "C:/COM¹",
      "C:/name:stream",
    ]) {
      expect(normalizeRecentLocalPath(path, true), path).toBeNull();
    }
    for (const path of ["/work\\file", "C:/work", "//server/share"]) {
      expect(normalizeRecentLocalPath(path, false), path).toBeNull();
    }
    for (const path of [null, 1, "", "relative", "/nul\0", "/a\u0085"]) {
      expect(normalizeRecentLocalPath(path, true)).toBeNull();
      expect(normalizeRecentLocalPath(path, false)).toBeNull();
    }
    expect(normalizeRecentLocalPath("C:/work\n", true)).toBeNull();
  });

  it("treats an absent or malformed list as empty without repairing it", async () => {
    const { readRecentDirectories } = await load();
    expect(await readRecentDirectories()).toEqual([]);
    const malformed = { path: "C:/not-a-list" };
    seed(malformed);
    expect(await readRecentDirectories()).toEqual([]);
    expect(disk).toEqual(malformed);
    expect(mock.write).not.toHaveBeenCalled();
  });

  it("never writes after a rejected read or for an invalid action path", async () => {
    const api = await load();
    const failure = new Error("read failed");
    mock.read.mockRejectedValue(failure);
    await expect(api.readRecentDirectories()).rejects.toBe(failure);
    await expect(api.recordRecentDirectory("C:/new")).rejects.toBe(failure);
    await expect(api.removeRecentDirectory("C:/old")).rejects.toBe(failure);
    expect(mock.invoke.mock.calls).toEqual([
      ["recent_directories_read"],
      ["recent_directories_read"],
      ["recent_directories_read"],
    ]);
    mock.invoke.mockClear();
    await expect(api.recordRecentDirectory("C:relative")).rejects.toThrow();
    await expect(api.removeRecentDirectory("//server/share")).rejects.toThrow();
    expect(mock.invoke).not.toHaveBeenCalled();
  });

  it("serializes_mutations_and_does_not_publish_failed_write", async () => {
    const {
      readRecentDirectories,
      recordRecentDirectory,
      removeRecentDirectory,
    } = await load();
    const original = [entry("C:/old"), entry("C:/keep", 0), null];
    seed(original);
    const failure = new Error("write failed");
    let failWrite!: (error: Error) => void;
    let writeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    mock.write.mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          failWrite = reject;
          writeStarted();
        }),
    );
    const first = recordRecentDirectory("C:/unsaved").then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    try {
      expect(await Promise.race([started.then(() => "writing"), first])).toBe(
        "writing",
      );
      expect(mock.write).toHaveBeenCalledExactlyOnceWith([
        entry("C:/unsaved", expect.any(Number)),
        entry("C:/old"),
        entry("C:/keep", 0),
      ]);
      expect(disk).toEqual(original);
      const read = readRecentDirectories();
      const second = removeRecentDirectory("c:\\OLD\\");
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(mock.read).toHaveBeenCalledTimes(1);
      expect(mock.write).toHaveBeenCalledTimes(1);
      const external = entry("C:/external", 2);
      seed([external, ...original]);
      failWrite(failure);
      expect(await first).toEqual({ error: failure });
      expect(await read).toEqual([
        external,
        entry("C:/old"),
        entry("C:/keep", 0),
      ]);
      const result = await second;
      expect(result).toEqual([external, entry("C:/keep", 0)]);
      result[0].path = "C:/edited-return";
      expect(disk).toEqual([external, entry("C:/keep", 0)]);
    } finally {
      failWrite?.(failure);
      await first;
    }
  });

  it("uses_only_fixed_history_commands", async () => {
    const previous = Array.from({ length: 10 }, (_, i) => entry(`C:/p${i}`, i));
    seed(previous);
    const { recordRecentDirectory } = await load();
    const result = await recordRecentDirectory("C:/new");
    expect(result).toEqual([
      entry("C:/new", expect.any(Number)),
      ...previous.slice(1).reverse(),
    ]);
    expect(mock.invoke.mock.calls).toEqual([
      ["recent_directories_read"],
      ["recent_directories_write", { directories: result }],
    ]);
    expect(disk).toEqual(result);
  });

  it("moves a revisited path to the front even when the wall clock goes back", async () => {
    const api = await load();
    seed([entry("C:/Future", 200), entry("c:/target", 1)]);
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    try {
      const expected = [entry("C:/Target", 200), entry("C:/Future", 200)];
      expect(await api.recordRecentDirectory("C:\\Target\\")).toEqual(expected);
      expect(await api.readRecentDirectories()).toEqual(expected);
      expect(disk).toEqual(expected);
    } finally {
      clock.mockRestore();
    }
  });
});
