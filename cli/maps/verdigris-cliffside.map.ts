/**
 * **THE CREVASSE RIM**: the jungle at the edge of the crevasse the Prince's foundry sits in
 * (session 4, tier 1). First built as a forest against a cliff in `projects/session-4-maps.md`;
 * rebuilt the same day in `projects/rim-rebuild.md`. Developer's brief, verbatim: "completely
 * rebuild the forest / cliffside map to instead be against the edge of the crevasse that the other
 * map is at the bottom of". The encounter id stays `verdigris-cliffside`.
 *
 * Fiction (campaign `sessions/session-04-plan.md`): Shai has landed at the rim with Aurelio in his
 * mech's fist. The foundry is far below, deep in the crack, and a cargo lift is the only link:
 * Aurelio's retrieval team, and later Kit's freshly printed mech, ride it up. The team wins by
 * getting Shai or Aurelio onto it and down. Verdigris is thick prehistoric forest where nothing
 * decomposes, so the standing dead still stand.
 *
 * The board (40×30, ground: forest floor):
 *
 * - **The crevasse** (north): `chasm`. Walkers can't enter it; flyers cross it, and sight crosses
 *   it. It is deep: a mech that goes over the edge falls (`TABLE-KIT.md` has the table rule). The
 *   rim is ragged, and much of the lip is scree.
 * - **The lift head** ({@link LIFT}, the `lift-head` room): the cargo lift's deck, cantilevered
 *   over the drop, with an apron back to the rim. A guide tower (`bulkhead`) stands at each corner
 *   and the winch (`cable-snarl`) sits east of the apron. Its bottom is `lift-platform` on
 *   `prince-foundry`.
 * - **The prow** ({@link PROW}): a rock tongue jutting into the crevasse just west of the lift,
 *   reached by a two-wide neck. The high point: a Sniper there sees the clearing, the lift and the
 *   drop, and has a boulder (`rockfall-prow`) for hard cover. Drop on three sides.
 * - **The landing** ({@link LANDING}): the clearing at the rim where Shai's Ace set down, its
 *   south side ringed by trunks his landing blew flat (`fallen-trunk-1..3`).
 * - **The split** (west): a side crack running south from the crevasse, bridged by a fallen trunk
 *   (`log-bridge`). Destroy the trunk and the crack is open.
 * - **The dead row** (east, along the lip): standing dead (`standing-dead-row-*`) and rockfall
 *   (`rockfall-*`) between the rim and the forest.
 * - **The forest** (south half): great trees, standing dead, pillar trees, horsetail stands and
 *   undergrowth. The party comes in through this.
 *
 * No units and no sitrep: the GM places both sides.
 *
 *   bun cli/maps/verdigris-cliffside.map.ts       # print the plan as JSON
 */
import type { MapAssetId } from "@lancer-vtt/domain";
import { MapBuilder, type MapPlan, noise, rng } from "./mapPlan";

const W = 40;
const H = 30;
const SEED = 5114;

/** The lift head: the cargo lift's deck, `[x, y, w, h]`, cantilevered over the drop. Its bottom is `lift-platform` on `prince-foundry`. */
export const LIFT = [27, 3, 5, 5] as [number, number, number, number];
/** The prow: a rock tongue into the crevasse, its head at y 2–4 and its neck down to the rim. */
export const PROW = { head: [19, 2, 5, 3] as [number, number, number, number], neck: { x0: 21, x1: 22 } };
/** The landing clearing, kept open. */
export const LANDING = [11, 8, 11, 7] as [number, number, number, number];

/** The rim: the first land row at column x. */
function rimY(x: number): number {
  return Math.round(7.2 + 2.2 * (noise([x, 0], { scale: 5, seed: SEED }) - 0.5) + 0.9 * (noise([x, 1], { scale: 1.7, seed: SEED + 1 }) - 0.5));
}

