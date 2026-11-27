import { useI18n } from "@/lib/i18n";
import { MarkdownCodeBlock, markdownCodeText } from "@/components/ai-elements/markdown-code";
import "katex/dist/katex.min.css";
import { cn } from "@/lib/utils";
import { copyToClipboard } from "@/modules/explorer/lib/contextActions";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { currentWorkspaceEnv } from "@/modules/workspace";
import {
  listenFsChanged,
  parentDir,
  watchAdd,
  watchRemove,
} from "@/modules/explorer/lib/watch";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { ComponentProps } from "react";
import { useCallback, useEffect, useState } from "react";
import { createMathPlugin } from "@streamdown/math";
import {
  defaultRehypePlugins,
  defaultRemarkPlugins,
  Streamdown,
  type Components,
} from "streamdown";
import { MarkdownLink } from "./MarkdownLink";
import { MarkdownMermaid } from "./MarkdownMermaid";
import {
  isSafeMarkdownUrl,
  normalizeMarkdownUrl,
  relativeMarkdownImagePath,
  resolveMarkdownImagePath,
  splitMermaidBlocks,
  type MarkdownBlock,
} from "./markdownCompatibility";
import { remarkTyporaExtensions } from "./markdown-extensions";
import type { MarkdownBufferState } from "./markdownSplitState";
import { MarkdownViewToggle } from "./MarkdownViewToggle";

type ReadResult =
  | { kind: "text"; content: string; size: number }
  | { kind: "binary"; size: number }
  | { kind: "toolarge"; size: number; limit: number };

type Status =
  | { kind: "loading" }
  | { kind: "ready"; content: string }
  | { kind: "binary" }
  | { kind: "toolarge"; size: number; limit: number }
  | { kind: "error"; message: string };

type Props = {
  path: string;
  visible: boolean;
  content?: string;
  buffer?: MarkdownBufferState;
  onSetView: (mode: "rendered" | "raw" | "split") => void;
  showViewToggle?: boolean;
  showSplit?: boolean;
  onScrollElement?: (element: HTMLElement | null) => void;
};

type ImageDiagnostic = {
  phase?: "asset" | "read" | "render";
  source: string;
  target: string | null;
  workspace: string;
  status: "loaded" | "failed";
  mime?: string;
  byteLength?: number;
  urlType?: "original" | "data" | "asset";
  currentSrc?: string;
  url?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  error?: string;
};

const imageMimeTypes: Record<string, string> = {
  avif: "image/avif",
  gif: "image/gif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

const markdownMath = createMathPlugin({ singleDollarTextMath: true });
const markdownPlugins = { math: markdownMath };
const markdownRemarkPlugins = [
  defaultRemarkPlugins.gfm,
  defaultRemarkPlugins.codeMeta,
  remarkTyporaExtensions,
];
const markdownRehypePlugins = [defaultRehypePlugins.raw];

function imageDataUrl(bytes: number[], mime: string): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.slice(index, index + chunkSize));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

function markdownCode({
  children,
  className,
}: ComponentProps<"code">) {
  const language = className?.match(/language-(\w+)/)?.[1];
  if (language?.toLowerCase() === "mermaid") {
    return <MarkdownMermaid code={markdownCodeText(children)} />;
  }
  return <MarkdownCodeBlock className={className}>{children}</MarkdownCodeBlock>;
}

function markdownInlineCode({
  children,
  className,
  ...props
}: ComponentProps<"code">) {
  return (
    <code
      {...props}
      className={cn(
        "rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[0.875em] text-foreground",
        className,
      )}
    >
      {children}
    </code>
  );
}

type MarkdownImageProps = ComponentProps<"img"> & {
  markdownPath: string;
  report: (diagnostic: ImageDiagnostic) => void;
};

