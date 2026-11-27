import { translate } from "@/lib/i18n/messages";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { highlightingFor, indentUnit, language } from "@codemirror/language";
import type { Extension, Text } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin } from "@codemirror/view";
import { highlightCode } from "@lezer/highlight";
import {
  LanguageServerClient,
  languageServerPlugin,
  renameSymbol,
} from "codemirror-languageserver";
import { type LspNavigationResult, lspSymbolNavigation } from "./definition";
import {
  type LocationItem,
  locationsPanel,
  openLocationsPanel,
} from "./locationsPanel";
import type { JavaClassSource } from "./navigator";
import {
  filePathKey,
  fileUriPathKey,
  fileUriToPath,
  matchingDocumentUri,
} from "./uri";

export {
  languageServerWithTransport,
  SynchronizationMethod,
} from "codemirror-languageserver";

type LspPos = { line: number; character: number };
type LspRange = { start: LspPos };

type LspLocation = { uri: string; range: LspRange };
type LspLocationLink = {
  targetUri: string;
  targetRange: LspRange;
  targetSelectionRange?: LspRange;
};
type DefinitionResult =
  | LspLocation
  | LspLocation[]
  | LspLocationLink[]
  | null
  | undefined;

function normalizeLocations(result: DefinitionResult): LspLocation[] {
  if (!result) return [];
  const list = Array.isArray(result) ? result : [result];
  const out: LspLocation[] = [];
  for (const loc of list) {
    if ("uri" in loc) {
      out.push(loc);
    } else if (loc.targetUri) {
      out.push({
        uri: loc.targetUri,
        range: loc.targetSelectionRange ?? loc.targetRange,
      });
    }
  }
  return out;
}

function offsetOf(doc: Text, pos: LspPos): number {
  if (pos.line >= doc.lines) return doc.length;
  const line = doc.line(pos.line + 1);
  return Math.min(line.from + pos.character, line.to);
}

export type LspFormatResult = "done" | "unsupported";

// The lib's formatDocument command fires and forgets; save needs to await
// the edits before writing to disk. "unsupported" surfaces servers that
// simply have no formatter (pyright) so the UI can say so instead of
// silently doing nothing.
export async function formatDocumentAndWait(
  view: EditorView,
): Promise<LspFormatResult> {
  const plugin = view.plugin(languageServerPlugin);
  if (!plugin) return "unsupported";
  const { client } = plugin;
  if (!client.ready || !client.capabilities?.documentFormattingProvider) {
    return "unsupported";
  }
  const doc = view.state.doc;
  const edits = await client.textDocumentFormatting({
    textDocument: { uri: plugin.documentUri },
    options: {
      tabSize: view.state.tabSize,
      insertSpaces: view.state.facet(indentUnit) !== "\t",
    },
  });
  if (!edits || edits.length === 0) return "done";
  // Edits are offsets into the requested snapshot; typing during the
  // round-trip would corrupt the document.
  if (view.state.doc !== doc) return "done";
  view.dispatch({
    changes: edits.map((e) => ({
      from: offsetOf(doc, e.range.start),
      to: offsetOf(doc, e.range.end),
      insert: e.newText,
    })),
  });
  return "done";
}

function highlightBlock(el: HTMLElement, view: EditorView): void {
  const lang = view.state.facet(language);
  const code = el.textContent;
  if (!lang || !code) return;
  const frag = document.createDocumentFragment();
  highlightCode(
    code,
    lang.parser.parse(code),
    { style: (tags) => highlightingFor(view.state, tags) },
    (text, classes) => {
      if (!classes) {
        frag.appendChild(document.createTextNode(text));
        return;
      }
      const span = document.createElement("span");
      span.className = classes;
      span.textContent = text;
      frag.appendChild(span);
    },
    () => frag.appendChild(document.createTextNode("\n")),
  );
  el.replaceChildren(frag);
}

