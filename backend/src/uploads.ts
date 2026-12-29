/**
 * Generic file-upload/serve helpers. Local-disk-backed
 * (no S3/CDN): a file lands at `<world>/uploads/<category>/<id>.<ext>`, where `<world>` is
 * {@link resolveWorldDir}'s result (`backend/src/boot.ts`, read-only reuse — never a
 * hardcoded/`cwd` path). `category` and `id` are caller-chosen tokens (e.g.
 * `pilot-portraits` / a pilot id) — this module has no opinion on what they mean, so it
 * stays a reusable service rather than baking in one consumer.
 *
 * The stored extension is **server-derived from the upload's declared content type**, never
 * a client-supplied filename extension — this is the load-bearing validation choice (see
 * `extensionForContentType`): it prevents a client from writing e.g. `evil.html` to disk by
 * lying about a `.png` name, and keeps the GET route's `Content-Type` trustworthy (it's
 * looked up from the same extension the file was stored under, not re-sniffed).
 */
import { join, dirname } from "node:path";
import { mkdir } from "node:fs/promises";
import type { Hono } from "hono";
import { MAX_UPLOAD_BYTES, UPLOADS_PATH, type UploadResponse } from "@lancer-vtt/shared";

/** The library-name charset: a hand-typeable token that's also a safe path segment (mirrors `scenes.ts`'s `SAFE_SCENE_NAME`, minus space/dot — a category/id is a single path segment, not a display name). */
const SAFE_UPLOAD_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Whether `segment` is a valid upload `category` or `id` — a safe single path-segment token (no `.`/`/`/`\`, no traversal). */
export function isSafeUploadSegment(segment: string): boolean {
  if (segment.length === 0 || segment.length > 100) return false;
  return SAFE_UPLOAD_SEGMENT.test(segment);
}

/** The allowed upload types: image content-type → the extension it's stored under. */
const EXT_BY_CONTENT_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** The reverse map (extension → `Content-Type`) the GET route serves with. `jpg`/`jpeg` both resolve — a stored file is always the canonical `jpg` (see `extensionForContentType`), but the GET route accepts either spelling in the URL. */
const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/** Map an upload's declared MIME type to the extension it's stored under, or `undefined` if it's not one of the allowed types (png/jpg/jpeg/webp only). Case-insensitive; ignores a `; charset=` suffix if present. */
export function extensionForContentType(contentType: string): string | undefined {
  const bare = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return EXT_BY_CONTENT_TYPE[bare];
}

/** Map a stored/requested extension to its `Content-Type`, or `undefined` if it's not a supported extension. Case-insensitive. */
export function contentTypeForExtension(ext: string): string | undefined {
  return CONTENT_TYPE_BY_EXT[ext.toLowerCase()];
}

/** The directory a category's uploads live in: `<world>/uploads/<category>/`. */
export function uploadCategoryDir(worldDir: string, category: string): string {
  return join(worldDir, "uploads", category);
}

/** One upload's identity: which category/id/extension it's stored under (world dir is passed alongside, not part of the identity). */
export type UploadRef = {
  category: string;
  id: string;
  ext: string;
}

/** The full on-disk path for one upload: `<world>/uploads/<category>/<id>.<ext>`. */
export function uploadFilePath(worldDir: string, ref: UploadRef): string {
  return join(uploadCategoryDir(worldDir, ref.category), `${ref.id}.${ref.ext}`);
}

/** Split a GET route's `<id>.<ext>` filename param into its parts, or `undefined` if it has no extension. Splits on the *last* dot, so an id itself may not contain one (upload ids are {@link isSafeUploadSegment}-validated, which already excludes dots). */
export function splitStoredFilename(filename: string): { id: string; ext: string } | undefined {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0 || dot === filename.length - 1) return undefined;
  return { id: filename.slice(0, dot), ext: filename.slice(dot + 1) };
}

/** Write `bytes` to `<world>/uploads/<category>/<id>.<ext>`, creating the category dir if needed. Re-uploading the same category/id overwrites (no versioning). */
export async function writeUpload(worldDir: string, ref: UploadRef, bytes: ArrayBuffer): Promise<void> {
  const path = uploadFilePath(worldDir, ref);
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, bytes);
}

/**
 * What the GET route sends as `Cache-Control`.
 *
 * **Why it is cached at all.** Without this the route sends `Content-Type` and nothing else — no
 * freshness directive *and* no validator — so there is no basis for heuristic freshness (RFC 9111
 * §4.2.2 derives it from `Last-Modified`) and no conditional revalidation either. Every display of
 * a portrait is then a full re-download, and the client's background art precache cannot warm one
 * at all.
 *
 * **Why a day and NOT `immutable`, even though these bytes are content-addressed by the client.**
 * The client appends a `?v=` token when it stores an upload's URL (`frontend/src/lib/api.ts`), so a
 * re-upload changes the URL and the common case is never stale. But URLs *already stored* in a live
 * world carry no token, and re-uploading overwrites in place at the same path — `immutable` would
 * strand a replaced portrait in every player's browser permanently. A day keeps a bounded self-heal
 * for those. (The repo's no-backward-compat default doesn't rescue us here: world folders are
 * durable, unlike the dev worlds that rule assumes.)
 *
 * **Do NOT "harmonize" this with `/frames/*`'s identical-looking day.** They match by coincidence,
 * not by principle: vendored frame art never changes under a stable URL, so its TTL is a pure
 * staleness-vs-revalidation tradeoff. An upload's bytes *do* change under a stable URL — that is
 * the feature — which is why this side needs the version token and that side doesn't.
 */
export const UPLOAD_CACHE_CONTROL = "public, max-age=86400";

/**
 * Mount the **generic file-upload/serve** REST endpoints on `app`, backed by `worldDir`.
 * Extracted into a mountable so both the production server
 * (`index.ts`, real `WORLD_DIR`) and the browser-e2e harness (a temp dir) register the
 * SAME routes — the alternative was a hand-copied duplicate in the harness that could drift.
 *
 *   POST `${UPLOADS_PATH}/:category/:id`   → save; `multipart/form-data`, field `file`. Server
 *                                            derives `<ext>` from the declared content type
 *                                            (never a client filename) — png/jpg/jpeg/webp,
 *                                            5 MB cap. Same category/id overwrites in place.
 *                                            → 201 {@link UploadResponse} / 400 / 413 / 415.
 *   GET  `${UPLOADS_PATH}/:category/:filename` → serve the bytes with the matching
 *                                            `Content-Type` → 200 binary / 400 / 404 / 415.
 *
 * No auth: uploads are public assets (portrait images, not secrets). This is the app's first
 * binary-serving HTTP route — no static middleware exists, so the GET builds the response by hand.
 */
export function mountUploads(app: Hono, worldDir: string): void {
  app.post(`${UPLOADS_PATH}/:category/:id`, async (c) => {
    const category = c.req.param("category");
    const id = c.req.param("id");
    if (!isSafeUploadSegment(category) || !isSafeUploadSegment(id)) {
      return c.json({ error: "upload: category and id must be a safe token (letters/digits/dash/underscore, no slashes)" }, 400);
    }
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      return c.json({ error: "upload: malformed multipart/form-data body" }, 400);
    }
    const file = form.get("file");
    if (!(file instanceof File)) {
      return c.json({ error: "upload: missing 'file' field (multipart/form-data)" }, 400);
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return c.json({ error: `upload: file too large (${file.size} bytes, max ${MAX_UPLOAD_BYTES})` }, 413);
    }
    const ext = extensionForContentType(file.type);
    if (ext === undefined) {
      return c.json({ error: `upload: unsupported content type "${file.type}" (allowed: png, jpg, jpeg, webp)` }, 415);
    }
    const bytes = await file.arrayBuffer();
    await writeUpload(worldDir, { category, id, ext }, bytes);
    const payload: UploadResponse = { ok: true, category, id, ext, path: `${category}/${id}.${ext}` };
    return c.json(payload, 201);
  });

  app.get(`${UPLOADS_PATH}/:category/:filename`, async (c) => {
    const category = c.req.param("category");
    const filename = c.req.param("filename");
    const split = splitStoredFilename(filename);
    if (!isSafeUploadSegment(category) || split === undefined || !isSafeUploadSegment(split.id)) {
      return c.json({ error: "upload: invalid category or filename" }, 400);
    }
    const contentType = contentTypeForExtension(split.ext);
    if (contentType === undefined) {
      return c.json({ error: `upload: unsupported extension ".${split.ext}"` }, 415);
    }
    const path = uploadFilePath(worldDir, { category, id: split.id, ext: split.ext });
    const bunFile = Bun.file(path);
    if (!(await bunFile.exists())) return c.json({ error: `no upload at "${category}/${filename}"` }, 404);
    return new Response(bunFile, { headers: { "Content-Type": contentType, "Cache-Control": UPLOAD_CACHE_CONTROL } });
  });
}
