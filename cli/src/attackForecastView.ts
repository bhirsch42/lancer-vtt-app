/**
 * The pure half of `lvtt encounter forecast-attack` (`projects/target-hover-forecast.md` 2.1):
 * forecast one attack over a state and an overlay, mask it for one viewer, and format it. The
 * verb (`encounter-attack-verbs.ts`'s `vForecastAttack`) only fetches the state and the overlay
 * and prints what this returns, so the tests drive this directly without a server.
 *
 * The forecasting, masking and wording are `@lancer-vtt/rules`' `viewAttackForecast` and
 * `attackForecastRows`, shared with the browser's hover panel; this file only joins the rows into
 * terminal lines and adds the CLI's `--choice` hint.
 */
import type { EncounterState, MaskedAttackForecast } from "@lancer-vtt/domain";
import { attackForecastRows, forecastAreaAttack, viewAttackForecast, type ForecastAttackArgs, type ForecastDependsOn, type ForecastViewer, type LoadedOverlay } from "@lancer-vtt/rules";

export type { ForecastDependsOn, ForecastViewer };

export type ForecastAttackReport =
  | { ok: true; forecast: MaskedAttackForecast; dependsOn?: ForecastDependsOn; lines: string[] }
  | { ok: false; illegal: string };

/** Forecast, mask, and format one attack. Pure: sends nothing. */
export function forecastAttackReport(args: {
  state: EncounterState;
  overlay: LoadedOverlay;
  attack: Omit<ForecastAttackArgs, "overlay">;
  viewer: ForecastViewer;
}): ForecastAttackReport {
  const view = viewAttackForecast(args);
  if (!view.ok) return view;
  return { ...view, lines: forecastAttackLines({ state: args.state, forecast: view.forecast, dependsOn: view.dependsOn }) };
}

/**
 * An area attack aimed at a cell, forecast per caught target in catch order (`event-engine-to-hit`
 * 5.3): each target's report is {@link forecastAttackReport}'s with the same aim, so it reads the
 * catch's size and the Blast's measuring center. Empty when the weapon has no area or catches nobody.
 */
export function forecastAreaAttackReports(args: {
  state: EncounterState;
  overlay: LoadedOverlay;
  attack: Omit<ForecastAttackArgs, "overlay" | "targetId">;
  viewer: ForecastViewer;
}): { targetId: string; report: ForecastAttackReport }[] {
  const { state, overlay, attack, viewer } = args;
  const caught = forecastAreaAttack(state, { ...attack, overlay }).map((f) => f.targetId);
  return caught.map((targetId) => ({ targetId, report: forecastAttackReport({ state, overlay, viewer, attack: { ...attack, targetId } }) }));
}

/** The human lines: the net line, the roll line, hit chance, damage modifiers, riders, warnings. */
export function forecastAttackLines(args: { state: EncounterState; forecast: MaskedAttackForecast; dependsOn?: ForecastDependsOn | undefined }): string[] {
  const { dependsOn } = args;
  const rows = attackForecastRows(args.state, args.forecast);
  const lines: string[] = [];

  const bits = rows.contributions.map((c) => `${c.name} ${c.valueText}${c.via !== undefined ? ` via ${c.via}` : ""}`);
  lines.push(bits.length > 0 ? `${rows.netLabel} net:  ${bits.join(" · ")}` : rows.netLabel);

  const cap = rows.defence.capNote !== undefined ? ` (${rows.defence.capNote})` : "";
  lines.push(`${rows.rollText}   vs ${rows.defence.label} ${rows.defence.valueText}${cap}`);

  lines.push(`HIT ${rows.hitChance.hit}  CRIT ${rows.hitChance.crit}`);
  if (rows.damage === null) lines.push("no weapon damage");
  else if (rows.damage.length > 0) lines.push(rows.damage.join("   "));

  lines.push(...rows.riders);
  if (dependsOn !== undefined) lines.push(`depends on "${dependsOn.prompt}" — preselect with --choice ${dependsOn.promptId}=<${dependsOn.options.join("|")}>`);
  for (const w of rows.warnings) lines.push(`warning: ${w}`);
  return lines;
}
