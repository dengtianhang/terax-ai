import { describe, expect, it } from "vitest";
import type { SearchHit } from "../types";
import { groupSearchHits, splitSearchPreview } from "./searchResults";

const hit = (rel: string, line = 1): SearchHit => ({
  path: `C:/root/${rel}`,
  rel,
  line,
  text: "𠮷中文𠮷中文",
  ranges: [
    [2, 4],
    [6, 8],
  ],
  preview_truncated: false,
});

describe("search results", () => {
  it("按相对路径分组排序且不合并同名文件，组内按原行号排序", () => {
    const hits = [
      hit("b/index.ts"),
      hit("a/index.ts", 9),
      hit("a/index.ts", 2),
    ];
    expect(
      groupSearchHits(hits).map((g) => [g.rel, g.hits.map((h) => h.line)]),
    ).toEqual([
      ["a/index.ts", [2, 9]],
      ["b/index.ts", [1]],
    ]);
    expect(hits.map((h) => h.line)).toEqual([1, 9, 2]);
  });
  it("按native已规范化预览的UTF16区间高亮，不拆补充平面字符", () => {
    expect(splitSearchPreview(hit("a"))).toEqual([
      { text: "𠮷", match: false },
      { text: "中文", match: true },
      { text: "𠮷", match: false },
      { text: "中文", match: true },
    ]);
  });
  it("native契约夹具截断在内部CR之后时保留原文与完整高亮", () => {
    const text = `${"a".repeat(1023)}\r`;
    const parts = splitSearchPreview({
      ...hit("a.txt"),
      text,
      ranges: [[1022, 1024]],
      preview_truncated: true,
    });
    expect(parts.map((part) => part.text).join("")).toBe(text);
    expect(parts.filter((part) => part.match)).toEqual([
      { text: "a\r", match: true },
    ]);
  });
  it("拒绝非法、重叠、拆代理对区间，保持React纯文本", () => {
    expect(
      splitSearchPreview({
        ...hit("a"),
        text: "𠮷<script>",
        ranges: [
          [1, 2],
          [-1, 3],
          [2, 10],
          [2, 3],
          [3, 99],
        ],
      }),
    ).toEqual([
      { text: "𠮷", match: false },
      { text: "<script>", match: true },
    ]);
  });
});
