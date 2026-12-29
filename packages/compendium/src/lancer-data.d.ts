/**
 * `@massif/lancer-data` ships no type declarations. It is a CommonJS module
 * whose default export is the core book as one object of per-type arrays
 * (`frames`, `weapons`, …) plus metadata (`info`, etc.). We validate the data
 * at runtime with zod (see schemas.ts), so the static type here is intentionally
 * loose — the adapter in lancer-data.ts narrows it through `parsePack`.
 */
declare module "@massif/lancer-data" {
  const data: Record<string, unknown>;
  export default data;
}
