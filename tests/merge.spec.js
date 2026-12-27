// Combining two copies of the lists. No page: these run the code itself.
import { test, expect } from '@playwright/test';
import { complete, merge } from '../app/merge.js';

const item = (id, text, done, t = 0, pos = 0) => ({ id, text, done, pos, at: { text: t, done: t, pos: t } });
const list = (id, name, items, t = 0) => ({ id, name, pos: 0, at: { name: t, pos: t }, items });
const copy = (lists, gone = {}) => ({ version: 1, lists, gone });
const shown = (data) => data.lists.map((l) => [l.name, l.items.map((i) => (i.done ? `✓${i.text}` : i.text))]);

// Whichever copy comes first, and however often it arrives, the result is the same.
function both(a, b) {
  const merged = merge(a, b);
  expect(merge(b, a)).toEqual(merged);
  expect(merge(merged, b)).toEqual(merged);
  expect(merge(merged, merged)).toEqual(merged);
  return shown(merged);
}

test('keeps what each copy added, and takes the later of two changes', () => {
  const a = copy([list('l', 'Costco', [item('1', 'Corn', true, 5), item('2', 'Nuts', false, 3, 1)])]);
  const b = copy([list('l', 'Costco', [item('1', 'Corn', false, 9), item('3', 'Eggs', false, 4, 2)])]);
  expect(both(a, b)).toEqual([['Costco', ['Corn', 'Nuts', 'Eggs']]]);
});

test('keeps a deleted item deleted, whatever was done to it since', () => {
  const a = copy([list('l', 'Costco', [])], { 1: 2 });
  const b = copy([list('l', 'Costco', [item('1', 'Corn', true, 50)])]);
  expect(both(a, b)).toEqual([['Costco', []]]);
});

test('drops a deleted list, unless it holds something the deleting device never saw', () => {
  const deleted = copy([], { l: 5, 1: 5 });
  expect(both(deleted, copy([list('l', 'Costco', [item('1', 'Corn', false)])]))).toEqual([]);
  expect(both(deleted, copy([list('l', 'Costco', [item('1', 'Corn', false), item('2', 'Nuts', false, 9)])]))).toEqual([
    ['Costco', ['Nuts']],
  ]);
});

test('settles two changes made at the same moment the same way round', () => {
  const a = copy([list('l', 'Costco', [item('1', 'Corn', false)])]);
  const b = copy([list('l', 'Costco', [item('1', 'Maize', true)])]);
  expect(both(a, b)).toEqual([['Costco', ['✓Maize']]]);
});

test('gives lists saved before syncing the same ids on every device', () => {
  const old = { version: 1, lists: [{ id: 'l', name: 'Costco', items: [{ text: 'Corn', done: false }, { text: 'Corn', done: true }] }] };
  expect(complete(old)).toEqual(complete(structuredClone(old)));
  expect(new Set(complete(old).lists[0].items.map((i) => i.id)).size).toBe(2);
  expect(shown(merge(old, old))).toEqual([['Costco', ['Corn', '✓Corn']]]);
});

test('keeps every item when the words "Corn/1" ask for the id of a second "Corn"', () => {
  const costco = (items) => ({ version: 1, lists: [{ id: 'l', name: 'Costco', items }] });
  const words = ['Corn', 'Corn', 'Corn/1'];
  const old = costco(words.map((text) => ({ text, done: false })));
  // The app used to save the second and third of these with one id.
  const saved = costco(words.map((text, i) => ({ id: i ? 'l/Corn/1' : 'l/Corn', text, done: false })));
  for (const data of [old, saved]) expect(shown(merge(data, data))).toEqual([['Costco', words]]);
});
