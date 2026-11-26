export type CommitAction = "commit" | "commit-and-push";

type CommitShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "shiftKey"
>;

export function commitActionFromKeyboard(
  event: CommitShortcutEvent,
  enabled: boolean,
): CommitAction | null {
  if (!enabled || event.key !== "Enter" || (!event.ctrlKey && !event.metaKey)) {
    return null;
  }
  return event.shiftKey ? "commit-and-push" : "commit";
}

export function shouldPushAfterCommit(
  action: CommitAction,
  upstream: string | null | undefined,
): boolean {
  return action === "commit-and-push" && Boolean(upstream);
}
