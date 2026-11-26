import { translate } from "@/lib/i18n/messages";
import {
  lookupLspSymbol,
  type LspNavigationResult,
} from "@/modules/lsp/lib/definition";
import { openLocationsPanel } from "@/modules/lsp/lib/locationsPanel";
import { pathToFileUri } from "@/modules/lsp/lib/uri";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  ensureSyntaxTree,
  language,
  type syntaxTree,
} from "@codemirror/language";
import { EditorSelection, type EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

type Node = ReturnType<typeof syntaxTree>["topNode"];
type Range = { from: number; to: number };
type LocalFailure = { status: "not-found" | "ambiguous" | "unavailable" };
type LocalDefinition = { status: "found"; range: Range } | LocalFailure;
type LocalLocations =
  | { status: "found"; range: Range; calls: Range[]; truncated: boolean }
  | LocalFailure;
const MAX_LOCAL_CALLS = 500;

const SCRIPT_GRAMMAR = {
  declaration: "FunctionDeclaration",
  binding: "VariableDefinition",
  reference: "VariableName",
  call: "CallExpression",
};

const GRAMMARS = new Map([
  ["javascript", SCRIPT_GRAMMAR],
  ["typescript", SCRIPT_GRAMMAR],
  [
    "python",
    {
      declaration: "FunctionDefinition",
      binding: "VariableName",
      reference: "VariableName",
      call: "CallExpression",
    },
  ],
  [
    "go",
    {
      declaration: "FunctionDecl",
      binding: "DefName",
      reference: "VariableName",
      call: "CallExpr",
    },
  ],
  [
    "rust",
    {
      declaration: "FunctionItem",
      binding: "BoundIdentifier",
      reference: "Identifier",
      call: "CallExpression",
    },
  ],
]);

function localGrammar(state: EditorState) {
  if (state.doc.length > 4 * 1024 * 1024) return undefined;
  return GRAMMARS.get(state.facet(language)?.name ?? "");
}

export function supportsLocalFunctionDefinition(state: EditorState): boolean {
  return localGrammar(state) !== undefined;
}

function declarationAt(
  node: Node,
  grammar: typeof SCRIPT_GRAMMAR,
): Node | null {
  const parent = node.parent;
  if (!parent || node.name !== grammar.binding) return null;
  if (
    parent.name === grammar.declaration &&
    parent.getChild(grammar.binding)?.from === node.from
  )
    return parent;
  if (grammar !== SCRIPT_GRAMMAR || parent.name !== "VariableDeclaration")
    return null;
  let equals = node.nextSibling;
  if (equals?.name === "TypeAnnotation") equals = equals.nextSibling;
  const initializer = equals?.name === "Equals" && equals.nextSibling?.name;
  return initializer === "ArrowFunction" || initializer === "FunctionExpression"
    ? parent
    : null;
}

function isTopLevel(declaration: Node): boolean {
  let parent = declaration.parent;
  if (
    parent?.name === "ExportDeclaration" ||
    parent?.name === "DecoratedStatement"
  ) {
    parent = parent.parent;
  }
  return parent?.parent === null;
}

function isOtherBinding(node: Node, grammar: typeof SCRIPT_GRAMMAR): boolean {
  if (grammar.binding !== "VariableName") return true;
  const parent = node.parent;
  if (parent?.name === "AssignStatement")
    return node.to <= (parent.getChild("AssignOp")?.from ?? -1);
  return (
    parent?.name === "ParamList" ||
    parent?.name === "ImportStatement" ||
    parent?.name === "ClassDefinition"
  );
}

function isDirectCall(node: Node, grammar: typeof SCRIPT_GRAMMAR): boolean {
  const parent = node.parent;
  return (
    node.name === grammar.reference &&
    parent?.name === grammar.call &&
    parent.firstChild?.from === node.from
  );
}

function findLocalFunctionLocations(
  state: EditorState,
  position: number,
  collectCalls: boolean,
): LocalLocations {
  const grammar = localGrammar(state);
  if (!grammar) return { status: "unavailable" };
  const word = state.wordAt(position);
  if (!word) return { status: "not-found" };
  const tree = ensureSyntaxTree(state, state.doc.length, 25);
  if (!tree) return { status: "unavailable" };
  const site = tree.resolveInner(word.from, 1);
  if (site.from !== word.from || site.to !== word.to)
    return { status: "not-found" };
  const target = { from: word.from, to: word.to };
  const declaration = declarationAt(site, grammar);
  if (declaration && !collectCalls)
    return { status: "found", range: target, calls: [], truncated: false };
  if (!declaration && !isDirectCall(site, grammar))
    return { status: "not-found" };

  const name = state.sliceDoc(word.from, word.to);
  let match: Range | undefined;
  let ambiguous = false;
  const calls: Range[] = [];
  let truncated = false;
  const cursor = tree.cursor();
  do {
    if (
      (cursor.name !== grammar.binding &&
        (!collectCalls || cursor.name !== grammar.reference)) ||
      cursor.to - cursor.from !== name.length ||
      state.sliceDoc(cursor.from, cursor.to) !== name
    )
      continue;
    const node = cursor.node;
    if (cursor.name === grammar.binding) {
      const binding = declarationAt(node, grammar);
      if (binding && isTopLevel(binding) && !match) {
        match = { from: cursor.from, to: cursor.to };
      } else if (binding || isOtherBinding(node, grammar)) {
        ambiguous = true;
      }
    }
    if (collectCalls && !truncated && isDirectCall(node, grammar)) {
      truncated = calls.length === MAX_LOCAL_CALLS;
      if (!truncated) calls.push({ from: cursor.from, to: cursor.to });
    }
  } while (cursor.next());
  if (!match) return { status: "not-found" };
  return ambiguous
    ? { status: "ambiguous" }
    : { status: "found", range: match, calls, truncated };
}

export function findLocalFunctionDefinition(
  state: EditorState,
  position: number,
): LocalDefinition {
  const result = findLocalFunctionLocations(state, position, false);
  return result.status === "found"
    ? { status: "found", range: result.range }
    : result;
}

export function findLocalFunctionUsages(
  state: EditorState,
  position: number,
): LocalLocations {
  return findLocalFunctionLocations(state, position, true);
}

export type DefinitionOutcome =
  | "language-server"
  | "local"
  | "not-found"
  | "ambiguous"
  | "unavailable"
  | "error"
  | "stale";

function selectSymbol(view: EditorView, range: Range): void {
  const selection = EditorSelection.range(range.from, range.to);
  view.dispatch({
    selection,
    effects: EditorView.scrollIntoView(selection, { y: "center" }),
  });
  view.focus();
}

function fallbackStatus(
  remote: LspNavigationResult,
  local: LocalFailure["status"],
): DefinitionOutcome {
  if (local === "ambiguous") return "ambiguous";
  if (remote === "error" || remote === "unavailable") return remote;
  return "not-found";
}

export async function navigateToFunctionDefinition(
  view: EditorView,
  position: number,
  isCurrent: () => boolean,
): Promise<DefinitionOutcome> {
  const remote = await lookupLspSymbol(view, "definition", position, isCurrent);
  if (remote === "done") return "language-server";
  if (remote === "stale" || !isCurrent()) return "stale";

  const local = findLocalFunctionDefinition(view.state, position);
  if (local.status !== "found") return fallbackStatus(remote, local.status);
  selectSymbol(view, local.range);
  return "local";
}

export async function navigateToFunctionUsages(
  view: EditorView,
  path: string,
  position: number,
  isCurrent: () => boolean,
): Promise<DefinitionOutcome> {
  const remote = await lookupLspSymbol(view, "usages", position, isCurrent);
  if (remote === "done") return "language-server";
  if (remote === "stale" || !isCurrent()) return "stale";

  const local = findLocalFunctionUsages(view.state, position);
  if (local.status !== "found") return fallbackStatus(remote, local.status);
  if (!local.calls.length) return fallbackStatus(remote, "not-found");

  const doc = view.state.doc;
  const uri = pathToFileUri(path);
  openLocationsPanel(view, {
    title: translate(
      usePreferencesStore.getState().locale,
      local.truncated ? "editor.callsTruncated" : "editor.callsInFile",
    ),
    items: local.calls.map((range) => {
      const line = doc.lineAt(range.from);
      const character = range.from - line.from;
      const preview = doc.sliceString(
        range.from,
        Math.min(line.to, range.to + 44),
      );
      return {
        uri,
        line: line.number - 1,
        character,
        label: `${line.number}:${character + 1}  ${preview}`,
      };
    }),
    onPick: (item) => {
      if (view.state.doc !== doc) return;
      const from = doc.line(item.line + 1).from + item.character;
      selectSymbol(view, {
        from,
        to: from + local.range.to - local.range.from,
      });
    },
  });
  return "local";
}
