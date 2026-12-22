import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

// Bundle an already tested build. Never publish or read deployment credentials.
const built = '.cloudflare/output/v1/workers/default';
const output = '.svelte-kit/v3-artifact';
// The build records the settings of cloudflare.config.ts, so the bundle cannot drift from them.
const { compatibilityDate, compatibilityFlags } = JSON.parse(
  readFileSync(`${built}/worker.config.json`, 'utf8'),
);
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
writeFileSync(
  `${output}/wrangler.jsonc`,
  JSON.stringify(
    {
      name: 'afterparty-v3-review-local',
      main: 'index.js',
      compatibility_date: compatibilityDate,
      compatibility_flags: compatibilityFlags,
      assets: { directory: `../../${built}/assets`, binding: 'ASSETS', run_worker_first: false },
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'afterparty-v3-review-local',
          database_id: '00000000-0000-4000-8000-000000000000',
        },
      ],
      workers_dev: false,
      preview_urls: false,
    },
    null,
    2,
  ) + '\n',
);
const result = spawnSync(
  process.execPath,
  [
    '--import',
    './scripts/runtime.ts',
    'node_modules/wrangler/bin/wrangler.js',
    'deploy',
    `${built}/bundle/index.js`,
    '--dry-run',
    '--config',
    `${output}/wrangler.jsonc`,
    '--outdir',
    output,
  ],
  { stdio: 'inherit' },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
// Wrangler leaves its own README in the output directory. Replace it.
writeFileSync(
  `${output}/README.md`,
  'Afterparty v3 review bundle. No publication or deployment has occurred.\n\nKeep this directory in the build it came from: its assets are in .cloudflare/output. The generated wrangler.jsonc is a local-only template with a synthetic D1 identity. Apply the existing repository migrations with --local before testing rooms. Use the reviewed operator runbook and explicit approval for deployment.\n',
);
