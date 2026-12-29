/**
 * **The game-night chain** (`chained-resolution-sequence` 1.4, `decisions/0210`): game night
 * 2026-09-30, Brin's Little Red Bus fires the Shotgun at the Berserker (barrage shot 1). The hit
 * triggers the Berserker's Aggression, which picks a random adjacent character (d3 = 1: the Elite
 * Cataphract) and forces a Chain Axe swing at it. The Cataphract, at 1 HP and 2 structure, takes
 * structure damage, rolls a 1 on the structure check (Direct Hit) and is destroyed.
 *
 * Copied verbatim out of the production world (`worktrees/main/world-prod`, copied 2026-10-05):
 * {@link GAME_NIGHT_CHAIN_LOG_STEPS} is `encounters/landing-zone.log` line 520 (the authoritative,
 * unredacted forward log), and {@link GAME_NIGHT_CHAIN_FEED} is `feed.jsonl` line 812 (the durable
 * feed record COMMS rendered, with the Chain Axe redacted and `names` trimmed to the four units the
 * chain names). Both predate the `link` step, so the causality lives only in two prose warnings.
 *
 * {@link GAME_NIGHT_CHAIN_LINKED_STEPS} is the same chain as today's referee records it: captured
 * off a real `EncounterRoom` replaying the chain with the four production combatants and the
 * night's dice (`backend/src/gameNightChain.integration.test.ts`, which also pins that its non-link
 * steps equal the log's, once the `fx` the log predates is set aside). It carries each attack's
 * `fx` (the Shotgun's volley, the Chain Axe's strike). It is what the narrator's and the director's
 * chain goldens read. Since `event-engine-costs` 6.2 Aggression caps on a round cap rather than a
 * marker status, so the record has no "Aggression Spent" `status_add` and ends on the cap's
 * `resource_delta` instead (BC-066); the log line, older, still carries the marker.
 */
import type { ResolutionAbout, ResolvedStep } from "@lancer-vtt/domain";

export const GAME_NIGHT_BUS = "fd03cdba-beec-427d-bf9a-6ec52509c25e";
export const GAME_NIGHT_BERSERKER = "wave-berserker";
export const GAME_NIGHT_CATAPHRACT = "boss-prince";

/** `landing-zone.log` line 520's `steps`, verbatim. */
export const GAME_NIGHT_CHAIN_LOG_STEPS: ResolvedStep[] = [
  {
    op: "to_hit",
    attacker: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
    target: "wave-berserker",
    d20: 19,
    accuracy: -3,
    statusAccuracy: {
      intent: 0,
      attacker: -2,
      target: 0,
    },
    accuracyContributions: [
      {
        name: "Engaged",
        carrier: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
        side: "attacker",
        value: -1,
      },
      {
        name: "Impaired",
        carrier: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
        side: "attacker",
        value: -1,
      },
    ],
    bonus: 0,
    total: 16,
    vs: "evasion",
    defense: 8,
    result: "hit",
  },
  {
    op: "damage",
    dtype: "kinetic",
    dice: [2],
    sides: 6,
    bonus: 0,
    preMitigation: 2,
    ap: false,
    armor: 1,
    resisted: true,
    final: 1,
    crit: false,
    target: "wave-berserker",
    source: {
      kind: "weapon",
      name: "Shotgun",
      id: "mw_shotgun",
    },
  },
  {
    op: "hp_delta",
    target: "wave-berserker",
    delta: -1,
  },
  {
    op: "status_add",
    target: "wave-berserker",
    status: "Aggression Spent",
    expiry: {
      kind: "end_of_round",
    },
    source: "wave-berserker",
  },
  {
    op: "to_hit",
    attacker: "wave-berserker",
    target: "boss-prince",
    d20: 15,
    accuracy: 0,
    statusAccuracy: {
      intent: 0,
      attacker: 0,
      target: 0,
    },
    bonus: 1,
    total: 16,
    vs: "evasion",
    defense: 10,
    result: "hit",
  },
  {
    op: "damage",
    dtype: "kinetic",
    dice: [],
    bonus: 7,
    preMitigation: 7,
    ap: false,
    armor: 0,
    resisted: false,
    final: 7,
    crit: false,
    target: "boss-prince",
    source: {
      kind: "weapon",
      name: "Chain Axe",
      id: "npcf_chain_axe_berserker",
    },
  },
  {
    op: "hp_delta",
    target: "boss-prince",
    delta: -1,
  },
  {
    op: "structure_delta",
    target: "boss-prince",
    delta: -1,
  },
  {
    op: "table_check",
    kind: "structure_damage",
    target: "boss-prince",
    dice: [1],
    lowest: 1,
    ones: 1,
    track: 1,
    row: "Direct Hit",
  },
  {
    op: "destroy",
    target: "boss-prince",
    destroyed: true,
  },
  {
    op: "resource_delta",
    target: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
    key: "attack_ordinal_this_turn",
    delta: 1,
  },
];

