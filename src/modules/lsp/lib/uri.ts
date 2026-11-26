export function pathToFileUri(path: string): string {
  let p = path.replace(/\\/g, "/");
  if (!p.startsWith("/")) p = `/${p}`;
  return `file://${p
    .split("/")
    .map((seg) =>
      encodeURIComponent(seg).replace(/%3A/g, ":").replace(/%2B/g, "+"),
    )
    .join("/")}`;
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
