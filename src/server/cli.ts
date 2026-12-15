#!/usr/bin/env node
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHistory, type HistoryStore } from './history.js';
import { createApp, parseArgs, serverOptions } from './server.js';

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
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
