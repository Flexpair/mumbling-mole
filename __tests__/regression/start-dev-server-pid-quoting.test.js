/**
 * Regression test: start-dev-server.sh records the websockify PID with a quoted expansion.
 *
 * SAST rule bash-security/double-quote-variable-expansions flagged the unquoted
 * `echo $! > /tmp/entrypoint.pid`. Keep the expansion quoted so the recorded PID
 * is never subject to word splitting or glob expansion.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

describe('start-dev-server.sh PID file', () => {
  test('records the background PID with a quoted expansion', async () => {
    const script = await readFile(path.join(process.cwd(), 'start-dev-server.sh'), 'utf-8');
    const pidFileWrites = script
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.includes('> /tmp/entrypoint.pid'));

    expect(pidFileWrites).toEqual(['echo "$!" > /tmp/entrypoint.pid']);
  });
});
