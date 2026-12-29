/**
 * The upload URL contract.
 *
 * Two things are pinned here, and the second is the load-bearing one:
 *
 *  1. A freshly-uploaded file's URL carries a `?v=` version token, so a re-upload (which
 *     overwrites in place at the SAME path) moves the URL and can't be served stale out of the
 *     day-long browser cache the server sends.
 *  2. **Nothing anywhere PARSES a stored image URL.** That is the precondition that makes (1)
 *     safe: the stored string is only ever dropped into an `<img src>`. If a caller ever starts
 *     splitting it, running it through `URL()`, or deriving a path from it, the query suffix
 *     silently becomes a bug — so the precondition is a test, not a comment.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { unwrap } from "@lancer-vtt/shared";
import { uploadMechImage, uploadPilotImage, uploadTokenImage } from "./api";

// ── 1. the version token ─────────────────────────────────────────────────────────

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Stub `fetch` with the shape the upload endpoint returns on success. */
function stubUploadOk(path: string): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ ok: true, category: "mech-portraits", id: "m1", ext: "png", path }), {
      status: 201,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

describe("upload URLs carry a version token", () => {
  it("appends ?v= to a pilot portrait URL", async () => {
    stubUploadOk("pilot-portraits/p1.png");
    const url = unwrap(await uploadPilotImage("p1", new File([new Uint8Array([1])], "a.png", { type: "image/png" })));
    expect(url).toStartWith("/api/uploads/pilot-portraits/p1.png?v=");
    expect(Number(url.split("?v=")[1])).toBeGreaterThan(0);
  });

  it("appends ?v= to a mech portrait URL", async () => {
    stubUploadOk("mech-portraits/m1.png");
    const url = unwrap(await uploadMechImage("m1", new File([new Uint8Array([1])], "a.png", { type: "image/png" })));
    expect(url).toStartWith("/api/uploads/mech-portraits/m1.png?v=");
  });

  it("posts a token image under token-images/<encounter>--<combatant> and versions the URL", async () => {
    let posted = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      posted = String(input);
      return new Response(JSON.stringify({ ok: true, category: "token-images", id: "enc-1--c_1", ext: "png", path: "token-images/enc-1--c_1.png" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const file = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
    const url = unwrap(await uploadTokenImage({ encounterId: "enc-1", combatantId: "c.1", file }));
    expect(posted).toMatch(/\/api\/uploads\/token-images\/enc-1--c_1--v[a-z0-9]+$/);
    expect(url).toStartWith("/api/uploads/token-images/enc-1--c_1.png?v=");
  });

  // Undoing a re-upload restores the earlier URL, so the earlier file must survive: each upload
  // for the same unit posts to its own id instead of overwriting one stable file.
  it("posts each token-image upload for the same unit to a new id", async () => {
    const posted: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      posted.push(String(input));
      return new Response(JSON.stringify({ ok: true, category: "token-images", id: "x", ext: "png", path: "token-images/x.png" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const file = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
    unwrap(await uploadTokenImage({ encounterId: "enc-1", combatantId: "c.1", file }));
    unwrap(await uploadTokenImage({ encounterId: "enc-1", combatantId: "c.1", file }));
    expect(posted).toHaveLength(2);
    expect(posted[0]).not.toBe(posted[1]);
  });

  it("keeps the server's own path intact ahead of the token", async () => {
    stubUploadOk("mech-portraits/m1.webp");
    const url = unwrap(await uploadMechImage("m1", new File([new Uint8Array([1])], "a.webp", { type: "image/webp" })));
    expect(url.split("?")[0]).toBe("/api/uploads/mech-portraits/m1.webp");
  });
});

// ── 1b. the upload failure path lands on the `Result` channel, not as a throw ─────

describe("a failed upload comes back as err(), never a throw", () => {
  it("surfaces the server's own error message", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "file too large (max 5 MB)" }), {
        status: 413,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const r = await uploadMechImage("m1", new File([new Uint8Array([1])], "a.png", { type: "image/png" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("file too large (max 5 MB)");
  });

  it("falls back to a status message when the error body carries no `error`", async () => {
    globalThis.fetch = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    const r = await uploadPilotImage("p1", new File([new Uint8Array([1])], "a.png", { type: "image/png" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("image upload failed: 500");
  });

  it("channels a network failure (a thrown `fetch`) as err, not a rejection", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const r = await uploadPilotImage("p1", new File([new Uint8Array([1])], "a.png", { type: "image/png" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("Failed to fetch");
  });
});

// ── 2. the precondition: nobody parses a stored image URL ─────────────────────────

/** Source roots that could hold a consumer of `PilotData.image` / `MechData.image`. */
const SOURCE_ROOTS = ["frontend/src", "backend/src", "cli/src", "packages", "shared/src"];

/** String operations that would break on a `?v=` suffix if applied to a stored image URL. */
const PARSE_CALLS = [".split(", ".replace(", ".replaceAll(", ".slice(", ".substring(", ".substr(", ".match(", "new URL(", "basename(", "extname(", ".endsWith(", ".startsWith("];

function sourceFiles(root: string): string[] {
  const abs = resolve(import.meta.dir, "../../..", root);
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist" || name === ".git") continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        walk(p);
        continue;
      }
      if (!/\.tsx?$/.test(name)) continue;
      if (/\.(test|spec)\.tsx?$/.test(name)) continue;
      if (/\.e2e\.ts$/.test(name)) continue;
      out.push(p);
    }
  };
  walk(abs);
  return out;
}

/** Lines that read a `.image` property, paired with their file/line for a useful failure. */
function imageReadSites(): { file: string; line: number; text: string }[] {
  const sites: { file: string; line: number; text: string }[] = [];
  for (const root of SOURCE_ROOTS) {
    for (const file of sourceFiles(root)) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((text, i) => {
        // Property reads only (`mech.image`, `pilot.image`) — not the `image:` type/field
        // declarations, and not a local variable that merely contains the word.
        if (!/\.image\b/.test(text)) return;
        if (text.trimStart().startsWith("*") || text.trimStart().startsWith("//")) return; // doc prose
        sites.push({ file, line: i + 1, text: text.trim() });
      });
    }
  }
  return sites;
}

const parseish = (text: string) => PARSE_CALLS.some((call) => text.includes(call));

describe("stored image URLs are never parsed (the ?v= safety precondition)", () => {
  const sites = imageReadSites();

  it("finds real `.image` read sites to check — otherwise this pin proves nothing", () => {
    // An absence assertion with an empty search set is a witness that cannot fail. Establish
    // the walk works and reaches the real consumers before trusting the assertion below.
    expect(sites.length).toBeGreaterThan(3);
    expect(sites.some((s) => s.file.includes("mechArt.ts"))).toBe(true);
  });

  it("the detector actually fires on a parsing line", () => {
    // The other half of the control: prove PARSE_CALLS discriminates, so a green result below
    // means "no parse sites" rather than "the detector never matches anything".
    expect(parseish('const id = mech.image.split("/").pop();')).toBe(true);
    expect(parseish("const u = new URL(pilot.image, location.origin);")).toBe(true);
    expect(parseish("{mech.image ? <AvatarImage src={mech.image} /> : null}")).toBe(false);
  });

  it("no site parses the stored URL", () => {
    const offenders = sites.filter((s) => parseish(s.text)).map((s) => `${s.file}:${s.line} — ${s.text}`);
    expect(offenders).toEqual([]);
  });
});
