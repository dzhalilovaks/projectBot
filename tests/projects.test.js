require('./support/setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./support/telegram');
const projects = require('../src/db/projects');
const config = require('../src/config');
const { reference } = require('../src/orchestrator/workflow');

test('T05 · SQLite временная, секреты и ключ модели отсутствуют', () => {
  assert.equal(config.token, undefined);
  assert.equal(config.apiKey, undefined);
  assert.ok(config.dbPath.startsWith(require('node:os').tmpdir()));
});

test('T06 · две темы одного объекта работают одновременно, повторное создание не затирает проект', async () => {
  const h = harness(-101);
  await Promise.all([h.send(21, 1, '/new vent'), h.send(22, 1, '/new ac'), h.send(21, 1, '/new ac')]);
  assert.equal(h.get(21).direction, 'vent');
  assert.equal(h.get(22).direction, 'ac');
  assert.notEqual(h.get(21).id, h.get(22).id);
  assert.equal(h.calls.filter(call => call.text?.includes('уже есть проект')).length, 1);
  await h.send(21, 2, '/site');
  await h.send(21, 2, '/office');
  await h.send(21, 3, '/site');
  await h.send(21, 3, '/office');
  await h.send(22, 2, '/office');
  assert.deepEqual(h.get(21).roles, { manager: 1, site: 2, office: 3 });
  assert.deepEqual(h.get(22).roles, { manager: 1, office: 2 });
  const version = h.get(21).version;
  await h.send(21, 2, '/site');
  assert.equal(h.get(21).version, version);
  const [status] = await h.send(21, 2, '/status');
  assert.match(status.text, /Вентиляция/);
  assert.match(status.text, /Менеджер и заказчик/);
  assert.ok(!status.text.includes(h.get(21).formToken));
  assert.ok(h.calls.every(call => [21, 22].includes(call.options.message_thread_id)));
});

test('T06 · обычные ответы не создают новую тему, сообщения без надёжного контекста игнорируются', async () => {
  const h = harness(-102);
  await h.send(0, 1, '/new vent', { message_thread_id: 552 });
  await h.send(0, 1, '/new ac');
  assert.equal(h.get(0).direction, 'vent');
  assert.equal(h.get(552), undefined);
  assert.ok(h.calls.every(call => !call.options.message_thread_id));
  await h.send(5, 1, '/new vent', { message_thread_id: undefined });
  await h.send(6, 1, '/new vent', { sender_chat: { id: -102 } });
  assert.ok(!h.get(5) && !h.get(6));
});

test('T06 · без подтверждения прав проект не создаётся', async () => {
  const h = harness(-103, { member: async () => { throw new Error('test failure'); } });
  const [error] = await h.send(7, 1, '/new vent');
  assert.match(error.text, /Не удалось проверить/);
  assert.equal(h.get(7), undefined);
  const regular = harness(-104);
  await regular.send(7, 2, '/new ac');
  assert.equal(regular.get(7), undefined);
});

test('T07–T09 · восстановление после сбоя, выдача только в своей теме и защита старых кнопок', async () => {
  const h = harness(-105, { failDelivery: true });
  for (const [thread, direction] of [[1, 'vent'], [2, 'ac']]) await h.send(thread, 1, '/new ' + direction);
  await h.send(1, 2, '/site');
  assert.deepEqual(await h.submit(1, { '2.9': 'Усиленный 100%' }), { ok: true, delivered: false });
  assert.equal(h.get(2).state, 'form');
  const [summary] = await h.send(1, 2, '/status');
  const button = summary.options.reply_markup.inline_keyboard.flat().find(b => b.text.includes('чек-лист')).callback_data;
  const before = h.get(1).version;
  const [doc] = await h.send(1, 2, { button });
  assert.equal(doc.options.message_thread_id, 1);
  const XLSX = require('xlsx');
  const sheet = XLSX.read(doc.file.source).Sheets['Проверка'];
  const item = XLSX.utils.sheet_to_json(sheet).find(row => row['Пункт'] === '10');
  assert.match(item['Из ТЗ'], /Усиленный 100%/);
  assert.equal(h.get(1).version, before);
  await h.send(2, 4, '/site');
  assert.ok(!(await h.send(1, 4, '/checklist'))[0].file);
  assert.ok(!(await h.send(1, 4, '/report'))[0].file);
  assert.ok(!(await h.send(2, 4, { button }))[0].file);
  await h.send(1, 3, '/office');
  assert.match((await h.send(1, 2, { button }))[0].text, /устарела/);
  assert.equal((await h.send(1, 2, { button }, { date: 0 })).length, 0);
});

test('T06/T17 · конфликт записи не перезаписывает чужое изменение', async () => {
  const h = harness(-106);
  await h.send(4, 1, '/new ac');
  const stale = h.get(4);
  await h.send(4, 3, '/office');
  stale.state = 'ready';
  assert.throws(() => projects.save(stale), { code: 'PROJECT_CONFLICT' });
  assert.equal(h.get(4).state, 'form');
  assert.equal(h.get(4).roles.office, 3);
});

test('T20 · в существующем проекте решение о цене отмечает только менеджер', async () => {
  const h = harness(-107);
  await h.send(1, 1, '/new vent');
  await h.send(1, 2, '/site');
  const p = h.get(1);
  p.state = 'estimate'; p.stage = 'РД';
  projects.save(p);
  const ref = reference(p);
  await h.send(1, 1, '/install ' + ref);
  assert.equal(h.get(1).state, 'estimate');
  await h.send(1, 1, '/quote ' + ref);
  await h.send(1, 2, '/install ' + ref);
  assert.equal(h.get(1).state, 'price');
  await h.send(1, 1, '/install ' + ref);
  await h.send(1, 1, '/install ' + ref);
  assert.equal(h.get(1).state, 'install');
  assert.equal(h.get(1).history.filter(item => item.to === 'install').length, 1);
});
