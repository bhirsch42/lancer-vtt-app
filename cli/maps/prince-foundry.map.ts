/**
 * **THE PRINCE'S FOUNDRY**: the secret mech works in a crevasse under the Verdigris forest
 * (session 4). First built in `projects/session-4-maps.md`; rebuilt the same day in
 * `projects/foundry-rebuild.md`. Developer's brief, verbatim: "completely rebuild the foundry map-
 * center it around a big reactor centerpiece, and have two big mech printers and two small ones.
 * The big ones have the brothers' mechs in them, and if they are unoccupied, they can produce one
 * grunt each round (we won't code that up, they'll be gm-adjudicated over the cli)"
 *
 * Fiction (campaign `sessions/session-04-plan.md`): the Prince has mined and built mechs here for
 * years. Sterling's Everest was printed here. The foundry lies far below the jungle at the
 * crevasse's rim (`verdigris-cliffside`), so nothing walks in from the side: everything arrives
 * from above (developer, 2026-10-14). The slit of sky is overhead; the walls still block flight.
 *
 * The board (44×30, ground: deck), closed on every side:
 *
 * - **The cargo lift** (`lift-platform`, a room over cells x 4–8, y 13–17): the bottom of the lift
 *   from the rim (whose top is `lift-head` on `verdigris-cliffside`). Four guide towers (bulkhead)
 *   stand at its corners. Aurelio's people bring the hostage down here, the party can ride it, and
 *   the Everest rides it up. Two rockfall boulders cover it.
 * - **The drop point** (`drop-point`, a room over cells x 36–38, y 13–16): rubble under the open
 *   crack at the east end, where a party can rappel or drop in.
 * - **The rock walls**: `rock-wall` all round, which blocks flight.
 * - **The reactor** (centre, `reactor`, Size 5, cells x 20–24, y 13–17; 15 HP, Armor 1): blocks movement and
 *   sight; breached, it leaves a lava field. A cooling trench (`chasm`) rings it with four
 *   bridges at the compass points, and coolant has spilled (`acid-pool`: dangerous, energy) at
 *   the trench's corners.
 * - **The big printers** (Size 4, east half): `printer-cataphract` north (x 31–34, y 6–9), with
 *   Aurelio's Cataphract on its bed, and `printer-everest` south (x 31–34, y 20–23), with
 *   Sterling's Everest. Each prints toward the reactor, onto an apron: the north one's at
 *   (32,10), the south one's at (32,19). Grunts spawn there (`TABLE-KIT.md`).
 * - **The small printers** (Size 2, west half): `printer-small-north` (x 12–13, y 7–8) and
 *   `printer-small-south` (x 12–13, y 21–22).
 * - **Power cable** (`cable-snarl`) runs from the reactor's bridges to each printer: the lanes
 *   are slow, soft-cover ground. Cargo, crates and ore carts give hard cover between.
 *
 * No units and no sitrep: the encounter is the ground and the set pieces.
 *
 *   bun cli/maps/prince-foundry.map.ts            # print the plan as JSON
 */
import { MapBuilder, type MapPlan, noise } from "./mapPlan";

const W = 44;
const H = 30;
const SEED = 4402;

/** The reactor's centre cell, and the cooling trench's radius around it. */
const CX = 22;
const CY = 15;
const TRENCH = 5;

