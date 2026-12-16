// PCC-009: the environment of every product-CLI process the test suite launches. The only reader of
// OLLAMA_API_KEY in the product is src/server/cli.ts (live mode), so a child that inherits the
// developer shell's environment makes a real request to the Ollama balance endpoint. This helper
// builds the child environment without that one variable by construction: the key is never copied
// and then deleted, and an `undefined` override never becomes the string "undefined". Every other
// variable (PATH, HOME, TMPDIR, npm_*, ...) is preserved so node, npm and mkfifo keep working.
// Test-only: test/ is outside the package.json "files" allowlist and is never packed.

/** The one variable a spawned test child must never inherit. */
export const STRIPPED_ENV_VAR = 'OLLAMA_API_KEY';

/**
 * @param {Record<string, string | undefined>} [overrides] Applied last; entries whose value is
 *   `undefined` are dropped. An explicit OLLAMA_API_KEY here is the only way a child receives one.
 * @param {Record<string, string | undefined>} [base] Defaults to the current environment.
 * @returns {Record<string, string>} A new plain object; neither `base` nor process.env is modified.
 */
export function childEnv(overrides = {}, base = process.env) {
  const env = {};
  for (const [name, value] of Object.entries(base)) {
    if (name.toUpperCase() !== STRIPPED_ENV_VAR && value !== undefined) env[name] = value;
  }
  for (const [name, value] of Object.entries(overrides)) {
    if (value !== undefined) env[name] = value;
  }
  return env;
}
