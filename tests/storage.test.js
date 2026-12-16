require('./support/setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const config = require('../src/config');
const checklist = require('../src/orchestrator/checklist');
const { fill } = require('./support/documents');

function reopen() {
  const path = require.resolve('../src/db/projects');
  require.cache[path]?.exports.close();
  delete require.cache[path];
  return require(path);
}

test('T05/T21 · существующая база открывается повторно, выдача привязанной книги идемпотентна', () => {
  const db = new Database(config.dbPath);
  const old = {
    direction: 'vent', chat: -1, thread: 1, revision: 3, stage: 'Эскиз', state: 'draft',
    roles: { manager: 1, office: 2, site: 3 }, history: [{ revision: 2, note: 'Правка' }],
    answers: { '2.9': 'Стандартный 50%' }, formToken: randomBytes(32).toString('hex'), pdf: 'document',
  };
  db.exec('CREATE TABLE projects (id INTEGER PRIMARY KEY, topic TEXT UNIQUE, version INTEGER DEFAULT 0, data TEXT NOT NULL)');
  db.prepare('INSERT INTO projects(topic, version, data) VALUES (?, ?, ?)').run('-1/1', 17, JSON.stringify(old));
  db.close();
  let projects = reopen();
  const project = projects.find('-1/1');
  assert.deepEqual(project, { ...old, id: 1, version: 17 });
  assert.ok(checklist.pinTemplate(project));
  projects.save(project);
  const book = fill(checklist.workbook(project));
  for (let i = 0; i < 2; i++) {
    projects = reopen();
    const current = projects.byId(1);
    assert.equal(checklist.pinTemplate(current), false);
    assert.equal(current.version, 18);
    assert.equal(current.revision, 3);
    assert.equal(current.pdf, old.pdf);
    assert.equal(checklist.read(current, book).length, 181);
    assert.deepEqual(current.history, old.history);
  }
});

test('T21 · копия с контрольной точкой открывается отдельно, редакция, роли и ссылки сохранены', async () => {
  const projects = reopen();
  const p = projects.create('-2/3', {
    chat: -2, thread: 3, stage: 'РД', revision: 2, direction: 'ac', state: 'office',
    roles: { manager: 1, site: 2, office: 3 }, answers: { '3.2': ['Канальные'] },
    history: [{ stage: 'Эскиз', revision: 2, pdf: 'sketch', acceptedBy: 2 }],
    pdf: 'project', xlsx: 'checklist', calculation: 'calc',
    calculationDecision: { required: true, actor: 3 }, report: 'Пробный отчёт',
  });
  const backup = config.dbPath + '.backup';
  const reader = new Database(config.dbPath, { readonly: true });
  try { await reader.backup(backup); } finally { reader.close(); }
  projects.close();
  const original = config.dbPath;
  config.dbPath = original + '.restored';
  try {
    fs.copyFileSync(backup, config.dbPath);
    assert.deepEqual(reopen().find('-2/3'), p);
  } finally {
    config.dbPath = original;
    reopen();
  }
});
