import { lstatSync, readdirSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { extname, join } from 'node:path';

export interface StaticAssetEntry {
  filePath: string;
  contentType: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

const SAFE_ASSET_NAME = /^[\w.-]+\.(?:js|css|svg|png|woff2|ico)$/;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;

/**
 * Builds an exact-path static asset allowlist from a built Vite `dist/web/` directory.
 * Request URLs are only ever looked up by exact Map equality — user input never enters path.join.
 */
export function loadAssetAllowlist(webDir: string): Map<string, StaticAssetEntry> {
  const allowlist = new Map<string, StaticAssetEntry>();
  const indexPath = join(webDir, 'index.html');
  try {
    const st = lstatSync(indexPath);
    if (st.isFile() && !st.isSymbolicLink()) {
      allowlist.set('/', { filePath: indexPath, contentType: MIME_TYPES['.html'] });
    }
  } catch {
    return allowlist;
  }

  const assetsDir = join(webDir, 'assets');
  try {
    const dirStat = lstatSync(assetsDir);
    if (dirStat.isDirectory() && !dirStat.isSymbolicLink()) {
      for (const entry of readdirSync(assetsDir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.isSymbolicLink()) continue;
        if (!SAFE_ASSET_NAME.test(entry.name)) continue;
        const ext = extname(entry.name);
        const contentType = MIME_TYPES[ext];
        if (!contentType) continue;
        allowlist.set(`/assets/${entry.name}`, {
          filePath: join(assetsDir, entry.name),
          contentType,
        });
      }
    }
  } catch {
    // No assets subdirectory yet; '/' alone stays allowlisted.
  }

  return allowlist;
}

/** Reads an allowlisted regular file without following symlinks and within a strict byte bound. */
export async function readSafeAsset(entry: StaticAssetEntry): Promise<Buffer | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(entry.filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = await handle.stat();
    if (!st.isFile() || st.size > MAX_ASSET_BYTES) return null;
    const buf = Buffer.alloc(st.size);
    const { bytesRead } = await handle.read(buf, 0, st.size, 0);
    return buf.subarray(0, bytesRead);
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}
