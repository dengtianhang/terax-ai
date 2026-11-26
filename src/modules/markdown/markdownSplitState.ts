export type MarkdownBufferState =
  | { status: "loading" }
  | { status: "ready"; content: string }
  | { status: "error"; message: string }
  | { status: "binary"; size: number }
  | { status: "toolarge"; size: number; limit: number };
