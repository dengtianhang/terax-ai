import { describe, expect, it } from "vitest";
import { normalizeLightTerminalOutput } from "./normalizeLightTerminalOutput";

describe("normalizeLightTerminalOutput", () => {
  it("keeps bytes unchanged for dark themes", () => {
    const bytes = new TextEncoder().encode("\x1b[48;2;0;0;0mtext");
    expect(normalizeLightTerminalOutput(bytes, true)).toEqual(bytes);
  });

  it("lightens near-black background ANSI colors", () => {
    const output = new TextDecoder().decode(
      normalizeLightTerminalOutput(
        new TextEncoder().encode("\x1b[48;2;0;0;0mtext"),
        false,
      ),
    );
    expect(output).toContain("\x1b[48;2;245;245;245m");
  });

  it("preserves non-black background colors", () => {
    const bytes = new TextEncoder().encode("\x1b[48;2;90;80;70mtext");
    expect(normalizeLightTerminalOutput(bytes, false)).toEqual(bytes);
  });
});
