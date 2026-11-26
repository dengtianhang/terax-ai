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

  it("darkens near-white foreground ANSI colors in light themes", () => {
    const output = new TextDecoder().decode(
      normalizeLightTerminalOutput(
        new TextEncoder().encode("\x1b[38;2;255;255;255mClaude"),
        false,
      ),
    );
    expect(output).toContain("\x1b[38;2;31;31;31m");
  });

  it("handles bright white foreground ANSI colors", () => {
    const output = new TextDecoder().decode(
      normalizeLightTerminalOutput(
        new TextEncoder().encode("\x1b[97mClaude"),
        false,
      ),
    );
    expect(output).toContain("\x1b[30m");
  });

  it("lightens ANSI black and indexed dark backgrounds", () => {
    const output = new TextDecoder().decode(
      normalizeLightTerminalOutput(
        new TextEncoder().encode("\x1b[40mblack\x1b[48;5;8mdark"),
        false,
      ),
    );
    expect(output).toContain("\x1b[48;2;245;245;245mblack");
    expect(output).toContain("\x1b[48;2;245;245;245mdark");
  });

  it("preserves non-black background colors", () => {
    const bytes = new TextEncoder().encode("\x1b[48;2;90;80;70mtext");
    expect(normalizeLightTerminalOutput(bytes, false)).toEqual(bytes);
  });
});
