import { isExternalUrl, openExternalUrl } from "@/lib/external-link";
import { cn } from "@/lib/utils";
import type { ComponentProps, MouseEventHandler } from "react";

export type MarkdownLinkProps = ComponentProps<"a"> & {
  node?: unknown;
  onSettled?: () => void;
};

export function MarkdownLink({
  children,
  href,
  node: _node,
  onClick,
  onSettled,
  ...props
}: MarkdownLinkProps) {
  const handleClick: MouseEventHandler<HTMLAnchorElement> = (event) => {
    onClick?.(event);
    if (event.defaultPrevented || !href || !isExternalUrl(href)) return;

    event.preventDefault();
    void openExternalUrl(href, onSettled);
  };

  return (
    <a
      {...props}
      className={cn(props.className, "!text-[#4183c4] underline !decoration-[#4183c4]/60 underline-offset-2 hover:!text-[#2b6ca3] hover:!decoration-[#2b6ca3]")}
      href={href}
      onClick={handleClick}
      rel="noreferrer"
      target="_blank"
    >
      {children}
    </a>
  );
}
