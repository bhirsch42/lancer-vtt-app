/**
 * Backend-side room-password crypto. The durable Game stores the room password as an
 * opaque argon2id digest (`GameState.passwordHash`); the Game room verifies a joining
 * client's plaintext against that hash here.
 *
 * **Hashing/verification is a driver concern, never the pure reducer**: the reducer
 * stays deterministic, so all crypto lives at the authority edge. This mirrors
 * `cli/src/game.ts`'s `hashPassword`/`verifyPassword` exactly (same `Bun.password`
 * argon2id), so a password set via the CLI verifies over the wire and vice versa. Kept
 * in the backend so the server has no dependency on the CLI package.
 */

export async function hashPassword(plaintext: string): Promise<string> {
  return Bun.password.hash(plaintext);
}

/** Verify a plaintext against a stored hash. `false` for a null/empty stored hash. */
export async function verifyPassword(plaintext: string, hash: string | null): Promise<boolean> {
  if (hash === null || hash === "") return false;
  return Bun.password.verify(plaintext, hash);
}
