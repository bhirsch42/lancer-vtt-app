import { tipAttrs } from "../tooltip";
/**
 * `<TrackBar>` — the shared host-agnostic **tracked-value bar** (HP / heat): a labelled
 * fill bar with `−`/`+` steppers and a direct-set input. The steppers disable at `[0, max]`
 * — mirroring the reducer's clamp as an affordance — and the direct input commits the raw
 * entered value (the reducer clamps a slipped-through out-of-bounds value and the reconcile
 * snaps the display to the clamped truth). Pure presentation: it takes a `value`/`max` and an
 * `onSet` callback, knowing nothing about the encounter room — the host wires `onSet` to a
 * {@link setTrackCommand} dispatch.
 */

export function TrackBar({
  label,
  value,
  max,
  tone,
  disabled,
  onSet,
}: {
  label: string;
  value: number;
  max: number;
  /** Which track this is — drives the fill colour (HP accent, heat warn). */
  tone: "hp" | "heat";
  disabled: boolean;
  onSet: (n: number) => void;
}) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="cw-track">
      <span className="cw-track-label cw-microlabel">{label}</span>
      <div className="cw-track-bar">
        <div className={`cw-track-fill is-${tone}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="cw-track-num">
        {value}/{max}
      </span>
      <div className="cw-track-ctl">
        <button
          onClick={() => onSet(value - 1)}
          disabled={disabled || value <= 0}
          aria-label={`decrement ${label}`}
          {...tipAttrs({ label: `${label} −1` })}
          className="cw-track-step"
        >
          −
        </button>
        <input
          type="number"
          value={value}
          min={0}
          max={max}
          onChange={(e) => {
            // **An EMPTY field is not a zero.** This input is controlled and commits on every
            // change, so clearing the box to retype a value — the ordinary way anyone edits a
            // number input — used to fire a real `set_hp 0` at the authoritative server, because
            // `Number("")` is `0` and the bare `Number.isFinite` guard below happily accepts it.
            // The cost is not cosmetic: every commit is a broadcast command, so a mid-backspace
            // zero lands a phantom "Set HP → 0" line in the shared COMMS feed and a phantom entry
            // on the shared undo stack that the GM then has to step back past. Reaching 0 stays
            // available, but only as a deliberate gesture — a typed literal `0`, or the `−`
            // stepper, which disables at 0.
            if (e.target.value === "") return;
            const n = Number(e.target.value);
            if (Number.isFinite(n)) onSet(n);
          }}
          disabled={disabled}
          aria-label={`set ${label}`}
          className="cw-field is-num is-center"
        />
        <button
          onClick={() => onSet(value + 1)}
          disabled={disabled || value >= max}
          aria-label={`increment ${label}`}
          {...tipAttrs({ label: `${label} +1` })}
          className="cw-track-step"
        >
          +
        </button>
      </div>
    </div>
  );
}
