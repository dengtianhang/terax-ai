import { describe, expect, it } from "vitest";
import { fileUriToPath, matchingDocumentUri, pathToFileUri } from "./uri";

describe("pathToFileUri", () => {
  it("encodes a unix path", () => {
    expect(pathToFileUri("/Users/me/src/app.ts")).toBe(
      "file:///Users/me/src/app.ts",
    );
  });

  it("encodes a windows path with drive letter", () => {
    expect(pathToFileUri("C:/Users/me/app.ts")).toBe(
      "file:///C:/Users/me/app.ts",
    );
    expect(pathToFileUri("C:\\Users\\me\\app.ts")).toBe(
      "file:///C:/Users/me/app.ts",
    );
  });

  it("percent-encodes special characters but not colon or plus", () => {
    expect(pathToFileUri("/a b/c#d/e%f/g+h.ts")).toBe(
      "file:///a%20b/c%23d/e%25f/g+h.ts",
    );
  });

  it("puts the server name in the authority of a Windows network path", () => {
    expect(pathToFileUri("//server/share/a b.py")).toBe(
      "file://server/share/a%20b.py",
    );
  });
});

describe("fileUriToPath", () => {
  it("roundtrips unix paths", () => {
    expect(fileUriToPath(pathToFileUri("/Users/me/a b/app.ts"))).toBe(
      "/Users/me/a b/app.ts",
    );
  });

  it("strips the leading slash on windows drive URIs", () => {
    expect(fileUriToPath("file:///C:/Users/me/app.ts")).toBe(
      "C:/Users/me/app.ts",
    );
  });

  it("rejects non-file uris", () => {
    expect(fileUriToPath("https://example.com/x")).toBeNull();
  });

  it("keeps UNC shares and rejects an invalid URI escape", () => {
    expect(fileUriToPath("file://server/share/a%20b.ts")).toBe(
      "//server/share/a b.ts",
    );
    expect(fileUriToPath("file:///C:/project/%ZZ.ts")).toBeNull();
  });
});

it("matches diagnostics for a Windows document when Pyright normalizes its URI", () => {
  const opened = "file:///E:/workspace/a%20b.py";
  const documents = new Map([[opened, 1], ["file:///E:/other/a%20b.py", 1]]);
  expect(matchingDocumentUri("file:///e%3A/workspace/a%20b.py", documents)).toBe(opened);
  expect(matchingDocumentUri("file:///e%3A/workspace/A%20b.py", documents)).toBeUndefined();
});
