import { lspInteractions, type TeraxLspClient } from "@/modules/lsp/lib/client";
import { lookupLspSymbol } from "@/modules/lsp/lib/definition";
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

function setup() {
  const onExternal = vi.fn();
  const dispatch = vi.fn<(spec: TransactionSpec) => void>();
  const client = {
    ready: true,
    capabilities: { definitionProvider: true, referencesProvider: true },
    textDocumentDefinition: vi.fn(),
    textDocumentReferences: vi.fn(),
  };
  const state = EditorState.create({
    doc: "first(); second();",
    extensions: lspInteractions({
      client: client as unknown as TeraxLspClient,
      documentUri,
      rootPath: "C:/project",
      onExternal,
    }),
  });
  return {
    client,
    view: { state, dispatch } as unknown as EditorView,
    dispatch,
    onExternal,
  };
}

describe("language server symbol navigation", () => {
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
