import { describe, it, expect } from 'vitest';
import { findSimilarItems } from '../src/itemSearch';

const items = [
  { id: 1, name: 'شاشة Oppo A5S' },
  { id: 2, name: 'بطارية a5s', code: 'B-10' },
  { id: 3, name: 'شاشة A50' },
  { id: 4, name: 'سماعة أصلية' },
];
const ids = (q) => findSimilarItems(items, q).map((m) => m.item.id);

describe('findSimilarItems', () => {
  it('lists every item carrying the model, however it is typed', () => {
    for (const name of ['A5S', 'a 5s', 'a5-s', 'a٥s']) expect(ids({ name })).toEqual([1, 2]);
  });
  it('narrows with more words and ignores Arabic spelling variants', () => {
    expect(ids({ name: 'شاشه a5s' })).toEqual([1]);
    expect(ids({ name: 'سماعه اصليه' })).toEqual([4]);
  });
  it('flags an exact duplicate by name or code', () => {
    expect(findSimilarItems(items, { name: 'بطارية A5S' })[0]).toMatchObject({ exact: true, item: { id: 2 } });
    expect(ids({ code: 'b10' })).toEqual([2]);
  });
  it('stays quiet for a single letter or an empty form', () => {
    expect(ids({ name: 'a' })).toEqual([]);
    expect(ids({})).toEqual([]);
  });
});
