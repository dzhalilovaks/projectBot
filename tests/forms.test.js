require('./support/setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { Readable } = require('node:stream');
const vm = require('node:vm');
const projects = require('../src/db/projects');
const { createFormHandler } = require('../src/bot/forms');
const { render } = require('../src/bot/form-page');

const answers = {
  '1.10': '3,2',
  '1.29': [['1', 'А', '2', ''], ['2', 'Б', '', 'тест']],
  '2.9': 'Усиленный 100%',
  '3.2': ['Настенные', 'Канальные'],
};

function create(thread, direction = 'vent') {
  const chat = -100;
  return projects.create(chat + '/' + thread, {
    chat, thread, direction, formToken: randomBytes(32).toString('hex'),
    state: 'form', stage: 'Эскиз', revision: 1, roles: { manager: 1 }, history: [],
  });
}

// Имитируем HTTP-поток, не открывая порт и не обращаясь к Telegram.
function fixture(sendDocument = async () => {}) {
  const calls = [];
  const handler = createFormHandler({
    async sendDocument(...args) {
      calls.push(args);
      return sendDocument(...args);
    },
  });
  async function request(method, url, headers, chunks = []) {
    const req = Object.assign(Readable.from(chunks), { method, url, headers });
    const res = {
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(body) { this.body = body; },
    };
    await handler(req, res);
    if (res.headers['Content-Type'].startsWith('application/json')) res.json = JSON.parse(res.body);
    return res;
  }
  function get(p, token = p.formToken) {
    return request('GET', '/form/' + p.id + '?token=' + token, {});
  }
  function post(p, body = { answers }, headers = {}) {
    return request('POST', '/forms/' + p.id, {
      authorization: 'Bearer ' + p.formToken, 'content-type': 'application/json; charset=utf-8', ...headers,
    }, Array.isArray(body) ? body : [Buffer.from(JSON.stringify(body))]);
  }
  return { calls, post, get };
}

test('T07 · ссылка и Bearer действуют только для своего проекта', async () => {
  const p = create(11);
  const other = create(12, 'ac');
  const { get, post, calls } = fixture();
  const page = await get(p);
  assert.equal(page.status, 200);
  assert.equal(page.headers['Cache-Control'], 'no-store');
  assert.equal(page.headers['Referrer-Policy'], 'no-referrer');
  assert.ok(page.body.includes('data-project-id="' + p.id + '"'));
  assert.equal((await get(p, other.formToken)).status, 404);
  for (const authorization of ['', p.formToken, 'Bearer ' + other.formToken]) {
    const denied = await post(p, { answers }, { authorization });
    assert.equal(denied.status, 403);
    assert.ok(!denied.body.includes(p.formToken));
  }
  assert.deepEqual(projects.byId(p.id), p);
  assert.deepEqual(projects.byId(other.id), other);
  assert.equal(calls.length, 0);
});

test('T07 · некорректный формат, пустые данные и превышение размера отклонены до записи', async () => {
  const p = create(13);
  const { post, calls } = fixture();
  for (const invalid of [null, [], {}, { '1.29': [] }, { '1.10': '  ' }, { '1.10': { nested: true } },
    { '1.29': [['1']] }, { '1.29': [['1', 'А', 2, '']] }, { '3.2': 'Канальные' },
    { '3.2': ['Нет такого значения'] }, { '2.9': 'Другое' }, { state: 'ready' }]) {
    assert.equal((await post(p, { answers: invalid })).status, 400);
  }
  assert.equal((await post(p, { projectId: p.id + 1, answers })).status, 400);
  assert.equal((await post(p, { answers: { '1.10': 'a'.repeat(32768) } })).status, 400);
  assert.equal((await post(p, [Buffer.from('{')])).status, 400);
  assert.equal((await post(p, { answers }, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post(p, [Buffer.alloc(256000), Buffer.alloc(1)])).status, 413);
  assert.deepEqual(projects.byId(p.id), p);
  assert.equal(calls.length, 0);
});

test('T07/T09 · обычный ответ, несколько помещений и вариантов сохраняются один раз и только в нужной теме', async () => {
  const p = create(14, 'ac');
  const sibling = create(15);
  const { calls, post, get } = fixture();
  const results = await Promise.all([post(p), post(p)]);
  assert.deepEqual(results.map(r => r.status), [200, 200]);
  assert.equal(results.filter(r => r.json.delivered).length, 1);
  assert.equal(results.filter(r => r.json.repeated).length, 1);
  assert.equal(calls.length, 1);
  const [chat, file, options] = calls[0];
  assert.equal(chat, p.chat);
  assert.equal(options.message_thread_id, p.thread);
  assert.ok(Buffer.isBuffer(file.source));
  assert.equal(file.source.subarray(0, 2).toString(), 'PK');
  const saved = projects.byId(p.id);
  assert.deepEqual(saved.answers, answers);
  assert.equal(saved.version, p.version + 1);
  assert.equal(saved.revision, p.revision);
  assert.equal(saved.state, 'draft');
  assert.deepEqual(projects.byId(sibling.id), sibling);
  const closed = await get(p);
  assert.match(closed.body, /\/checklist/);
  assert.ok(!closed.body.includes(p.formToken));
  assert.equal((await post(p, { answers: { '1.10': '4' } })).status, 409);
  assert.deepEqual(projects.byId(p.id), saved);
});

test('T09 · сбой Telegram оставляет принятые ответы, повтор POST не публикует книгу снова', async () => {
  const p = create(16);
  const { calls, post } = fixture(async () => { throw new Error('test delivery failure'); });
  const response = await post(p);
  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { ok: true, delivered: false });
  const saved = projects.byId(p.id);
  assert.deepEqual(saved.answers, answers);
  assert.equal(saved.state, 'draft');
  const retry = await post(p);
  assert.deepEqual(retry.json, { ok: true, repeated: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2].message_thread_id, p.thread);
  assert.deepEqual(projects.byId(p.id), saved);
});

test('T09 · в группе без тем книга отправляется в чат проекта без номера темы', async () => {
  const p = create(0);
  const { calls, post } = fixture();
  const json = Buffer.from(JSON.stringify({ answers }));
  const response = await post(p, [json, Buffer.alloc(256000 - json.length, 32)]);
  assert.deepEqual(response.json, { ok: true, delivered: true });
  assert.equal(calls[0][0], p.chat);
  assert.ok(!Object.hasOwn(calls[0][2], 'message_thread_id'));
});

test('T07 · кнопка предпросмотра не отправляет форму', async () => {
  const html = render({ id: 1 }, '', { preview: true });
  assert.match(html, /data-preview="true"/);
  let submit;
  const form = {
    dataset: { preview: 'true' }, querySelector: () => ({}),
    addEventListener(event, callback) { if (event === 'submit') submit = callback; },
  };
  const message = { focus() {} };
  const noop = { addEventListener() {} };
  const document = {
    getElementById: id => ({ form, message })[id] || noop,
    querySelectorAll: () => [],
  };
  const script = html.match(/<script>([\s\S]+)<\/script>/)[1];
  vm.runInNewContext(script, { document, window: noop, fetch: () => assert.fail('Вызов сети') });
  await submit({ preventDefault() {} });
  assert.match(message.textContent, /предпросмотр/);
});
