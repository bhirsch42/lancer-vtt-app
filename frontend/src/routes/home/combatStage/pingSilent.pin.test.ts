/**
 * A map ping is silent: it draws its burst and plays no SFX. The developer removed the chime
 * (2026-10-03) because it drove the whole table to mute SFX every session; every other cue stays.
 *
 * A source pin, for the same reason `lib/sfx/gesturePrime.pin.test.ts` gives: rendering
 * `useBoardSync` needs a DOM and a live board handle, and the property is "no sound call sits in
 * the ping path", which a source read answers directly. Each matcher is shown firing on a
 * positive fixture so a formatting change can't turn this green while measuring nothing.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const BOARD_SYNC = stripComments(readFileSync(join(import.meta.dir, "useBoardSync.ts"), "utf8"));
const SFX_ENGINE = stripComments(readFileSync(join(import.meta.dir, "../../../lib/sfx/SfxEngine.ts"), "utf8"));

const ADD_PING = /\.addPing\s*\(/;
const ANY_SFX_CALL = /\bsfxEngine\s*\.\s*\w+\s*\(/;
const PING_METHOD = /^\s+ping\s*\(\s*\)\s*:\s*void\s*\{/m;

/** The `useEffect(...)` block that contains `needle`, by paren matching from its `useEffect(`. */
function effectContaining(source: string, needle: RegExp): string {
  const hit = source.search(needle);
  if (hit < 0) throw new Error(`no match for ${needle}`);
  const start = source.lastIndexOf("useEffect(", hit);
  let depth = 0;
  for (let i = start + "useEffect".length; i < source.length; i++) {
    if (source[i] === "(") depth++;
    else if (source[i] === ")" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error("unbalanced useEffect");
}

describe("map ping plays no sound", () => {
  it("controls: the matchers fire on a sounding ping effect", () => {
    const sounding = "useEffect(() => { h.addPing(at, by); sfxEngine.ping(); }, [a]);";
    expect(ANY_SFX_CALL.test(effectContaining(sounding, ADD_PING))).toBe(true);
    expect(PING_METHOD.test("class X {\n  ping(): void {\n  }\n}")).toBe(true);
  });

  it("the received-ping effect draws the ping and calls no sfxEngine method", () => {
    const effect = effectContaining(BOARD_SYNC, ADD_PING);
    expect(ADD_PING.test(effect)).toBe(true);
    expect(ANY_SFX_CALL.test(effect)).toBe(false);
  });

  it("SfxEngine has no ping trigger to call", () => {
    expect(PING_METHOD.test(SFX_ENGINE)).toBe(false);
  });
});
