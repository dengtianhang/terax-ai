import { useI18n } from "@/lib/i18n/useI18n";
import { cn } from "@/lib/utils";
import type {
  FileOccurrence,
  FileOccurrenceState,
} from "@/modules/editor/lib/fileOccurrences";
import type { DefinitionOutcome } from "@/modules/editor/lib/functionDefinition";
import type { SymbolLookup } from "@/modules/lsp/lib/definition";
import { toast } from "sonner";

type MatchResults = Extract<FileOccurrenceState, { status: "ready" }>;

export type DefinitionDiagnostic = {
  lookup: SymbolLookup;
  source: "keyboard" | "occurrences" | "mouse";
  status: "requesting" | DefinitionOutcome;
};

export function EditorOccurrences({
  result,
  onJump,
  onDefinition,
  onUsages,
}: {
  result: MatchResults;
  onJump: (match: FileOccurrence) => void;
  onDefinition: () => void;
  onUsages: () => void;
}) {
  const { t } = useI18n();
  const heading = t("editor.matchesInFile");
  return (
    <aside
      aria-label={heading}
      className="flex min-h-0 w-[clamp(8rem,26%,14rem)] shrink-0 flex-col border-l border-border/70 bg-background/70"
    >
      <div className="border-b border-border/60 px-2.5 py-2">
        <div className="flex items-center justify-between gap-2 text-xs font-medium">
          <span>{heading}</span>
          <output className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
            {result.matches.length}
            {result.truncated ? "+" : ""}
          </output>
        </div>
        {result.query.wholeWord && (
          <div className="mt-1.5">
            {[
              {
                label: t("editor.goToDefinition"),
                shortcut: "F12",
                click: onDefinition,
              },
              {
                label: t("editor.findUsages"),
                shortcut: "Shift+F12",
                click: onUsages,
              },
            ].map(({ label, shortcut, click }) => (
              <button
                key={label}
                type="button"
                title={`${label} (${shortcut})`}
                onClick={click}
                className="flex w-full items-center justify-between gap-1 rounded px-1 py-1 text-left text-[11px] text-primary hover:bg-accent focus-visible:outline focus-visible:outline-ring"
              >
                {label}
                <kbd className="text-[10px] text-muted-foreground">
                  {shortcut}
                </kbd>
              </button>
            ))}
          </div>
        )}
      </div>
      <ol className="min-h-0 flex-1 overflow-y-auto px-1 py-1">
        {result.matches.map((match) => (
          <li key={match.from}>
            <button
              type="button"
              aria-current={
                match.from === result.selectedFrom ? "location" : undefined
              }
              onClick={() => onJump(match)}
              title={`${match.line}:${match.column}  ${match.before}${result.query.text}${match.after}`}
              className={cn(
                "flex w-full items-baseline gap-2 rounded px-1.5 py-1 text-left text-[11px] hover:bg-accent focus-visible:outline focus-visible:outline-ring",
                match.from === result.selectedFrom && "bg-accent",
              )}
            >
              <span className="w-11 shrink-0 text-right tabular-nums text-muted-foreground">
                {match.line}:{match.column}
              </span>
              <span className="truncate whitespace-pre font-mono">
                {match.before}
                <mark className="rounded-sm bg-primary/15 text-foreground">
                  {result.query.text}
                </mark>
                {match.after}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {result.truncated && (
        <p className="border-t border-border/60 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          {t("editor.showingFirstMatches")}
        </p>
      )}
    </aside>
  );
}

export function EditorNavigationDiagnostics({
  occurrences,
  definition,
}: {
  occurrences: FileOccurrenceState;
  definition: DefinitionDiagnostic | null;
}) {
  const { t } = useI18n();
  const json = JSON.stringify(
    {
      occurrences: {
        source: "editor-selection",
        stage: occurrences.status === "ready" ? "results" : "selection",
        status: occurrences.status,
        count: occurrences.status === "ready" ? occurrences.matches.length : 0,
        truncated: occurrences.status === "ready" && occurrences.truncated,
      },
      symbolNavigation: definition && {
        lookup: definition.lookup,
        source: definition.source,
        stage: definition.status === "requesting" ? "lookup" : "result",
        status: definition.status,
      },
    },
    null,
    2,
  );
  return (
    <div className="max-h-52 shrink-0 overflow-auto border-t border-border/60 px-3 py-2 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <strong>{t("editor.navigationDiagnostics")}</strong>
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard
              .writeText(json)
              .catch(() => toast.error(t("editor.diagnosticsCopyFailed")))
          }
          className="rounded border border-border px-2 py-1 hover:bg-accent focus-visible:outline focus-visible:outline-ring"
        >
          {t("editor.copyDiagnostics")}
        </button>
      </div>
      <pre className="mt-2 whitespace-pre-wrap">{json}</pre>
    </div>
  );
}
