/**
 * POST a local image file to the world's generic upload service
 * (`POST /api/uploads/<category>/<id>`, `backend/src/uploads.ts`) and return the served URL,
 * stamped with a `?v=` token as every client stores it. Shared by `encounter token-image --file`
 * and `roster mech-image` / `roster pilot-image --file`.
 */
import { UPLOADS_PATH, err, ok, type Result, type UploadResponse } from "@lancer-vtt/shared";
import { restBaseFromWsUrl } from "./encounter-scene-verbs";

export type UploadImageArgs = {
  /** The ws URL the CLI is talking to; the REST origin is derived from it. */
  serverUrl: string;
  category: string;
  id: string;
  path: string;
};

export async function uploadImageFile(args: UploadImageArgs): Promise<Result<string, string>> {
  const { serverUrl, category, id, path } = args;
  const blob = Bun.file(path);
  if (!(await blob.exists())) return err(`no such file: ${path}`);
  const body = new FormData();
  body.set("file", blob);
  const res = await fetch(`${restBaseFromWsUrl(serverUrl)}${UPLOADS_PATH}/${category}/${id}`, { method: "POST", body });
  if (!res.ok) return err(`upload failed (${res.status}): ${await res.text()}`);
  const payload = (await res.json()) as UploadResponse;
  return ok(`${UPLOADS_PATH}/${payload.path}?v=${Date.now()}`);
}
