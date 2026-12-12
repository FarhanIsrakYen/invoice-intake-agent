const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const {
  pdfTableText,
  tableRows,
} = require('../dist/modules/extraction/pdf-table-text');
async function text(file) {
  return pdfTableText(
    await readFile(`invoices/${file}`),
    AbortSignal.timeout(30000),
  );
}
test('PDF.js decodes Japanese CMaps and preserves unit cells in the first invoice', async () => {
  const result = await text('invoice_01.pdf');
  assert.match(result, /数量 \| 単位 \| 単価/);
  assert.match(result, /精密部品A-100 \| 120 \| 個 \| 1,250 \| 150,000/);
  assert.match(result, /梱包・輸送費 \|.*式.*18,000/);
});
test('PDF.js includes all 26 rows across both pages without losing repeated units', async () => {
  const result = await text('invoice_02.pdf');
  assert.match(result, /Page 1 of 2/);
  assert.match(result, /Page 2 of 2/);
  const rows = result
    .split('\n')
    .filter((row) => /^治具部材 No\.\d{3}/.test(row));
  assert.equal(rows.length, 26);
  for (let index = 0; index < rows.length; index++) {
    assert.match(
      rows[index],
      new RegExp(
        `No\\.${String(index + 1).padStart(3, '0')} \\| \\d+ \\| 個 \\|`,
      ),
    );
  }
});
test('PDF.js falls back to the original scanned PDF without inventing supplemental text', async () => {
  assert.equal(await text('invoice_09.pdf'), null);
});
test('row grouping orders columns and ignores vertical/nonfinite observations', () => {
  const cell = (str, x, y, dir = 'ltr') => ({
    str,
    dir,
    transform: [1, 0, 0, 1, x, y],
    height: 10,
  });
  assert.equal(
    tableRows([
      cell('個', 100, 50),
      cell('2', 50, 50.1),
      cell('部品', 0, 50),
      cell('other row', 0, 30),
      cell('ignored', Infinity, 50),
      cell('vertical', 0, 50, 'ttb'),
    ]),
    '部品 | 2 | 個\nother row',
  );
});
test('aborted PDF preparation does not produce a partial supplement', async () => {
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    pdfTableText(await readFile('invoices/invoice_02.pdf'), abort.signal),
  );
});
