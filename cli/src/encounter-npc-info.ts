import { computeNpcOptionalBudgets, resolveOriginFeatures, type NpcClassBlock, type NpcOptionalBudget, type NpcTemplateBlock, type NpcTier, type RawNpcFeature } from "@lancer-vtt/rules";
import { optionValue, type ParsedArgs } from "./args";
import { loadWorldPacks, resolvePacksDir, buildCompendium } from "./roster";
import { EXIT, type Reporter } from "./report";

/**
 * Resolve an NPC class (id or name substring, case-insensitive) out of the loaded
 * compendium's `npc_class` list, or null. An id match wins; otherwise the first
 * name substring match (insertion order). Returns the raw class block (already a
 * structural {@link NpcClassBlock} — `spawnNpc` reads only the demand-driven
 * stat fields off it).
 */
export function findNpcClass(compendium: ReturnType<typeof buildCompendium>, ref: string): NpcClassBlock | undefined {
  const classes = compendium.list("npc_class") as NpcClassBlock[];
  const exact = classes.find((c) => c.id === ref);
  if (exact) return exact;
  const lc = ref.toLowerCase();
  return classes.find((c) => (c.id ?? "").toLowerCase().includes(lc) || (c.name ?? "").toLowerCase().includes(lc));
}

/**
 * Resolve an NPC template (id or name substring, case-insensitive) out of the loaded
 * compendium's `npc_template` list, or undefined — mirrors {@link findNpcClass}'s resolution
 * precedent. An unresolved `--template` ref is a hard structural fail in `add --npc` (typo
 * protection, the same tier as an unresolved class).
 */
export function findNpcTemplate(compendium: ReturnType<typeof buildCompendium>, ref: string): NpcTemplateBlock | undefined {
  const templates = compendium.list("npc_template") as NpcTemplateBlock[];
  const exact = templates.find((t) => t.id === ref);
  if (exact) return exact;
  const lc = ref.toLowerCase();
  return templates.find((t) => (t.id ?? "").toLowerCase().includes(lc) || (t.name ?? "").toLowerCase().includes(lc));
}

/**
 * Resolve a `--feature <ref>` (id or name substring) against the UNION of optional-feature pools
 * offered to this spawn — the class's own optional list plus every APPLIED template's own
 * optional list — the membership half of the typo protection. A real `npc_feature` id
 * that simply isn't offered by any of these pools (e.g. a base feature, or another class/
 * template's optional) is still a structural fail here, distinct from an unresolvable ref —
 * `add --npc` reports both the same way (hard fail), but this is the membership half of the
 * check. Exact id wins; otherwise the first id/name substring match across the union.
 * `undefined` when nothing matches.
 */
export function resolveOptionalFeatureRef(pools: RawNpcFeature[][], ref: string): string | undefined {
  const all = pools.flat();
  const exact = all.find((f) => f.id === ref);
  if (exact) return exact.id;
  const lc = ref.toLowerCase();
  return all.find((f) => (f.id ?? "").toLowerCase().includes(lc) || (f.name ?? "").toLowerCase().includes(lc))?.id;
}

/** Args for {@link computeNpcDeployAdvisories}. */
export type NpcDeployAdvisoryArgs = {
  npcClass: NpcClassBlock;
  /** Applied templates, resolved, in application order. */
  resolvedTemplates: NpcTemplateBlock[];
  /** Resolved optional-feature ids the GM chose, flag order. */
  optionalFeatureIds: string[];
  /** The class's own optional-feature pool (from {@link resolveOriginFeatures}). */
  classOptionalPool: RawNpcFeature[];
  /** Each applied template's own optional-feature pool, parallel to `resolvedTemplates`. */
  templateOptionalPools: RawNpcFeature[][];
  tier: NpcTier;
};

/**
 * Advisory (never structural) warnings for an NPC deploy: an optional-feature-pick count
 * outside its source's budget (the class's own list, or an applied template's own list —
 * {@link computeNpcOptionalBudgets}'s per-source arithmetic, ported verbatim from COMP/CON's
 * picker-only enforcement), and any pair of applied templates flagged mutually incompatible
 * via `prohibitTemplates`. Pure, and advisory on purpose: the CLI prints these and deploys
 * anyway, because they are encounter-authoring guidance, not a combat rule.
 */
