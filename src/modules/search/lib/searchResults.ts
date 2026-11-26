import type { SearchHit } from "../types";

export type SearchGroup = { path: string; rel: string; hits: SearchHit[] };

export function groupSearchHits(hits: readonly SearchHit[]): SearchGroup[] {
  const groups = new Map<string, SearchGroup>();
  for (const hit of hits) {
    const group = groups.get(hit.rel);
    if (group) group.hits.push(hit);
    else groups.set(hit.rel, { path: hit.path, rel: hit.rel, hits: [hit] });
  }
  return [...groups.values()]
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
    .map((group) => ({
      ...group,
      hits: group.hits.sort((a, b) => a.line - b.line),
    }));
}

export function splitSearchPreview(
  hit: SearchHit,
): { text: string; match: boolean }[] {
  const text = hit.text;
  const parts: { text: string; match: boolean }[] = [];
  const boundary = (offset: number) =>
    !(
      offset > 0 &&
      offset < text.length &&
      /[\uD800-\uDBFF]/.test(text[offset - 1]) &&
      /[\uDC00-\uDFFF]/.test(text[offset])
    );
  let cursor = 0;
  for (const [start, end] of hit.ranges.slice(0, 64)) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < cursor ||
      end <= start ||
      end > text.length ||
      !boundary(start) ||
      !boundary(end)
    )
      continue;
    if (start > cursor)
      parts.push({ text: text.slice(cursor, start), match: false });
    parts.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length)
    parts.push({ text: text.slice(cursor), match: false });
  return parts;
}
