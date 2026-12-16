require('./support/setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const projects = require('../src/db/projects');
const { reference } = require('../src/orchestrator/workflow');
const { harness } = require('./support/telegram');
const { fill, calculation, pdf } = require('./support/documents');

const site = 2, office = 3;
let chat = -200;
async function confirmed(_, rows) {
  return rows.map(({ id }) => ({ id, result: 'ok', evidence: 'Показано на тестовой схеме', page: 1 }));
}

async function start(compare, direction = 'ac') {
  const h = harness(--chat, { compare });
  await h.send(1, 1, '/new ' + direction);
  await h.send(1, site, '/site');
  await h.send(1, office, '/office');
  const result = await h.submit(1, { '1.10': '3', '3.2': ['Настенные', 'Канальные'] });
  assert.equal(result.delivered, true);
  return h;
}

async function upload(h, change) {
  const p = h.get(1);
  const ref = reference(p);
  const [book] = await h.send(1, site, '/checklist');
  await h.send(1, site, { id: 'pdf-' + ref, name: 'project.pdf', bytes: pdf(ref) });
  await h.send(1, site, { id: 'book-' + ref, name: 'checklist.xlsx', bytes: fill(book.file.source, p.stage, change) });
  assert.equal(h.get(1).pdf, 'pdf-' + ref);
  assert.equal(h.get(1).xlsx, 'book-' + ref);
}

async function sendToCustomer(h) {
  const ref = reference(h.get(1));
  await h.send(1, site, '/review');
  assert.equal(h.get(1).state, 'office');
  await h.send(1, site, '/approve ' + ref);
  assert.equal(h.get(1).state, 'office');
  await h.click(1, office, 'approve');
  assert.equal(h.get(1).state, 'ready');
  await h.click(1, site, 'sent');
  assert.equal(h.get(1).state, 'customer');
}

test('T10/T13 · повреждения, размер, роль и неполный комплект останавливают сверку', async () => {
  let calls = 0;
  const h = await start(async () => { calls++; });
  for (const [name, bytes, size] of [
    ['fake.pdf', Buffer.from('fake')], ['broken.pdf', Buffer.from('%PDF-1.7\ntruncated')],
    ['broken.xlsx', Buffer.from('bad')], ['big.pdf', pdf(), 20 * 1024 * 1024],
  ]) {
    await h.send(1, site, { id: name, name, bytes, size });
  }
  await h.send(1, office, { id: 'a', name: 'test.pdf', bytes: pdf() });
  assert.ok(!h.get(1).pdf && !h.get(1).rows);
  const [message] = await h.send(1, site, '/review');
  assert.match(message.text, /PDF/);
  assert.match(message.text, /checklist/);
  assert.equal(calls, 0);
});

test('T13/T14 · полный комплект без согласованного внешнего запуска не даёт ложного допуска', async () => {
  const h = await start();
  await upload(h);
  const [result] = await h.send(1, site, '/review');
  assert.match(result.text, /не подключена/);
  await h.click(1, office, 'approve');
  await h.click(1, site, 'sent');
  assert.equal(h.get(1).state, 'draft');
  assert.ok(!h.get(1).report);
  const ref = reference(h.get(1));
  assert.equal(h.get(1).localCheck, ref);
  const [document, book] = await h.send(1, office, '/materials');
  assert.equal(document.file, h.get(1).pdf);
  assert.equal(book.file, h.get(1).xlsx);
  await h.send(1, office, '/revise ' + ref + ' Уточнить размеры');
  assert.equal(h.get(1).revision, 2);
  assert.ok(!h.get(1).localCheck);
});

test('T17 · новая книга после проверки получает новую привязку и сохраняет правки автора', async () => {
  const h = await start(confirmed);
  await upload(h);
  await h.send(1, site, '/review');
  const [book] = await h.send(1, site, '/checklist');
  const bytes = fill(book.file.source, 'Эскиз', sheet => {
    sheet.F2.v = 'Х';
    sheet.G2 = { t: 's', v: 'Новое пояснение' };
  });
  const replacement = { id: 'fixed', name: 'fixed.xlsx', bytes };
  await h.send(1, site, replacement);
  await h.send(1, site, replacement);
  assert.equal(h.get(1).revision, 2);
  assert.ok(!h.get(1).xlsx && !h.get(1).reviewed);
  const [updated] = await h.send(1, site, '/checklist');
  await h.send(1, site, { ...replacement, id: 'reissued', bytes: updated.file.source });
  assert.equal(h.get(1).rows[0].comment, 'Новое пояснение');
  assert.equal(h.get(1).rows[0].status, 'Х');
  assert.equal(h.get(1).pendingRows, undefined);
});

test('T14/T15 · второй клик и запоздалый отчёт при смене версии не проходят', async () => {
  let release, started, count = 0;
  const signal = new Promise(resolve => { started = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const h = await start(async (...args) => { count++; started(); await wait; return confirmed(...args); });
  await upload(h);
  const first = h.send(1, site, '/review');
  await signal;
  await h.send(1, site, '/review');
  assert.equal(count, 1);
  const other = h.get(1);
  other.revision++;
  projects.save(other);
  release();
  await first;
  assert.equal(count, 1);
  assert.equal(h.get(1).state, 'draft');
  assert.ok(!h.get(1).report);
});

test('T15/T16 · минус или Х с комментарием сами по себе не дают допуск, отчёт читается без повторной сверки', async () => {
  let calls = 0;
  const h = await start(async (...args) => { calls++; return confirmed(...args); });
  await upload(h, sheet => {
    sheet.F2.v = 'Х'; sheet.G2 = { t: 's', v: 'Подлежит уточнению' };
    sheet.F3.v = '-'; sheet.G3 = { t: 's', v: 'Замена' };
  });
  await h.send(1, site, '/review');
  const count = calls;
  assert.equal(count, 4);
  const [report] = await h.send(1, office, '/report');
  assert.match(report.file.source.toString(), /Отметка автора: Х/);
  assert.equal(calls, count);
  await h.click(1, office, 'approve');
  assert.equal(h.get(1).state, 'office');
  await h.send(1, office, '/revise ' + reference(h.get(1)));
  assert.equal(h.get(1).revision, 1);
  await h.send(1, office, '/revise ' + reference(h.get(1)) + ' Уточнить позиции');
  assert.equal(h.get(1).revision, 2);
  assert.ok(!h.get(1).report);
});

test('T17 · замена PDF снимает допуск, сохраняет материалы и не даёт старой кнопке утвердить новую версию', async () => {
  const h = await start(confirmed);
  await upload(h);
  await h.send(1, site, '/review');
  const before = h.get(1);
  const ref = reference(before);
  const button = 'ov:' + before.id + ':' + before.version + ':approve';
  await h.send(1, office, { button });
  assert.equal(h.get(1).state, 'ready');
  const replacement = { id: 'next', name: 'fix.pdf', bytes: pdf('changed') };
  await h.send(1, site, replacement);
  await h.send(1, site, replacement);
  const current = h.get(1);
  assert.equal(current.revision, 2);
  assert.equal(current.state, 'draft');
  assert.equal(current.pdf, 'next');
  assert.ok(!current.xlsx && !current.report && !current.approval);
  const snapshot = current.history.find(item => item.ref === ref);
  assert.equal(snapshot.pdf, before.pdf);
  assert.equal(snapshot.xlsx, before.xlsx);
  assert.deepEqual(snapshot.rows, before.rows);
  assert.equal(snapshot.approval.actor, office);
  const docs = await h.send(1, office, '/materials ' + ref);
  assert.equal(docs[0].file, before.pdf);
  assert.equal(docs[1].file, before.xlsx);
  assert.ok(docs[2].file.source.toString().includes('редакция 1'));
  await upload(h);
  await h.send(1, site, '/review');
  await h.send(1, office, { button });
  await h.send(1, office, '/approve ' + ref);
  assert.equal(h.get(1).state, 'office');
});

test('T06/T10 · два комплекта загружаются одновременно без смешивания тем и потери файлов', async () => {
  const h = harness(--chat);
  const submit = async (thread, direction) => {
    await h.send(thread, 1, '/new ' + direction);
    await h.send(thread, thread + 1, '/site');
    await h.submit(thread, { '1.10': String(thread) });
    const [book] = await h.send(thread, thread + 1, '/checklist');
    await Promise.all([
      h.send(thread, thread + 1, { id: 'pdf-' + thread, name: 'project.pdf', bytes: pdf(String(thread)) }),
      h.send(thread, thread + 1, { id: 'book-' + thread, name: 'list.xlsx', bytes: fill(book.file.source) }),
    ]);
    await h.send(thread, thread + 1, '/review');
    return h.get(thread);
  };
  const [vent, ac] = await Promise.all([submit(1, 'vent'), submit(2, 'ac')]);
  assert.equal(vent.rows.length, 181);
  assert.equal(ac.rows.length, 103);
  for (const p of [vent, ac]) {
    assert.equal(p.pdf, 'pdf-' + p.thread);
    assert.equal(p.xlsx, 'book-' + p.thread);
    assert.equal(p.localCheck, reference(p));
    assert.equal(p.answers['1.10'], String(p.thread));
  }
});

test('T18/T19 · два возврата заказчика, принят последний эскиз, затем РД с отдельным расчётом', async () => {
  const h = await start(confirmed, 'vent');
  for (let i = 1; i <= 3; i++) {
    await upload(h);
    const ref = reference(h.get(1));
    await h.send(1, site, '/accepted ' + ref);
    assert.equal(h.get(1).state, 'draft');
    await sendToCustomer(h);
    if (i < 3) {
      const revise = '/revise ' + ref + ' Замечание по эскизу';
      await h.send(1, site, revise);
      await h.send(1, site, revise);
      assert.equal(h.get(1).revision, i + 1);
    }
  }
  const last = h.get(1);
  await h.click(1, site, 'accepted');
  const rd = h.get(1);
  assert.equal(rd.stage, 'РД');
  assert.equal(rd.revision, 1);
  assert.equal(rd.acceptedSketch.pdf, last.pdf);
  assert.equal(rd.acceptedSketch.revision, 3);
  assert.deepEqual(rd.acceptedSketch.rows, last.rows);
  await upload(h);
  const [missing] = await h.send(1, site, '/review');
  assert.match(missing.text, /Офису нужно/);
  await h.click(1, site, 'na');
  assert.equal(h.get(1).calculationDecision, undefined);
  await h.click(1, office, 'required');
  const [issue] = await h.send(1, site, '/review');
  assert.match(issue.text, /отдельный XLSX/);
  const book = h.get(1).xlsx;
  const file = { id: 'calc', name: 'calc.xlsx', caption: 'Расчёт', bytes: calculation() };
  await h.send(1, site, file);
  assert.equal(h.get(1).calculation, 'calc');
  assert.equal(h.get(1).xlsx, book);
  await sendToCustomer(h);
  await h.click(1, site, 'accepted');
  assert.equal(h.get(1).state, 'customer');
  await h.send(1, site, '/revise ' + reference(h.get(1)) + ' Правки');
  await h.send(1, site, file);
  assert.ok(!h.get(1).calculation);
  assert.ok(!h.get(1).calculationDecision);
  assert.equal(h.get(1).acceptedSketch.pdf, last.pdf);
  assert.ok(h.get(1).history.some(item => item.calculation === 'calc'));
  await h.click(1, office, 'na');
  await upload(h);
  await h.send(1, site, '/review');
  assert.equal(h.get(1).state, 'office');
  await h.send(1, office, '/revise ' + reference(h.get(1)) + ' Ещё одна правка');
  const [history] = await h.send(1, site, '/history');
  const editions = history.text.split('\n\n');
  assert.equal(editions.length, 5);
  for (const sketch of editions.slice(0, 3)) assert.doesNotMatch(sketch, /расчёт/);
  assert.match(editions[3], /РД · редакция 1 · Правки\nОфис указал, что расчёт обязателен/);
  assert.match(editions[4], /РД · редакция 2 · Ещё одна правка\nОфис отметил расчёт как неприменимый/);
});
