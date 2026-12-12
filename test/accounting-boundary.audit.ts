import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

it('preserves the supplied section 8 accounting source except boundary whitespace and line endings', async () => {
  if (!existsSync('TAKE_HOME.md')) {
    throw new Error(
      'Source audit requires the original TAKE_HOME.md in the project root. Restore it before running test:accounting-boundary.',
    );
  }
  const assignment = await readFile('TAKE_HOME.md', 'utf8');
  const section = assignment.split('## 8. Accounting system API source')[1];
  expect(section).toBeDefined();
  const original = section?.split('```python')[1]?.split('```')[0];
  expect(original).toBeDefined();
  const canonical = (value: string) => value.replace(/\r\n/g, '\n').trim();
  expect(canonical(await readFile('accounting_api.py', 'utf8'))).toBe(
    canonical(original ?? ''),
  );
});
