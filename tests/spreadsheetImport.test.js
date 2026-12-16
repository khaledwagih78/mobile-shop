import { expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import {
  MAX_SPREADSHEET_BYTES,
  MAX_SPREADSHEET_ROWS,
  readSpreadsheetFile,
} from '../src/spreadsheetImport';

it('rejects oversized spreadsheets before reading the file into memory', async () => {
  const file = { size: MAX_SPREADSHEET_BYTES + 1, arrayBuffer: vi.fn() };
  const parser = { read: vi.fn(), utils: {} };

  await expect(readSpreadsheetFile(file, parser)).rejects.toThrow('20 ميجابايت');
  expect(file.arrayBuffer).not.toHaveBeenCalled();
  expect(parser.read).not.toHaveBeenCalled();
});

it('parses only the first worksheet with bounded rows and unnecessary features disabled', async () => {
  const sheet = { '!ref': 'A1:C2' };
  const workbook = { SheetNames: ['Items', 'Ignored'], Sheets: { Items: sheet } };
  const parser = {
    read: vi.fn(() => workbook),
    utils: { decode_range: vi.fn(() => ({ e: { r: 1, c: 2 } })) },
  };
  const bytes = new ArrayBuffer(4);
  const file = { size: bytes.byteLength, arrayBuffer: vi.fn(async () => bytes) };

  await expect(readSpreadsheetFile(file, parser)).resolves.toBe(workbook);
  expect(parser.read).toHaveBeenCalledWith(bytes, {
    type: 'array',
    sheets: 0,
    sheetRows: MAX_SPREADSHEET_ROWS + 1,
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
    bookDeps: false,
    bookFiles: false,
    bookVBA: false,
  });
});

it('rejects a workbook whose original range exceeds the row limit', async () => {
  const sheet = { '!ref': `A1:C${MAX_SPREADSHEET_ROWS + 1}` };
  const workbook = { SheetNames: ['Items'], Sheets: { Items: sheet } };

  await expect(readSpreadsheetFile({ size: 10, arrayBuffer: async () => new ArrayBuffer(10) }, {
    read: () => workbook,
    utils: { decode_range: (ref) => ({ e: { r: Number(ref.match(/\d+$/)[0]) - 1 } }) },
  })).rejects.toThrow('20,000 صف');
});

it('accepts normal XLSX input while preserving existing sheet content', async () => {
  const source = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(source, XLSX.utils.aoa_to_sheet([
    ['اسم الصنف', 'الكمية'],
    ['شاحن', 3],
  ]), 'الأصناف');
  const bytes = XLSX.write(source, { bookType: 'xlsx', type: 'array' });
  const workbook = await readSpreadsheetFile({
    size: bytes.byteLength,
    arrayBuffer: async () => bytes,
  }, XLSX);

  expect(workbook.SheetNames).toEqual(['الأصناف']);
  expect(XLSX.utils.sheet_to_json(workbook.Sheets['الأصناف'], { header: 1 })).toEqual([
    ['اسم الصنف', 'الكمية'],
    ['شاحن', 3],
  ]);
});

it('rejects a real XLSX workbook with more than the allowed number of rows', async () => {
  const source = XLSX.utils.book_new();
  const rows = Array.from({ length: MAX_SPREADSHEET_ROWS + 1 }, (_, i) => [i]);
  XLSX.utils.book_append_sheet(source, XLSX.utils.aoa_to_sheet(rows), 'Items');
  const bytes = XLSX.write(source, { bookType: 'xlsx', type: 'array' });

  await expect(readSpreadsheetFile({
    size: bytes.byteLength,
    arrayBuffer: async () => bytes,
  }, XLSX)).rejects.toThrow('20,000 صف');
});
