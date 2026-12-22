import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localVars } from '../scripts/local-vars.ts';

test('local settings come from the documented root file, with apps/web as a fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'afterparty-local-vars-'));
  const web = join(root, 'apps/web');
  try {
    mkdirSync(web, { recursive: true });
    assert.deepEqual(localVars(web), {});
    writeFileSync(join(web, '.dev.vars'), 'ONLY_WEB=web\nSHARED=web\n');
    writeFileSync(join(root, '.dev.vars'), '# note\nSHARED="synthetic root"\nEMPTY=\n');
    assert.deepEqual(localVars(web), { ONLY_WEB: 'web', SHARED: 'synthetic root', EMPTY: '' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
