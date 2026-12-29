/**
 * Tiny, dependency-free argv parser. Pure (argv in → parsed out) so the parsing
 * rules are unit-testable without spawning a process.
 *
 * Supports: `--flag`, `--key value`, `--key=value`, repeated keys (collected
 * into an array), and bare positionals. We keep it minimal on purpose — the CLI
 * is a thin driver, not a framework.
 */

export type ParsedArgs = {
  /** Bare positional args, in order (e.g. the subcommand + its operands). */
  positionals: string[];
  /** Boolean flags that were present (`--json`, `--all`, `--help`). */
  flags: Set<string>;
  /** `--key value` options. Last-write-wins for the single-value accessor. */
  options: Map<string, string[]>;
}

/** Flags that never take a value (so `--json ls` doesn't eat `ls`). */
const BOOLEAN_FLAGS = new Set([
  "json",
  "all",
  "help",
  "h",
  // `lvtt game` flags that take no value.
  "clear",
  "clear-banner",
  // `lvtt roster npc-wear set --destroyed`.
  "destroyed",
  // `lvtt encounter ruling --stack`.
  "stack",
]);

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Set<string>();
  const options = new Map<string, string[]>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      // Everything after `--` is positional.
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eq = body.indexOf("=");
      if (eq !== -1) {
        const key = body.slice(0, eq);
        addOption(options, key, body.slice(eq + 1));
        continue;
      }
      if (BOOLEAN_FLAGS.has(body)) {
        flags.add(body);
        continue;
      }
      // `--key value`: consume the next arg as the value if present and not
      // itself a flag; otherwise treat as a bare boolean flag.
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        addOption(options, body, next);
        i++;
      } else {
        flags.add(body);
      }
      continue;
    }
    if (arg === "-h") {
      flags.add("h");
      continue;
    }
    positionals.push(arg);
  }

  return { positionals, flags, options };
}

function addOption(options: Map<string, string[]>, key: string, value: string): void {
  const existing = options.get(key);
  if (existing) existing.push(value);
  else options.set(key, [value]);
}

/** First value for a `--key value` option, if any. */
export function optionValue(parsed: ParsedArgs, key: string): string | undefined {
  return parsed.options.get(key)?.[0];
}

/** All values for a repeated `--key value` option. */
export function optionValues(parsed: ParsedArgs, key: string): string[] {
  return parsed.options.get(key) ?? [];
}

export function hasFlag(parsed: ParsedArgs, ...names: string[]): boolean {
  return names.some((n) => parsed.flags.has(n));
}
