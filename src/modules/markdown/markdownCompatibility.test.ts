import { describe, expect, it } from "vitest";
import {
  isSafeMarkdownUrl,
  normalizeMarkdownUrl,
  relativeMarkdownImagePath,
  resolveMarkdownImagePath,
} from "./markdownCompatibility";

describe("markdown compatibility URL policy", () => {
  it.each(["https://example.com/a.png", "data:image/png;base64,abc", "blob:preview", "./image.png", "#section"])(
    "allows safe markdown URL %s",
    (url) => {
      expect(isSafeMarkdownUrl(url)).toBe(true);
    },
  );

  it.each(["javascript:alert(1)", "vbscript:msgbox(1)", "data:text/html,<script>", "file:///etc/passwd"])(
    "rejects unsafe markdown URL %s",
    (url) => {
      expect(isSafeMarkdownUrl(url)).toBe(false);
    },
  );

  it("normalizes bare relative links without changing explicit relative URLs", () => {
    expect(normalizeMarkdownUrl("guide.md")).toBe("./guide.md");
    expect(normalizeMarkdownUrl("../guide.md")).toBe("../guide.md");
    expect(normalizeMarkdownUrl("https://example.com")).toBe(
      "https://example.com",
    );
  });
});

describe("markdown local image path resolution", () => {
  it("resolves encoded relative paths against markdown file", () => {
    expect(
      resolveMarkdownImagePath("../assets/my%20image.png", "C:/docs/readme.md"),
    ).toBe("C:/assets/my image.png");
  });

  it("keeps malformed percent escapes as a safe raw relative path", () => {
    expect(resolveMarkdownImagePath("%ZZ.png", "C:/docs/readme.md")).toBe(
      "C:/docs/%ZZ.png",
    );
  });

  it("preserves absolute paths and rejects remote/data URLs", () => {
    expect(resolveMarkdownImagePath("D:/assets/image.png", "C:/docs/readme.md")).toBe(
      "D:/assets/image.png",
    );
    expect(resolveMarkdownImagePath("https://example.com/image.png", "C:/docs/readme.md")).toBe(
      null,
    );
    expect(resolveMarkdownImagePath("data:image/png;base64,abc", "C:/docs/readme.md")).toBe(
      null,
    );
  });

  it("computes a portable relative path for image copy actions", () => {
    expect(
      relativeMarkdownImagePath("C:/docs/assets/image.png", "C:/docs/readme.md"),
    ).toBe("assets/image.png");
    expect(
      relativeMarkdownImagePath("C:/assets/image.png", "C:/docs/readme.md"),
    ).toBe("../assets/image.png");
  });
});
