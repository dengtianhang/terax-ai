import { expect, it } from "vitest";
import { buildSearchDebugSnapshot } from "./searchDebug";
import type { SearchDebugInput } from "../types";
it.each([
  { length: { path: "private-sentinel" } },
  { length: "private-sentinel" },
  null,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  {
    get length() {
      throw new Error("private-sentinel");
    },
  },
])("非法query不读取length属性且queryLength恒为数字0", (query) => {
  const input = {
    query,
    status: "idle",
    consumer: "sidebar",
    requestId: null,
    response: null,
    errorCode: null,
  } as unknown as SearchDebugInput;
  const output = buildSearchDebugSnapshot(input);
  expect(output.queryLength).toBe(0);
  expect(JSON.stringify(output)).not.toContain("private-sentinel");
});
it("真实字符串按UTF16长度生成纯数字诊断", () => {
  const input = {
    query: "𠮷中文",
    status: "idle",
    consumer: "sidebar",
    requestId: null,
    response: null,
    errorCode: null,
  } as SearchDebugInput;
  expect(buildSearchDebugSnapshot(input).queryLength).toBe(4);
});
it("诊断值域同样白名单化，不把伪装成stage/status/consumer的秘密原样输出", () => {
  const input = {
    stage: "secret-stage",
    status: "secret-status",
    consumer: "secret-consumer",
    requestId: "secret-id",
    query: "needle",
    errorCode: "secret-error",
    elapsedMs: Number.POSITIVE_INFINITY,
    response: null,
  } as unknown as SearchDebugInput;
  const output = buildSearchDebugSnapshot(input);
  expect(output.stage).toBe("scope");
  expect(output.status).toBe("idle");
  expect(output.consumer).toBe("sidebar");
  expect(output.requestId).toBeNull();
  expect(output.elapsedMs).toBeNull();
  expect(output.errorCode).toBe("SCAN_FAILED");
  expect(JSON.stringify(output)).not.toContain("secret");
});
it("逐字段白名单保留诊断计数且敏感extra不透传", () => {
  const input = {
    stage: "scan",
    status: "success",
    consumer: "palette",
    requestId: 7,
    query: "secret-needle",
    scope: {
      spaceId: "secret-space",
      root: "C:/secret-root",
      workspace: { kind: "local" },
    },
    response: {
      hits: [
        {
          path: "secret-path",
          rel: "secret-rel",
          text: "secret-text",
          line: 1,
          ranges: [],
          preview_truncated: false,
        },
      ],
      files_scanned: 8,
      read_errors: 2,
      incomplete: true,
      truncated: true,
      cancelled: false,
    },
    errorCode: null,
    elapsedMs: 123,
    rawError: "secret-error",
    extra: { password: "secret-extra" },
  } as SearchDebugInput;
  const result = buildSearchDebugSnapshot(input);
  expect(result).toEqual({
    stage: "scan",
    status: "success",
    consumer: "palette",
    requestId: 7,
    queryLength: 13,
    root: "[redacted]",
    matchCount: 1,
    filesScanned: 8,
    readErrors: 2,
    incomplete: true,
    truncated: true,
    elapsedMs: 123,
    errorCode: null,
  });
  expect(JSON.stringify(result)).not.toContain("secret");
});
