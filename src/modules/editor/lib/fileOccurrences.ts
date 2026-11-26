import { language } from "@codemirror/language";
import {
  CharCategory,
  EditorSelection,
  type EditorState,
  findClusterBreak,
  type Text,
} from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

const MAX_SELECTION_LENGTH = 256;
const MAX_DOCUMENT_LENGTH = 4 * 1024 * 1024;
const MAX_MATCHES = 500;
const SEARCH_DELAY_MS = 120;

type OccurrenceQuery = { text: string; wholeWord: boolean };

export type FileOccurrence = {
  from: number;
  to: number;
  line: number;
  column: number;
  before: string;
  after: string;
};

type Results = {
  status: "ready";
  doc: Text;
  query: OccurrenceQuery;
  selectedFrom: number;
  matches: FileOccurrence[];
  truncated: boolean;
};

export type FileOccurrenceState = { status: "idle" | "waiting" } | Results;

type Categorizer = ReturnType<EditorState["charCategorizer"]>;

function touchesWord(
  text: string,
  from: number,
  to: number,
  categorize: Categorizer,
): boolean {
  return (
    (from > 0 &&
      categorize(text.slice(findClusterBreak(text, from, false), from)) ===
        CharCategory.Word) ||
    (to < text.length &&
      categorize(text.slice(to, findClusterBreak(text, to))) ===
        CharCategory.Word)
  );
}

function isWord(text: string, categorize: Categorizer): boolean {
  for (let position = 0; position < text.length; ) {
    const end = findClusterBreak(text, position);
    if (categorize(text.slice(position, end)) !== CharCategory.Word)
      return false;
    position = end;
  }
  return true;
}

function selectionQuery(state: EditorState): OccurrenceQuery | null {
  const { from, to } = state.selection.main;
  if (
    from === to ||
    to - from > MAX_SELECTION_LENGTH ||
    state.doc.length > MAX_DOCUMENT_LENGTH
  )
    return null;
  const line = state.doc.lineAt(from);
  if (line.to < to) return null;
  const text = line.text.slice(from - line.from, to - line.from);
  if (!text.trim()) return null;
  const categorize = state.charCategorizer(from);
  const wholeWord =
    isWord(text, categorize) &&
    !touchesWord(line.text, from - line.from, to - line.from, categorize);
  return { text, wholeWord };
}

function sameQuery(a: OccurrenceQuery, b: OccurrenceQuery | null): boolean {
  return a.text === b?.text && a.wholeWord === b.wholeWord;
}

export function findFileOccurrences(state: EditorState): Results | null {
  const query = selectionQuery(state);
  if (!query) return null;
  const text = state.doc.toString();
  const categorize = query.wholeWord
    ? state.charCategorizer(state.selection.main.from)
    : null;
  const wordTail = /[\p{Alphabetic}\p{Number}_]+/uy;
  const matches: FileOccurrence[] = [];
  let truncated = false;
  for (
    let from = text.indexOf(query.text), next = 0;
    from !== -1;
    from = text.indexOf(query.text, next)
  ) {
    const to = from + query.text.length;
    next = to;
    if (categorize && touchesWord(text, from, to, categorize)) {
      wordTail.lastIndex = to;
      if (wordTail.test(text)) next = wordTail.lastIndex;
      continue;
    }
    if (matches.length === MAX_MATCHES) {
      truncated = true;
      break;
    }
    const line = state.doc.lineAt(from);
    const start = Math.max(line.from, from - 18);
    const end = Math.min(line.to, to + 52);
    const before = state.sliceDoc(start, from);
    matches.push({
      from,
      to,
      line: line.number,
      column: from - line.from + 1,
      before: start > line.from ? `…${before}` : before.trimStart(),
      after: state.sliceDoc(to, end) + (end < line.to ? "…" : ""),
    });
  }
  return {
    status: "ready",
    doc: state.doc,
    query,
    selectedFrom: state.selection.main.from,
    matches,
    truncated,
  };
}

export function fileOccurrenceTracker(
  publish: (state: FileOccurrenceState) => void,
) {
  return ViewPlugin.fromClass(
    class {
      private input: { doc: Text; query: OccurrenceQuery } | null = null;
      private result: Results | null = null;
      private timer: ReturnType<typeof setTimeout> | undefined;

      update(update: ViewUpdate) {
        if (
          !update.docChanged &&
          !update.selectionSet &&
          update.startState.facet(language) === update.state.facet(language)
        )
          return;

        const { view, state } = update;
        const query = selectionQuery(state);
        if (
          this.input?.doc === state.doc &&
          sameQuery(this.input.query, query)
        ) {
          const selectedFrom = state.selection.main.from;
          if (this.result && this.result.selectedFrom !== selectedFrom) {
            this.result = { ...this.result, selectedFrom };
            publish(this.result);
          }
          return;
        }
        if (!this.input && !query) return;

        clearTimeout(this.timer);
        this.result = null;
        this.input = query ? { doc: state.doc, query } : null;
        publish({ status: query ? "waiting" : "idle" });
        if (!query) return;

        this.timer = setTimeout(() => {
          this.result = findFileOccurrences(view.state);
          publish(this.result ?? { status: "idle" });
        }, SEARCH_DELAY_MS);
      }

      destroy() {
        clearTimeout(this.timer);
      }
    },
  );
}

export function jumpToFileOccurrence(
  view: EditorView,
  result: Results,
  hit: FileOccurrence,
) {
  if (
    view.state.doc !== result.doc ||
    !sameQuery(result.query, selectionQuery(view.state))
  )
    return;
  const selection = EditorSelection.range(hit.from, hit.to);
  view.dispatch({
    selection,
    effects: EditorView.scrollIntoView(selection, { y: "center" }),
  });
  view.focus();
}
