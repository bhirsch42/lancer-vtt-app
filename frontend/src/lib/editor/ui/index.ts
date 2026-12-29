/**
 * The editor-UI primitive barrel — `ThemeScope`, the manufacturer-recolour seam. See
 * `primitives.tsx`. Everything inside a `<ThemeScope accent="#…">` resolves its accent
 * through `var(--editor-accent)`, so it recolours a subtree without forking a component.
 */
export { ThemeScope } from "./primitives";
