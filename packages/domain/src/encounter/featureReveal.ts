/**
 * **Which NPC features a resolution reveals by naming them** (`decisions/0207`). A masked NPC's
 * feature becomes known to the table the first time a resolution names it for that NPC: a
 * weapon it fires, a system or feature it activates, a tech option, a rider or modifier it
 * carries, a reaction it spends. The encounter room folds the earned `features_revealed` steps
 * into each resolution's own command before applying it ({@link withFeatureReveals}), so the reveal
 * is part of that resolution's undo and log entry, and the revealing card already names the
 * feature when it broadcasts.
 *
 * **The walk mirrors {@link import("./resolutionRedaction").redactUndisclosedSteps}**: the same
 * sources, judged against the same carrier (a contribution's `carrier`; a damage source's
 * `carrier`, else the segment's `to_hit` attacker, else `about.actor`), so whatever the redaction
 * would have sentinelled for a carrier is exactly what this reveals for it.
 *
 * Only a class-tier NPC is considered: at `loadout`/`full` everything already shows. A feature
 * the record names but that is already revealed adds nothing, and nothing ever leaves the set
 * here (undo does that, through the step's inverse).
 */

import type { EncounterCommand } from "./commands";
import type { FeaturesRevealedStep, ResolutionAbout, ResolvedStep } from "./steps";
import { disclosureOf, sideOf, type Combatant, type CombatantId, type EncounterState } from "./types";

/** A spent reaction, as `spend_reaction` records it: the economy key is an id or a display name. */
export type ReactionSpend = { combatantId: CombatantId; name?: string };

/**
 * The feature id on `c` that `name` names, matched the way the record names things: a weapon by
 * its id, display name, or an alternate profile's id or name (answering the weapon's own id); an
 * equipped system by id or name; a display feature by id or name; an effect-bearing feature by
 * its id. `undefined` when `name` names nothing `c` carries, or names a feature with no id.
 */
export function featureIdNamed(c: Combatant, name: string): string | undefined {
  for (const w of c.base.weapons ?? []) {
    if (w.id === name || w.name === name) return w.id;
    if ((w.profiles ?? []).some((p) => p.id === name || p.name === name)) return w.id;
  }
  for (const s of c.base.equippedSystems ?? []) if (s.id === name || s.name === name) return s.id;
  for (const f of c.base.npcFeatures ?? []) if (f.id !== undefined && (f.id === name || f.name === name)) return f.id;
  if ((c.base.npcFeatureEffectIds ?? []).includes(name)) return name;
  return undefined;
}

/**
 * Whether any of `names` names a feature `c` has already revealed — the per-feature test the
 * room's `about` redaction applies, so a revealed weapon keeps its name on the card.
 */
export function isRevealedFeature(c: Combatant, ...names: (string | undefined)[]): boolean {
  const revealed = c.revealedFeatureIds ?? [];
  if (revealed.length === 0) return false;
  return names.some((n) => {
    const id = n === undefined ? undefined : featureIdNamed(c, n);
    return id !== undefined && revealed.includes(id);
  });
}

/** Every `spend_reaction` in `command`, recursing into batches. */
export function reactionSpendsIn(command: EncounterCommand): ReactionSpend[] {
  if (command.type === "batch") return command.commands.flatMap(reactionSpendsIn);
  return command.type === "spend_reaction" ? [{ combatantId: command.combatantId, name: command.name }] : [];
}

/**
 * The `features_revealed` steps a resolution earns, one per class-tier NPC it names a
 * not-yet-revealed feature for, each carrying that NPC's whole new set (prior set first, new ids
 * appended in the order the record names them). Empty when the resolution names nothing new.
 */
