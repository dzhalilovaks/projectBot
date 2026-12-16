// Each node:test file gets its own process. Never load a local .env or open the application DB.
const { after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

process.env.NODE_ENV = 'test';
for (const name of ['BOT_TOKEN', 'OPENROUTER_API_KEY', 'LLM_MODEL', 'PUBLIC_URL', 'PORT']) {
  delete process.env[name];
}
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-test-'));
const config = require('../../src/config');
config.dbPath = path.join(directory, 'projects.sqlite');
config.publicUrl = 'https://test.invalid';

const attempts = [];
function offline() {
  attempts.push('network');
  throw new Error('В тестах ОВ запрещены сетевые подключения.');
}
globalThis.fetch = offline;
require('node:net').Socket.prototype.connect = offline;
require('node:tls').connect = offline;

after(() => {
  const db = require.resolve('../../src/db/projects');
  require.cache[db]?.exports.close();
  fs.rmSync(directory, { recursive: true, force: true });
  if (attempts.length) throw new Error('Тест попытался обратиться к сети.');
});
