/**
 * The permanent fence around the audio unlock: it stays armed at BOOT, and nobody "improves" it
 * by trying to create the `AudioContext` at boot instead.
 *
 * **Why a source pin and not a behavioural test** — stated plainly, because this is the weaker of
 * the two and the reader should know it. The property is about `main.tsx`'s boot sequence and
 * about `document`-level listeners installed by a module singleton. Exercising it for real needs
 * a DOM, and the only DOM this repo has is happy-DOM's `GlobalRegistrator`, whose `register()` is
 * process-wide and can poison a whole test shard — too much blast radius for this. The real
 * behavioural measurement lives in `SfxEngine.prime()`'s doc. What THIS file guards is the cheap
 * thing that drifts — someone deleting the boot call, reordering it after `installUiSfx()`, or
 * unwiring `synth.init` from the gesture binder — none of which any other test would notice.
 *
 * Every check below carries a control (the matcher is shown firing on a positive fixture AND
 * staying silent on the negative one), because a regex that quietly stops matching after a
 * formatting change would otherwise turn this whole file green while measuring nothing.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Strip `//` and block comments. Load-bearing, not tidiness: the boot call in `main.tsx` is
 * introduced by a comment that names `installUiSfx()` to explain the ordering, and an unstripped
 * search finds THAT mention first — so the ordering assertion below failed against a perfectly
 * correct tree. Same self-match trap `fonts.test.ts`'s header documents for its own needles.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const MAIN_TSX = stripComments(readFileSync(join(import.meta.dir, "../../main.tsx"), "utf8"));
const SFX_ENGINE = readFileSync(join(import.meta.dir, "SfxEngine.ts"), "utf8");
const SYNTH = readFileSync(join(import.meta.dir, "synth.ts"), "utf8");

const PRIME_CALL = /\bsfxEngine\s*\.\s*prime\s*\(\s*\)/;
const INSTALL_CALL = /\binstallUiSfx\s*\(/;

/** The body of a class method declared at two-space indent, by brace matching from its header. */
function methodBody(source: string, header: string): string {
  const start = source.indexOf(header);
  if (start === -1) throw new Error(`methodBody: header not found: ${header}`);
  let depth = 0;
  for (let i = start + header.length - 1; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`methodBody: unbalanced braces after: ${header}`);
}

describe("the audio unlock is armed at boot (boot-warmup Phase 4)", () => {
  it("the matchers discriminate — they fire on the real shape and stay silent on the near-miss", () => {
    expect(PRIME_CALL.test("sfxEngine.prime();")).toBe(true);
    expect(PRIME_CALL.test("// sfxEngine.primed = true;")).toBe(false);
    expect(INSTALL_CALL.test("installUiSfx();")).toBe(true);
    expect(INSTALL_CALL.test("installUiSfxLater;")).toBe(false);
    // The comment stripper is itself load-bearing for the ordering check — prove it works.
    expect(stripComments("// installUiSfx()\nsfxEngine.prime();").search(INSTALL_CALL)).toBe(-1);
    expect(stripComments("/* installUiSfx() */\nsfxEngine.prime();").search(INSTALL_CALL)).toBe(-1);
    expect(stripComments("installUiSfx();").search(INSTALL_CALL)).toBe(0);
  });

  it("main.tsx calls sfxEngine.prime() at boot", () => {
    expect(PRIME_CALL.test(MAIN_TSX)).toBe(true);
  });

  it("it primes BEFORE installUiSfx() — the unlock listener must precede the first click", () => {
    const primeAt = MAIN_TSX.search(PRIME_CALL);
    const installAt = MAIN_TSX.search(INSTALL_CALL);
    expect(primeAt).toBeGreaterThanOrEqual(0);
    expect(installAt).toBeGreaterThanOrEqual(0);
    expect(primeAt).toBeLessThan(installAt);
  });

  it("SfxEngine exposes prime() and it routes to synth.init — the only path that arms the binder", () => {
    const body = methodBody(SFX_ENGINE, "  prime(): void {");
    expect(body).toContain("this.ensureInit()");
    expect(methodBody(SFX_ENGINE, "  private ensureInit(): void {")).toContain("synth.init(");
  });

  it("synth.init() still arms the gesture binder", () => {
    expect(methodBody(SYNTH, "  init(options: SynthOptions = {}): void {")).toContain("this.bindGestureUnlock()");
  });

  it("synth.init() does NOT construct an AudioContext — boot-time creation is forbidden and futile", () => {
    // Autoplay policy gates `AudioContext` behind a user gesture, so a context built at boot
    // comes up suspended and stays that way. The construction must stay inside the gesture handler.
    const initBody = methodBody(SYNTH, "  init(options: SynthOptions = {}): void {");
    expect(initBody).not.toContain("new AudioContextCtor");
    expect(initBody).not.toContain("createContext");
    // Control: the construction really does live somewhere, so the absence above is meaningful.
    expect(SYNTH).toContain("new AudioContextCtor()");
    expect(methodBody(SYNTH, "  private bindGestureUnlock(): void {")).toContain("this.createContext()");
  });
});
