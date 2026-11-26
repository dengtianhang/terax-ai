import { afterEach, expect, it, vi } from "vitest";
import { bindSearchPage, nextSearchRequestId } from "./pageSession";
import type { SearchConsumer } from "../types";
afterEach(() => {
  delete globalThis.__teraxSearchPage;
  vi.useRealTimers();
});
function install() {
  const counters = { palette: 0, sidebar: 0 };
  const bridge = {
    bind: vi.fn().mockResolvedValue("1"),
    next: (consumer: SearchConsumer) => ({
      pageEpoch: "1",
      consumer,
      requestId: ++counters[consumer],
    }),
  };
  globalThis.__teraxSearchPage = bridge;
  return bridge;
}
it("只能使用已安装native页桥，重导入同realm沿用global allocator", async () => {
  install();
  expect(await bindSearchPage()).toBe("1");
  expect(nextSearchRequestId("palette", "1")).toBe(1);
  vi.resetModules();
  const again = await import("./pageSession");
  expect(again.nextSearchRequestId("palette", "1")).toBe(2);
  expect(again.nextSearchRequestId("sidebar", "1")).toBe(1);
});
it("无bridge或epoch被替换不能拿当前identity冒充旧页", async () => {
  await expect(bindSearchPage()).rejects.toThrow("CANCELLED");
  install();
  expect(() => nextSearchRequestId("sidebar", "2")).toThrow("CANCELLED");
});
it("挂起bind超时可重试，迟到或替换bridge不绑定旧scope", async () => {
  vi.useFakeTimers();
  const bridge = install();
  bridge.bind.mockReturnValueOnce(new Promise(() => {}));
  const pending = bindSearchPage();
  const assertion = expect(pending).rejects.toThrow("CANCELLED");
  await vi.advanceTimersByTimeAsync(12000);
  await assertion;
  expect(await bindSearchPage()).toBe("1");
  let resolve!: (epoch: string) => void;
  bridge.bind.mockReturnValueOnce(
    new Promise<string>((yes) => {
      resolve = yes;
    }),
  );
  const old = bindSearchPage();
  install();
  resolve("1");
  await expect(old).rejects.toThrow("CANCELLED");
});
