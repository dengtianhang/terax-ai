import { translate } from "@/lib/i18n/messages";
import type { DefinitionDiagnostic } from "@/modules/editor/EditorOccurrences";
import type { SymbolLookup } from "@/modules/lsp/lib/definition";
import { locationsPanel } from "@/modules/lsp/lib/locationsPanel";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { isDiagnosticsShortcut } from "@/modules/shortcuts/shortcuts";
import { EditorView, keymap } from "@codemirror/view";
import type { ReactCodeMirrorRef } from "@uiw/react-codemirror";
import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  type FileOccurrenceState,
  fileOccurrenceTracker,
} from "./fileOccurrences";
import {
  navigateToFunctionDefinition,
  navigateToFunctionUsages,
} from "./functionDefinition";
import { definitionClick } from "./symbolClick";

export function useSymbolNavigation(
  path: string,
  active: boolean,
  editorRef: RefObject<ReactCodeMirrorRef | null>,
) {
  const [occurrences, setOccurrences] = useState<FileOccurrenceState>({
    status: "idle",
  });
  const [diagnostic, setDiagnostic] = useState<DefinitionDiagnostic | null>(
    null,
  );
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const ownerRef = useRef<{ path: string; active: boolean } | null>(null);
  const request = useRef(0);

  useLayoutEffect(() => {
    ownerRef.current = { path, active };
    return () => {
      ownerRef.current = null;
    };
  }, [path, active]);

  const lookupSymbol = useCallback(
    (
      view: EditorView,
      lookup: SymbolLookup,
      position: number,
      source: DefinitionDiagnostic["source"],
    ) => {
      const owner = ownerRef.current;
      if (!owner?.active || editorRef.current?.view !== view) return;
      const id = ++request.current;
      const { doc, selection } = view.state;
      const isOwner = () =>
        ownerRef.current === owner &&
        request.current === id &&
        editorRef.current?.view === view &&
        view.state.doc === doc;
      const isCurrent = () => isOwner() && view.state.selection === selection;
      setDiagnostic({ lookup, source, status: "requesting" });
      const result =
        lookup === "definition"
          ? navigateToFunctionDefinition(view, position, isCurrent)
          : navigateToFunctionUsages(view, owner.path, position, isCurrent);
      void result
        .catch(() => "error" as const)
        .then((status) => {
          if (!isOwner()) return;
          setDiagnostic({ lookup, source, status });
          if (
            status === "local" ||
            status === "language-server" ||
            status === "stale"
          )
            return;
          toast.info(
            translate(
              usePreferencesStore.getState().locale,
              status === "ambiguous"
                ? "editor.navigationAmbiguous"
                : status === "indexing"
                  ? "lsp.javaIndexing"
                  : status === "source-unavailable"
                    ? "editor.javaClassSourceUnavailable"
                    : status === "error"
                      ? "editor.navigationRequestFailed"
                      : "editor.navigationNoResult",
            ),
          );
        });
    },
    [editorRef],
  );

  const extensions = useMemo(
    () => [
      fileOccurrenceTracker(setOccurrences),
      locationsPanel,
      definitionClick((view, position) =>
        lookupSymbol(view, "definition", position, "mouse"),
      ),
      keymap.of(
        (
          [
            ["F12", "definition"],
            ["Shift-F12", "usages"],
          ] as const
        ).map(([key, lookup]) => ({
          key,
          preventDefault: true,
          run: (view: EditorView) => {
            lookupSymbol(
              view,
              lookup,
              view.state.selection.main.from,
              "keyboard",
            );
            return true;
          },
        })),
      ),
      EditorView.domEventHandlers({
        keydown(event) {
          if (!isDiagnosticsShortcut(event)) return false;
          setShowDiagnostics((open) => !open);
          return true;
        },
      }),
    ],
    [lookupSymbol],
  );

  const lookupSelection = (lookup: SymbolLookup) => {
    const view = editorRef.current?.view;
    if (view)
      lookupSymbol(view, lookup, view.state.selection.main.from, "occurrences");
  };

  return {
    extensions,
    occurrences,
    diagnostic,
    showDiagnostics,
    lookupSelection,
  };
}
