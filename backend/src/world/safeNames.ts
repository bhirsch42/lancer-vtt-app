/**
 * **Safe world-folder name/id guards** — the one place the "this string is about to become
 * a filename stem under `<world>/`" rule lives.
 *
 * Two callers today, one rule. A scene-preset **name** doubles as a filename stem under
 * `<world>/scenes/`, and an encounter **id** doubles as one under `<world>/encounters/`
 * (`<id>.json` + `<id>.log`). Both must therefore be safe, hand-typeable tokens — no path
 * separators, no traversal, no surprises across filesystems. The allowed set is deliberately
 * narrow, matching the "plain, hand-editable world folder" bar: letters, digits, space, dash,
 * underscore, dot — but never a leading dot, `.` / `..`, or anything that could escape.
 *
 * **Why one module rather than two hand-rolled checks:** an unguarded stem is a write-anywhere
 * hole, not a cosmetic one. `node:path.join` **normalises** `..`, so an encounter id arriving
 * off the `encounter_join` wire frame and joined straight onto the encounters dir would let an
 * authenticated player write the snapshot and forward-log anywhere on disk. Keeping both guards
 * on one charset in one file is what stops the next filename-stem path from drifting into a
 * third variant.
 *
 * **The guards take `unknown`, not `string`, on purpose.** An encounter id arrives off the
 * websocket, where `decode()` is a bare `JSON.parse` with a type assertion — the declared
 * `string` is a compile-time claim the network never honoured. A `null`/number/object would
 * make a `string`-typed guard *throw* on `.length` (escaping the ws handler as an uncaught
 * error) rather than return `false`. Narrowing from `unknown` makes a malformed value an
 * ordinary rejection, which is the whole point of the gate.
 */

/** The shared charset: a hand-typeable token that is also a safe filename stem. */
const SAFE_STEM = /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/;

/** Whether `value` is a string safe to use as a filename stem inside the world folder. */
function isSafeStem(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > 100) return false;
  if (value === "." || value === "..") return false;
  if (value.includes("/") || value.includes("\\")) return false;
  return SAFE_STEM.test(value);
}

/** The shared human-facing message both asserts throw, named for whichever kind failed. */
function badStem(kind: string, value: unknown): Error {
  return new Error(
    `invalid ${kind} ${JSON.stringify(value)} — use letters, digits, space, dash, ` +
      `underscore or dot (must start with a letter or digit; no slashes)`,
  );
}

/** Whether `name` is a valid scene-preset name (a safe filename stem). */
export function isSafeSceneName(name: unknown): name is string {
  return isSafeStem(name);
}

/** Assert `name` is a valid scene-preset name, throwing a descriptive error otherwise. */
export function assertSafeSceneName(name: unknown): void {
  if (!isSafeSceneName(name)) throw badStem("scene name", name);
}

/**
 * Whether `id` is a valid encounter id (a safe filename stem). Every legitimate id in the
 * codebase satisfies this: the REST create endpoint mints a `crypto.randomUUID()`, and the
 * hand-picked ids used by the CLI scripts, fixtures and e2e flows are all `enc-*`-shaped.
 */
export function isSafeEncounterId(id: unknown): id is string {
  return isSafeStem(id);
}

/** Assert `id` is a valid encounter id, throwing a descriptive error otherwise. */
export function assertSafeEncounterId(id: unknown): void {
  if (!isSafeEncounterId(id)) throw badStem("encounter id", id);
}
