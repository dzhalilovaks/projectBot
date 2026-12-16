require('./support/setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { review } = require('../src/ai-check/runner');
const { compare } = require('../src/llm/openrouter');
const context = { projectId: 7, revision: 2 };
const rows = [{ id: 'A', text: 'Тестовый пункт', status: '+', comment: '' }];
const good = { id: 'A', result: 'ok', evidence: 'На схеме обозначена решётка', page: 2 };
const run = fn => review(Buffer.alloc(1), rows, 'Эскиз', { ...context, compare: fn });

test('T14 · закрытый внешний запуск и отказ без повторной попытки', async () => {
  await assert.rejects(run(), /не подключена/);
  await assert.rejects(compare(Buffer.alloc(0), rows, 'Эскиз'), /не подключена/);
  let calls = 0;
  await assert.rejects(run(async () => { calls++; throw new Error('test timeout'); }), /timeout/);
  assert.equal(calls, 1);
});

test('T15 · отчёт учитывает только локальные текст и отметку и привязан к комплекту', async () => {
  const res = await run(async () => [{ ...good, text: 'Чужой текст', status: '-' }]);
  assert.equal(res.blocked, false);
  assert.match(res.report, /Проект №7 · Эскиз · редакция 2/);
  assert.match(res.report, /Тестовый пункт/);
  assert.match(res.report, /стр\. 2/);
  assert.equal(res.results[0].status, '+');
  assert.doesNotMatch(res.report, /Чужой текст/);
  const old = await run(async () => [{ id: 'A', result: 'ok', evidence: 'Лист 2, решётка показана' }]);
  assert.equal(old.blocked, false);
});

test('T15 · чужая версия, пропуски, повторы и посторонние коды отклоняются', async () => {
  for (const result of [[], [good, good], [good, { ...good, id: 'B' }], [{ ...good, result: 'bad' }],
    [{ ...good, projectId: 8 }], [{ ...good, revision: 1 }], [{ ...good, stage: 'РД' }]]) {
    await assert.rejects(run(async () => result));
  }
});

test('T15 · положительный вывод без доказательства не разрешает отправку', async () => {
  for (const patch of [{ evidence: '' }, { evidence: 'Есть' }, { page: 0 }, { evidence: 'Стр. 2' },
    { evidence: 'Лист 4, решётка показана' }, { page: undefined }]) {
    const res = await run(async () => [{ ...good, ...patch }]);
    assert.ok(res.blocked);
    assert.equal(res.results[0].result, 'unclear');
  }
});

test('T15 · при 31 строке валидируются оба пакета, обрыв второго не даёт отчёт', async () => {
  const list = Array.from({ length: 31 }, (_, i) => ({ ...rows[0], id: String(i) }));
  const counts = [];
  await assert.rejects(review(Buffer.alloc(0), list, 'РД', { ...context, compare: async (_, part) => {
    counts.push(part.length);
    return part.length === 1 ? [] : part.map(row => ({ ...good, id: row.id }));
  } }), /пропущен/);
  assert.deepEqual(counts, [30, 1]);
});
