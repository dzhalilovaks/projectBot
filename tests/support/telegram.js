const { Composer, Context } = require('telegraf');
const { Readable } = require('node:stream');
const { register } = require('../../src/bot/handlers');
const { createFormHandler } = require('../../src/bot/forms');
const projects = require('../../src/db/projects');

// Реальные фильтры Telegraf и контекст. Все границы с сетью заменены в памяти.
function harness(chatId, { compare, member, failDelivery = false } = {}) {
  const calls = [];
  const files = new Map();
  const telegram = {
    getChatMember: member || (async (_, actor) => ({ status: actor === 1 ? 'administrator' : 'member' })),
    sendMessage: async (chat, text, options) => { calls.push({ chat, text, options }); },
    sendDocument: async (chat, file, options) => {
      if (failDelivery && options.caption?.startsWith('ТЗ получено')) throw new Error('test delivery');
      calls.push({ chat, file, options });
    },
    answerCbQuery: async () => {},
  };
  const bot = new Composer();
  register(bot, { load: async (_, id) => files.get(id), compare });
  const handler = createFormHandler(telegram);
  const info = { id: 700, is_bot: true, username: 'test_ov_bot' };
  let messageId = 0;
  async function send(thread, actor, input, overrides = {}) {
    const from = { id: actor, is_bot: false };
    const message = {
      date: 1, message_id: ++messageId, from,
      chat: { id: chatId, type: 'supergroup', is_forum: Boolean(thread) },
      ...(thread && { is_topic_message: true, message_thread_id: thread }),
      ...overrides,
    };
    let update;
    if (typeof input === 'string') {
      message.text = input;
      message.entities = [{ type: 'bot_command', offset: 0, length: input.split(/\s/)[0].length }];
      update = { message };
    } else if (input.button) {
      message.from = info;
      update = { callback_query: { id: 'local', from, message, data: input.button } };
    } else {
      const { id, name, bytes, caption, size } = input;
      files.set(id, bytes);
      message.document = { file_id: id, file_name: name, file_size: size ?? bytes.length };
      message.caption = caption;
      update = { message };
    }
    const start = calls.length;
    await bot.middleware()(new Context(update, telegram, info), async () => {});
    return calls.slice(start).filter(call => (call.options.message_thread_id || 0) === thread);
  }
  const get = thread => projects.find(chatId + '/' + thread);
  const click = (thread, actor, action) => {
    const p = get(thread);
    return send(thread, actor, { button: 'ov:' + p.id + ':' + p.version + ':' + action });
  };
  async function submit(thread, answers) {
    const p = get(thread);
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ answers }))]), {
      method: 'POST', url: '/forms/' + p.id,
      headers: { authorization: 'Bearer ' + p.formToken, 'content-type': 'application/json' },
    });
    let result;
    await handler(req, { writeHead() {}, end(body) { result = JSON.parse(body); } });
    return result;
  }
  return { send, click, submit, get, calls };
}
module.exports = { harness };
