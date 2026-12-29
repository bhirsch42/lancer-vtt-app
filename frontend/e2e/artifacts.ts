/**
 * Portable screenshot/artifact destination for the E2E flows.
 *
 * {@link shotDir} resolves an `E2E_SHOT_DIR` override, else an OS-tmp `lancer-vtt-e2e` dir,
 * and creates it on demand so a `page.screenshot({ path })` never fails for a missing parent.
 * Never hardcode a machine-specific path here — the flows run on several boxes.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The directory this run writes flow screenshots into (created if absent). Override with `E2E_SHOT_DIR`. */
export function shotDir(): string {
  const dir = process.env.E2E_SHOT_DIR ?? join(tmpdir(), "lancer-vtt-e2e");
  mkdirSync(dir, { recursive: true });
  return dir;
}