/** `feed.jsonl` line 812's `resolution`, verbatim except `names` (trimmed to the chain's four units). */
export const GAME_NIGHT_CHAIN_FEED: { id: string; kind: string; steps: ResolvedStep[]; about: ResolutionAbout; warnings: string[]; names: Record<string, string> } = {
  id: "b673762f-999e-4e34-a166-1fd4b878e457",
  kind: "barrage",
  steps: [
    {
      op: "to_hit",
      attacker: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
      target: "wave-berserker",
      d20: 19,
      accuracy: -3,
      statusAccuracy: {
        intent: 0,
        attacker: -2,
        target: 0,
      },
      accuracyContributions: [
        {
          name: "Engaged",
          carrier: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
          side: "attacker",
          value: -1,
        },
        {
          name: "Impaired",
          carrier: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
          side: "attacker",
          value: -1,
        },
      ],
      bonus: 0,
      total: 16,
      vs: "evasion",
      defense: 8,
      result: "hit",
    },
    {
      op: "damage",
      dtype: "kinetic",
      dice: [2],
      sides: 6,
      bonus: 0,
      preMitigation: 2,
      ap: false,
      armor: 1,
      resisted: true,
      final: 1,
      crit: false,
      target: "wave-berserker",
      source: {
        kind: "weapon",
        name: "Shotgun",
        id: "mw_shotgun",
      },
    },
    {
      op: "hp_delta",
      target: "wave-berserker",
      delta: -1,
    },
    {
      op: "status_add",
      target: "wave-berserker",
      status: "Aggression Spent",
      expiry: {
        kind: "end_of_round",
      },
      source: "wave-berserker",
    },
    {
      op: "to_hit",
      attacker: "wave-berserker",
      target: "boss-prince",
      d20: 15,
      accuracy: 0,
      statusAccuracy: {
        intent: 0,
        attacker: 0,
        target: 0,
      },
      bonus: 1,
      total: 16,
      vs: "evasion",
      defense: 10,
      result: "hit",
    },
    {
      op: "damage",
      dtype: "kinetic",
      dice: [],
      bonus: 7,
      preMitigation: 7,
      ap: false,
      armor: 0,
      resisted: false,
      final: 7,
      crit: false,
      target: "boss-prince",
      source: {
        kind: "weapon",
        name: "undisclosed weapon",
      },
    },
    {
      op: "hp_delta",
      target: "boss-prince",
      delta: -1,
    },
    {
      op: "structure_delta",
      target: "boss-prince",
      delta: -1,
    },
    {
      op: "table_check",
      kind: "structure_damage",
      target: "boss-prince",
      dice: [1],
      lowest: 1,
      ones: 1,
      track: 1,
      row: "Direct Hit",
    },
    {
      op: "destroy",
      target: "boss-prince",
      destroyed: true,
    },
    {
      op: "resource_delta",
      target: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
      key: "attack_ordinal_this_turn",
      delta: 1,
    },
  ],
  about: {
    actor: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
    action: "barrage",
    weapon: { name: "Shotgun", id: "mw_shotgun" },
    targets: ["wave-berserker"],
    barrage: true,
    shot: { action: "barrage", index: 1 },
  },
  warnings: ["random pick: Elite Cataphract (d3 = 1, from Elite Cataphract, Little Red Bus, Assault)", "forced attack: Berserker attacks Elite Cataphract with Chain Axe"],
  names: { "fd03cdba-beec-427d-bf9a-6ec52509c25e": "Little Red Bus", "wave-berserker": "Berserker", "boss-prince": "Elite Cataphract", "wave-assault": "Assault" },
};

