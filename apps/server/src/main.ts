#!/usr/bin/env -S bun --no-env-file
import { run } from './app.ts';

process.exit(await run(process.argv.slice(2), process.env));
