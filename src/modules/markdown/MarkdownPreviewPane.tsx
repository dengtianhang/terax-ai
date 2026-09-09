import { MarkdownInlineCode } from "@/components/ai-elements/markdown-code";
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
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { ComponentProps } from "react";
import { useCallback, useEffect, useState } from "react";
import { createMathPlugin } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import {
  defaultRehypePlugins,
  defaultRemarkPlugins,
  Streamdown,
  type Components,
} from "streamdown";
import { MarkdownLink } from "./MarkdownLink";
import { remarkTyporaExtensions } from "./markdown-extensions";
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
  onSetView: (mode: "rendered" | "raw") => void;
  showViewToggle?: boolean;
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
function isSafeMarkdownUrl(url: string) {
  return (
    /^(?:https?:|data:image\/|blob:)/i.test(url) ||
    !/^[a-z][a-z\d+.-]*:/i.test(url)
  );
}
function normalizeMarkdownUrl(url: string) {
  if (
    !isSafeMarkdownUrl(url) ||
    /^(?:https?:|data:|blob:|asset:|[/.#])/i.test(url)
  )
    return url;
  return `./${url}`;
}
function localImageAssetUrl(target: string) {
  return convertFileSrc(target, "asset");
}
function imageDataUrl(bytes: number[], mime: string) {
  const chunkSize = 0x8000;
  let binary = "";
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.slice(index, index + chunkSize));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}
const markdownRehypePlugins = [defaultRehypePlugins.raw];
const markdownMath = createMathPlugin({ singleDollarTextMath: true });
const markdownPlugins = { math: markdownMath, mermaid };
const markdownRemarkPlugins = [
  defaultRemarkPlugins.gfm,
  defaultRemarkPlugins.codeMeta,
  remarkTyporaExtensions,
];
function resolveMarkdownImagePath(source: string, markdownPath: string) {
  const decoded = decodeURIComponent(source.split(/[?#]/, 1)[0]);
  if (/^(?:https?:|data:|blob:|asset:)/i.test(decoded)) return null;
  if (
    /^[a-z]:[\\/]/i.test(decoded) ||
    decoded.startsWith("\\\\") ||
    decoded.startsWith("/")
  )
    return decoded;
  const separator = markdownPath.includes("\\") ? "\\" : "/";
  const directory = markdownPath.slice(
    0,
    Math.max(markdownPath.lastIndexOf(separator), 0),
  );
  const parts = `${directory}${separator}${decoded}`.split(/[\\/]/);
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") resolved.pop();
    else resolved.push(part);
  }
  if (/^[a-z]:$/i.test(resolved[0] ?? ""))
    return `${resolved[0]}${separator}${resolved.slice(1).join(separator)}`;
  return directory
    ? `${separator}${resolved.join(separator)}`
    : resolved.join(separator);
}
function relativeMarkdownImagePath(target: string, markdownPath: string) {
  const directory = markdownPath.slice(
    0,
    Math.max(markdownPath.lastIndexOf("\\"), markdownPath.lastIndexOf("/")),
  );
  const targetParts = target.replace(/\\/g, "/").split("/").filter(Boolean);
  const directoryParts = directory
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  let commonLength = 0;
  while (
    commonLength < targetParts.length &&
    commonLength < directoryParts.length &&
    targetParts[commonLength].toLowerCase() ===
      directoryParts[commonLength].toLowerCase()
  )
    commonLength += 1;
  return (
    [
      ...directoryParts.slice(commonLength).map(() => ".."),
      ...targetParts.slice(commonLength),
    ].join("/") || "."
  );
}
type ImageCopyTargets =
  | { kind: "remote"; url: string }
  | { kind: "local"; absolutePath: string; relativePath: string }
  | null;
function imageCopyTargets(
  source: string | undefined,
  target: string | null,
  markdownPath: string,
): ImageCopyTargets {
  if (!source) return null;
  if (/^https?:/i.test(source)) return { kind: "remote", url: source };
  if (!target || /^(?:data:|blob:|asset:)/i.test(source)) return null;
  return { kind: "local", absolutePath: target, relativePath: relativeMarkdownImagePath(target, markdownPath) };
}
function prepareMarkdownContent(content: string) {
  return Promise.resolve({
    content: content.replace(
      /((?:href)=["'])(?!https?:|data:|blob:|asset:|[/.#])([^"']+)(["'])/gi,
      "$1./$2$3",
    ),
    objectUrls: [] as string[],
  });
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
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const target = src ? resolveMarkdownImagePath(src, markdownPath) : null;
  const mime = target
    ? imageMimeTypes[target.split(".").pop()?.toLowerCase() ?? ""]
    : undefined;
  const assetUrl = target ? localImageAssetUrl(target) : null;
  const copyTargets = imageCopyTargets(src, target, markdownPath);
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
    if (!src || /^(?:https?:|data:|blob:|asset:)/i.test(src)) {
      setImageUrl(src ?? null);
      setFallbackUrl(null);
      return () => {
        cancelled = true;
      };
    }
    if (!target || !mime) {
      setImageUrl(null);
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
    setFallbackUrl(null);
    setImageFailed(false);
    report({
      phase: "asset",
      source: String(src),
      target,
      workspace: JSON.stringify(currentWorkspaceEnv()),
      status: "loaded",
      mime,
      urlType: "asset",
      url: assetUrl ?? undefined,
    });
    void invoke<number[]>("fs_read_binary", {
      path: target,
      workspace: currentWorkspaceEnv(),
    })
      .then((bytes) => {
        if (cancelled) return;
        setImageUrl(imageDataUrl(bytes, mime));
        setImageFailed(false);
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
        if (assetUrl) setFallbackUrl(assetUrl);
        else setImageFailed(true);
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
  }, [src, markdownPath, target, mime, assetUrl, report]);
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
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.25"
                className="size-full"
              >
                <rect x="1.5" y="1.5" width="13" height="13" rx="1.5" />
                <circle cx="5" cy="5" r="1.25" />
                <path d="m2.5 12 3.25-3.25 2.25 2.25 1.75-1.75 4 4" />
              </svg>
            </span>
            {`![${alt ?? ""}](${src ?? ""})`}
          </span>
        </ContextMenuTrigger>
        {copyMenu}
      </ContextMenu>
    );
  }

  if (!imageUrl && !fallbackUrl) return null;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <img
          {...props}
          className={cn("block h-auto max-w-full object-contain", className)}
          src={fallbackUrl ?? imageUrl ?? undefined}
          alt={alt ?? ""}
          loading="lazy"
          onError={(event) => {
            setImageFailed(true);
            setImageUrl(null);
            setFallbackUrl(null);
            if (!target || !mime) return;
            if (fallbackUrl) return;
            report({
              source: String(src),
              target,
              workspace: JSON.stringify(currentWorkspaceEnv()),
              status: "failed",
              phase: "render",
              mime,
              currentSrc: event.currentTarget.currentSrc,
              error: "asset image load failed; trying IPC data URL",
            });
            void invoke<number[]>("fs_read_binary", {
              path: target,
              workspace: currentWorkspaceEnv(),
            })
              .then((bytes) => imageDataUrl(bytes, mime))
              .then((dataUrl) => setFallbackUrl(dataUrl))
              .catch((error) =>
                report({
                  source: String(src),
                  target,
                  workspace: JSON.stringify(currentWorkspaceEnv()),
                  status: "failed",
                  phase: "read",
                  mime,
                  error: String(error),
                }),
              );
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

export function MarkdownPreviewPane({
  path,
  visible,
  content,
  onSetView,
  showViewToggle = true,
}: Props) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [renderedContent, setRenderedContent] = useState("");
  const [imageDiagnostics, setImageDiagnostics] = useState<ImageDiagnostic[]>(
    [],
  );
  const [imageDiagnosticsOpen, setImageDiagnosticsOpen] = useState(false);
  const reportImage = useCallback((diagnostic: ImageDiagnostic) => {
    setImageDiagnostics((current) => {
      const index = current.findIndex(
        (item) =>
          item.source === diagnostic.source &&
          item.target === diagnostic.target,
      );
      if (index < 0) return [...current, diagnostic];
      const next = [...current];
      next[index] = diagnostic;
      return next;
    });
  }, []);
  const reload = useCallback(() => {
    if (content !== undefined) return () => {};
    let cancelled = false;
    invoke<ReadResult>("fs_read_file", {
      path,
      workspace: currentWorkspaceEnv(),
    })
      .then((res) => {
        if (cancelled) return;
        if (res.kind === "text")
          setStatus({ kind: "ready", content: res.content });
        else if (res.kind === "binary") setStatus({ kind: "binary" });
        else setStatus({ kind: "toolarge", size: res.size, limit: res.limit });
      })
      .catch((e) => {
        if (!cancelled) setStatus({ kind: "error", message: String(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [content, path]);
  useEffect(() => reload(), [reload]);
  useEffect(() => {
    if (content !== undefined) return;
    const directory = parentDir(path);
    const normalizedPath = path.replace(/\\/g, "/").toLowerCase();
    watchAdd([directory]);
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listenFsChanged((paths) => {
      if (
        alive &&
        paths.some(
          (changed) =>
            changed.replace(/\\/g, "/").toLowerCase() === normalizedPath,
        )
      )
        reload();
    }).then((cleanup) => {
      if (alive) unlisten = cleanup;
      else cleanup();
    });
    return () => {
      alive = false;
      unlisten?.();
      watchRemove([directory]);
    };
  }, [content, path, reload]);
  const previewContent =
    content ?? (status.kind === "ready" ? status.content : undefined);
  useEffect(() => {
    if (previewContent === undefined) return;
    let cancelled = false;
    let objectUrls: string[] = [];
    setImageDiagnostics([]);
    setImageDiagnosticsOpen(false);
    void prepareMarkdownContent(previewContent).then((result) => {
      if (cancelled) {
        result.objectUrls.forEach((url) => URL.revokeObjectURL(url));
        return;
      }
      objectUrls = result.objectUrls;
      setRenderedContent(result.content);
    });
    return () => {
      cancelled = true;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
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
        <MarkdownViewToggle
          mode="rendered"
          onChange={(mode) => {
            if (mode !== "split") onSetView(mode);
          }}
        />
      )}
      {imageDiagnosticsOpen && imageDiagnostics.length > 0 && (
        <details className="absolute right-3 top-12 z-10 max-w-[min(620px,calc(100%-1.5rem))] rounded-md border border-border bg-background/95 p-2 text-[11px] shadow-md">
          <summary className="cursor-pointer text-foreground">
            Markdown image diagnostics ({imageDiagnostics.length})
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
            Copy diagnostics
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
      <div className="flex-1 overflow-auto" data-markdown-preview-scroll>
        <div className="px-8 py-6">
          {status.kind === "loading" && !renderedContent && (
            <p className="text-[12px] text-muted-foreground">Loading…</p>
          )}
          {status.kind === "error" && (
            <p className="text-[12px] text-destructive">
              Failed to read file: {status.message}
            </p>
          )}
          {status.kind === "binary" && (
            <p className="text-[12px] text-muted-foreground">
              Binary file — cannot render as markdown.
            </p>
          )}
          {status.kind === "toolarge" && (
            <p className="text-[12px] text-muted-foreground">
              File is {status.size} bytes; limit {status.limit}.
            </p>
          )}
          {renderedContent && (
            <Streamdown
              key={renderedContent}
              className="select-text [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_h1]:mt-8 [&_h1]:mb-4 [&_h1]:border-b [&_h1]:border-border [&_h1]:pb-2 [&_h1]:text-3xl [&_h1]:font-bold [&_h2]:mt-7 [&_h2]:mb-3 [&_h2]:text-2xl [&_h2]:font-semibold [&_h3]:mt-6 [&_h3]:mb-2 [&_h3]:text-xl [&_h3]:font-semibold [&_h4]:mt-5 [&_h4]:mb-2 [&_h4]:text-lg [&_h4]:font-semibold [&_h5]:mt-4 [&_h5]:mb-2 [&_h5]:text-base [&_h5]:font-semibold [&_h6]:mt-4 [&_h6]:mb-2 [&_h6]:text-sm [&_h6]:font-semibold [&_p]:my-3 [&_hr]:my-6 [&_hr]:border-border [&_blockquote]:my-4 [&_blockquote]:border-l-4 [&_blockquote]:border-primary/40 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground [&_ul]:my-3 [&_ol]:my-3 [&_li]:my-1 [&_input[type=checkbox]]:mr-2 [&_input[type=checkbox]]:accent-primary"
              components={
                {
                  a: MarkdownLink,
                  inlineCode: MarkdownInlineCode as Components["inlineCode"],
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
              {renderedContent}
            </Streamdown>
          )}
        </div>
      </div>
    </div>
  );
}
