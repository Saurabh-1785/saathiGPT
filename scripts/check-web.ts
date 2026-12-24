// Runs in `npm run build`, after Vite (section 16, item 8). Fails the build when the chat page
// is 100 KB or more compressed, or when it loads a file of the home page and console bundle.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const ROOT = 'dist/web';
const LIMIT = 100 * 1024;

// Every /assets/ file a page loads at start: scripts, styles and module preloads.
function assetsOf(page: string): string[] {
  const html = readFileSync(join(ROOT, page), 'utf8');
  return [...new Set([...html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)].map((m) => m[1]!))];
}

const gz = (file: string) => gzipSync(readFileSync(join(ROOT, file)), { level: 9 }).length;

const chat = assetsOf('chat.html');
const consoleEntry = assetsOf('index.html').filter((a) => a.endsWith('.js') && a.includes('/index-'));
const shared = chat.filter((a) => consoleEntry.includes(a));
const total = gz('chat.html') + chat.reduce((sum, a) => sum + gz(a), 0);

process.stdout.write(`chat page: ${chat.length} files, ${(total / 1024).toFixed(1)} KB gzip (limit ${LIMIT / 1024} KB)\n`);
if (total >= LIMIT) {
  process.stderr.write('the chat page is too big\n');
  process.exit(1);
}
if (shared.length) {
  process.stderr.write(`the chat page loads console code: ${shared.join(', ')}\n`);
  process.exit(1);
}
