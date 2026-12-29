import { faCrosshairs, faXmark } from "@fortawesome/free-solid-svg-icons";
import { Icon } from "../../Icon";
import { tipAttrs } from "../../tooltip";
import { type Combatant, type EncounterState, type ProjectedEncounterState, type WeaponProfile, activeAttack, weaponInstanceKey } from "@lancer-vtt/domain";
import { attackMounts, checkOrdnanceWindow, weaponFireBlock } from "@lancer-vtt/rules";
import { profilePills } from "../attackIntent";
import type { ActionDraft } from "../combatInspector";
import { formatWeaponDamage, formatWeaponRange, weaponChips } from "../weaponFormat";
import { classifyBarrageSlot } from "./chooserClassify";
import { chooserEconomy } from "./inspectorEconomy";

/**
 * The **NPC control surface's inline Barrage chooser** (a mech's Barrage is the token command
 * menu's mount card and fire sequence, `TokenCommandMenuHost.tsx`) — the
 * roll-as-you-assign twin of {@link SkirmishChooser}, expanded in place when the Barrage row is armed
 * (`aim.mode === "barrage"`). A Barrage is 1–2 **independent** shots under one charged Full action, held
 * together by the server's synced **mid-attack lock** ({@link activeAttack}, which covers every
 * attack kind, though this chooser only ever arms a Barrage; the Skirmish Aux-rider surface is
 * CLI-only). The flow: arm a
 * weapon **card** (reusing Skirmish's cards + profile pills + acc/diff stepper) → the next BOARD click
 * on an eligible target resolves THAT one shot (`request_barrage`; the host's `outOfRangeTargetIds`
 * keys the range gate to the armed weapon) → the weapon auto-disarms → this chooser re-renders the
 * remaining **legal** cards + an explicit **END BARRAGE** button. **There is NO FIRE button** (the
 * board click fires each shot).
 *
 * **Everything mid-attack is read from the synced lock, never local UI state** (the load-bearing rule):
 * which weapons have FIRED, which remain a legal next shot (the {@link checkBarrageContinuation} mirror —
 * not-already-fired / not-Superheavy / no-Superheavy-already / <2 fired), and whether to show END BARRAGE
 * (mid-attack) all derive from `activeAttack(state.activation)` + the action budget. The engine is the
 * wall — the cards only mirror its per-shot legality as affordances; a shot that slips through is the
 * authority's to reject. A weaponless mech's Barrage stays CLI-only here (the board flow needs a card).
 *
 * **Mounts first (R7, `decisions/0049`'s 2026-09-24 amendment).** Before the first shot the chooser
 * shows one toggle per mount (a mount is pickable when one of its weapons can fire; an NPC's
 * weapons are each their own mount), a Superheavy's mount is picked alone, and a weapon off the
 * picked mounts is greyed. The pick rides the aim (`aim.mounts`) onto the
 * opener's `request_barrage.mounts`; from then on the lock's mounts are the set.
 *
 * The one per-card wall that is NOT about the weapon's own state is **ORDNANCE** (RAW Core p.105):
 * `"ordnance-window"` greys an Ordnance card once the cost-keyed turn-virgin window has closed. It
 * bites on the OPENER in the ordinary table case — `fullAvailable` reads only `budget.actions`, so a
 * mech that MOVED still holds its Full action and the card used to look armable — while a
 * CONTINUATION reads the lock's window snapshot and stays armable, exactly as the server does.
 */
