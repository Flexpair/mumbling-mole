/**
 * Regression test: validate-markdown-structure.sh prints the directory count as a standalone argument.
 *
 * SAST rule bash-code-quality/ambiguous-argument-concatenation flagged
 * `echo "  Directories with markdown: ${#DIR_MD_COUNT[@]}"` for mixing literal text with an
 * `[@]` expansion in one quoted word. Keep the literal in the printf format string and pass
 * the count as its own argument.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

describe('validate-markdown-structure.sh summary', () => {
  test('passes the markdown directory count as a separate printf argument', async () => {
    const script = await readFile(
      path.join(process.cwd(), 'scripts', 'validate-markdown-structure.sh'),
      'utf-8'
    );
    const directoryCountLines = script
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.includes('Directories with markdown:'));

    expect(directoryCountLines).toEqual([
      `printf '  Directories with markdown: %d\\n' "\${#DIR_MD_COUNT[@]}"`,
    ]);
  });
});
