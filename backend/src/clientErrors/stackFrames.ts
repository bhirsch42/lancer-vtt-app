/**
 * `stackFrames.ts` — parse a browser stack string into structured frames.
 *
 * Pure and fs-free on purpose: the *parsing* is the fiddly, engine-dependent half and the
 * *mapping* is the I/O half, so they're split and the parser is unit-tested against real
 * captured stacks with no sourcemap in sight (`stackFrames.test.ts`).
 *
 * **Two engine formats, and we need both.** V8 (Chrome/Edge, and the e2e tier's headless
 * Chrome) writes `    at name (url:line:col)`; SpiderMonkey and JavaScriptCore (Firefox,
 * Safari — half the table's browsers) write `name@url:line:col`. Parsing only V8 would
 * silently degrade every Safari report to an unsymbolicated blob, which is the failure mode
 * this whole feature exists to avoid.
 *
 * A line we can't parse is **kept, not dropped** ({@link StackFrame.raw} with no location).
 * A stack is evidence; a parser that quietly discards the one frame it didn't recognize is
 * worse than one that admits it.
 */

/** One parsed frame. `url`/`line`/`column` are present together or not at all. */
export type StackFrame = {
  /** The original source line, verbatim — always kept, so nothing is lost to a parse miss. */
  raw: string;
  /** The function name, when the engine named one. Absent for an anonymous/top-level frame. */
  fn?: string;
  /** The script URL the frame points into. */
  url?: string;
  /** 1-based line, as every engine reports it. */
  line?: number;
  /** 1-based column, as every engine reports it. Normalized to 0-based only at the mapping seam. */
  column?: number;
};

/**
 * Split a `…:line:col` tail off a location string. Written as a hand-rolled right-to-left
 * scan rather than one regex over the whole frame because a URL legitimately contains
 * colons (`https://`, and a `:port`), so a left-to-right or greedy match picks the wrong
 * pair on exactly the URLs we care about.
 */
function splitLocation(location: string): { url: string; line: number; column: number } | undefined {
  const lastColon = location.lastIndexOf(":");
  if (lastColon <= 0) return undefined;
  const secondColon = location.lastIndexOf(":", lastColon - 1);
  if (secondColon <= 0) return undefined;
  const column = Number(location.slice(lastColon + 1));
  const line = Number(location.slice(secondColon + 1, lastColon));
  const url = location.slice(0, secondColon);
  if (!Number.isInteger(line) || !Number.isInteger(column) || url === "") return undefined;
  return { url, line, column };
}

/** Strip the wrappers engines put around a location: `(…)`, and V8's `async `/`eval at …` noise. */
function unwrapLocation(raw: string): string {
  let s = raw.trim();
  if (s.startsWith("async ")) s = s.slice("async ".length).trim();
  const open = s.lastIndexOf("(");
  const close = s.lastIndexOf(")");
  if (open !== -1 && close > open) s = s.slice(open + 1, close);
  return s.trim();
}

/**
 * Parse one stack line. Returns a frame with `raw` always set; the location fields appear
 * only when the line actually carried a parseable one.
 */
export function parseStackLine(raw: string): StackFrame {
  const trimmed = raw.trim();
  if (trimmed === "") return { raw };

  // V8: "at fn (url:line:col)" | "at url:line:col" | "at async fn (…)"
  if (trimmed.startsWith("at ")) {
    const body = trimmed.slice(3).trim();
    const open = body.lastIndexOf("(");
    const hasParens = open !== -1 && body.lastIndexOf(")") > open;
    const fnPart = hasParens ? body.slice(0, open).trim() : "";
    const loc = splitLocation(unwrapLocation(body));
    const fn = fnPart === "" || fnPart === "async" ? undefined : fnPart.replace(/^async /, "");
    return loc === undefined ? { raw, fn } : { raw, fn, ...loc };
  }

  // SpiderMonkey / JavaScriptCore: "fn@url:line:col" | "@url:line:col"
  const at = trimmed.indexOf("@");
  if (at !== -1) {
    const fnPart = trimmed.slice(0, at).trim();
    const loc = splitLocation(trimmed.slice(at + 1).trim());
    const fn = fnPart === "" ? undefined : fnPart;
    return loc === undefined ? { raw, fn } : { raw, fn, ...loc };
  }

  return { raw };
}

/**
 * Parse a whole stack string into frames.
 *
 * The **first line is dropped when it is the message header** rather than a frame — V8
 * prefixes a stack with `TypeError: x is not a function`, SpiderMonkey does not. Detected
 * structurally (no location parsed, and it doesn't look like a frame) instead of by matching
 * the message text, which we'd have to trust the client for.
 */
export function parseStack(stack: string): StackFrame[] {
  const lines = stack.split("\n");
  const frames: StackFrame[] = [];
  for (const [i, line] of lines.entries()) {
    if (line.trim() === "") continue;
    const frame = parseStackLine(line);
    const looksLikeFrame = frame.url !== undefined || line.trim().startsWith("at ") || line.includes("@");
    if (i === 0 && !looksLikeFrame) continue;
    frames.push(frame);
  }
  return frames;
}
