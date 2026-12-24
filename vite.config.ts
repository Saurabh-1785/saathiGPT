// Builds web/ into dist/web. Three pages, three bundles: the chat page never loads console code
// (section 16, item 8). scripts/check-web.ts checks the chat page's size after the build.
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

// In development, the same paths as the server: /c/{token} and /demo.
function pagePaths(): Plugin {
  return {
    name: 'page-paths',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url?.startsWith('/c/')) req.url = '/chat.html';
        else if (req.url === '/demo') req.url = '/demo.html';
        next();
      });
    },
  };
}

export default defineConfig({
  root: 'web',
  plugins: [tailwindcss(), pagePaths()],
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
    rollupOptions: {
      input: { index: 'web/index.html', chat: 'web/chat.html', demo: 'web/demo.html' },
    },
  },
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/health': 'http://localhost:8080',
    },
  },
});
