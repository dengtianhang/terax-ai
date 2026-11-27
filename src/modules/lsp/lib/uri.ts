export function pathToFileUri(path: string): string {
  let p = path.replace(/\\/g, "/");
  if (!p.startsWith("/")) p = `/${p}`;
  const encoded = p
    .split("/")
    .map((seg) =>
      encodeURIComponent(seg).replace(/%3A/g, ":").replace(/%2B/g, "+"),
    )
    .join("/");
  return p.startsWith("//") ? `file:${encoded}` : `file://${encoded}`;
}

export function fileUriToPath(uri: string): string | null {
  if (typeof uri !== "string" || !uri.startsWith("file://")) return null;
  let p: string;
  try {
    p = decodeURIComponent(uri.slice("file://".length));
  } catch {
    return null;
  }
  if (p.length === 0 || p.includes("\0")) return null;
  if (!p.startsWith("/") && !/^[A-Za-z]:\//.test(p)) p = `//${p}`;
  // Windows drive-letter URIs carry a leading slash: file:///C:/dir
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
  return p;
}

export function filePathKey(path: string): string {
  if (/^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\")) {
    // File names can be case-sensitive even on Windows.
    return path
      .replace(/\\/g, "/")
      .replace(/^[A-Z]:/, (drive) => drive.toLowerCase());
  }
  return path;
}

export function fileUriPathKey(uri: string): string | undefined {
  const path = fileUriToPath(uri);
  return path === null ? undefined : filePathKey(path);
}

export function matchingDocumentUri(
  uri: string,
  documents: ReadonlyMap<string, number>,
): string | undefined {
  if (documents.has(uri)) return uri;
  const path = fileUriPathKey(uri);
  if (path === undefined) return undefined;
  for (const candidate of documents.keys()) {
    if (fileUriPathKey(candidate) === path) return candidate;
  }
}
