#!/usr/bin/env node
import { main } from '../src/cli.js';

// Piped into what stops reading early, as `| head` does: what's left unsaid is no error.
process.stdout.on('error', (err) => {
  if (err.code !== 'EPIPE') throw err;
  process.exit(process.exitCode ?? 0);
});

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`reader-review: ${err.message}\n`);
  process.exitCode = 1;
}
