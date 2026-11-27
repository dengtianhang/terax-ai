import { useI18n } from "@/lib/i18n";
import {
  Copy01Icon,
  Download01Icon,
  FullScreenIcon,
  Refresh01Icon,
  ZoomInAreaIcon,
  ZoomOutAreaIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type VerifiedMermaidSvg, verifyMermaidSvg } from "./mermaidSvg";

function ActionButton({
  label,
  onClick,
  icon,
}: {
  label: string;
  onClick: () => void;
  icon: typeof Copy01Icon;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="rounded p-1.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
    >
      <HugeiconsIcon icon={icon} size={18} strokeWidth={1.8} />
    </button>
  );
}

export function MarkdownMermaid({ code }: { code: string }) {
  const { tt } = useI18n();
  const [result, setResult] = useState<{
    code: string;
    svg?: VerifiedMermaidSvg;
    error?: string;
  } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const diagramRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef({ active: false, x: 0, y: 0, panX: 0, panY: 0 });
  const current = result?.code === code ? result : null;
  const svg = current?.svg;
  const error = current?.error;

  useEffect(() => {
    let cancelled = false;
    setResult(null);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    void invoke<string>("render_markdown_mermaid", { code })
      .then((markup) => {
        if (!cancelled) setResult({ code, svg: verifyMermaidSvg(markup) });
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setResult({ code, error: reason instanceof Error ? reason.message : String(reason) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  useLayoutEffect(() => {
    const host = diagramRef.current;
    if (!svg || !host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    shadow.replaceChildren(svg.element);
    return () => shadow.replaceChildren();
  }, [svg]);

  const downloadSvg = () => {
    if (!svg) return;
    const url = URL.createObjectURL(
      new Blob([svg.markup], { type: "image/svg+xml;charset=utf-8" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "terax-mermaid.svg";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const copySvg = () => {
    if (svg) void navigator.clipboard.writeText(svg.markup);
  };

  const resetZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.nativeEvent.composedPath().some((node) =>
      node instanceof Element &&
      node.matches("button, a, text, tspan, foreignObject, foreignObject *")
    )) {
      return;
    }
    dragRef.current = {
      active: true,
      x: event.clientX,
      y: event.clientY,
      panX: pan.x,
      panY: pan.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    setPan({
      x: dragRef.current.panX + event.clientX - dragRef.current.x,
      y: dragRef.current.panY + event.clientY - dragRef.current.y,
    });
  };
  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    dragRef.current.active = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  if (error) {
    return (
      <pre className="my-3 overflow-auto rounded border border-destructive/40 p-3 text-xs text-destructive">
        {tt("Mermaid render failed:")} {error}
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
      ref={containerRef}
      className="my-3 overflow-hidden rounded-xl border border-border bg-muted/30"
    >
      <div className="flex h-11 items-center justify-between border-b border-border px-3">
        <span className="font-mono text-xs text-muted-foreground">mermaid</span>
        <div className="flex items-center gap-1">
          <ActionButton label={tt("Download SVG")} onClick={downloadSvg} icon={Download01Icon} />
          <ActionButton label={tt("Copy SVG")} onClick={copySvg} icon={Copy01Icon} />
          <ActionButton
            label={tt("Fullscreen")}
            onClick={() => void containerRef.current?.requestFullscreen()}
            icon={FullScreenIcon}
          />
        </div>
      </div>
      <div
        className="relative min-h-52 cursor-grab overflow-auto bg-background p-4 active:cursor-grabbing"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div className="absolute left-4 top-4 z-10 flex flex-col rounded-xl border border-border bg-background/90 p-1 shadow-sm">
          <ActionButton
            label={tt("Zoom in")}
            onClick={() => setZoom((value) => Math.min(3, value + 0.2))}
            icon={ZoomInAreaIcon}
          />
          <ActionButton
            label={tt("Zoom out")}
            onClick={() => setZoom((value) => Math.max(0.4, value - 0.2))}
            icon={ZoomOutAreaIcon}
          />
          <ActionButton label={tt("Reset zoom")} onClick={resetZoom} icon={Refresh01Icon} />
        </div>
        <div
          ref={diagramRef}
          className="min-w-full origin-center transition-transform"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        />
      </div>
    </div>
  );
}
