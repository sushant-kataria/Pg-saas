import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const demo = env.VITE_DEMO === '1';
  const here = (file: string) => path.resolve(__dirname, file);
  // The demo build runs the server in the browser with these stand-ins. See demo/README.md.
  const demoAlias = [
    { find: 'pg-api-server', replacement: here('supabase/functions/pg-api/index.ts') },
    { find: /^@workos-inc\/authkit-react$/, replacement: here('demo/authkit.tsx') },
    { find: /^npm:@supabase\/supabase-js.*$/, replacement: here('demo/db.ts') },
    { find: /^npm:jose.*$/, replacement: here('demo/jose.ts') },
    { find: /^jsr:.*$/, replacement: here('demo/deno.ts') },
    { find: /^node:async_hooks$/, replacement: here('demo/scope-storage.ts') },
  ];
  return {
    server: {
      port: 3000,
      host: '0.0.0.0',
      proxy: {
        '/user_management': {
          target: 'https://api.workos.com',
          changeOrigin: true,
          secure: true,
        },
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      demo && {
        name: 'demo-not-in-search',
        transformIndexHtml: () => [{ tag: 'meta', attrs: { name: 'robots', content: 'noindex' }, injectTo: 'head' as const }],
      },
    ],
    define: { __DEMO__: JSON.stringify(demo) },
    resolve: {
      alias: [...(demo ? demoAlias : []), { find: '@', replacement: here('.') }],
    },
    build: {
      // Raise the warning threshold — our bundles are intentionally sizeable.
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          // Split heavy third-party libraries into separate cacheable chunks.
          manualChunks: {
            'react-vendor': ['react', 'react-dom', 'react-router-dom'],
            ...(demo ? {} : { 'workos': ['@workos-inc/authkit-react'] }),
            // Charts and PDF libraries are left out on purpose: they now load only
            // with the screen or button that needs them, not at start-up.
            'capacitor': [
              '@capacitor/core',
              '@capacitor/app',
              '@capacitor/status-bar',
              '@capacitor/splash-screen',
              '@capacitor/keyboard',
            ],
          },
        },
      },
    },
  };
});
