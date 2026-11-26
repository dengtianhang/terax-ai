import { supportsLocalFunctionDefinition } from "@/modules/editor/lib/functionDefinition";
import { lspSymbolNavigation } from "@/modules/lsp/lib/definition";
import {
  findClusterBreak,
  type SelectionRange,
  StateEffect,
  StateField,
} from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";

export function definitionTarget(
  view: EditorView,
  event: MouseEvent,
): SelectionRange | null {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey)
    return null;
  if (event.target && (event.target as Element).closest?.(".cm-md-url"))
    return null;
  const { state } = view;
  if (
    !state.facet(lspSymbolNavigation).length &&
    !supportsLocalFunctionDefinition(state)
  )
    return null;

  const hit = view.posAndSideAtCoords({ x: event.clientX, y: event.clientY });
  if (!hit) return null;
  const word = state.wordAt(hit.pos);
  const character = hit.pos + (hit.assoc < 0 ? -1 : 0);
  if (!word || character < word.from || character >= word.to) return null;
  const from =
    hit.assoc < 0
      ? word.from +
        findClusterBreak(
          state.sliceDoc(word.from, word.to),
          hit.pos - word.from,
          false,
        )
      : hit.pos;
  const rect = view.coordsForChar(from);
  if (
    rect &&
    (event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom)
  )
    return null;
  return word;
}

const setHoveredSymbol = StateEffect.define<SelectionRange | null>();
const link = Decoration.mark({ class: "cm-definition-link" });
const hoveredSymbol = StateField.define<SelectionRange | null>({
  create: () => null,
  update(range, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setHoveredSymbol)) return effect.value;
    }
    return transaction.docChanged ? null : range;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (range) =>
      range
        ? Decoration.set([link.range(range.from, range.to)])
        : Decoration.none,
    ),
});

function showHoveredSymbol(
  view: EditorView,
  range: SelectionRange | null,
): void {
  const previous = view.state.field(hoveredSymbol);
  if (previous?.from === range?.from && previous?.to === range?.to) return;
  view.dispatch({ effects: setHoveredSymbol.of(range) });
}

const linkTheme = EditorView.theme({
  ".cm-definition-link": {
    textDecoration: "underline",
    textUnderlineOffset: "2.5px",
    color: "var(--primary)",
    cursor: "pointer",
  },
});

export function definitionClick(
  navigate: (view: EditorView, position: number) => void,
) {
  return [
    hoveredSymbol,
    linkTheme,
    EditorView.domEventHandlers({
      mousedown: (event, view) => {
        if (event.button !== 0) return false;
        const target = definitionTarget(view, event);
        if (!target) return false;
        navigate(view, target.from);
        return true;
      },
      mousemove: (event, view) =>
        showHoveredSymbol(view, definitionTarget(view, event)),
      keyup: (event, view) => {
        if (event.key === "Meta" || event.key === "Control")
          showHoveredSymbol(view, null);
      },
      mouseleave: (_event, view) => showHoveredSymbol(view, null),
      blur: (_event, view) => showHoveredSymbol(view, null),
    }),
  ];
}
