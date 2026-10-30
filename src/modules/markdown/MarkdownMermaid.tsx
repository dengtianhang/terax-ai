import { mermaid } from "@streamdown/mermaid";
import { useEffect, useState } from "react";

export function MarkdownMermaid({ code }: { code: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSvg(null);
    setError(null);
    const id = `terax-mermaid-${Math.random().toString(36).slice(2)}`;
    void mermaid
      .getMermaid({
        startOnLoad: false,
        securityLevel: "strict",
      })
      .render(id, code)
      .then((result) => {
        if (!cancelled) setSvg(result.svg);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  if (error) {
    return (
      <pre className="my-3 overflow-auto rounded border border-destructive/40 p-3 text-xs text-destructive">
        Mermaid render failed: {error}
      </pre>
    );
  }
  if (!svg) {
    return (
      <div className="my-3 min-h-20 animate-pulse rounded border border-border bg-muted/30" />
    );
  }
  return (
    <div
      className="my-3 overflow-auto rounded border border-border bg-background p-3 [&_svg]:mx-auto [&_svg]:max-w-full"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
