/**
 * Generic file-upload helper tests: the pure charset / content-type mapping helpers, plus a
 * real-disk write→read round-trip, plus the HTTP-layer branches (multipart parsing, status
 * codes) driven through a real `Hono` app.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { TOKEN_IMAGES_CATEGORY, UPLOADS_PATH, tokenImageUploadId } from "@lancer-vtt/shared";
import {
  isSafeUploadSegment,
  extensionForContentType,
  contentTypeForExtension,
  splitStoredFilename,
  uploadFilePath,
  writeUpload,
  mountUploads,
  UPLOAD_CACHE_CONTROL,
} from "./uploads";

describe("isSafeUploadSegment", () => {
  test("accepts letters/digits/dash/underscore tokens", () => {
    expect(isSafeUploadSegment("pilot-portraits")).toBe(true);
    expect(isSafeUploadSegment("p_1")).toBe(true);
    expect(isSafeUploadSegment("A1")).toBe(true);
  });

  test("rejects empty, path separators, traversal, and a leading non-alnum", () => {
    expect(isSafeUploadSegment("")).toBe(false);
    expect(isSafeUploadSegment("../escape")).toBe(false);
    expect(isSafeUploadSegment("a/b")).toBe(false);
    expect(isSafeUploadSegment("a\\b")).toBe(false);
    expect(isSafeUploadSegment("-leading-dash")).toBe(false);
    expect(isSafeUploadSegment(".hidden")).toBe(false);
  });
});

describe("extensionForContentType / contentTypeForExtension", () => {
  test("maps the allowed image types both ways", () => {
    expect(extensionForContentType("image/png")).toBe("png");
    expect(extensionForContentType("image/jpeg")).toBe("jpg");
    expect(extensionForContentType("image/webp")).toBe("webp");
    expect(contentTypeForExtension("png")).toBe("image/png");
    expect(contentTypeForExtension("jpg")).toBe("image/jpeg");
    expect(contentTypeForExtension("jpeg")).toBe("image/jpeg");
    expect(contentTypeForExtension("webp")).toBe("image/webp");
  });

  test("is case-insensitive and tolerates a charset suffix", () => {
    expect(extensionForContentType("IMAGE/PNG")).toBe("png");
    expect(extensionForContentType("image/png; charset=binary")).toBe("png");
    expect(contentTypeForExtension("PNG")).toBe("image/png");
  });

  test("rejects unsupported types/extensions", () => {
    expect(extensionForContentType("image/gif")).toBeUndefined();
    expect(extensionForContentType("text/html")).toBeUndefined();
    expect(contentTypeForExtension("gif")).toBeUndefined();
    expect(contentTypeForExtension("html")).toBeUndefined();
  });
});

describe("splitStoredFilename", () => {
  test("splits on the last dot", () => {
    expect(splitStoredFilename("test-id.png")).toEqual({ id: "test-id", ext: "png" });
    expect(splitStoredFilename("a.b.jpg")).toEqual({ id: "a.b", ext: "jpg" });
  });

  test("rejects a filename with no extension or a leading/trailing dot", () => {
    expect(splitStoredFilename("noext")).toBeUndefined();
    expect(splitStoredFilename(".png")).toBeUndefined();
    expect(splitStoredFilename("id.")).toBeUndefined();
  });
});

describe("writeUpload / uploadFilePath — real-disk round-trip", () => {
  test("writes to <world>/uploads/<category>/<id>.<ext> and reads back identical bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lvtt-uploads-"));
    try {
      const bytes = new Uint8Array([1, 2, 3, 4, 5]).buffer;
      await writeUpload(dir, { category: "pilot-portraits", id: "p1", ext: "png" }, bytes);
      const path = uploadFilePath(dir, { category: "pilot-portraits", id: "p1", ext: "png" });
      expect(path).toBe(join(dir, "uploads", "pilot-portraits", "p1.png"));
      const readBack = new Uint8Array(await Bun.file(path).arrayBuffer());
      expect([...readBack]).toEqual([1, 2, 3, 4, 5]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("re-uploading the same category/id overwrites (no versioning)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lvtt-uploads-"));
    try {
      await writeUpload(dir, { category: "c", id: "x", ext: "png" }, new Uint8Array([1]).buffer);
      await writeUpload(dir, { category: "c", id: "x", ext: "png" }, new Uint8Array([2, 2]).buffer);
      const path = uploadFilePath(dir, { category: "c", id: "x", ext: "png" });
      const readBack = new Uint8Array(await Bun.file(path).arrayBuffer());
      expect([...readBack]).toEqual([2, 2]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/**
 * The POST route's 415 rejection — the load-bearing defense of the whole upload rail (`shared/
 * src/index.ts`'s `ALLOWED_UPLOAD_CONTENT_TYPES` docstring: the server "rejects anything not in
 * this set with `415`").
 *
 * **The trap**: a raw non-multipart body 400s before ever reaching the content-type check,
 * because `c.req.formData()` throws first (`uploads.ts`'s POST handler catches that throw and
 * returns 400) — so a naive test posting a plain body would "pass" for the wrong reason (a 400,
 * not the 415 under test). This test builds a REAL `multipart/form-data` body (a `FormData` with
 * a `File` field, which `Hono`'s test `app.request` encodes with a real boundary) so it actually
 * reaches the `extensionForContentType` branch. Mounted on a fresh `Hono` app against a throwaway
 * temp dir (the `game-login.integration.test.ts` pattern) — no real server/port needed, since
 * Hono's `app.request` drives the handler directly.
 */
