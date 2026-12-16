const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { dbPath } = require('../config');
if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.exec('CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY, topic TEXT UNIQUE, version INTEGER DEFAULT 0, data TEXT NOT NULL)');
const find = db.prepare('SELECT * FROM projects WHERE topic = ?');
const byId = db.prepare('SELECT * FROM projects WHERE id = ?');
function decode(row) {
  return row && { ...JSON.parse(row.data), id: row.id, version: row.version };
}
function create(topic, data) {
  const result = db.prepare('INSERT INTO projects(topic,data) VALUES (?,?) ON CONFLICT(topic) DO NOTHING')
    .run(topic, JSON.stringify(data));
  if (!result.changes) return null;
  return decode(find.get(topic));
}
function save(project) {
  const { id, version, ...data } = project;
  const result = db.prepare('UPDATE projects SET data=?,version=version+1 WHERE id=? AND version=?')
    .run(JSON.stringify(data), id, version);
  if (!result.changes) {
    const message = 'Проект уже изменился. Откройте /status.';
    throw Object.assign(new Error(message), { code: 'PROJECT_CONFLICT', publicMessage: message });
  }
  project.version++;
}
function close() {
  if (db.open) db.close();
}
module.exports = { create, save, find: topic => decode(find.get(topic)), byId: id => decode(byId.get(id)), close };