// Tooltip docs arrive as plain markdown-rendered code; tokenize them with
// the file's own parser so signatures match the editor theme. Tooltips are
// direct children of the editor DOM, so the outer observer never fires on
// typing; the subtree observer lives only while a tooltip is mounted.
const hoverCodeHighlight = ViewPlugin.define((view) => {
  const seen = new WeakSet<HTMLElement>();
  const inner = new Map<Element, MutationObserver>();

  const scan = (root: Element) => {
    const blocks = root.querySelectorAll<HTMLElement>(
      ".documentation pre code",
    );
    for (const el of blocks) {
      if (seen.has(el)) continue;
      seen.add(el);
      highlightBlock(el, view);
    }
  };

  const outer = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const node of m.addedNodes) {
        if (
          !(node instanceof Element) ||
          !node.classList.contains("cm-tooltip")
        ) {
          continue;
        }
        scan(node);
        const ob = new MutationObserver(() => scan(node));
        ob.observe(node, { childList: true, subtree: true });
        inner.set(node, ob);
      }
      for (const node of m.removedNodes) {
        if (!(node instanceof Element)) continue;
        inner.get(node)?.disconnect();
        inner.delete(node);
      }
    }
  });
  outer.observe(view.dom, { childList: true });

  return {
    destroy: () => {
      outer.disconnect();
      for (const ob of inner.values()) ob.disconnect();
      inner.clear();
    },
  };
});