export function computeNpcDeployAdvisories(args: NpcDeployAdvisoryArgs): string[] {
  const { npcClass, resolvedTemplates, optionalFeatureIds, classOptionalPool, templateOptionalPools, tier } = args;
  const warnings: string[] = [];
  const budgets = computeNpcOptionalBudgets({ npcClass, templates: resolvedTemplates, tier });

  const idSet = (pool: RawNpcFeature[]): Set<string> => new Set(pool.map((f) => f.id).filter((id): id is string => id !== undefined));
  const countIn = (ids: Set<string>): number => optionalFeatureIds.filter((id) => ids.has(id)).length;

  const classCount = countIn(idSet(classOptionalPool));
  const { min: cMin, max: cMax } = budgets.classBudget;
  if (classCount < cMin || classCount > cMax) {
    warnings.push(
      `class optional picks (${classCount}) outside ${npcClass.id ?? npcClass.name ?? "the class"}'s budget (min ${cMin}, max ${cMax})`,
    );
  }

  resolvedTemplates.forEach((t, i) => {
    const b: NpcOptionalBudget | undefined = budgets.templateBudgets[i];
    if (!b) return;
    const count = countIn(idSet(templateOptionalPools[i] ?? []));
    if (count < b.min || count > b.max) {
      warnings.push(`${t.id ?? t.name ?? "template"}'s own optional picks (${count}) outside its budget (min ${b.min}, max ${b.max})`);
    }
  });

  for (let i = 0; i < resolvedTemplates.length; i++) {
    for (let j = i + 1; j < resolvedTemplates.length; j++) {
      const a = resolvedTemplates[i]!;
      const b = resolvedTemplates[j]!;
      if ((a.prohibitTemplates ?? []).includes(b.id ?? "") || (b.prohibitTemplates ?? []).includes(a.id ?? "")) {
        warnings.push(`templates "${a.id ?? a.name}" and "${b.id ?? b.name}" are marked mutually incompatible (prohibitTemplates) — deploying anyway`);
      }
    }
  }

  return warnings;
}

/** One row of {@link NpcInfo}'s `templates` list. */
export type NpcInfoTemplateRow = {
  id: string;
  name: string;
  /** This template's OWN optional-list budget (a single-template {@link computeNpcOptionalBudgets} preview). */
  ownBudget: NpcOptionalBudget;
  /** What applying this template would ADD to the class's own optional budget (its class top-up). */
  classTopUp: { min: number; max: number };
  optionalFeatures: Array<{ id?: string; name?: string }>;
  prohibitTemplates: string[];
};

/** The `npc-info` payload — see {@link buildNpcInfo}. */
export type NpcInfo = {
  classId: string;
  className: string;
  tier: NpcTier;
  baseFeatures: Array<{ id?: string; name?: string }>;
  optionalFeatures: Array<{ id?: string; name?: string }>;
  classBudget: NpcOptionalBudget;
  templates: NpcInfoTemplateRow[];
};

/**
 * Build the `npc-info` payload — a pure, packs-local compendium read: the resolved class's
 * base/optional feature lists, its computed default optional-feature budget (no templates
 * applied), and EVERY template in the loaded packs with its own optional-pick budget preview,
 * the class-budget top-up it would contribute, its own optional feature list, and any advisory
 * `prohibitTemplates`. This is the "what can I pick" read; without it a GM is guessing
 * feature/template ids out of the raw `.lcp`.
 */
export function buildNpcInfo(npcClass: NpcClassBlock, compendium: ReturnType<typeof buildCompendium>, tier: NpcTier): NpcInfo {
  const classPool = resolveOriginFeatures({
    originId: npcClass.id,
    explicitBase: npcClass.base_features,
    explicitOptional: npcClass.optional_features,
    compendium,
  });
  const baseBudgets = computeNpcOptionalBudgets({ npcClass, templates: [], tier });
  const templates: NpcInfoTemplateRow[] = (compendium.list("npc_template") as NpcTemplateBlock[]).map((t) => {
    const withT = computeNpcOptionalBudgets({ npcClass, templates: [t], tier });
    const ownPool = resolveOriginFeatures({
      originId: t.id,
      explicitBase: t.base_features,
      explicitOptional: t.optional_features,
      compendium,
    });
    return {
      id: t.id ?? "?",
      name: t.name ?? t.id ?? "?",
      ownBudget: withT.templateBudgets[0] ?? { sourceId: t.id ?? "?", min: 0, max: 0 },
      classTopUp: {
        min: withT.classBudget.min - baseBudgets.classBudget.min,
        max: withT.classBudget.max - baseBudgets.classBudget.max,
      },
      optionalFeatures: ownPool.optional.map((f) => ({ id: f.id, name: f.name })),
      prohibitTemplates: t.prohibitTemplates ?? [],
    };
  });
  return {
    classId: npcClass.id ?? "?",
    className: npcClass.name ?? npcClass.id ?? "?",
    tier,
    baseFeatures: classPool.base.map((f) => ({ id: f.id, name: f.name })),
    optionalFeatures: classPool.optional.map((f) => ({ id: f.id, name: f.name })),
    classBudget: baseBudgets.classBudget,
    templates,
  };
}

