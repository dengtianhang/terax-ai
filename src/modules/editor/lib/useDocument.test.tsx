import { invoke } from "@tauri-apps/api/core";
import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { mountHook } from "@/test/nullHookHost";
import { toast } from "sonner";
import { useDocument } from "./useDocument";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/modules/lsp", () => ({ notifyDocumentSaved: vi.fn() }));
vi.mock("sonner", () => ({ toast: { warning: vi.fn(), error: vi.fn() } }));

it("queues a second save behind the first result, including an undo to the original buffer", async () => {
  const writes: string[] = [];
  let mtime = 10;
  let finish!: () => void;
  const heldWrite = new Promise<void>((resolve) => { finish = resolve; });
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "fs_read_file") return { kind: "text", content: "base", size: 4, mtime };
    if (command === "fs_stat") return { kind: "file", size: 4, mtime };
    if (command === "fs_write_file") {
      writes.push((args as { content: string }).content);
      const written = ++mtime;
      if (writes.length === 1) await heldWrite;
      return written;
    }
    throw new Error(command);
  });
  const host = mountHook(useDocument);
  try {
    host.render({ path: "/workspace/file.txt" });
    await setImmediate();
    expect(host.value().doc.status).toBe("ready");
    host.value().onChange("modified");
    const first = host.value().save();
    await setImmediate();
    expect(writes).toEqual(["modified"]);
    host.value().onChange("base");
    const second = host.value().save();
    await setImmediate();
    expect(writes).toEqual(["modified"]);
    finish();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(writes).toEqual(["modified", "base"]);
    expect(toast.warning).not.toHaveBeenCalled();

    mtime++;
    host.value().onChange("another edit");
    expect(await host.value().save()).toBe(false);
    expect(toast.warning).toHaveBeenCalledWith("File changed on disk", expect.anything());
  } finally {
    finish();
    host.unmount();
    await setImmediate();
    vi.unstubAllGlobals();
  }
});
