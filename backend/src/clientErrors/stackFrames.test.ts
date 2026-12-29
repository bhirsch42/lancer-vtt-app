import { describe, expect, test } from "bun:test";
import { parseStack, parseStackLine } from "./stackFrames";

/**
 * The stacks here are **real captures**, not invented shapes — a stack parser tested against
 * hand-written strings tends to pass on the format its author imagined and fail on the one the
 * browser actually emits (the `:port` colon and the parenthesized V8 location are exactly where
 * that goes wrong).
 */
describe("parseStackLine — V8 (Chrome/Edge)", () => {
  test("named frame with a parenthesized location", () => {
    const frame = parseStackLine("    at PlayerHome (https://vtt.example.com/assets/index-B3WV1EK2.js:1:284915)");
    expect(frame.fn).toBe("PlayerHome");
    expect(frame.url).toBe("https://vtt.example.com/assets/index-B3WV1EK2.js");
    expect(frame.line).toBe(1);
    expect(frame.column).toBe(284915);
  });

  test("anonymous frame — bare location, no parens", () => {
    const frame = parseStackLine("    at https://vtt.example.com/assets/index-B3WV1EK2.js:1:99");
    expect(frame.fn).toBeUndefined();
    expect(frame.url).toBe("https://vtt.example.com/assets/index-B3WV1EK2.js");
    expect(frame.line).toBe(1);
  });

  test("a URL with a port does not confuse the line:col split", () => {
    // The regression this guards: a left-to-right or greedy colon match reads `5173` as the
    // line number and mangles the URL, which is every dev-server frame.
    const frame = parseStackLine("    at boot (http://localhost:5173/src/main.tsx:42:7)");
    expect(frame.url).toBe("http://localhost:5173/src/main.tsx");
    expect(frame.line).toBe(42);
    expect(frame.column).toBe(7);
  });

  test("async frames keep their function name", () => {
    const frame = parseStackLine("    at async loadPacks (https://example.com/assets/app.js:3:11)");
    expect(frame.fn).toBe("loadPacks");
    expect(frame.line).toBe(3);
  });
});

describe("parseStackLine — SpiderMonkey / JavaScriptCore (Firefox, Safari)", () => {
  test("named frame", () => {
    const frame = parseStackLine("PlayerHome@https://vtt.example.com/assets/index-B3WV1EK2.js:1:284915");
    expect(frame.fn).toBe("PlayerHome");
    expect(frame.url).toBe("https://vtt.example.com/assets/index-B3WV1EK2.js");
    expect(frame.line).toBe(1);
    expect(frame.column).toBe(284915);
  });

  test("anonymous frame", () => {
    const frame = parseStackLine("@https://example.com/assets/app.js:7:2");
    expect(frame.fn).toBeUndefined();
    expect(frame.line).toBe(7);
  });
});

describe("parseStackLine — unparseable input is kept, never dropped", () => {
  test("a line with no location still yields a frame carrying the raw text", () => {
    const frame = parseStackLine("    at <anonymous>");
    expect(frame.url).toBeUndefined();
    expect(frame.raw).toContain("<anonymous>");
  });
});

describe("parseStack", () => {
  test("drops V8's message header but keeps every frame", () => {
    const stack = [
      "TypeError: undefined is not a function",
      "    at render (https://example.com/assets/app.js:1:10)",
      "    at mount (https://example.com/assets/app.js:1:99)",
    ].join("\n");
    const frames = parseStack(stack);
    expect(frames).toHaveLength(2);
    expect(frames[0]?.fn).toBe("render");
    expect(frames[1]?.fn).toBe("mount");
  });

  test("keeps the first line when it IS a frame (SpiderMonkey has no header)", () => {
    const stack = ["render@https://example.com/assets/app.js:1:10", "mount@https://example.com/assets/app.js:1:99"].join("\n");
    const frames = parseStack(stack);
    expect(frames).toHaveLength(2);
    expect(frames[0]?.fn).toBe("render");
  });

  test("an empty stack yields no frames rather than one blank one", () => {
    expect(parseStack("")).toEqual([]);
  });
});
