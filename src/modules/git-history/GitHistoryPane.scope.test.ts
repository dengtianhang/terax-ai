import { describe, expect, it } from "vitest";
import { createGitHistoryReaderScope } from "./GitHistoryPane";

describe("Git history reader callback scope", () => {
  it("invalidates an old loadMore/fetchFiles owner before follow-up IPC", () => {
    const scope = createGitHistoryReaderScope();
    const oldRequest = scope.begin();
    scope.invalidate();
    expect(oldRequest()).toBe(false);
    expect(scope.begin()()).toBe(true);
  });
});
