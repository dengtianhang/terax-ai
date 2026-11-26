import { expect, it } from "vitest";
import { restoreDiffChunkText } from "./restoreDiffChunk";

it("replaces one LF-indexed chunk without touching surrounding mixed endings", () => {
  expect(
    restoreDiffChunkText("first\r\nmodified\r\nother\n", {
      from: 6,
      to: 15,
      insert: "staged\n",
    }),
  ).toBe("first\r\nstaged\r\nother\n");
});

it("preserves a newline outside a replacement ending before it", () => {
  expect(
    restoreDiffChunkText("abc\r\ndef\n", {
      from: 0,
      to: 3,
      insert: "xyz",
    }),
  ).toBe("xyz\r\ndef\n");
});
