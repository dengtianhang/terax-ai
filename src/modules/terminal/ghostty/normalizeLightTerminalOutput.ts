const decoder = new TextDecoder();
const encoder = new TextEncoder();
const DARK_BACKGROUND_RE = /\x1b\[48;2;(\d+);(\d+);(\d+)m/g;
const LIGHT_BACKGROUND = "\x1b[48;2;245;245;245m";

export function normalizeLightTerminalOutput(
  bytes: Uint8Array,
  darkTheme: boolean,
): Uint8Array {
  if (darkTheme) return bytes;
  const text = decoder.decode(bytes);
  const normalized = text.replace(
    DARK_BACKGROUND_RE,
    (sequence, red, green, blue) =>
      Number(red) <= 64 && Number(green) <= 64 && Number(blue) <= 64
        ? LIGHT_BACKGROUND
        : sequence,
  );
  return normalized === text ? bytes : encoder.encode(normalized);
}
