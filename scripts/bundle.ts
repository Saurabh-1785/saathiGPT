// Bundles the server and its libraries into one file, dist/server.mjs (section 16.9).
import { copyFileSync } from 'node:fs';
import { build } from 'esbuild';

await build({
  entryPoints: ['src/server.ts'],
  outfile: 'dist/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  legalComments: 'none',
  logLevel: 'warning',
  // Some libraries still call require(); give the ES module bundle one.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

// Read at the first look at the metrics page, from next to the code that asks for it.
copyFileSync('src/db/metrics.sql', 'dist/metrics.sql');
