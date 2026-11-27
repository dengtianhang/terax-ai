import type { MessageKey } from "@/lib/i18n/messages";

export type InstallIssue = { message: MessageKey; detail?: string };

export function installIssue(error: unknown): InstallIssue {
  const failure = error as { code?: unknown; detail?: unknown } | null;
  switch (failure?.code) {
    case "npm_missing":
      return { message: "lsp.installNpmMissing" };
    case "java_required":
      return { message: "lsp.installJavaRequired" };
    case "in_progress":
      return { message: "lsp.installInProgress" };
    case "timed_out":
      return { message: "lsp.installTimedOut" };
    default:
      return {
        message: "lsp.installFailed",
        detail:
          typeof failure?.detail === "string" ? failure.detail : undefined,
      };
  }
}
