import { usePreferencesStore } from "@/modules/settings/preferences";
import { mountHook } from "@/test/nullHookHost";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type DirEntry, useFileTree } from "./useFileTree";

const reads = vi.hoisted(
  () => [] as { showHidden: boolean; resolve(entries: DirEntry[]): void }[],
);

vi.mock("@tauri-apps/api/core", () => ({
  invoke(command: string, args: { showHidden: boolean }) {
    if (command !== "fs_read_dir") return Promise.resolve(null);
    return new Promise((resolve) =>
      reads.push({ showHidden: args.showHidden, resolve }),
    );
  },
}));
vi.mock("@/modules/settings/preferences", async () => {
  const { create } = await import("zustand");
  return {
    usePreferencesStore: create(() => ({
      showHidden: false,
      explorerGitDecorations: false,
    })),
  };
});
vi.mock("./watch", () => ({
  listenFsChanged: async () => () => {},
  watchAdd: async () => {},
  watchRemove: async () => {},
}));

const root = "C:/project";
const mountExplorer = () => mountHook(() => useFileTree(root));
let explorer: ReturnType<typeof mountExplorer>;

function file(name: string): DirEntry {
  return { name, kind: "file", size: 0, mtime: 0, gitignored: false };
}

function listing() {
  return explorer.value().nodes[root];
}

function showHidden(value: boolean) {
  return act(async () => usePreferencesStore.setState({ showHidden: value }));
}

beforeEach(async () => {
  reads.length = 0;
  usePreferencesStore.setState({ showHidden: false });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  explorer = mountExplorer();
  await act(async () => {
    explorer.render(undefined);
  });
});

afterEach(async () => {
  await act(async () => explorer.unmount());
  vi.unstubAllGlobals();
});

it("restarts a directory's first read when hidden-file visibility changes", async () => {
  expect(listing()?.status).toBe("loading");
  await showHidden(true);
  await act(async () => {
    for (const read of [...reads].reverse()) {
      read.resolve(read.showHidden ? [file(".hidden")] : []);
    }
  });
  expect(listing()).toEqual({ status: "loaded", entries: [file(".hidden")] });
});

it.each([false, true])(
  "ignores a late old listing after switching back = %s",
  async (switchBack) => {
    expect(reads.map((read) => read.showHidden)).toEqual([false]);
    await act(async () => reads.shift()?.resolve([file("initial.txt")]));

    let previous: Promise<boolean> | undefined;
    await act(async () => {
      previous = explorer.value().refresh(root);
    });
    await showHidden(true);
    if (switchBack) await showHidden(false);
    expect(reads.map((read) => read.showHidden)).toEqual(
      switchBack ? [false, true, false] : [false, true],
    );

    const latest = switchBack ? file("current.txt") : file(".hidden");
    await act(async () => reads[reads.length - 1]?.resolve([latest]));
    expect(listing()).toEqual({ status: "loaded", entries: [latest] });
    await act(async () => {
      for (const read of reads.slice(0, -1).reverse())
        read.resolve([file("outdated.txt")]);
      await previous;
    });
    expect(listing()).toEqual({ status: "loaded", entries: [latest] });
  },
);
