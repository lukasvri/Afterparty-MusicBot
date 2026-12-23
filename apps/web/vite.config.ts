import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-cloudflare';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

/** The floor of docs/TOOLCHAIN.md. */
const OLDEST = ['chrome94', 'edge94', 'firefox100', 'safari15.4'];

export default defineConfig({
  // TV browsers stay on the Chromium they were sold with. A newer target would write syntax and
  // media queries they cannot read, and TV mode would lose its layout. Missing methods are not
  // added here, see lib/abort-signals.ts.
  build: { target: OLDEST, cssTarget: OLDEST },
  resolve: { alias: { '@': fileURLToPath(new URL('../..', import.meta.url)) } },
  plugins: [
    sveltekit({
      // Keep existing local databases where earlier versions stored them.
      adapter: adapter({ persistState: { path: '.wrangler/state' } }),
      appDir: 'afterparty-app',
      files: { assets: '../../public' },
      csrf: { trustedOrigins: [] },
      csp: {
        mode: 'auto',
        directives: {
          'default-src': ['self'],
          'script-src': ['self', 'https://www.youtube.com', 'https://s.ytimg.com'],
          // Player geometry and Svelte transitions use element style attributes.
          'style-src': ['self'],
          'style-src-attr': ['unsafe-inline'],
          'img-src': ['self', 'https:', 'data:', 'blob:'],
          'media-src': ['self', 'https:', 'blob:'],
          'frame-src': ['https://www.youtube.com', 'https://www.youtube-nocookie.com'],
          'base-uri': ['self'],
          'object-src': ['none'],
          'frame-ancestors': ['none'],
          'form-action': ['self'],
        },
      },
    }),
  ],
  server: {
    fs: { allow: ['../..'] },
  },
});