export function featuresRevealedBy(
  args: { steps: readonly ResolvedStep[]; about?: ResolutionAbout; spends?: readonly ReactionSpend[] },
  state: EncounterState,
): FeaturesRevealedStep[] {
  const named = new Map<CombatantId, string[]>();
  const note = (carrier: CombatantId | undefined, ...names: (string | undefined)[]): void => {
    if (carrier === undefined) return;
    const c = state.combatants[carrier];
    if (c === undefined || sideOf(c) !== "npc" || disclosureOf(c) !== "class") return;
    for (const n of names) {
      const id = n === undefined ? undefined : featureIdNamed(c, n);
      if (id === undefined) continue;
      const list = named.get(carrier) ?? [];
      if (!list.includes(id)) list.push(id);
      named.set(carrier, list);
      return;
    }
  };

  const { steps, about, spends = [] } = args;
  if (about !== undefined) {
    note(about.actor, about.weapon?.id, about.weapon?.name);
    note(about.actor, about.item?.id, about.item?.name);
    note(about.actor, about.techOption?.id, about.techOption?.name);
    note(about.actor, about.auxRider?.weapon?.id, about.auxRider?.weapon?.name);
  }
  let segmentAttacker = about?.actor;
  for (const step of steps) {
    if (step.op === "to_hit") {
      segmentAttacker = step.attacker;
      for (const c of step.accuracyContributions ?? []) note(c.carrier, c.name);
    } else if (step.op === "save") {
      for (const c of step.accuracyContributions ?? []) note(c.carrier, c.name);
    } else if (step.op === "damage" && step.source !== undefined) {
      note(step.source.carrier ?? segmentAttacker, step.source.id, step.source.name);
    } else if (step.op === "discharge_set") {
      note(step.target, step.key.split(":")[0]);
    } else if (step.op === "cost_waived") {
      // A replacement that waived a cost was used (Ammo Case III's Efficiency).
      note(step.by.carrier, step.by.id, step.by.name);
    } else if (step.op === "link") {
      // A chain link names the clause that forced it (Aggression) and the weapon it swings.
      note(step.actor, step.weapon?.id, step.weapon?.name);
      note(step.feature?.carrier, step.feature?.id, step.feature?.name);
    }
  }
  for (const s of spends) note(s.combatantId, s.name);

  const out: FeaturesRevealedStep[] = [];
  for (const [target, ids] of named) {
    const prev = state.combatants[target]!.revealedFeatureIds;
    const fresh = ids.filter((id) => !(prev ?? []).includes(id));
    if (fresh.length === 0) continue;
    out.push({ op: "features_revealed", target, ids: [...(prev ?? []), ...fresh], prev: prev === undefined ? undefined : [...prev] });
  }
  return out;
}

/**
 * `command` with the `features_revealed` steps its resolution earns folded onto the end of its
 * first `apply_resolved` leaf, so the reveal applies, logs, undoes and replays as part of the same
 * resolution. Read against `state` BEFORE the command applies. `command` itself when nothing new
 * is revealed. Both shells that walk a referee plan call it on every resolution-carrying entry: the
 * encounter room before it applies and broadcasts, and `@lancer-vtt/ai`'s direct-referee handle,
 * so the two keep one forward log.
 */
export function withFeatureReveals(args: {
  command: EncounterCommand;
  resolution: { steps: readonly ResolvedStep[]; about?: ResolutionAbout };
  state: EncounterState;
  actorId: string;
}): EncounterCommand {
  const { command, resolution, state, actorId } = args;
  const reveals = featuresRevealedBy({ steps: resolution.steps, about: resolution.about, spends: reactionSpendsIn(command) }, state);
  if (reveals.length === 0) return command;
  let folded = false;
  const fold = (c: EncounterCommand): EncounterCommand => {
    if (folded) return c;
    if (c.type === "apply_resolved") {
      folded = true;
      return { ...c, steps: [...c.steps, ...reveals] };
    }
    return c.type === "batch" ? { ...c, commands: c.commands.map(fold) } : c;
  };
  const next = fold(command);
  // A resolution whose command carries no recorded steps (a deploy) gets its own leaf.
  return folded ? next : { type: "batch", commands: [command, { type: "apply_resolved", actorId, steps: reveals, kind: "features_revealed" }] };
}