function MarkdownImage({
  src,
  alt,
  className,
  markdownPath,
  report,
  ...props
}: MarkdownImageProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const target = src
    ? resolveMarkdownImagePath(src, markdownPath)
    : null;
  const mime = target
    ? imageMimeTypes[target.split(".").pop()?.toLowerCase() ?? ""]
    : undefined;
  const copyTargets = src
    ? /^https?:/i.test(src)
      ? { kind: "remote" as const, url: src }
      : target && !/^(?:data:|blob:|asset:)/i.test(src)
        ? {
            kind: "local" as const,
            absolutePath: target,
            relativePath: relativeMarkdownImagePath(target, markdownPath),
          }
        : null
    : null;
  const copyMenu = copyTargets && (
    <ContextMenuContent className="min-w-52 p-1">
      {copyTargets.kind === "local" ? (
        <>
          <ContextMenuItem
            onSelect={() => void copyToClipboard(copyTargets.absolutePath)}
          >
            复制图片绝对路径
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => void copyToClipboard(copyTargets.relativePath)}
          >
            复制图片相对路径
          </ContextMenuItem>
        </>
      ) : (
        <ContextMenuItem onSelect={() => void copyToClipboard(copyTargets.url)}>
          复制图片链接
        </ContextMenuItem>
      )}
    </ContextMenuContent>
  );

  useEffect(() => {
    let cancelled = false;
    setImageFailed(false);
    if (!src || /^(?:https?:|data:|blob:|asset:)/i.test(src)) {
      setImageUrl(src ?? null);
      return () => {
        cancelled = true;
      };
    }
    if (!target || !mime) {
      setImageUrl(null);
      setImageFailed(true);
      report({
        phase: "read",
        source: String(src),
        target,
        workspace: JSON.stringify(currentWorkspaceEnv()),
        status: "failed",
        mime,
        error: !target ? "无法解析图片路径" : "不支持的图片格式",
      });
      return () => {
        cancelled = true;
      };
    }
    setImageUrl(null);
    void invoke<number[]>("fs_read_binary", {
      path: target,
      workspace: currentWorkspaceEnv(),
    })
      .then((bytes) => {
        if (cancelled) return;
        setImageUrl(imageDataUrl(bytes, mime));
        report({
          phase: "read",
          source: String(src),
          target,
          workspace: JSON.stringify(currentWorkspaceEnv()),
          status: "loaded",
          mime,
          byteLength: bytes.length,
          urlType: "data",
        });
      })
      .catch((error) => {
        if (cancelled) return;
        setImageFailed(true);
        report({
          phase: "read",
          source: String(src),
          target,
          workspace: JSON.stringify(currentWorkspaceEnv()),
          status: "failed",
          mime,
          error: String(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [src, markdownPath, target, mime, report]);

  if (imageFailed) {
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <span
            className={cn(
              "inline-flex items-center align-middle leading-normal text-foreground",
              className,
            )}
            role="img"
            aria-label={alt ?? "图片"}
          >
            <span
              aria-hidden="true"
              className="inline-flex size-[1.1em] shrink-0 translate-y-[0.05em] items-center justify-center text-muted-foreground"
            >
              🖼
            </span>
            {`![${alt ?? ""}](${src ?? ""})`}
          </span>
        </ContextMenuTrigger>
        {copyMenu}
      </ContextMenu>
    );
  }

  if (!imageUrl) return null;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <img
          {...props}
          className={cn("block h-auto max-w-full object-contain", className)}
          src={imageUrl}
          alt={alt ?? ""}
          loading="lazy"
          onError={(event) => {
            setImageFailed(true);
            setImageUrl(null);
            if (!target || !mime) return;
            report({
              source: String(src),
              target,
              workspace: JSON.stringify(currentWorkspaceEnv()),
              status: "failed",
              phase: "render",
              mime,
              currentSrc: event.currentTarget.currentSrc,
              error: "image render failed",
            });
          }}
          onLoad={(event) => {
            setImageFailed(false);
            report({
              source: String(src),
              target,
              workspace: JSON.stringify(currentWorkspaceEnv()),
              status: "loaded",
              phase: "render",
              currentSrc: event.currentTarget.currentSrc,
              naturalWidth: event.currentTarget.naturalWidth,
              naturalHeight: event.currentTarget.naturalHeight,
            });
          }}
        />
      </ContextMenuTrigger>
      {copyMenu}
    </ContextMenu>
  );
}

function prepareMarkdownContent(content: string): string {
  return content.replace(
    /((?:href)=['"])(?!https?:|data:|blob:|asset:|[/.#])([^'"]+)(['"])/gi,
    "$1./$2$3",
  );
}

export function MarkdownPreviewPane({
  path,
  visible,
  content,
  buffer,
  onSetView,
  showViewToggle = true,
  showSplit = false,
  onScrollElement,
}: Props) {
  const { tt } = useI18n();
  const [diskStatus, setStatus] = useState<Status>({ kind: "loading" });
  const connected = buffer !== undefined;
  const status: Status = buffer
    ? { ...buffer, kind: buffer.status } as Status
    : content !== undefined
      ? { kind: "ready", content }
      : diskStatus;
  const [renderedBlocks, setRenderedBlocks] = useState<MarkdownBlock[]>([]);
  const [imageDiagnostics, setImageDiagnostics] = useState<ImageDiagnostic[]>(
    [],
  );
  const [imageDiagnosticsOpen, setImageDiagnosticsOpen] = useState(false);
  const reportImage = useCallback((diagnostic: ImageDiagnostic) => {
    setImageDiagnostics((current) => {
      const index = current.findIndex(
        (item) =>
          item.source === diagnostic.source && item.target === diagnostic.target,
      );
      if (index < 0) return [...current, diagnostic];
      const next = [...current];
      next[index] = diagnostic;
      return next;
    });
  }, []);

  useEffect(() => {
    if (connected || content !== undefined) return;
    let alive = true;
    let readInFlight = false;
    let readPending = false;
    const reload = () => {
      if (!alive) return;
      if (readInFlight) {
        readPending = true;
        return;
      }
      readInFlight = true;
      void invoke<ReadResult>("fs_read_file", {
        path,
        workspace: currentWorkspaceEnv(),
      })
        .then((res) => {
          if (!alive) return;
          if (res.kind === "text") setStatus({ kind: "ready", content: res.content });
          else if (res.kind === "binary") setStatus({ kind: "binary" });
          else setStatus({ kind: "toolarge", size: res.size, limit: res.limit });
        })
        .catch((error) => {
          if (alive) setStatus({ kind: "error", message: String(error) });
        })
        .finally(() => {
          readInFlight = false;
          if (alive && readPending) {
            readPending = false;
            reload();
          }
        });
    };
    setStatus({ kind: "loading" });
    reload();
    const directory = parentDir(path);
    const normalizedPath = path.replace(/\\/g, "/").toLowerCase();
    watchAdd([directory], [path]);
    let unlisten: (() => void) | undefined;
    let unlistenFileWritten: (() => void) | undefined;
    void listenFsChanged((paths) => {
      if (
        alive &&
        paths.some(
          (changed) =>
            changed.replace(/\\/g, "/").toLowerCase() === normalizedPath,
        )
      ) {
        reload();
      }
    }).then((cleanup) => {
      if (alive) unlisten = cleanup;
      else cleanup();
    });
    void getCurrentWebviewWindow()
      .listen<{ path: string; source?: string }>("fs:file-written", (event) => {
        if (
          alive &&
          event.payload.path.replace(/\\/g, "/").toLowerCase() === normalizedPath
        ) {
          reload();
        }
      })
      .then((cleanup) => {
        if (alive) unlistenFileWritten = cleanup;
        else cleanup();
      });
    return () => {
      alive = false;
      unlisten?.();
      unlistenFileWritten?.();
      watchRemove([directory], [path]);
    };
  }, [connected, content, path]);

  const previewContent = status.kind === "ready" ? status.content : undefined;
  useEffect(() => {
    if (previewContent === undefined) {
      setRenderedBlocks([]);
      return;
    }
    setImageDiagnostics([]);
    setImageDiagnosticsOpen(false);
    setRenderedBlocks(splitMermaidBlocks(prepareMarkdownContent(previewContent)));
  }, [previewContent]);

  useEffect(() => {
    if (status.kind !== "ready") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.ctrlKey &&
        event.shiftKey &&
        event.altKey &&
        event.code === "KeyD"
      ) {
        event.preventDefault();
        setImageDiagnosticsOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [status.kind]);

  return (
    <div
      className={cn(
        "relative flex h-full w-full flex-col overflow-hidden bg-background",
        !visible && "pointer-events-none",
      )}
    >
      {showViewToggle && (
        <MarkdownViewToggle mode="rendered" onChange={onSetView} showSplit={showSplit} />
      )}
      {imageDiagnosticsOpen && imageDiagnostics.length > 0 && (
        <details className="absolute right-3 top-12 z-10 max-w-[min(620px,calc(100%-1.5rem))] rounded-md border border-border bg-background/95 p-2 text-[11px] shadow-md">
          <summary className="cursor-pointer text-foreground">
            {tt("Markdown image diagnostics (")}{imageDiagnostics.length})
          </summary>
          <button
            type="button"
            className="mt-2 rounded border border-border px-2 py-1 text-foreground"
            onClick={() =>
              void navigator.clipboard.writeText(
                JSON.stringify(imageDiagnostics, null, 2),
              )
            }
          >
            {tt("Copy diagnostics")}
          </button>
          <div className="mt-2 max-h-56 space-y-2 overflow-auto">
            {imageDiagnostics.map((item, index) => (
              <pre
                key={`${item.source}-${index}`}
                className="whitespace-pre-wrap break-all text-muted-foreground"
              >
                {JSON.stringify(item, null, 2)}
              </pre>
            ))}
          </div>
        </details>
      )}
      <div ref={onScrollElement} className="flex-1 overflow-auto" data-markdown-preview-scroll>
        <div className="px-8 py-6">
          {status.kind === "loading" && (
            <p className="text-[12px] text-muted-foreground">{tt("Loading…")}</p>
          )}
          {status.kind === "error" && (
            <p className="text-[12px] text-destructive">
              {tt("Failed to read file:")} {status.message}
            </p>
          )}
          {status.kind === "binary" && (
            <p className="text-[12px] text-muted-foreground">
              {tt("Binary file — cannot render as markdown.")}
            </p>
          )}
          {status.kind === "toolarge" && (
            <p className="text-[12px] text-muted-foreground">
              {tt("File is {size} bytes; limit {limit}.", {
                size: status.size,
                limit: status.limit,
              })}
            </p>
          )}
          {status.kind === "ready" && renderedBlocks.map((block, index) => (
            block.kind === "mermaid" ? (
              <MarkdownMermaid key={`mermaid-${index}`} code={block.code} />
            ) : (
            <Streamdown
              key={`markdown-${index}`}
              className="select-text [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_h1]:mt-8 [&_h1]:mb-4 [&_h1]:border-b [&_h1]:border-border [&_h1]:pb-2 [&_h1]:text-3xl [&_h1]:font-bold [&_h2]:mt-7 [&_h2]:mb-3 [&_h2]:text-2xl [&_h2]:font-semibold [&_h3]:mt-6 [&_h3]:mb-2 [&_h3]:text-xl [&_h3]:font-semibold [&_h4]:mt-5 [&_h4]:mb-2 [&_h4]:text-lg [&_h4]:font-semibold [&_h5]:mt-4 [&_h5]:mb-2 [&_h5]:text-base [&_h5]:font-semibold [&_h6]:mt-4 [&_h6]:mb-2 [&_h6]:text-sm [&_h6]:font-semibold [&_p]:my-3 [&_hr]:my-6 [&_hr]:border-border [&_blockquote]:my-4 [&_blockquote]:border-l-4 [&_blockquote]:border-primary/40 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground [&_ul]:my-3 [&_ol]:my-3 [&_li]:my-1 [&_input[type=checkbox]]:mr-2 [&_input[type=checkbox]]:accent-primary"
              components={
                {
                  a: MarkdownLink,
                  code: markdownCode,
                  inlineCode: markdownInlineCode,
                  img: (props) => (
                    <MarkdownImage
                      {...props}
                      markdownPath={path}
                      report={reportImage}
                    />
                  ),
                } as Components
              }
              mode="static"
              parseIncompleteMarkdown={false}
              plugins={markdownPlugins}
              remarkPlugins={markdownRemarkPlugins}
              rehypePlugins={markdownRehypePlugins}
              linkSafety={{ enabled: false }}
              urlTransform={(url) =>
                isSafeMarkdownUrl(url) ? normalizeMarkdownUrl(url) : undefined
              }
            >
              {block.content}
            </Streamdown>
            )
          ))}
        </div>
      </div>
    </div>
  );
}
