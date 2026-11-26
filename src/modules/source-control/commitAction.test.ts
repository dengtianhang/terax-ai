import { describe, expect, it } from "vitest";
import {
  commitActionFromKeyboard,
  shouldPushAfterCommit,
} from "./commitAction";

const shortcut = (overrides: Partial<KeyboardEvent> = {}) => ({
  key: "Enter",
  ctrlKey: true,
  metaKey: false,
  shiftKey: false,
  ...overrides,
});

describe("shouldPushAfterCommit", () => {
  it("pushes only explicit commit-and-push actions with an upstream", () => {
    expect(shouldPushAfterCommit("commit-and-push", "origin/main")).toBe(true);
    expect(shouldPushAfterCommit("commit-and-push", null)).toBe(false);
    expect(shouldPushAfterCommit("commit", "origin/main")).toBe(false);
  });
});

describe("commitActionFromKeyboard", () => {
  it("maps commit shortcuts without implicit fallback", () => {
    expect(commitActionFromKeyboard(shortcut(), true)).toBe("commit");
    expect(commitActionFromKeyboard(shortcut({ shiftKey: true }), true)).toBe(
      "commit-and-push",
    );
    expect(
      commitActionFromKeyboard(shortcut({ ctrlKey: false }), true),
    ).toBeNull();
    expect(commitActionFromKeyboard(shortcut(), false)).toBeNull();
  });
});