export function BarrageChooser({
  combatant: c,
  state,
  aim,
  setAim,
  onEndAttack,
}: {
  combatant: Combatant;
  /**
   * The state every economy read below composes against — the caller hands over
   * {@link InspectorEconomy}`.state` (`combatWindows/inspectorEconomy.ts`), which is the real
   * `EncounterState` in every ordinary case and `previewActivation`'s hypothetical
   * post-activation state when this unit is `"ready"` and the viewer controls it (2.3 / D4). That
   * is deliberate and load-bearing: the room folds a real `activate_unit` in front of such a
   * unit's first action and runs its own gate ladder against exactly this object, so composing
   * the untouched reads against it is what keeps this panel and the server from disagreeing about
   * a pre-activation Barrage. Read-only — never dispatched, never applied (see
   * `previewActivation`'s never-commit invariant).
   */
  state: EncounterState;
  /** The armed draft — guaranteed barrage-mode + `attackerId === combatant.id` by the caller. */
  aim: Extract<ActionDraft, { mode: "barrage" }>;
  setAim: (a: ActionDraft | null) => void;
  /** Dispatch `end_attack` — the abandon-after-one close. */
  onEndAttack: () => void;
}) {
  const weapons = c.base.weapons ?? [];
  // `turnOpen` — this unit's turn is the one on the `state` prop: genuinely mid-turn, or the
  // previewed turn its first action would fold open (2.3 / D4 — see the `state` prop's doc).
  const { turnOpen, fullAvailable } = chooserEconomy(state, c.id);
  // The mid-attack lock is the source of truth — only the acting actor mid-attack has one. A
  // previewed turn carries no `attack` at all (`previewActivation` mints a bare acting arm), so a
  // pre-activation Barrage correctly reads as an opener rather than inheriting a stale lock.
  const lock = turnOpen ? activeAttack(state.activation) : null;
  const fired = lock?.weapons ?? [];
  const midAttack = lock !== null;
  // Terminal: the Barrage has closed (no lock) AND there is no Full action to open a fresh one — i.e. it's
  // spent. (Mirrors the auto-close: a two-weapon close, a lone Superheavy/weaponless shot, or END BARRAGE.)
  const complete = turnOpen && !midAttack && !fullAvailable && weapons.length > 0;

  const chosenWeapon = weapons.find((w) => weaponInstanceKey(w) === aim.weaponId);
  const projectedProfiles: ProjectedEncounterState = state;
  const pills = chosenWeapon ? profilePills(chosenWeapon, aim.profileId, projectedProfiles.activeProfiles?.[c.id]?.[weaponInstanceKey(chosenWeapon)]) : [];

  const committed = lock?.mounts ?? aim.mounts ?? [];
  const weaponSlot = (w: WeaponProfile) => classifyBarrageSlot({ weapon: w, combatant: c, state, fired, mounts: committed, midAttack, fullAvailable });
  const ordnanceWindow = checkOrdnanceWindow(state, c.id);
  const mountChoices = attackMounts(state, c.id).map((m) => ({
    key: m.key,
    label: m.weapons.map((w) => w.name).join(" + "),
    superheavy: m.weapons.some((w) => w.mount === "Superheavy"),
    pickable: m.weapons.some((w) => weaponFireBlock({ state, attackerId: c.id, weapon: weaponInstanceKey(w), ordnanceWindow }) === undefined),
  }));
  // Toggle a mount: a Superheavy's is picked alone; otherwise the newest two.
  const toggleMount = (key: string, superheavy: boolean) => {
    const cur = aim.mounts ?? [];
    const next = cur.includes(key)
      ? cur.filter((m) => m !== key)
      : superheavy
        ? [key]
        : [...cur.filter((m) => !mountChoices.find((x) => x.key === m)?.superheavy), key].slice(-2);
    const chosen = weapons.find((w) => weaponInstanceKey(w) === aim.weaponId);
    const keepWeapon = chosen !== undefined && classifyBarrageSlot({ weapon: chosen, combatant: c, state, fired, mounts: next, midAttack, fullAvailable }) === "armable";
    setAim({ ...aim, mounts: next, ...(keepWeapon ? {} : { weaponId: "", profileId: "" }) });
  };

  return (
    <div className="skirmish-hud" role="group" aria-label="Barrage">
      <div className="skirmish-hud-head">
        <span className="skirmish-hud-title">
          <Icon icon={faCrosshairs} />
          <Icon icon={faCrosshairs} className="icon-lead" />BARRAGE
        </span>
        <button type="button" className="skirmish-hud-x" onClick={() => setAim(null)} aria-label="cancel barrage" {...tipAttrs({ label: "Cancel barrage", key: "Esc" })}>
          <Icon icon={faXmark} />
        </button>
      </div>

      {!turnOpen ? (
        <div className="skirmish-hud-empty">ACTIVATE this mech's turn to Barrage.</div>
      ) : weapons.length === 0 ? (
        <div className="skirmish-hud-empty">
          NO WEAPONS — a weaponless Barrage is CLI-only (<code>lvtt encounter barrage</code>).
        </div>
      ) : complete ? (
        <div className="skirmish-hud-empty">BARRAGE COMPLETE — Full action spent.</div>
      ) : (
        <>
          {midAttack && (
            <div className="skirmish-hud-target">
              BARRAGE IN PROGRESS — {fired.length} fired · click a card, then a target
            </div>
          )}

          {!midAttack && mountChoices.length > 0 && (
            <div className="skirmish-hud-profiles" role="group" aria-label="barrage mounts">
              {mountChoices.map((m) => {
                const on = committed.includes(m.key);
                return (
                  <button
                    key={m.key}
                    type="button"
                    className={`skirmish-hud-prof${on ? " is-sel" : ""}`}
                    aria-pressed={on}
                    disabled={!m.pickable}
                    title={m.superheavy ? "Superheavy — fires alone" : m.pickable ? undefined : "nothing on this mount can fire right now"}
                    onClick={() => toggleMount(m.key, m.superheavy)}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          )}

          <div className="skirmish-hud-weapons">
            {weapons.map((w) => {
              const key = weaponInstanceKey(w);
              const slot = weaponSlot(w);
              const sel = key === aim.weaponId;
              const chips = weaponChips(w);
              return (
                <button
                  key={key}
                  type="button"
                  className={`skirmish-hud-wpn${sel ? " is-sel" : ""}`}
                  aria-pressed={sel}
                  disabled={slot !== "armable" && slot !== "rider"}
                  title={
                    slot === "destroyed"
                      ? "destroyed — permanently excluded from Barrage"
                      : slot === "rider"
                        ? "Aux rider — fires free, no additional shot spent"
                        : slot === "fired"
                          ? "already fired this Barrage"
                          : slot === "discharged"
                            ? `discharged (Recharge ${w.recharge}+) — awaits ${c.name}'s next start-of-turn recharge roll`
                            : slot === "unloaded"
                              ? `unloaded — reload with ${c.kind === "pilot" ? "RELOAD" : "STABILIZE"}`
                              : slot === "limited"
                                ? `out of charges (Limited ${w.limited}) — depleted for the rest of the encounter`
                                : // The Ordnance timing wall (RAW p.105), worded off the server's own rejection
                                  // text so the pre-click annotation matches the post-click toast.
                                  slot === "ordnance-window"
                                  ? `${w.name} is Ordnance — can only be fired before ${c.name} moves or takes any other action this turn (excepting Protocols); this turn's window has closed`
                                  : slot === "blocked"
                                    ? "not a legal next shot"
                                    : slot === "uncommitted"
                                      ? "not on a committed mount — pick its mount above"
                                      : undefined
                  }
                  onClick={() => setAim({ ...aim, weaponId: sel ? "" : key, profileId: "" })}
                >
                  <span className="skirmish-hud-wpn-top">
                    <span className={`skirmish-hud-wpn-name${slot === "destroyed" ? " is-destroyed" : ""}`}>{w.name}</span>
                    <span className={`skirmish-hud-wpn-dmg${slot === "unloaded" ? " is-unloaded" : ""}${slot === "destroyed" ? " is-destroyed" : ""}`}>
                      {slot === "destroyed"
                        ? "DESTROYED"
                        : slot === "fired"
                          ? "FIRED"
                          : slot === "discharged"
                            ? "DISCHARGED"
                            : slot === "unloaded"
                              ? "UNLOADED"
                              : slot === "limited"
                                ? "DEPLETED"
                                : slot === "ordnance-window"
                                  ? "WINDOW CLOSED"
                                  : formatWeaponDamage(w.damage)}
                    </span>
                  </span>
                  {slot === "rider" && <span className="skirmish-hud-rider-badge">RIDER (free)</span>}
                  {w.range && w.range.length > 0 && (
                    <span className="skirmish-hud-wpn-range">{formatWeaponRange(w.range)}</span>
                  )}
                  {chips.length > 0 && (
                    <span className="skirmish-hud-wpn-tags">
                      {chips.map((t) => (
                        <span key={t} className="skirmish-hud-chip">
                          {t}
                        </span>
                      ))}
                    </span>
                  )}
                  {w.effect && <span className="skirmish-hud-wpn-effect">{w.effect}</span>}
                </button>
              );
            })}
          </div>

          {pills.length > 0 && (
            <div className="skirmish-hud-profiles">
              {pills.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`skirmish-hud-prof${p.selected ? " is-sel" : ""}`}
                  aria-pressed={p.selected}
                  disabled={p.locked && !p.selected}
                  {...(p.locked ? tipAttrs({ label: p.selected ? "Live mode — set by the weapon's state" : "Locked — the weapon's state sets this mode" }) : {})}
                  onClick={() => {
                    if (!p.locked) setAim({ ...aim, profileId: p.pid });
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}

          <div className="skirmish-hud-acc">
            <span className="skirmish-hud-acc-label">ACC / DIFF</span>
            <div className="skirmish-hud-stepper">
              <button
                type="button"
                className="skirmish-hud-step"
                aria-label="decrease accuracy"
                {...tipAttrs({ label: "Decrease ACC / DIFF", hint: "one less accuracy, or one more difficulty" })}
                onClick={() => setAim({ ...aim, accuracy: aim.accuracy - 1 })}
              >
                −
              </button>
              <span className="skirmish-hud-acc-val">{aim.accuracy > 0 ? `+${aim.accuracy}` : aim.accuracy}</span>
              <button
                type="button"
                className="skirmish-hud-step"
                aria-label="increase accuracy"
                {...tipAttrs({ label: "Increase ACC / DIFF", hint: "one more accuracy, or one less difficulty" })}
                onClick={() => setAim({ ...aim, accuracy: aim.accuracy + 1 })}
              >
                +
              </button>
            </div>
          </div>

          <div className="skirmish-hud-target">{chosenWeapon ? "› click a target" : "› pick a weapon, then click a target"}</div>

          {midAttack && (
            <div className="skirmish-hud-foot">
              <button type="button" className="skirmish-hud-go" onClick={onEndAttack}>
                END BARRAGE
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
