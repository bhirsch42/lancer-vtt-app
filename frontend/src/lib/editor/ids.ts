/**
 * Caller-minted ids for the editor kit. The reducer never generates ids (every
 * `create_*` command carries its own — see `commands.ts`), so the host mints them.
 * Shared here so the editing hosts and the harness all use one.
 */
export const uuid = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `id-${Math.random().toString(36).slice(2)}-${Date.now()}`;
