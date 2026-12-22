import { bindings, defineConfig } from 'cf/config';

/** Local identity only. Deployment settings are applied to `dist/` by `npm run build:cloudflare`. */
export default defineConfig({
  worker: {
    name: 'afterparty-web-local',
    compatibilityDate: '2026-05-15',
    compatibilityFlags: ['nodejs_compat'],
    assets: { runWorkerFirst: false },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({
        name: 'afterparty-web-local',
        id: '00000000-0000-4000-8000-000000000000',
      }),
    },
    workersDev: false,
    previewUrls: false,
  },
});
