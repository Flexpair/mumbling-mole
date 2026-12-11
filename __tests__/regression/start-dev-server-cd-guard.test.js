/**
 * Regression test: start-dev-server.sh stops when it cannot enter its own directory.
 *
 * SAST rule bash-code-quality/handle-cd-failures only accepts a directory change
 * written as `cd ... || exit`; it still flagged an `if ! cd ...` guard. The guard
 * must abort on its own because bash suspends `set -e` in conditional contexts,
 * and it must reject an empty path because `cd ""` succeeds without changing
 * directory. Otherwise the build and websockify launch would run from the
 * caller's working directory.
 */

import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CONTINUED = 'continued past directory guard';

async function readDirectoryGuard() {
  const lines = (await readFile(path.join(process.cwd(), 'start-dev-server.sh'), 'utf-8')).split('\n');
  const start = lines.findIndex((line) => line.startsWith('SCRIPT_DIR='));
  const end = lines.findIndex((line) => line.startsWith('cd -- "${SCRIPT_DIR}"'));

  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return lines.slice(start + 1, end + 1);
}

function runGuardWithoutErrexit(guard, scriptDir) {
  const program = `SCRIPT_DIR="$1"\n${guard.join('\n')}\necho "${CONTINUED} in $PWD"`;
  return spawnSync('bash', ['-c', program, 'start-dev-server.sh', scriptDir], { encoding: 'utf-8' });
}

describe('start-dev-server.sh directory guard', () => {
  test('handles a failed cd with the `cd ... || exit` form', async () => {
    const guard = await readDirectoryGuard();

    expect(guard.at(-1)).toMatch(/ \|\| exit\b/);
  });

  test.each([
    ['a missing directory', '/nonexistent/mumbling-mole', 'cd: /nonexistent/mumbling-mole:'],
    ['an empty path', '', 'Failed to resolve script directory'],
  ])('exits before later commands run for %s', async (_, scriptDir, diagnostic) => {
    const result = runGuardWithoutErrexit(await readDirectoryGuard(), scriptDir);

    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain(CONTINUED);
    expect(result.stderr).toContain(diagnostic);
  });

  test('continues inside an existing script directory', async () => {
    const scriptDir = os.tmpdir();
    const result = runGuardWithoutErrexit(await readDirectoryGuard(), scriptDir);

    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(`${CONTINUED} in ${scriptDir}`);
  });
});
