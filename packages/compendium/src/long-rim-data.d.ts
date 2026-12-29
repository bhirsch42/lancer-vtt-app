/**
 * `@massif/long-rim-data` ships no type declarations. Like `@massif/lancer-data`
 * it is a CommonJS module whose default export is one object of per-type arrays
 * (`frames`, `weapons`, …) plus an `lcp_manifest`. We validate the data at
 * runtime with zod (see schemas.ts); the static type here is intentionally loose.
 */
declare module "@massif/long-rim-data" {
  const data: Record<string, unknown>;
  export default data;
}
