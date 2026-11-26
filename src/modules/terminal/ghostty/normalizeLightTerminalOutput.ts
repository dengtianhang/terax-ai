const decoder = new TextDecoder();
const encoder = new TextEncoder();
const DARK_BACKGROUND_RE = /\x1b\[48;2;(\d+);(\d+);(\d+)m/g;
const DARK_INDEXED_BACKGROUND_RE = /\x1b\[48;5;(0|8)m/g;
const BLACK_BACKGROUND_RE = /\x1b\[40m/g;
const LIGHT_FOREGROUND_RE = /\x1b\[38;2;(\d+);(\d+);(\d+)m/g;
const BRIGHT_WHITE_FOREGROUND_RE = /\x1b\[(?:37|97)m|\x1b\[38;5;(7|15)m/g;
const LIGHT_BACKGROUND = "\x1b[48;2;245;245;245m";
const DARK_FOREGROUND = "\x1b[38;2;31;31;31m";

export function normalizeLightTerminalOutput(
  bytes: Uint8Array,
  darkTheme: boolean,
): Uint8Array {
  if (darkTheme) return bytes;
  const text = decoder.decode(bytes);
  const normalized = text
    .replace(
      DARK_BACKGROUND_RE,
      (sequence, red, green, blue) =>
        Number(red) <= 64 && Number(green) <= 64 && Number(blue) <= 64
          ? LIGHT_BACKGROUND
          : sequence,
    )
    .replace(DARK_INDEXED_BACKGROUND_RE, LIGHT_BACKGROUND)
    .replace(BLACK_BACKGROUND_RE, LIGHT_BACKGROUND)
    .replace(
      LIGHT_FOREGROUND_RE,
      (sequence, red, green, blue) =>
        Number(red) >= 192 && Number(green) >= 192 && Number(blue) >= 192
          ? DARK_FOREGROUND
          : sequence,
    )
    .replace(BRIGHT_WHITE_FOREGROUND_RE, "\x1b[30m");
  return normalized === text ? bytes : encoder.encode(normalized);
}