/** The chain as today's referee records it — see the file header for the capture. */
export const GAME_NIGHT_CHAIN_LINKED_STEPS: ResolvedStep[] = [
  {
    op: "to_hit",
    attacker: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
    target: "wave-berserker",
    d20: 19,
    accuracy: -3,
    statusAccuracy: {
      intent: 0,
      attacker: -2,
      target: 0,
    },
    accuracyContributions: [
      {
        name: "Engaged",
        carrier: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
        side: "attacker",
        value: -1,
      },
      {
        name: "Impaired",
        carrier: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
        side: "attacker",
        value: -1,
      },
    ],
    bonus: 0,
    total: 16,
    vs: "evasion",
    defense: 8,
    result: "hit",
    fx: { family: "volley", palette: "kinetic" },
  },
  {
    op: "damage",
    dtype: "kinetic",
    dice: [2],
    sides: 6,
    bonus: 0,
    preMitigation: 2,
    ap: false,
    armor: 1,
    resisted: true,
    final: 1,
    crit: false,
    target: "wave-berserker",
    source: {
      kind: "weapon",
      name: "Shotgun",
      id: "mw_shotgun",
    },
  },
  {
    op: "hp_delta",
    target: "wave-berserker",
    delta: -1,
  },
  {
    op: "link",
    cause: "forced_attack",
    actor: "wave-berserker",
    target: "boss-prince",
    feature: {
      name: "npcf_aggression_berserker",
      carrier: "wave-berserker",
    },
    weapon: {
      name: "Chain Axe",
      id: "npcf_chain_axe_berserker",
      melee: true,
    },
    pick: {
      from: ["boss-prince", "fd03cdba-beec-427d-bf9a-6ec52509c25e", "wave-assault"],
      roll: 1,
    },
  },
  {
    op: "to_hit",
    attacker: "wave-berserker",
    target: "boss-prince",
    d20: 15,
    accuracy: 0,
    statusAccuracy: {
      intent: 0,
      attacker: 0,
      target: 0,
    },
    bonus: 1,
    total: 16,
    vs: "evasion",
    defense: 10,
    result: "hit",
    fx: { family: "strike", palette: "kinetic" },
  },
  {
    op: "damage",
    dtype: "kinetic",
    dice: [],
    bonus: 7,
    preMitigation: 7,
    ap: false,
    armor: 0,
    resisted: false,
    final: 7,
    crit: false,
    target: "boss-prince",
    source: {
      kind: "weapon",
      name: "Chain Axe",
      id: "npcf_chain_axe_berserker",
    },
  },
  {
    op: "hp_delta",
    target: "boss-prince",
    delta: -1,
  },
  {
    op: "structure_delta",
    target: "boss-prince",
    delta: -1,
  },
  {
    op: "table_check",
    kind: "structure_damage",
    target: "boss-prince",
    dice: [1],
    lowest: 1,
    ones: 1,
    track: 1,
    row: "Direct Hit",
  },
  {
    op: "destroy",
    target: "boss-prince",
    destroyed: true,
  },
  {
    op: "resource_delta",
    target: "fd03cdba-beec-427d-bf9a-6ec52509c25e",
    key: "attack_ordinal_this_turn",
    delta: 1,
  },
  {
    op: "resource_delta",
    target: "wave-berserker",
    key: "consume_cap:aggression",
    delta: 1,
  },
];

/**
 * **A Brace inside a chain** (`chained-resolution-sequence` 4.3): pc1's Axe hits the Berserker;
 * Aggression's random pick (d2 = 2) forces a Chain Axe swing at pc1, who Braces (resisting the hit
 * to 4). Captured off a real `EncounterRoom` with the v3 Berserker
 * (`backend/src/npcForcedAttack.integration.test.ts`, "a reaction inside a chain link"): the Brace
 * is a `reaction` link inside the swing, and a `resume` hands the swing back to the Berserker.
 */
export const BRACE_IN_CHAIN: { steps: ResolvedStep[]; about: ResolutionAbout; names: Record<string, string> } = {
  steps: [
    {
      op: "to_hit",
      attacker: "pc1",
      target: "bers",
      d20: 10,
      accuracy: 0,
      statusAccuracy: { intent: 0, attacker: 0, target: 0 },
      bonus: 0,
      total: 10,
      vs: "evasion",
      defense: 0,
      result: "hit",
      fx: { family: "strike", palette: "kinetic" },
    },
    {
      op: "damage",
      dtype: "kinetic",
      dice: [5],
      sides: 6,
      bonus: 0,
      preMitigation: 5,
      ap: false,
      armor: 1,
      resisted: false,
      final: 4,
      crit: false,
      target: "bers",
      source: { kind: "weapon", name: "Axe", id: "mw_test_axe" },
    },
    { op: "hp_delta", target: "bers", delta: -4 },
    { op: "status_add", target: "bers", status: "Aggression Spent", expiry: { kind: "end_of_round" }, source: "bers" },
    {
      op: "link",
      cause: "forced_attack",
      actor: "bers",
      target: "pc1",
      feature: { name: "npcf_aggression_berserker", carrier: "bers" },
      weapon: { name: "Chain Axe", id: "npcf_chain_axe_berserker", melee: true },
      pick: { from: ["ally", "pc1"], roll: 2 },
    },
    {
      op: "to_hit",
      attacker: "bers",
      target: "pc1",
      d20: 10,
      accuracy: 0,
      statusAccuracy: { intent: 0, attacker: 0, target: 0 },
      bonus: 1,
      total: 11,
      vs: "evasion",
      defense: 8,
      result: "hit",
      fx: { family: "strike", palette: "kinetic" },
    },
    {
      op: "damage",
      dtype: "kinetic",
      dice: [],
      bonus: 7,
      preMitigation: 7,
      ap: false,
      armor: 0,
      resisted: true,
      final: 4,
      crit: false,
      target: "pc1",
      source: { kind: "weapon", name: "Chain Axe", id: "npcf_chain_axe_berserker" },
    },
    { op: "hp_delta", target: "pc1", delta: -4 },
    { op: "link", cause: "reaction", actor: "pc1", feature: { name: "brace", carrier: "pc1" } },
    { op: "status_add", target: "pc1", status: "Braced", expiry: { kind: "turn", edge: "end", who: "target" }, source: "pc1", appliedTurn: 1 },
    { op: "link", cause: "resume", actor: "bers" },
    { op: "resource_delta", target: "pc1", key: "attack_ordinal_this_turn", delta: 1 },
  ],
  about: { actor: "pc1", action: "skirmish", weapon: { name: "Axe", id: "mw_test_axe", melee: true }, targets: ["bers"] },
  names: { bers: "Berserker", pc1: "pc1", ally: "ally" },
};