describe("mountUploads — POST route: unsupported content type", () => {
  test("a real multipart/form-data body with a disallowed type is rejected 415, not written to disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lvtt-uploads-415-"));
    try {
      const app = new Hono();
      mountUploads(app, dir);

      // Note: the filename's extension (not the declared `type`) is what the multipart encoder
      // ends up sending as the part's Content-Type here — a `.html` name still round-trips as
      // some disallowed type either way, so this stays a genuine 415-branch exercise; the
      // assertion below doesn't pin the exact rejected MIME type for that reason.
      const form = new FormData();
      form.set("file", new File([new Uint8Array([1, 2, 3])], "evil.html", { type: "text/plain" }));
      const res = await app.request(`${UPLOADS_PATH}/pilot-portraits/p1`, { method: "POST", body: form });

      expect(res.status).toBe(415);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain("unsupported content type");

      // Nothing landed on disk under any of the allowed extensions.
      for (const ext of ["png", "jpg", "jpeg", "webp"]) {
        const path = uploadFilePath(dir, { category: "pilot-portraits", id: "p1", ext });
        expect(await Bun.file(path).exists()).toBe(false);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/**
 * The GET route's **separate** 415 branch (`uploads.ts:141-143`, `contentTypeForExtension(split.ext)
 * === undefined`) — a **distinct** unsupported-extension rejection on the SERVE path, easy to
 * conflate with the POST route's unsupported-content-type 415 above since both discussions tend
 * to get shorthanded as "the content-type check." Requesting `/api/uploads/<category>/<id>.<ext>`
 * with an extension outside `CONTENT_TYPE_BY_EXT` (png/jpg/jpeg/webp) must 415 — even though
 * `splitStoredFilename`/`isSafeUploadSegment` both happily accept the filename shape, and even
 * before any disk check (no file needs to exist for this branch to fire — it precedes the
 * `bunFile.exists()` check). No file is written for this test, since GET has no write path.
 */
describe("mountUploads — GET route: unsupported extension", () => {
  test("requesting a filename with a disallowed extension is rejected 415, not 400/404", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lvtt-uploads-get415-"));
    try {
      const app = new Hono();
      mountUploads(app, dir);

      const res = await app.request(`${UPLOADS_PATH}/pilot-portraits/p1.txt`);

      expect(res.status).toBe(415);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain("unsupported extension");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/**
 * A positive control, in the same file as the two 415 pins above — deliberately, not
 * incidentally. A 415/404 assertion alone can't distinguish "the guard correctly rejected a bad
 * request" from "the endpoint is broken and refuses everything" — a refactor that snapped the
 * route entirely (wrong path mount, a thrown error before the guard, a swapped status code) could
 * leave both 415 tests green for the wrong reason. This drives the legitimate path end to end
 * through the SAME `mountUploads` app: POST a real PNG (multipart/form-data, matching the POST
 * 415 test's `FormData`/`File` pattern) → 201, then GET it back through the real route → 200
 * with the correct `Content-Type` and byte-identical body. That a real upload+serve round-trip
 * still works is what makes the refusal tests above mean "correctly rejected," not "broken."
 */
describe("mountUploads — positive control: a legitimate PNG upload round-trips", () => {
  test("POST a real PNG -> 201, then GET it back -> 200 with the correct Content-Type", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lvtt-uploads-roundtrip-"));
    try {
      const app = new Hono();
      mountUploads(app, dir);

      // A valid 1x1 transparent PNG — real bytes (mirrors the e2e flows' PNG_1x1 fixture), not a
      // stand-in, so this exercises the actual extensionForContentType("image/png") branch.
      const pngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      );

      const form = new FormData();
      form.set("file", new File([pngBytes], "portrait.png", { type: "image/png" }));
      const postRes = await app.request(`${UPLOADS_PATH}/mech-portraits/m1`, { method: "POST", body: form });

      expect(postRes.status).toBe(201);
      const postBody = (await postRes.json()) as { ok: true; path: string };
      expect(postBody.path).toBe("mech-portraits/m1.png");

      const getRes = await app.request(`${UPLOADS_PATH}/${postBody.path}`);
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get("content-type")).toBe("image/png");
      const servedBytes = new Uint8Array(await getRes.arrayBuffer());
      expect([...servedBytes]).toEqual([...pngBytes]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/**
 * Without a freshness directive or a validator on this route, a served portrait has no
 * heuristic-freshness basis (RFC 9111 §4.2.2 derives it from `Last-Modified`) and can't be
 * conditionally revalidated either: every display re-downloads the file, and the client's
 * background art precache can't warm one at all. This header is the server half; the client half
 * is the `?v=` token in `frontend/src/lib/api.ts` (pinned in `frontend/src/lib/api.test.ts`),
 * which is what lets a day-long TTL be safe on a path that overwrites in place.
 */
describe("mountUploads — GET route: the served file is cacheable", () => {
  test("a served upload carries Cache-Control: public, max-age=86400", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lvtt-uploads-cache-"));
    try {
      const app = new Hono();
      mountUploads(app, dir);
      const pngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      );
      await writeUpload(dir, { category: "pilot-portraits", id: "p1", ext: "png" }, new Uint8Array(pngBytes).buffer);

      const res = await app.request(`${UPLOADS_PATH}/pilot-portraits/p1.png`);

      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe(UPLOAD_CACHE_CONTROL);
      expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
      // NOT `immutable`: URLs already stored in a live world predate the `?v=` token, and this
      // path overwrites in place — an immutable pin would strand a replaced portrait forever.
      expect(res.headers.get("cache-control")).not.toContain("immutable");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a 404 for a missing upload is not cached as if it were the file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lvtt-uploads-cache-404-"));
    try {
      const app = new Hono();
      mountUploads(app, dir);
      const res = await app.request(`${UPLOADS_PATH}/pilot-portraits/nope.png`);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).not.toBe(UPLOAD_CACHE_CONTROL);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/**
 * `set_token_image` is undoable, so undoing a re-upload writes the earlier URL back onto the
 * combatant. That URL has to keep serving the earlier bytes, or clients disagree: the GM's cache
 * shows the old image while a player loading fresh gets the new one.
 */
describe("token images — a re-upload keeps the earlier file for undo", () => {
  test("after uploading B for the same unit, A's URL still serves A", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lvtt-uploads-token-undo-"));
    try {
      const app = new Hono();
      mountUploads(app, dir);
      const upload = async (bytes: string, version: string): Promise<string> => {
        const form = new FormData();
        form.set("file", new File([bytes], "t.png", { type: "image/png" }));
        const id = tokenImageUploadId("enc-1", "c.1", version);
        const res = await app.request(`${UPLOADS_PATH}/${TOKEN_IMAGES_CATEGORY}/${id}`, { method: "POST", body: form });
        expect(res.status).toBe(201);
        return `${UPLOADS_PATH}/${((await res.json()) as { path: string }).path}`;
      };

      const urlA = await upload("AAAA-bytes", "v1");
      const urlB = await upload("BBBB-bytes", "v2");

      // The URL undo restores is urlA; it must still resolve to A's bytes.
      expect(urlA).not.toBe(urlB);
      expect(await (await app.request(urlA)).text()).toBe("AAAA-bytes");
      expect(await (await app.request(urlB)).text()).toBe("BBBB-bytes");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the id keeps its version even when the unit part is trimmed to the 100-char cap", () => {
    const id = tokenImageUploadId("e".repeat(90), "c".repeat(90), "abc123");
    expect(id.length).toBeLessThanOrEqual(100);
    expect(id).toEndWith("--vabc123");
    expect(isSafeUploadSegment(id)).toBe(true);
  });
});
