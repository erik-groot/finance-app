// Which sheet hosts the toasts (web/src/lib/sheet-stack.ts): a modal <dialog> covers the page and makes it inert,
// so the toast stack renders inside the topmost open sheet and falls back to the page when none is open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheetClosed, sheetOpened, topSheet } from '../../web/src/lib/sheet-stack.ts';

test('no sheet open: toasts stay in the page', () => {
  assert.equal(topSheet([]), null);
  assert.deepEqual(sheetClosed([], 'tx'), [], 'closing an unknown sheet changes nothing');
});

test('the sheet opened last is the topmost; closing it hands over to the one below (split editor over the transaction sheet)', () => {
  let stack: string[] = [];
  stack = sheetOpened(stack, 'tx');
  assert.equal(topSheet(stack), 'tx');
  stack = sheetOpened(stack, 'split');
  assert.equal(topSheet(stack), 'split');
  stack = sheetClosed(stack, 'split');
  assert.equal(topSheet(stack), 'tx');
  stack = sheetClosed(stack, 'tx');
  assert.equal(topSheet(stack), null);
});

test('closing a sheet underneath leaves the topmost one in charge', () => {
  const stack = sheetClosed(sheetOpened(sheetOpened([], 'move'), 'confirm'), 'move');
  assert.deepEqual(stack, ['confirm']);
  assert.equal(topSheet(stack), 'confirm');
});

test('opening a sheet twice lists it once, on top; the functions never mutate their input', () => {
  const a = ['tx', 'split'];
  const b = sheetOpened(a, 'tx');
  assert.deepEqual(b, ['split', 'tx']);
  assert.deepEqual(a, ['tx', 'split']);
  assert.deepEqual(sheetOpened(b, 'tx'), ['split', 'tx']);
  assert.notEqual(sheetClosed(a, 'none'), a);
});
