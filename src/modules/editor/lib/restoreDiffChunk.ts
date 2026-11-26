import { detectEol, restoreEol } from "./eol";

export type DiffChunkChange = { from: number; to: number; insert: string };

// CodeMirror indexes LF-normalized text. Translate only the changed range
// back to disk offsets so unrelated lines keep their original bytes.
export function restoreDiffChunkText(
  content: string,
  change: DiffChunkChange,
): string {
  let rawFrom = change.from;
  let rawTo = change.to;
  let extra = 0;
  for (
    let at = content.indexOf("\r\n");
    at >= 0 && at < rawTo;
    at = content.indexOf("\r\n", at + 2)
  ) {
    if (at - extra < change.from) rawFrom++;
    rawTo++;
    extra++;
  }
  const replaced = content.slice(rawFrom, rawTo);
  const eol = replaced.includes("\n")
    ? detectEol(replaced)
    : detectEol(content);
  return (
    content.slice(0, rawFrom) +
    restoreEol(change.insert, eol) +
    content.slice(rawTo)
  );
}
