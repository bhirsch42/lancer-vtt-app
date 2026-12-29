/**
 * Callsign generator — the weighty beat of pilot creation.
 *
 * Callsigns in Lancer are pilot handles: sharp, evocative, a little ominous.
 * Two-word "ADJECTIVE NOUN" handles in the genre's register, plus the
 * occasional bare single word. Purely cosmetic suggestion — the player can
 * always type their own.
 */

const ADJECTIVES = [
  "BLACK",
  "IRON",
  "PALE",
  "LAST",
  "DEAD",
  "RED",
  "COLD",
  "GHOST",
  "BROKEN",
  "FALLEN",
  "SILENT",
  "HOLLOW",
  "GILDED",
  "VIOLET",
  "RUST",
];

const NOUNS = [
  "JACKAL",
  "VESPER",
  "HALO",
  "RAMPART",
  "CINDER",
  "TALLY",
  "MIRROR",
  "ANCHOR",
  "VERDICT",
  "OMEN",
  "RELIC",
  "MARROW",
  "LANTERN",
  "SPIRE",
  "WIDOW",
];

const SOLO = ["NOMAD", "PARITY", "ZERO", "SUNDOWN", "OVERTURE", "KESTREL", "WARDEN", "FABLE"];

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

export function generateCallsign(): string {
  if (Math.random() < 0.25) return pick(SOLO);
  return `${pick(ADJECTIVES)} ${pick(NOUNS)}`;
}
