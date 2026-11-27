import { Facet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export type LspNavigationResult =
  | "done"
  | "not-found"
  | "unavailable"
  | "indexing"
  | "source-unavailable"
  | "stale"
  | "error";

export type SymbolLookup = "definition" | "usages";

type SymbolNavigationHandler = (
  view: EditorView,
  lookup: SymbolLookup,
  position: number,
  isCurrent: () => boolean,
) => Promise<LspNavigationResult>;

export const lspSymbolNavigation = Facet.define<SymbolNavigationHandler>();

export async function lookupLspSymbol(
  view: EditorView,
  lookup: SymbolLookup,
  position: number,
  isCurrent: () => boolean,
): Promise<LspNavigationResult> {
  const [navigate] = view.state.facet(lspSymbolNavigation);
  return navigate
    ? navigate(
        view,
        lookup,
        position,
        () =>
          isCurrent() && view.state.facet(lspSymbolNavigation)[0] === navigate,
      )
    : "unavailable";
}
