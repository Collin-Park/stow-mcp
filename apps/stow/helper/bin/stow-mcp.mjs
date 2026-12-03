#!/usr/bin/env node
// @ts-check
import { main } from '../src/cli.mjs';
import { realDeps } from '../src/real_deps.mjs';

process.exitCode = await main(process.argv.slice(2), realDeps());
