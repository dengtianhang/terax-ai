import { TeraxLspClient, lspInteractions } from "@/modules/lsp/lib/client";
import { lookupLspSymbol } from "@/modules/lsp/lib/definition";
import { javaInitializationOptions } from "@/modules/lsp/lib/jdk";
import { setLocationList } from "@/modules/lsp/lib/locationsPanel";
import {
  EditorState,
  type StateEffect,
  type TransactionSpec,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";

const documentUri = "file:///C:/project/main.ts";
const sourceUri = "file:///C:/project/source.ts";
const otherUri = "file:///C:/project/other.ts";
const javaClassUri = "jdt://contents/java.base/java.util/ArrayList.class?project";
const javaLocation = {
  uri: javaClassUri,
  range: { start: { line: 3, character: 6 } },
};

it("requests JDT LS class contents and waits for project readiness", async () => {
  const send = vi.fn<(message: string) => void>();
  const onProjectReady = vi.fn();
  let receive: ((message: string) => void) | undefined;
  const client = new TeraxLspClient(
    {
      rootUri: "file:///C:/project",
      workspaceFolders: [],
      documentUri,
      languageId: "java",
      initializationOptions: javaInitializationOptions([]),
      transport: {
        send,
        onMessage: (callback) => {
          receive = callback;
        },
        onClose: vi.fn(),
        onError: vi.fn(),
        close: vi.fn(),
      },
    },
    new Map(),
    onProjectReady,
  );
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  const initialize = JSON.parse(send.mock.calls[0][0]);
  const capabilities = { definitionProvider: true, completionProvider: {} };
  receive?.(
    JSON.stringify({ jsonrpc: "2.0", id: initialize.id, result: { capabilities } }),
  );
  await client.initializePromise;
  expect(initialize.params.capabilities.textDocument).toMatchObject({
    definition: { dynamicRegistration: false },
    completion: { dynamicRegistration: false },
    formatting: { dynamicRegistration: false },
  });
  expect(client.capabilities).toEqual(capabilities);
  expect(initialize.params.initializationOptions).toMatchObject({
    extendedClientCapabilities: { classFileContentsSupport: true },
  });
  expect(client.indexingJavaProject).toBe(true);
  const status = (type: string) =>
    receive?.(
      JSON.stringify({ jsonrpc: "2.0", method: "language/status", params: { type } }),
    );
  status("Starting");
  expect(client.indexingJavaProject).toBe(true);
  expect(onProjectReady).not.toHaveBeenCalled();
  status("ServiceReady");
  expect(client.indexingJavaProject).toBe(false);
  status("ServiceReady");
  expect(onProjectReady).toHaveBeenCalledOnce();
  client.close();
});

function setup(java = false) {
  const onExternal = vi.fn();
  const onJavaSource = vi.fn();
  const dispatch = vi.fn<(spec: TransactionSpec) => void>();
  const focus = vi.fn();
  const client = {
    ready: true,
    indexingJavaProject: false,
    capabilities: { definitionProvider: true, referencesProvider: true },
    textDocumentDefinition: vi.fn(),
    textDocumentReferences: vi.fn(),
    javaClassContents: vi.fn(),
  };
  const state = EditorState.create({
    doc: "first(); second();",
    extensions: lspInteractions({
      client: client as unknown as TeraxLspClient,
      documentUri,
      rootPath: "C:/project",
      onExternal,
      onJavaSource: java ? onJavaSource : undefined,
    }),
  });
  return {
    client,
    view: { state, dispatch, focus } as unknown as EditorView,
    dispatch,
    focus,
    onExternal,
    onJavaSource,
  };
}

describe("language server symbol navigation", () => {
  it("reports Java indexing without sending a definition request", async () => {
    const { client, view } = setup(true);
    client.indexingJavaProject = true;

    expect(await lookupLspSymbol(view, "definition", 9, () => true)).toBe(
      "indexing",
    );
    expect(client.textDocumentDefinition).not.toHaveBeenCalled();
  });

  it.each(["java", "class"])(
    "opens JDT LS .%s class source at the returned position",
    async (extension) => {
      const { client, view, onExternal, onJavaSource } = setup(true);
      const uri = javaClassUri.replace(".class", `.${extension}`);
      const content = "public class ArrayList {}";
      client.textDocumentDefinition.mockResolvedValue({ ...javaLocation, uri });
      client.javaClassContents.mockResolvedValue(content);

      expect(await lookupLspSymbol(view, "definition", 9, () => true)).toBe(
        "done",
      );
      expect(client.javaClassContents).toHaveBeenCalledWith(uri);
      expect(onJavaSource).toHaveBeenCalledWith({
        title: `ArrayList.${extension}`,
        content,
        line: 3,
        character: 6,
      });
      expect(onExternal).not.toHaveBeenCalled();
    },
  );

  it("reports unavailable class contents separately from a missing definition", async () => {
    const { client, view, onJavaSource } = setup(true);
    client.textDocumentDefinition.mockResolvedValue(javaLocation);
    client.javaClassContents.mockResolvedValue(null);

    expect(await lookupLspSymbol(view, "definition", 9, () => true)).toBe(
      "source-unavailable",
    );
    expect(onJavaSource).not.toHaveBeenCalled();
  });

  it("discards Java class contents if the editor changed while loading them", async () => {
    const { client, view, onJavaSource } = setup(true);
    let current = true;
    client.textDocumentDefinition.mockResolvedValue(javaLocation);
    client.javaClassContents.mockImplementation(async () => {
      current = false;
      return "public class ArrayList {}";
    });

    expect(await lookupLspSymbol(view, "definition", 9, () => current)).toBe(
      "stale",
    );
    expect(onJavaSource).not.toHaveBeenCalled();
  });

  it("jumps in the current editor when Pyright returns an equivalent file URI", async () => {
    const { client, view, dispatch, focus, onExternal } = setup();
    const range = { start: { line: 0, character: 2 } };
    client.textDocumentDefinition.mockResolvedValue({
      uri: "file:///c%3A/project/main.ts",
      range,
    });

    expect(await lookupLspSymbol(view, "definition", 9, () => true)).toBe("done");
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ selection: { anchor: 2 } }),
    );
    expect(focus).toHaveBeenCalledOnce();
    expect(onExternal).not.toHaveBeenCalled();
  });

  it("opens an external definition at its precise line and column", async () => {
    const { client, view, onExternal } = setup();
    client.textDocumentDefinition.mockResolvedValue([
      {
        targetUri: sourceUri,
        targetRange: { start: { line: 1, character: 0 } },
        targetSelectionRange: { start: { line: 2, character: 13 } },
      },
    ]);
    expect(await lookupLspSymbol(view, "definition", 9, () => true)).toBe(
      "done",
    );
    expect(client.textDocumentDefinition).toHaveBeenCalledWith({
      textDocument: { uri: documentUri },
      position: { line: 0, character: 9 },
    });
    expect(onExternal).toHaveBeenCalledWith(sourceUri, 3, 14);
  });

  it("keeps different columns on the same line and lets the user choose a different file", async () => {
    const { client, view, dispatch, onExternal } = setup();
    client.textDocumentReferences.mockResolvedValue([
      { uri: otherUri, range: { start: { line: 8, character: 9 } } },
      { uri: otherUri, range: { start: { line: 8, character: 3 } } },
      { uri: otherUri, range: { start: { line: 8, character: 3 } } },
      { uri: documentUri, range: { start: { line: 0, character: 9 } } },
    ]);
    expect(await lookupLspSymbol(view, "usages", 9, () => true)).toBe("done");
    expect(client.textDocumentReferences).toHaveBeenCalledWith(
      expect.objectContaining({ context: { includeDeclaration: false } }),
    );
    expect(onExternal).not.toHaveBeenCalled();
    const effects = dispatch.mock.lastCall?.[0].effects;
    const panel: StateEffect<unknown> | undefined = Array.isArray(effects)
      ? effects[0]
      : (effects as StateEffect<unknown> | undefined);
    if (!panel?.is(setLocationList) || !panel.value)
      throw new Error("Expected usage list");
    expect(panel.value.items.map((item) => item.label)).toEqual([
      "main.ts:1:10",
      "other.ts:9:4",
      "other.ts:9:10",
    ]);
    panel.value.onPick(panel.value.items[2]);
    expect(onExternal).toHaveBeenCalledWith(otherUri, 9, 10);
  });

  it("discards results for an inactive editor", async () => {
    const { client, view, onExternal } = setup();
    client.textDocumentDefinition.mockResolvedValue({
      uri: sourceUri,
      range: { start: { line: 2, character: 0 } },
    });
    expect(await lookupLspSymbol(view, "definition", 9, () => false)).toBe(
      "stale",
    );
    expect(onExternal).not.toHaveBeenCalled();
  });
});