export function princeFoundry(): MapPlan {
  const m = new MapBuilder(W, H);

  // ── The crevasse walls: a ragged band top and bottom, bulging into chambers mid-board. ──
  const bulge = (x: number) => 1.6 * Math.exp(-(((x - 22) / 10) ** 2));
  const northEdge = (x: number) => Math.round(4 + 2.4 * noise([x, 0], { scale: 5, seed: SEED }) - bulge(x));
  const southEdge = (x: number) => Math.round(H - 5 - 2.4 * noise([x, 9], { scale: 5, seed: SEED }) + bulge(x));
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < northEdge(x); y++) m.set(x, y, "rock-wall");
    for (let y = southEdge(x) + 1; y < H; y++) m.set(x, y, "rock-wall");
  }
  // The end walls: the crack pinches shut east and west.
  for (let y = 0; y < H; y++) {
    for (let x = 40; x < W; x++) m.set(x, y, "rock-wall");
    for (let x = 0; x < 2; x++) m.set(x, y, "rock-wall");
  }
  for (let x = 37; x < 40; x++)
    for (let y = 0; y < H; y++) if (noise([x, y], { scale: 2, seed: SEED + 11 }) > 0.5 + (x - 37) * -0.12 && (y < 11 || y > 18)) m.set(x, y, "rock-wall");
  for (let x = 2; x < 4; x++)
    for (let y = 0; y < H; y++) if (noise([x, y], { scale: 2, seed: SEED + 13 }) > 0.62 - (3 - x) * 0.12 && (y < 11 || y > 19)) m.set(x, y, "rock-wall");
  // Spurs of rock jutting from the walls.
  for (const [x, y, w, h] of [
    [8, 5, 2, 2],
    [26, 4, 2, 1],
    [27, 25, 2, 1],
    [9, 23, 2, 2],
  ] as const)
    m.rect([x, y, w, h], "rock-outcrop");
  // Rubble at the foot of the walls.
  for (let x = 0; x < 38; x++) {
    if (noise([x, 3], { scale: 3, seed: SEED + 1 }) > 0.55) m.setIfOpen(x, northEdge(x), "scree");
    if (noise([x, 7], { scale: 3, seed: SEED + 2 }) > 0.55) m.setIfOpen(x, southEdge(x), "scree");
  }

  // ── The cargo lift: a clear platform with a guide tower at each corner. ──
  const LIFT = [4, 13, 5, 5] as const;
  m.rect([...LIFT], "open-ground");
  for (const [x, y] of [
    [LIFT[0] - 1, LIFT[1] - 1],
    [LIFT[0] + LIFT[2], LIFT[1] - 1],
    [LIFT[0] - 1, LIFT[1] + LIFT[3]],
    [LIFT[0] + LIFT[2], LIFT[1] + LIFT[3]],
  ] as const)
    m.set(x, y, "bulkhead");
  m.rect([LIFT[0] - 1, LIFT[1] + 1, 1, 3], "cable-snarl");
  m.place({ id: "rockfall-north", assetId: "rockfall", at: [6, 9] });
  m.place({ id: "rockfall-south", assetId: "rockfall", at: [6, 20] });

  // ── The reactor and its cooling trench, bridged at the four compass points. ──
  for (let x = CX - TRENCH - 1; x <= CX + TRENCH + 1; x++)
    for (let y = CY - TRENCH - 1; y <= CY + TRENCH + 1; y++) {
      const d = Math.max(Math.abs(x - CX), Math.abs(y - CY));
      const bridge = Math.abs(x - CX) <= 1 || Math.abs(y - CY) <= 1;
      if (d === TRENCH && !bridge) m.set(x, y, "chasm");
      else if (d < TRENCH) m.set(x, y, "open-ground");
    }
  m.place({ id: "reactor", assetId: "reactor", at: [CX, CY] });
  // Coolant spilled at the trench's corners: dangerous ground just inside the ring.
  for (const [x, y] of [
    [CX - 4, CY - 4],
    [CX + 4, CY - 4],
    [CX - 4, CY + 4],
    [CX + 4, CY + 4],
  ] as const)
    m.set(x, y, "acid-pool");
  m.rect([CX - 4, CY - 3, 1, 1], "acid-pool");
  m.rect([CX + 3, CY + 4, 1, 1], "acid-pool");
  // Control consoles on the reactor floor: soft cover inside the ring.
  m.rect([CX - 1, CY - 4, 3, 1], "crates");
  m.rect([CX - 1, CY + 4, 3, 1], "crates");

  // ── The big printers (east), each printing toward the reactor onto an apron. ──
  m.place({ id: "printer-cataphract", assetId: "mech-printer-cataphract", at: [31, 6] });
  m.place({ id: "printer-everest", assetId: "mech-printer-everest", at: [31, 20] });
  m.rect([29, 6, 1, 3], "cargo-stacks");
  m.rect([29, 21, 1, 3], "cargo-stacks");
  m.rect([35, 7, 1, 2], "crates");
  m.rect([35, 21, 1, 2], "crates");

  // ── The small printers (west). ──
  m.place({ id: "printer-small-north", assetId: "mech-printer-small", at: [12, 7] });
  m.place({ id: "printer-small-south", assetId: "mech-printer-small", at: [12, 21] });
  m.rect([10, 8, 1, 1], "crates");
  m.rect([10, 21, 1, 1], "crates");

  // ── Power cable from the reactor's bridges out to each printer. ──
  const cable = (from: [number, number], to: [number, number]) => {
    const [x0, y0] = from;
    const [x1, y1] = to;
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) m.setIfOpen(x, y0, "cable-snarl");
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) m.setIfOpen(x1, y, "cable-snarl");
  };
  cable([CX, CY - TRENCH - 1], [30, 7]);
  cable([CX, CY + TRENCH + 1], [30, 22]);
  cable([CX - TRENCH - 1, CY - 1], [14, 8]);
  cable([CX - TRENCH - 1, CY + 1], [14, 21]);

  // ── Cover on the floor between: the west approach, the east approach, the flanks. ──
  m.rect([10, 13, 2, 1], "cargo-stacks");
  m.rect([10, 17, 1, 2], "crates");
  m.rect([14, 11, 1, 1], "crates");
  m.rect([14, 19, 1, 1], "crates");
  m.place({ id: "cart-west", assetId: "ore-cart", at: [11, 16] });
  m.place({ id: "cart-north", assetId: "ore-cart", at: [18, 6] });
  m.place({ id: "cart-south", assetId: "ore-cart", at: [26, 24] });
  m.place({ id: "cart-east", assetId: "ore-cart", at: [35, 12] });
  m.rect([33, 14, 2, 2], "cargo-stacks");
  m.rect([36, 17, 1, 1], "crates");
  m.blob({ at: [26, 7.5], r: 1.1, tile: "loose-debris", seed: SEED + 6 });
  m.blob({ at: [17, 23], r: 1.1, tile: "loose-debris", seed: SEED + 7 });
  // ── The drop point under the open crack: rubble and rope litter. ──
  const DROP = [36, 13, 3, 4] as const;
  m.rect([...DROP], "open-ground");
  m.blob({ at: [37, 14.5], r: 1.2, tile: "loose-debris", seed: SEED + 10, onlyOpen: false });

  return m.plan({
    id: "prince-foundry",
    ground: "deck",
    rooms: [
      { id: "lift-platform", name: "Cargo lift", rects: [[...LIFT]] },
      { id: "drop-point", name: "Drop point", rects: [[...DROP]] },
    ],
  });
}

if (import.meta.main) console.log(JSON.stringify(princeFoundry(), null, 1));
