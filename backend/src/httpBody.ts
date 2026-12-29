/**
 * The **one** caught `c.req.json()` in the backend.
 *
 * Hono's body accessor throws on a malformed or absent JSON body, and every mutating route
 * has to answer that with a `400` rather than let it escape as a 500. Before this helper five
 * routes hand-rolled the identical guard (`POST /api/game/login` twice — the real one and the
 * test mount — plus `POST /api/world/encounters`, `PUT /api/world/scenes/:name` and
 * `POST /api/client-errors`), which is the same shape `CODE_STYLE.md` already forbids for
 * `JSON.parse` and `new URL`: wrap the throwing API once, at the boundary, never at the call
 * site. Found by the try/catch audit's Phase 3.1 as shared reason **R9**.
 *
 * Each route keeps its OWN `400` copy — the messages are route-specific on purpose ("login:
 * malformed JSON body" vs "scene save: malformed JSON body") and a caller reading the error
 * should be told which endpoint rejected it. So this returns a `Result` and the caller writes:
 *
 * ```ts
 * const body = await readJsonBody<CreateEncounterRequest>(c);
 * if (!body.ok) return c.json({ error: "encounter create: malformed JSON body" }, 400);
 * ```
 *
 * **`T` is an unchecked assertion**, exactly as the hand-rolled `(await c.req.json()) as T` was —
 * this validates that the body *parsed*, nothing about its shape. Every existing caller already
 * re-validates the fields it cares about (`typeof body?.name === "string"`, and so on) and must
 * keep doing so; several deliberately read through `body?.` because a bare `null` body parses.
 *
 * **Not folded in: `c.req.formData()`** (`uploads.ts`). It is a different accessor with a
 * different failure mode and a different `400` ("malformed multipart/form-data body"), and one
 * call site is not a pattern.
 */
import type { Context } from "hono";
import { err, ok, errorMessage, type Result } from "@lancer-vtt/shared";

export async function readJsonBody<T>(c: Context): Promise<Result<T>> {
  try {
    return ok((await c.req.json()) as T);
  } catch (thrown) {
    return err(errorMessage(thrown));
  }
}
