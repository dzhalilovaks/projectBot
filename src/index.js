const { Telegraf } = require('telegraf');
const config = require('./config');
if (!config.token) throw new Error('Для запуска Telegram укажите BOT_TOKEN.');
const { register } = require('./bot/handlers');
const { serveForms } = require('./bot/forms');
const projects = require('./db/projects');

const bot = new Telegraf(config.token, { handlerTimeout: 1800000 });
register(bot);
// Ошибки Telegram могут содержать весь update и URL с токеном.
bot.catch(() => console.error('Не удалось обработать событие Telegram.'));
const server = serveForms(bot.telegram);
function shutdown(signal) {
  if (server.listening) server.close();
  try { bot.stop(signal); } catch { /* polling мог ещё не запуститься */ }
}
server.on('error', () => {
  console.error('Не удалось запустить сервер формы. Проверьте PORT.');
  process.exitCode = 1;
  shutdown('HTTP');
});
server.once('listening', () => {
  bot.launch().catch(() => {
    console.error('Ошибка запуска Telegram. Проверьте BOT_TOKEN и сеть.');
    process.exitCode = 1;
    shutdown('Telegram');
  });
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => shutdown(signal));
process.once('exit', projects.close);
