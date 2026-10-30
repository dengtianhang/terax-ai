type MarkdownNode = { type: string; children?: MarkdownNode[]; value?: string };
type RootNode = { children: MarkdownNode[] };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function renderTyporaExtensions(value: string): string | null {
  const pattern =
    /==(\S(?:.*?\S)?)==|(?<!~)~([^~\n]+)~(?!~)|(?<!\^)\^([^\^\n]+)\^(?!\^)/g;
  let result = "";
  let cursor = 0;
  let matched = false;
  for (const match of value.matchAll(pattern)) {
    const index = match.index ?? 0;
    result += escapeHtml(value.slice(cursor, index));
    if (match[1] !== undefined) result += `<mark>${escapeHtml(match[1])}</mark>`;
    else if (match[2] !== undefined) result += `<sub>${escapeHtml(match[2])}</sub>`;
    else result += `<sup>${escapeHtml(match[3] ?? "")}</sup>`;
    cursor = index + match[0].length;
    matched = true;
  }
  if (!matched) return null;
  return result + escapeHtml(value.slice(cursor));
}

function transform(node: RootNode | MarkdownNode): void {
  if ("type" in node && (node.type === "code" || node.type === "inlineCode")) return;
  if (!node.children) return;
  const next: MarkdownNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const rendered = renderTyporaExtensions(child.value);
      if (rendered) next.push({ type: "html", value: rendered });
      else next.push(child);
    } else {
      transform(child);
      next.push(child);
    }
  }
  node.children = next;
}

export function remarkTyporaExtensions() {
  return (tree: RootNode) => transform(tree);
}