function javaClassTitle(uri: string): string | null {
  if (!uri.startsWith("jdt://contents/")) return null;
  try {
    const parts = new URL(uri).pathname.split("/");
    const name = decodeURIComponent(parts.pop() ?? "");
    return /\.(java|class)$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

export function lspInteractions(opts: {
  client: TeraxLspClient;
  documentUri: string;
  rootPath: string;
  onExternal: (uri: string, line: number, column: number) => void;
  onJavaSource?: (source: JavaClassSource) => void;
}): Extension {
  const documentKey = fileUriPathKey(opts.documentUri);
  const rootKey = filePathKey(opts.rootPath);
  const navigate = async (
    view: EditorView,
    item: LocationItem,
    isCurrent: () => boolean,
  ): Promise<LspNavigationResult> => {
    if (!isCurrent()) return "stale";
    const title = opts.onJavaSource ? javaClassTitle(item.uri) : null;
    if (title && opts.onJavaSource) {
      try {
        const content = await opts.client.javaClassContents(item.uri);
        if (!isCurrent()) return "stale";
        if (!content) return "source-unavailable";
        opts.onJavaSource({
          title,
          content,
          line: item.line,
          character: item.character,
        });
        return "done";
      } catch {
        return isCurrent() ? "error" : "stale";
      }
    }
    if (fileUriPathKey(item.uri) !== documentKey) {
      opts.onExternal(item.uri, item.line + 1, item.character + 1);
      return "done";
    }
    const target = offsetOf(view.state.doc, item);
    view.dispatch({
      selection: { anchor: target },
      effects: EditorView.scrollIntoView(target, { y: "center" }),
    });
    view.focus();
    return "done";
  };

  const navigation = lspSymbolNavigation.of(
    async (view, lookup, pos, isCurrent) => {
      if (!isCurrent()) return "stale";
      const { client, documentUri } = opts;
      if (client.indexingJavaProject) return "indexing";
      const definition = lookup === "definition";
      const capabilities = client.capabilities;
      const provider = definition
        ? capabilities?.definitionProvider
        : capabilities?.referencesProvider;
      if (!client.ready || !provider) return "unavailable";

      const line = view.state.doc.lineAt(pos);
      const params = {
        textDocument: { uri: documentUri },
        position: { line: line.number - 1, character: pos - line.from },
      };
      let locations: LspLocation[];
      try {
        locations = definition
          ? normalizeLocations(await client.textDocumentDefinition(params))
          : normalizeLocations(
              await client.textDocumentReferences({
                ...params,
                context: { includeDeclaration: false },
              }),
            );
      } catch {
        return isCurrent() ? "error" : "stale";
      }
      if (!isCurrent()) return "stale";

      const unique = new Map<string, LocationItem>();
      for (const loc of locations) {
        const path = fileUriToPath(loc.uri);
        const classTitle = opts.onJavaSource ? javaClassTitle(loc.uri) : null;
        const pos = loc.range?.start;
        if (
          (!path && !classTitle) ||
          !pos ||
          !Number.isSafeInteger(pos.line) ||
          !Number.isSafeInteger(pos.character) ||
          pos.line < 0 ||
          pos.character < 0
        )
          continue;
        const pathKey = path ? filePathKey(path) : loc.uri;
        const rel =
          path && pathKey.startsWith(`${rootKey}/`)
            ? path.slice(opts.rootPath.length + 1)
            : (path ?? classTitle);
        unique.set(JSON.stringify([pathKey, pos.line, pos.character]), {
          uri: loc.uri,
          ...pos,
          label: `${rel}:${pos.line + 1}:${pos.character + 1}`,
        });
      }
      const items = [...unique.values()].sort(
        (a, b) =>
          a.uri.localeCompare(b.uri) ||
          a.line - b.line ||
          a.character - b.character,
      );
      if (items.length === 0) return "not-found";
      if (definition && items.length === 1) {
        return navigate(view, items[0], isCurrent);
      }
      openLocationsPanel(view, {
        title: translate(
          usePreferencesStore.getState().locale,
          definition ? "editor.definitions" : "editor.references",
        ),
        items,
        onPick: (item) => {
          void navigate(view, item, isCurrent);
        },
      });
      return "done";
    },
  );

  return [
    locationsPanel,
    hoverCodeHighlight,
    navigation,
    keymap.of([
      {
        key: "F2",
        preventDefault: true,
        run: renameSymbol,
      },
      {
        key: "Shift-Alt-f",
        preventDefault: true,
        run: (view) => {
          void formatDocumentAndWait(view);
          return true;
        },
      },
    ]),
  ];
}

type RawRpc = {
  notify(method: string, params: unknown): Promise<void>;
  request(method: string, params: unknown, timeout: number): Promise<unknown>;
};

// The lib's notify/request maps omit didClose, didSave and the
// shutdown/exit handshake; servers need all three for correct lifecycle.
export class TeraxLspClient extends LanguageServerClient {
  static hostPid: number | null = null;
  private javaProjectReady = false;

  constructor(
    options: ConstructorParameters<typeof LanguageServerClient>[0],
    private readonly documents: ReadonlyMap<string, number>,
    private readonly onJavaProjectReady?: () => void,
  ) {
    super(options);
  }

  get indexingJavaProject(): boolean {
    return this.onJavaProjectReady !== undefined && !this.javaProjectReady;
  }

  protected override processNotification(
    notification: Parameters<LanguageServerClient["processNotification"]>[0],
  ): void {
    const message = notification as {
      method: string;
      params?: { type?: string };
    };
    if (
      this.indexingJavaProject &&
      message.method === "language/status" &&
      message.params?.type === "ServiceReady"
    ) {
      this.javaProjectReady = true;
      this.onJavaProjectReady?.();
    }
    if (
      notification.method === "textDocument/publishDiagnostics" &&
      this.documents?.size
    ) {
      const uri = matchingDocumentUri(notification.params.uri, this.documents);
      // CodeMirror compares URIs literally, while Pyright can encode the drive letter.
      if (uri && uri !== notification.params.uri) {
        super.processNotification({
          ...notification,
          params: { ...notification.params, uri },
        });
        return;
      }
    }
    super.processNotification(notification);
  }

  // The lib omits the publishDiagnostics capability and servers like
  // typescript-language-server push no diagnostics without it. processId
  // enables the server-side parent watchdog.
  protected override getInitializeParams() {
    const params = super.getInitializeParams();
    params.processId = TeraxLspClient.hostPid;
    params.capabilities.textDocument = {
      ...params.capabilities.textDocument,
      publishDiagnostics: { relatedInformation: true },
      references: { dynamicRegistration: false },
    };
    // The editor reads providers from initialize; it does not track dynamic registrations.
    for (const capability of Object.values(params.capabilities.textDocument)) {
      if ("dynamicRegistration" in capability) {
        capability.dynamicRegistration = false;
      }
    }
    return params;
  }

  textDocumentReferences(params: {
    textDocument: { uri: string };
    position: LspPos;
    context: { includeDeclaration: boolean };
  }): Promise<LspLocation[] | null> {
    return this.raw.request(
      "textDocument/references",
      params,
      10_000,
    ) as Promise<LspLocation[] | null>;
  }

  async javaClassContents(uri: string): Promise<string | null> {
    const content = await this.raw.request(
      "java/classFileContents",
      { uri },
      10_000,
    );
    return typeof content === "string" && content.trim() ? content : null;
  }

  textDocumentDidClose(uri: string): void {
    void this.raw.notify("textDocument/didClose", { textDocument: { uri } });
  }

  textDocumentDidSave(uri: string): void {
    void this.raw.notify("textDocument/didSave", { textDocument: { uri } });
  }

  async shutdownGracefully(timeoutMs = 2000): Promise<void> {
    try {
      await this.raw.request("shutdown", null, timeoutMs);
      await this.raw.notify("exit", null);
    } catch {
      // Server already dead or unresponsive; the transport kill follows.
    }
  }

  private get raw(): RawRpc {
    return this as unknown as RawRpc;
  }
}
