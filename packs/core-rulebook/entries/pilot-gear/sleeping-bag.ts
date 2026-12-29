import type { OverlayEntry } from "@lancer-vtt/rules";

export default {
  id: "pg_sleeping_bag",
  ruledNarrative: {
    reason: "A downtime/survival item with no combat hook: everything its effect grants (Immunity to burn, protection against vacuum, an hour of air) applies only while you are inside the bag, and by the same text being inside makes you Stunned and unable to take any action other than a full action to climb out. Nothing here is an option a pilot exercises during a fight, so it reaches no combat-resolution moment. Disclosed deliberately — this is the one marked entry whose RAW text does name engine-modeled terms, so the ruling turns on WHEN the item is used, not on an absence of mechanical vocabulary.",
    ruling: "`projects/session-one-combat-readiness/tuesday-readiness-audit.md:182`, under \"Explicitly out of scope — carried forward from R2 / Confirmed by the developer 2026-07-29\": \"Five items with no RAW combat hook — `pg_sleeping_bag`, `pg_extra_rations`, `pg_handheld_printer`, `pg_wilderness_survival_kit`, and `ms_manipulators`.\" Corroborated by `projects/session-one-combat-readiness/capability-matrix.md:149`, which rules the same gear row \"**n/a** — downtime/exploration by RAW\".",
  },
  effects: [],
} satisfies OverlayEntry;
