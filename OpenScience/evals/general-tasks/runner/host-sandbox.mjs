import path from 'node:path';
import { accessSync, constants, readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';

// A sealed image profile can still point at the image's absolute runner path.
// Use the staged copy of the same launcher and inherit its refusal signatures.
export function hostSandboxPatch(tree, platform) {
  if (platform === 'darwin') return '\n- id: sandbox\n  config:\n    runnerCommand: []\n    runnerFailureSignatures: []\n';
  if (platform !== 'linux') throw new Error('No supported sandbox for this evaluation host');
  const runner = path.resolve(tree, 'lib/evimed/evimed-landlock-run');
  accessSync(runner, constants.X_OK);
  // Cordis replaces the whole config object for this row. Carry forward all
  // refusal signatures from the staged version, even when the seed is cached.
  const rows = parse(readFileSync(path.join(tree, 'opt/socket/cordis.patch.yml'), 'utf8'), { logLevel: 'error' });
  const config = rows.find(row => row.id === 'sandbox')?.config;
  if (!config?.runnerFailureSignatures?.length) throw new Error('Missing sandbox failure signatures');
  return '\n' + stringify([{ id: 'sandbox', config: { ...config, runnerCommand: [runner] } }]);
}
