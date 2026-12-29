import { status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Burrower (Monstrosity, optional mutation, Trait, Quick Action), Core p.325: "[rules text omitted]
 *
 *
 *
 *
 *  PRONE."
 *
 * The v3 fixture splits this into two Quick actions, Burrow and Emerge, and the spawn mints a
 * granted affordance for each (`:0`, `:1`). `gatherActions` selects `clauses[source.index]`, so
 * the two action clauses must stay in that order and must not be merged.
 * - Burrow plants the `Burrowed` marker and `Invisible`. The seed `Invisible` is real (50% miss
 *   chance, hide without cover).
 * - Emerge is gated on `Burrowed` (fired above ground it's a no-op with a warning). It lifts both
 *   statuses and force-saves every adjacent character, allies included (`select: "character"`,
 *   origin excluded), HULL or Prone. The compendium's own `add_status` for this is inert display
 *   data. The removes precede the `for_each` harmlessly: interpretation reads the unapplied state.
 *
 * GM-driven, and named in the advisories: the malleable-surface requirement; moving through
 * occupied spaces (`classifyOccupant` knows only Flying/Terraforming/Trampling/Prowling, none of
 * which fits); the move/BOOST/emerge-only restriction (the status legality wall has no authored
 * vocabulary); and emerging into a free space (Emerge doesn't move the Monstrosity). The entry
 * test pins both engine gaps as still open. Emerge lifts `Invisible` unconditionally, including
 * one from Natural Camouflage.
 *
 * Open vocabulary demands: `burrowed_movement_context`, `overlay_legality_gate_restriction`.
 */
const burrowed = status("Burrowed");
const invisible = status("Invisible");

export default {
  id: "npcf_burrower_monstrosity",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        burrowed.add("self", UNTIL_REMOVED),
        invisible.add("self", UNTIL_REMOVED),
        {
          op: "advisory",
          message:
            "BURROWED — the Monstrosity is under the surface (GM: this only works where the ground is \"sufficiently malleable\"; rock, decking or a ship's hull is GM fiat and should simply refuse the action). AUTOMATED, and genuinely live: the INVISIBLE half. The seed overlay's Invisible entry draws a real miss-chance coin (RAW Core p.77 — every attack against it has a 50% chance to miss outright BEFORE the roll, drawn as a recorded coin), and checkHideCover hard-relaxes the Hide cover requirement for an Invisible hider. Emerge (npcf_burrower_monstrosity:1) lifts both Burrowed and Invisible and force-saves everyone adjacent. NOT AUTOMATED, adjudicate by hand: (1) \"can freely move through spaces occupied by characters and other obstructions\" — movement pass-through is a hard-coded movement context keyed on Flying/Terraforming/Trampling/Prowling only; there is no Burrowed branch and no overlay facet that could add one, so a burrowed Monstrosity is still BLOCKED by characters and objects exactly like any ground unit (demand burrowed_movement_context). (2) \"it can only move, BOOST, or emerge into a free space\" — the action-legality wall is hard-coded to Stunned/Jammed/Down-and-Out/Grappled and has no authored vocabulary, so NOTHING stops a burrowed Monstrosity from attacking, using a Full action, or reacting (demand overlay_legality_gate_restriction). Refuse those by hand while this status is up. (3) Emerging must be into a FREE space — the engine does not check the destination, and Emerge does not move the Monstrosity at all; reposition it by hand as part of the emerge.",
        },
      ],
    },
    {
      kind: "action",
      condition: burrowed.isOn(),
      activation: "quick",
      effect: [
        burrowed.remove(),
        invisible.remove(),
        {
          op: "for_each",
          as: "target",
          in: { shape: "disk", size: 1, origin: "self", exclude_origin: true, select: "character" },
          effect: [
            {
              op: "force_save",
              actor: "target",
              cause: "prone",
              stat: "hull",
              on_fail: [status("Prone").add("target", UNTIL_REMOVED)],
            },
          ],
        },
        {
          op: "advisory",
          message:
            "EMERGE: the Monstrosity is now above ground and no longer Invisible from Burrower. NOT AUTOMATED: it does not MOVE — RAW emerges it \"into a free space\", so place it by hand before resolving the saves if it is changing cells (the adjacency scan resolved above reads whatever cell it is standing in NOW). Note also that this lifts Invisible unconditionally: if the Monstrosity also had Invisible from Natural Camouflage, re-apply that by hand.",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