/**
 * `npc-info <class-ref> [--tier 1|2|3] [--packs <dir>]` — a READ-ONLY, PACKS-LOCAL
 * discoverability verb: resolves a class out of the GM's loaded world packs (exactly like
 * `add --npc`'s own compendium read) and prints {@link buildNpcInfo}'s payload.
 *
 * **By design this verb never authenticates and never opens a websocket** — `runEncounter`
 * intercepts it BEFORE the GM `/ws/game` auth step rather than routing it through
 * `ENCOUNTER_VERBS` like every other (ws-driven) encounter verb. Don't "fix" it into a ws verb
 * or couple it to `connectRoster`: reading what a class offers is a local compendium question,
 * and a server round-trip would answer it no better while making the verb fail offline.
 */
export const vNpcInfo = async (parsed: ParsedArgs, r: Reporter, env: Record<string, string | undefined>): Promise<number> => {
  const classRef = parsed.positionals[2];
  if (classRef === undefined) {
    return r.fail("npc-info requires <class-ref> (id or name substring)", EXIT.usage);
  }
  const tierRaw = optionValue(parsed, "tier");
  let tier: NpcTier = 1;
  if (tierRaw !== undefined) {
    const n = Number(tierRaw);
    if (n !== 1 && n !== 2 && n !== 3) {
      return r.fail(`npc-info: --tier must be 1, 2, or 3 (got "${tierRaw}")`, EXIT.usage);
    }
    tier = n;
  }
  const packsDir = resolvePacksDir(optionValue(parsed, "packs"), env);
  const packs = await loadWorldPacks(packsDir);
  const compendium = buildCompendium(packs);
  if (compendium.count("npc_class") === 0) {
    const where = packsDir ?? "(none — pass --packs <dir> or set LVTT_WORLD)";
    return r.fail(`npc-info: no NPC classes loaded from ${where} — the CLI resolves NPC classes locally, not from the server; pass --packs <dir> or set LVTT_WORLD to a dir holding your NPC .lcp`, EXIT.failed);
  }
  const npcClass = findNpcClass(compendium, classRef);
  if (!npcClass) {
    return r.fail(`npc-info: no NPC class matching "${classRef}" in the loaded packs`, EXIT.failed);
  }

  const info = buildNpcInfo(npcClass, compendium, tier);
  r.out(
    () => {
      console.log(`NPC class: ${info.className} (${info.classId}) — tier ${info.tier}`);
      console.log("base features:");
      for (const f of info.baseFeatures) console.log(`  ${f.id ?? "?"} — ${f.name ?? "?"}`);
      console.log(`optional features (class budget: min ${info.classBudget.min}, max ${info.classBudget.max}):`);
      for (const f of info.optionalFeatures) console.log(`  ${f.id ?? "?"} — ${f.name ?? "?"}`);
      console.log(`applicable templates (${info.templates.length}):`);
      for (const t of info.templates) {
        const topUp =
          t.classTopUp.min !== 0 || t.classTopUp.max !== 0
            ? `; class top-up +${t.classTopUp.min}/+${t.classTopUp.max}`
            : "";
        const prohibits = t.prohibitTemplates.length > 0 ? `; prohibits: ${t.prohibitTemplates.join(", ")}` : "";
        console.log(`  ${t.id} — ${t.name} (own budget: min ${t.ownBudget.min}, max ${t.ownBudget.max}${topUp}${prohibits})`);
        for (const f of t.optionalFeatures) console.log(`      ${f.id ?? "?"} — ${f.name ?? "?"}`);
      }
    },
    { ok: true, ...info },
  );
  return EXIT.ok;
};
