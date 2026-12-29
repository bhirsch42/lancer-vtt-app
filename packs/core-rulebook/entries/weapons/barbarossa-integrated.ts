import { onAttack, onHit, status, turnEnd, type OverlayEntry, type Predicate } from "@lancer-vtt/rules";

/**
 * Apocalypse Rail (`mw_barbarossa_integrated`): "This weapon has different profiles determined by
 * the current value of the APOCALYPSE DIE when you fire it. … After an attack with the Apocalypse
 * Rail, the Apocalypse Die resets to 4." The Charge Rail profiles' on-hit character riders: tier 1,
 * "characters become Shredded and Stunned until the end of their next turn on hit"; tier 2, "on hit
 * characters become Shredded and Impaired until the end of their next turn"; tier 3, none.
 *
 * A `select_profile` clause picks the Charge Rail profile off the `apocalypse_die` resource. Tiers 1
 * and 2 each have an on-hit clause gated on the die value that lands that tier's statuses. One
 * clause on the `after` phase resets the die to 4 once per attack, hit or miss, after every caught
 * target has resolved, as RAW's "after an attack" says. Listeners read the event loop's folded
 * state, so the reset has to come after the riders read the die (BC-033).
 *
 * Not modeled: the objects/terrain damage and the lingering soft-cover and burn clouds of each
 * profile.
 */
const dieIs = (value: number): Predicate => ({ op: "resource", who: "self", key: "apocalypse_die", cmp: "==", value });

const riders: [die: number, statuses: string[]][] = [
  [1, ["Shredded", "Stunned"]],
  [2, ["Shredded", "Impaired"]],
];

export default {
  id: "mw_barbarossa_integrated",
  effects: [
    {
      kind: "select",
      select: {
        op: "select_profile",
        fallback: "mw_barbarossa_integrated",
        resource: "apocalypse_die",
        who: "self",
        tiers: [3, 2, 1].map((at) => ({ at, profile: `mw_barbarossa_integrated__charge_rail_${at}` })),
      },
    },
    onAttack({ phase: "after" }, [{ op: "set_resource", target: "self", key: "apocalypse_die", val: 4 }]),
    ...riders.map(([die, statuses]) =>
      onHit(
        statuses.map((s) => status(s).add("target", turnEnd("target"))),
        { when: dieIs(die) },
      ),
    ),
  ],
} satisfies OverlayEntry;
