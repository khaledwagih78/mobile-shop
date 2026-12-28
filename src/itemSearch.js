// Finds catalog items that look like the one being typed in "صنف جديد".
// Ignores letter case, spaces, dashes and the usual Arabic spelling variants,
// so "a5s", "A 5S" and "A5-S" all match.
const clean = (value) => String(value ?? '')
  .toLowerCase()
  .replace(/[\u064B-\u065F\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا')
  .replace(/ة/g, 'ه')
  .replace(/ى/g, 'ي')
  .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

const squash = (value) => clean(value).replace(/[\s\-_/.]+/g, '');

export function findSimilarItems(items, { name = '', code = '', barcode = '' } = {}) {
  const words = clean(name).split(/\s+/).map(squash).filter(Boolean);
  const byName = squash(name).length >= 2;
  const wantedCode = squash(code);
  const wantedBarcode = squash(barcode);
  const matches = [];
  for (const item of items) {
    const sameName = byName && squash(item.name) === squash(name);
    const sameCode = !!wantedCode && squash(item.code) === wantedCode;
    const sameBarcode = !!wantedBarcode && squash(item.barcode) === wantedBarcode;
    const haystack = squash(`${item.name || ''} ${item.brand || ''} ${item.code || ''}`);
    const similar = byName && words.every((w) => haystack.includes(w));
    if (sameName || sameCode || sameBarcode || similar) {
      matches.push({ item, exact: sameName || sameCode || sameBarcode });
    }
  }
  // exact duplicates first; the catalog order (by name) is kept otherwise
  return matches.sort((a, b) => Number(b.exact) - Number(a.exact));
}
