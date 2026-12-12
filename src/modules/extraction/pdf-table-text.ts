import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { dirname, join } from 'node:path';

const MAX_PAGES = 40;
const MAX_CHARACTERS = 60000;
const MAX_ITEMS_PER_PAGE = 20000;

/** Keep PDF cells on their printed row instead of flattening a table into words. */
export function tableRows(items: readonly TextItem[]): string {
  const cells = items
    .filter(
      (item) =>
        item.str.trim() &&
        item.dir !== 'ttb' &&
        item.transform.every(Number.isFinite),
    )
    .map((item) => ({
      text: item.str.trim(),
      x: item.transform[4] as number,
      y: item.transform[5] as number,
      tolerance: Math.min(2, Math.max(0.5, Math.abs(item.height) * 0.15)),
    }))
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Array<{ y: number; cells: typeof cells }> = [];
  for (const cell of cells) {
    const row = rows.at(-1);
    if (row && Math.abs(row.y - cell.y) <= cell.tolerance) row.cells.push(cell);
    else rows.push({ y: cell.y, cells: [cell] });
  }
  return rows
    .map((row) =>
      row.cells
        .sort((a, b) => a.x - b.x)
        .map((cell) => cell.text)
        .join(' | '),
    )
    .join('\n');
}

/** Supplemental observations only. The original PDF remains the primary input. */
export async function pdfTableText(
  bytes: Buffer,
  signal: AbortSignal,
): Promise<string | null> {
  signal.throwIfAborted();
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const resources = dirname(require.resolve('pdfjs-dist/package.json'));
  const task = getDocument({
    data: Uint8Array.from(bytes),
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    cMapUrl: join(resources, 'cmaps').replaceAll('\\', '/') + '/',
    cMapPacked: true,
    standardFontDataUrl:
      join(resources, 'standard_fonts').replaceAll('\\', '/') + '/',
    verbosity: 0,
  });
  const abort = () => {
    void task.destroy().catch(() => undefined);
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const document = await task.promise;
    if (document.numPages > MAX_PAGES) return null;
    const pages: string[] = [];
    let length = 0;
    for (let index = 1; index <= document.numPages; index++) {
      signal.throwIfAborted();
      const page = await document.getPage(index);
      try {
        const content = await page.getTextContent();
        if (content.items.length > MAX_ITEMS_PER_PAGE) return null;
        const text = tableRows(
          content.items.filter((item): item is TextItem => 'str' in item),
        );
        const pageText =
          'Page ' + index + ' of ' + document.numPages + '\n' + text;
        length += pageText.length;
        if (length > MAX_CHARACTERS) return null;
        if (text.trim()) pages.push(pageText);
      } finally {
        page.cleanup();
      }
    }
    return pages.length ? pages.join('\n\n') : null;
  } catch {
    signal.throwIfAborted();
    return null;
  } finally {
    signal.removeEventListener('abort', abort);
    await task.destroy();
  }
}
