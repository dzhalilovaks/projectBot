require('./support/setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { pinTemplate, workbook, read, validateCalculation } = require('../src/orchestrator/checklist');
const { fill, edit, calculation } = require('./support/documents');

function project(direction = 'vent') {
  return { id: 1, stage: 'Эскиз', revision: 1, direction,
    answers: { '2.9': 'Стандартный 50%', '3.2': ['Настенные', 'Канальные'] } };
}

for (const direction of ['ac', 'vent']) {
  test('T08 · шаблон ' + direction + ', обе колонки и ответы без автозаполнения отметок', () => {
    const p = project(direction);
    assert.ok(pinTemplate(p));
    const blank = workbook(p);
    const sheet = XLSX.read(blank).Sheets['Проверка'];
    assert.equal(sheet.F1.v, 'Эскиз');
    assert.equal(sheet.H1.v, 'РД');
    assert.ok(!sheet.F2 && !sheet.H2);
    const saved = JSON.parse(JSON.stringify(p));
    assert.equal(pinTemplate(saved), false);
    const rows = read(saved, fill(blank));
    assert.equal(rows.length, direction === 'vent' ? 181 : 103);
    assert.ok(rows.every(r => r.status === '+'));
    if (direction === 'vent') assert.match(rows.find(row => row.number === '10').expected, /2\.9.+Стандартный 50%/);
    else assert.match(rows.find(row => row.number === '24').expected, /3\.2.+Настенные.+Канальные/);
    const catalog = require('../seed/references/' + direction + '/items.json');
    const original = catalog[0].text;
    try {
      catalog[0].text = 'Новая редакция';
      assert.equal(read(saved, fill(workbook(saved)))[0].text, original);
    } finally { catalog[0].text = original; }
  });
}

test('T10 · устаревшие, чужие и повреждённые книги не проходят', () => {
  const p = project();
  const data = fill(workbook(p));
  for (const patch of [{ id: 2 }, { revision: 2 }, { stage: 'РД' }, { direction: 'ac' },
    { answers: { '2.9': 'другое' } }]) {
    assert.throws(() => read({ ...p, ...patch }, data), /другой проект/);
  }
  assert.throws(() => read(project(), data), /другой проект/);
  assert.throws(() => read(p, Buffer.from('broken')), /XLSX/);
  assert.throws(() => read(p, edit(data, s => { s.D2.v = 'изменено'; })), /изменены данные/);
});

test('T11 · одна проверка собирает дубли, пропуски, неизвестный знак, пустую причину и формулу', () => {
  const p = project('ac');
  const data = fill(workbook(p), 'Эскиз', s => {
    s.A2.v = s.A3.v;
    s.F4.v = '?';
    delete s.F5;
    s.F6.v = '−';
    s.G6 = { t: 's', v: ' ' };
    s.F7.v = 'Х';
    s.F8.f = '1';
    s.A9.v = 'unknown';
  });
  assert.throws(() => read(p, data), err => {
    assert.ok(err.issues.every(line => line.includes('Эскиз')));
    for (const pattern of [/повтор/, /нет строки/, /укажите \+/, /причину/, /формул/, /неизвестен/]) {
      assert.match(err.message, pattern);
    }
    return true;
  });
});

test('T19 · в РД отметки эскиза доступны для сравнения и защищены от изменения', () => {
  const p = project();
  const sketch = fill(workbook(p), 'Эскиз', s => {
    s.F2.v = 'x'; s.G2 = { t: 's', v: 'Детализация в РД' };
    s.F3.v = '−'; s.G3 = { t: 's', v: 'Замечание' };
  });
  const rows = read(p, sketch);
  assert.equal(rows[0].status, 'Х');
  assert.equal(rows[1].status, '-');
  p.acceptedSketch = { rows, revision: 1 };
  p.stage = 'РД';
  const rd = workbook(p);
  assert.throws(() => read(p, rd), /РД .*укажите/);
  assert.equal(read(p, fill(rd, 'РД'))[0].status, '+');
  assert.throws(() => read(p, fill(rd, 'РД', s => { s.F2.v = '+'; })), /принятого эскиза/);
  assert.equal(p.acceptedSketch.rows[0].status, 'Х');
});

test('T12 · для расчёта нужна отдельная непустая книга, переименование листа не помогает', () => {
  validateCalculation(calculation());
  const data = workbook(project());
  assert.throws(() => validateCalculation(data), /не заменяет/);
  assert.throws(() => validateCalculation(edit(data, (sheet, book) => {
    book.SheetNames[0] = 'Расчёт'; book.Sheets = { 'Расчёт': sheet };
  })), /не заменяет/);
  assert.throws(() => validateCalculation(Buffer.alloc(2)), /XLSX/);
});
