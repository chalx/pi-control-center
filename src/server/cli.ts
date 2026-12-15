#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHistory, type HistoryStore } from './history.js';
import { createApp, parseArgs, serverOptions } from './server.js';

// PCC-006: --help and --version are answered before history, artifacts or a listener are opened
// (only package.json is read, for the version). It sits two levels up, the same relative location
// in the repository and inside an installed package.
const VERSION: string = (() => {
  try {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
    ) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
})();

const HELP = `Pi Control Center ${VERSION} - local read-only observability for Pi subagents.

Usage: pi-control-center [options]   (or: npm start -- [options])

Options:
  --demo                        Serve labelled synthetic fixtures only. Never reads real
                                artifacts, history or OLLAMA_API_KEY.
  --port <1-65535>              Loopback listener port (default 3461).
  --root <dir>                  Async run root to index (repeatable). Default: discovers
                                pi-subagents-*/async-subagent-runs directly below the OS temp dir.
  --data-dir <dir>              Local history directory (default ~/.pi-control-center).
  --retention-days <1-3650>     History retention in days (default 30).
  --history-max-records <100-1000000>
                                History record cap (default 20000).
  --summaries                   Opt in to redacted task, mission and goal summary text.
  --session-scan                Opt in to reading parent session files beyond the header line.
  --sessions-root <dir>         Sessions root (default ~/.pi/agent/sessions).
  --missions-root <dir>         Missions root (default ~/.pi/agent/missions).
  --project-root <dir>          Local project root whose tasks/ JSON backlog is read read-only
                                (repeatable).
  --tasks-dir <dir>             Explicit local task directory (repeatable, read-only).
  --budgets <file>              Read-only JSON soft-budget policy file (ignored with --demo).
  --version                     Print the version and exit.
  --help                        Print this help and exit.

Environment:
  OLLAMA_API_KEY                Optional. Enables the read-only Ollama balance card server-side.
                                Sent only to https://ollama.com/api/balance; never reaches the
                                browser, logs or API. Ignored with --demo.

Binds 127.0.0.1 only. Supported: Node 22 and 24 on macOS and Linux. Read-only: no task or
process control. See README.md and docs/PRIVACY.md.
`;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(HELP);
    return;
  }
  if (argv.includes('--version') || argv.includes('-v')) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  const options = parseArgs(argv);
  let history: HistoryStore | null = null;
  if (!options.demo) {
    try {
      history = createHistory({
        dir: options.dataDir ?? join(homedir(), '.pi-control-center'),
        days: options.retentionDays,
        maxRecords: options.historyMaxRecords,
      });
      await history.open();
    } catch (error: unknown) {
      history = null;
      const code = (error as NodeJS.ErrnoException)?.code ?? 'unavailable';
      console.error(`History unavailable: ${code}`);
    }
  }

  const app = createApp({
    ...serverOptions(options),
    history,
    // PCC-005: the only place the environment is read for the balance adapter; demo never reads it.
    ollamaApiKey: options.demo ? null : (process.env.OLLAMA_API_KEY ?? null),
  });
  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    void app
      .close()
      .then(() => history?.close())
      .finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  await app.listen({ port: options.port, host: '127.0.0.1' });
  console.log(
    `Pi Control Center: http://127.0.0.1:${options.port} (${options.demo ? 'demo' : 'local read-only'})`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
