export type MarkdownBlock =
  | { kind: "markdown"; content: string }
  | { kind: "mermaid"; code: string };

export function splitMermaidBlocks(content: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const pattern = /```mermaid\s*\n([\s\S]*?)\n```/gi;
  let cursor = 0;
  for (const match of content.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) blocks.push({ kind: "markdown", content: content.slice(cursor, start) });
    blocks.push({ kind: "mermaid", code: (match[1] ?? "").trim() });
    cursor = start + match[0].length;
  }
  if (cursor < content.length) {
    blocks.push({ kind: "markdown", content: content.slice(cursor) });
  }
  return blocks.length > 0 ? blocks : [{ kind: "markdown", content }];
}

export function isSafeMarkdownUrl(url: string): boolean {
  return (
    /^(?:https?:|data:image\/|blob:)/i.test(url) ||
    !/^[a-z][a-z\d+.-]*:/i.test(url)
  );
}

export function normalizeMarkdownUrl(url: string): string {
  if (
    !isSafeMarkdownUrl(url) ||
    /^(?:https?:|data:|blob:|asset:|[/.#])/i.test(url)
  ) {
    return url;
  }
  return `./${url}`;
}

export function resolveMarkdownImagePath(
  source: string,
  markdownPath: string,
): string | null {
  const encoded = source.split(/[?#]/, 1)[0];
  let decoded: string;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {
    decoded = encoded;
  }
  if (/^(?:https?:|data:|blob:|asset:)/i.test(decoded)) return null;
  if (
    /^[a-z]:[\\/]/i.test(decoded) ||
    decoded.startsWith("\\\\") ||
    decoded.startsWith("/")
  ) {
    return decoded;
  }
  const separator = markdownPath.includes("\\") ? "\\" : "/";
  const directory = markdownPath.slice(
    0,
    Math.max(markdownPath.lastIndexOf(separator), 0),
  );
  const parts = `${directory}${separator}${decoded}`.split(/[\\/]/);
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") resolved.pop();
    else resolved.push(part);
  }
  if (/^[a-z]:$/i.test(resolved[0] ?? "")) {
    return `${resolved[0]}${separator}${resolved.slice(1).join(separator)}`;
  }
  return directory
    ? `${separator}${resolved.join(separator)}`
    : resolved.join(separator);
}

export function relativeMarkdownImagePath(
  target: string,
  markdownPath: string,
): string {
  const directory = markdownPath.slice(
    0,
    Math.max(markdownPath.lastIndexOf("\\"), markdownPath.lastIndexOf("/")),
  );
  const targetParts = target.replace(/\\/g, "/").split("/").filter(Boolean);
  const directoryParts = directory
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  let commonLength = 0;
  while (
    commonLength < targetParts.length &&
    commonLength < directoryParts.length &&
    targetParts[commonLength].toLowerCase() ===
      directoryParts[commonLength].toLowerCase()
  ) {
    commonLength += 1;
  }
  return (
    [
      ...directoryParts.slice(commonLength).map(() => ".."),
      ...targetParts.slice(commonLength),
    ].join("/") || "."
  );
}
