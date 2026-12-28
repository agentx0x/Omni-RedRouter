import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '../../..');

let cachedVersion: string | null = null;

export function getAppVersion(repoRoot = REPO_ROOT): string {
  if (repoRoot === REPO_ROOT && cachedVersion) return cachedVersion;
  try {
    const pkgPath = path.join(repoRoot, 'package.json');
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: string };
    const ver = typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '0.1.0';
    if (repoRoot === REPO_ROOT) cachedVersion = ver;
    return ver;
  } catch {
    return '0.1.0';
  }
}