export function verdigrisCliffside(): MapPlan {
  const m = new MapBuilder(W, H);
  const r = rng(SEED);
  const inRect = (x: number, y: number, [x0, y0, w, h]: [number, number, number, number]) => x >= x0 && x < x0 + w && y >= y0 && y < y0 + h;

  // ── Set pieces that sit over a drop go down first: paint never covers a claimed cell. ──
  // The split: a side crack south from the crevasse at x 8–9, with a trunk bridging it.
  const splitX = (y: number) => 8 + Math.round(1.4 * (noise([0, y], { scale: 3, seed: SEED + 2 }) - 0.5));
  const splitEnd = 17;
  m.place({ id: "log-bridge", assetId: "fallen-trunk", at: [6, 13], sections: 6, axis: "h" });

  // ── The crevasse. ──
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < rimY(x); y++) m.set(x, y, "chasm");
  }
  // The split's crack, narrowing to nothing at its south end.
  for (let y = 0; y < splitEnd; y++) {
    const w = y < splitEnd - 3 ? 2 : 1;
    for (let k = 0; k < w; k++) m.set(splitX(y) + k, y, "chasm");
  }

  // ── The prow: rock underfoot, scattered stone for soft cover, one boulder for hard cover. ──
  for (let x = PROW.head[0]; x < PROW.head[0] + PROW.head[2]; x++)
    for (let y = PROW.head[1]; y < PROW.head[1] + PROW.head[3]; y++) {
      const corner = (x === PROW.head[0] || x === PROW.head[0] + PROW.head[2] - 1) && y === PROW.head[1];
      m.set(x, y, corner ? "chasm" : "scattered-rocks");
    }
  for (let x = PROW.neck.x0; x <= PROW.neck.x1; x++) for (let y = PROW.head[1] + PROW.head[3]; y < rimY(x); y++) m.set(x, y, "scree");
  m.place({ id: "rockfall-prow", assetId: "rockfall", at: [20, 3] });

  // ── The lift head: the deck over the drop, an apron back to the rim, a guide tower at each corner, the winch. ──
  const [lx, ly, lw, lh] = LIFT;
  m.rect(LIFT, "open-ground");
  for (let x = lx; x < lx + lw; x++) for (let y = ly + lh; y < rimY(x); y++) m.set(x, y, "open-ground");
  for (const [x, y] of [
    [lx - 1, ly - 1],
    [lx + lw, ly - 1],
    [lx - 1, ly + lh],
    [lx + lw, ly + lh],
  ] as const)
    m.set(x, y, "bulkhead");
  m.rect([lx + lw + 1, ly + lh, 2, 2], "cable-snarl");

  // ── The lip: where the rim meets the drop, much of it is crumbling scree. ──
  for (let x = 0; x < W; x++) {
    const y = rimY(x);
    if (x >= lx - 1 && x <= lx + lw) continue;
    if (m.get(x, y) === undefined && noise([x, y], { scale: 1.8, seed: SEED + 4 }) > 0.42) m.set(x, y, "scree");
  }
  for (let y = 0; y < splitEnd; y++)
    for (const x of [splitX(y) - 1, splitX(y) + 2])
      if (m.get(x, y) === undefined && noise([x, y], { scale: 1.8, seed: SEED + 5 }) > 0.55) m.set(x, y, "scree");

  // ── The dead row and the rockfall along the east rim. ──
  const hand: [string, MapAssetId, number, number][] = [
    ["standing-dead-row-1", "standing-dead", 31, 11],
    ["standing-dead-row-2", "standing-dead", 37, 10],
    ["rockfall-1", "rockfall", 26, 10],
    ["rockfall-2", "rockfall", 34, 13],
    ["rockfall-3", "rockfall", 2, 9],
    ["rockfall-4", "rockfall", 23, 13],
    ["seal-tree-row", "seal-tree", 28, 14],
  ];
  for (const [id, assetId, x, y] of hand) m.place({ id, assetId, at: [x, y] });

  // ── The landing: the trunks Shai's landing blew flat ring its south side. ──
  m.place({ id: "fallen-trunk-1", assetId: "fallen-trunk", at: [11, 16], sections: 4, axis: "h" });
  m.place({ id: "fallen-trunk-2", assetId: "fallen-trunk", at: [17, 17], sections: 4, axis: "h" });
  m.place({ id: "fallen-trunk-3", assetId: "fallen-trunk", at: [22, 15], sections: 3, axis: "v" });

  // ── The forest: hand-placed giants, roots around them, then the rest scattered where they fit. ──
  const giants: [MapAssetId, number, number][] = [
    ["scale-tree", 4, 19],
    ["standing-dead", 13, 22],
    ["scale-tree", 21, 24],
    ["standing-dead", 28, 19],
    ["scale-tree", 35, 21],
    ["standing-dead", 4, 27],
    ["scale-tree", 30, 27],
    ["standing-dead", 16, 28],
  ];
  giants.forEach(([assetId, x, y], k) => m.place({ id: `${assetId}-${k + 1}`, assetId, at: [x, y] }));
  for (const [, x, y] of giants)
    for (let dx = -2; dx <= 2; dx++)
      for (let dy = -2; dy <= 2; dy++)
        if (Math.max(Math.abs(dx), Math.abs(dy)) === 2 && noise([x + dx, y + dy], { scale: 1.5, seed: SEED + 6 }) > 0.5) m.setIfOpen(x + dx, y + dy, "tangled-roots");

  const scatter = ({ assetId, n, yMin, gap }: { assetId: MapAssetId; n: number; yMin: number; gap: number }) => {
    let placed = 0;
    for (let tries = 0; placed < n && tries < 600; tries++) {
      const at: [number, number] = [Math.floor(r() * W), yMin + Math.floor(r() * (H - yMin))];
      if (inRect(at[0], at[1], [LANDING[0] - 1, LANDING[1] - 1, LANDING[2] + 2, LANDING[3] + 3])) continue;
      if (m.tryPlace({ id: `${assetId}-s${placed + 1}`, assetId, at }, gap)) placed++;
    }
  };
  scatter({ assetId: "seal-tree", n: 10, yMin: 12, gap: 1 });
  scatter({ assetId: "horsetail-stand", n: 6, yMin: 11, gap: 1 });

  // Undergrowth, thickening with distance from the rim.
  for (let x = 0; x < W; x++)
    for (let y = 0; y < H; y++) {
      const rim = rimY(x);
      if (y < rim + 1) continue;
      const deep = Math.min(1, (y - rim - 1) / 9);
      const veg = noise([x, y], { scale: 3.2, seed: SEED + 7 });
      const dead = noise([x, y], { scale: 4.5, seed: SEED + 8 });
      if (veg > 0.76 - deep * 0.08) m.setIfOpen(x, y, "thick-brush");
      else if (dead > 0.72) m.setIfOpen(x, y, "dead-growth");
      else if (veg > 0.6) m.setIfOpen(x, y, "scrub");
      else if (dead < 0.12 && deep > 0.5) m.setIfOpen(x, y, "deadfall");
    }

  // The landing: clear it, bar the lip scree, with a little stone the landing threw up.
  for (let x = LANDING[0]; x < LANDING[0] + LANDING[2]; x++)
    for (let y = Math.max(LANDING[1], rimY(x) + 1); y < LANDING[1] + LANDING[3]; y++) {
      const t = m.get(x, y);
      if (t === "chasm" || t === "rock-outcrop") continue;
      m.set(x, y, noise([x, y], { scale: 1.3, seed: SEED + 9 }) > 0.8 ? "scattered-rocks" : "open-ground");
    }

  return m.plan({ id: "verdigris-cliffside", ground: "forest-floor", rooms: [{ id: "lift-head", name: "Cargo lift", rects: [LIFT] }] });
}

if (import.meta.main) console.log(JSON.stringify(verdigrisCliffside(), null, 1));
