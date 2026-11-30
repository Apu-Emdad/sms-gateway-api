/**
 * Runs before dev, build, start and test scripts. The project needs the Node version in .nvmrc,
 * so stop early with a clear message instead of a confusing crash.
 */
import { readFileSync } from 'node:fs';

const required = Number(
  readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').trim(),
);
const current = Number(process.versions.node.split('.')[0]);

if (current < required) {
  console.error(
    `\n  This project needs Node ${required}, but this terminal uses Node ${process.versions.node}.\n` +
      `  Run: nvm use\n`,
  );
  process.exit(1);
}
