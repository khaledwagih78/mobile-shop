export const MAX_SPREADSHEET_BYTES = 20 * 1024 * 1024;
export const MAX_SPREADSHEET_ROWS = 20_000;

export async function readSpreadsheetFile(file, XLSX) {
  if (!file) throw new Error('اختر ملفاً أولاً');
  if (file.size > MAX_SPREADSHEET_BYTES) {
    throw new Error('حجم الملف يتجاوز الحد المسموح (20 ميجابايت)');
  }

  const workbook = XLSX.read(await file.arrayBuffer(), {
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
  const firstSheetName = workbook.SheetNames?.[0];
  if (!firstSheetName) throw new Error('الملف لا يحتوي على أوراق عمل');

  const sheet = workbook.Sheets[firstSheetName];
  const rangeRef = sheet?.['!fullref'] || sheet?.['!ref'];
  if (rangeRef && XLSX.utils.decode_range(rangeRef).e.r + 1 > MAX_SPREADSHEET_ROWS) {
    throw new Error('الملف يتجاوز الحد الأقصى البالغ 20,000 صف');
  }

  return workbook;
}
