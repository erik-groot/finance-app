// The toast stack (web/src/lib/toast-list.ts): only the newest budget toast keeps "Ongedaan maken".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pushToast, type Toast } from '../../web/src/lib/toast-list.ts';

const act = (label: string) => ({ label, run: () => {} });

test('a newer budget toast takes "Ongedaan maken" away from older ones (it would undo the newest change)', () => {
  let list: Toast[] = [];
  list = pushToast(list, { id: 1, text: '€ 100,00 toegewezen aan Hobby’s', kind: 'success', action: act('Ongedaan maken'), tag: 'budget' });
  list = pushToast(list, { id: 2, text: 'Notitie opgeslagen', kind: 'success', action: act('Bekijken') });
  list = pushToast(list, { id: 3, text: '€ 200,00 toegewezen aan Kleding', kind: 'success', action: act('Ongedaan maken'), tag: 'budget' });
  assert.deepEqual(list.map((t) => t.id), [1, 2, 3]);
  assert.equal(list[0].action, undefined, 'the Hobby’s toast no longer offers undo');
  assert.equal(list[0].text, '€ 100,00 toegewezen aan Hobby’s', 'the toast itself stays');
  assert.equal(list[1].action?.label, 'Bekijken', 'untagged toasts keep their action');
  assert.equal(list[2].action?.label, 'Ongedaan maken');
});

test('"Ongedaan gemaakt" with Opnieuw also replaces older undo buttons; toasts without an action change nothing', () => {
  let list: Toast[] = [];
  list = pushToast(list, { id: 1, text: 'Toegewezen', kind: 'success', action: act('Ongedaan maken'), tag: 'budget' });
  list = pushToast(list, { id: 2, text: 'Er is niets om opnieuw te doen', kind: 'info', tag: 'budget' });
  assert.equal(list[0].action?.label, 'Ongedaan maken', 'nothing changed, so the undo still names the newest change');
  list = pushToast(list, { id: 3, text: 'Ongedaan gemaakt', kind: 'success', action: act('Opnieuw'), tag: 'budget' });
  assert.equal(list[0].action, undefined);
  assert.equal(list[2].action?.label, 'Opnieuw');
});

test('the stack keeps the newest three', () => {
  let list: Toast[] = [];
  for (let id = 1; id <= 5; id++) list = pushToast(list, { id, text: `t${id}`, kind: 'info' });
  assert.deepEqual(list.map((t) => t.id), [3, 4, 5]);
  assert.deepEqual(pushToast([], { id: 9, text: 'x', kind: 'info' }, 1).map((t) => t.id), [9]);
});
