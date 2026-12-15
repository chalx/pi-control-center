// PCC-006: `npm start` and `npm run demo` are one command. This runs as the `prestart` / `predemo`
// lifecycle script and builds only when the built output is missing. Building needs the
// devDependencies (present after `npm ci`); an installed package already ships dist/, so this is a
// no-op there. Exit 0 = output present; otherwise exit with the build's status.
import { access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const required = ['dist/server/cli.js', 'dist/web/index.html'];

let missing = false;
for (const file of required) {
  try {
    await access(file);
  } catch {
    missing = true;
  }
}
if (!missing) process.exit(0);

console.log(`Missing ${required.join(' or ')}; running "npm run build" first.`);
const result = spawnSync('npm', ['run', 'build'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
