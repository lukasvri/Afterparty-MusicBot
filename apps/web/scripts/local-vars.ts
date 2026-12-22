import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

/** Settings from the ignored `.dev.vars` files. The repository root wins over `apps/web`. */
export function localVars(web: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const file of [resolve(web, '.dev.vars'), resolve(web, '../../.dev.vars')])
    if (existsSync(file)) Object.assign(values, parseEnv(readFileSync(file, 'utf8')));
  return values;
}
