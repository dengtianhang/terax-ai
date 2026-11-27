import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n";
import type { JavaClassSource } from "@/modules/lsp/lib/navigator";
import { StreamLanguage } from "@codemirror/language";
import { java } from "@codemirror/legacy-modes/mode/clike";
import { EditorView } from "@codemirror/view";
import CodeMirror from "@uiw/react-codemirror";
import { useMemo } from "react";
import { useEditorThemeExt } from "./lib/useEditorThemeExt";

const javaLanguage = StreamLanguage.define(java);

export default function JavaClassSourceDialog({
  source,
  onClose,
  onRestoreFocus,
}: {
  source: JavaClassSource;
  onClose: () => void;
  onRestoreFocus: () => void;
}) {
  const { t } = useI18n();
  const theme = useEditorThemeExt();
  const extensions = useMemo(
    () => [
      javaLanguage,
      EditorView.contentAttributes.of({ tabindex: "0", "aria-label": source.title }),
    ],
    [source.title],
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="h-[75dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-4xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="break-words" translate="no">
            {source.title}
          </DialogTitle>
          <DialogDescription>
            {t("editor.javaClassSourceReadOnly")}
          </DialogDescription>
        </DialogHeader>
        <CodeMirror
          value={source.content}
          theme={theme}
          extensions={extensions}
          editable={false}
          readOnly
          height="100%"
          className="terax-code-editor min-h-0 min-w-0 overflow-hidden rounded-md border border-border focus-within:ring-1 focus-within:ring-ring [&_.cm-scroller]:overscroll-contain"
          basicSetup={{ history: false, autocompletion: false, lineNumbers: true }}
          onCreateEditor={(view) => {
            const line = view.state.doc.line(
              Math.min(source.line + 1, view.state.doc.lines),
            );
            const anchor = Math.min(line.from + source.character, line.to);
            view.dispatch({
              selection: { anchor },
              effects: EditorView.scrollIntoView(anchor, { y: "center" }),
            });
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
