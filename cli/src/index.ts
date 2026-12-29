#!/usr/bin/env bun
// The `lvtt` binary. Everything lives in `main.ts`, which is importable without side
// effects; this file only runs it against the real process.
import { main } from "./main";

process.exit(await main(process.argv.slice(2)));
