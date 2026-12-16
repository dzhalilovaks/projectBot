const { randomBytes } = require('node:crypto');
const projects = require('../db/projects');
const config = require('../config');
const checklist = require('../orchestrator/checklist');
const flow = require('../orchestrator/workflow');
const { review } = require('../ai-check/runner');
const { parseUpload, download } = require('./documents');
const { status } = require('./status');
const { reject, requireRole, checkState, reference } = flow;

// У обычного ответа тоже бывает message_thread_id. Только is_topic_message
// отличает тему форума от цепочки ответов в группе без тем.
function location(ctx) {
  const message = ctx.message || ctx.callbackQuery?.message;
  if (!message || message.date === 0 || !['group', 'supergroup'].includes(message.chat?.type) ||
      !Number.isSafeInteger(ctx.from?.id) || ctx.from.is_bot || (message.sender_chat && !ctx.callbackQuery)) return;
  const thread = message.is_topic_message === true ? message.message_thread_id : 0;
  if (!Number.isSafeInteger(thread) || (message.is_topic_message && thread <= 0)) return;
  return { chat: message.chat.id, thread, topic: message.chat.id + '/' + thread };
}

function getProject(ctx, materials = false) {
  const { topic, chat, thread } = ctx.state.location;
  const p = projects.find(topic);
  if (!p) reject('Сначала менеджер создаёт проект командой /new vent или /new ac.');
  if (p.chat !== chat || p.thread !== thread) reject('Проект не соответствует этой теме.');
  if (materials && !Object.values(p.roles).includes(ctx.from.id)) {
    reject('Материалы доступны только участникам этого проекта.');
  }
  return p;
}

function show(ctx, p, notice = '') {
  const { text, options } = status(p);
  return ctx.reply(notice ? notice + '\n\n' + text : text, options);
}

function sendForm(ctx, p) {
  requireRole(p, ctx.from.id, 'manager');
  checkState(p, ['form']);
  const url = config.publicUrl.replace(/\/$/, '') + '/form/' + p.id + '?token=' + p.formToken;
  return ctx.reply('Форма ТЗ · проект №' + p.id + '\n' + url, { link_preview_options: { is_disabled: true } });
}

async function sendList(ctx, issues, filename = 'Замечания.txt') {
  const body = issues.join('\n');
  if (body.length <= 3800) return ctx.reply(body);
  return ctx.replyWithDocument({ source: Buffer.from(body), filename });
}

function sendReport(ctx, p) {
  if (!p.report) reject('Для текущей редакции ещё нет отчёта.');
  return ctx.replyWithDocument({ source: Buffer.from(p.report), filename: 'Сверка.txt' });
}

async function materials(ctx, p, ref) {
  const data = !ref || ref === reference(p) ? p : p.history.find(item => item.ref === ref);
  if (!data) reject('Редакция не найдена. Откройте /history.');
  const label = data.stage + ' · редакция ' + data.revision;
  const files = [['pdf', 'Документ'], ['xlsx', 'Чек-лист'], ['calculation', 'Расчёт']];
  for (const [key, title] of files) {
    if (data[key]) await ctx.replyWithDocument(data[key], { caption: label + ' · ' + title });
  }
  if (data.report) await sendReport(ctx, data);
  if (!data.report && !files.some(([key]) => data[key])) return ctx.reply('Материалов пока нет.');
}

function register(bot, { load = download, compare } = {}) {
  const busy = new Set();
  bot.use(async (ctx, next) => {
    const place = location(ctx);
    if (!place) return;
    ctx.state.location = place;
    // Адрес задаём явно и для кнопок. При отказе Telegram не пробуем общую ленту.
    const options = place.thread ? { message_thread_id: place.thread } : {};
    ctx.reply = (text, extra) => ctx.telegram.sendMessage(place.chat, text, { ...extra, ...options });
    ctx.replyWithDocument = (file, extra) => ctx.telegram.sendDocument(place.chat, file, { ...extra, ...options });
    try {
      await next();
    } catch (error) {
      try {
        if (error.issues) await sendList(ctx, error.issues);
        else await ctx.reply(error.publicMessage || 'Не удалось завершить действие. Проверьте /status.');
      } catch {
        console.error('Не удалось доставить ответ в тему проекта.');
      }
    }
  });

  bot.command('new', async ctx => {
    const direction = ctx.payload.trim();
    if (!Object.hasOwn(flow.directions, direction)) return ctx.reply('/new vent — вентиляция, /new ac — кондиционирование.');
    let member;
    try { member = await ctx.getChatMember(ctx.from.id); }
    catch { reject('Не удалось проверить права администратора. Проект не создан.'); }
    if (!['creator', 'administrator'].includes(member?.status)) reject('Создать проект может администратор группы.');
    const { chat, thread, topic } = ctx.state.location;
    const p = projects.create(topic, {
      direction, chat, thread, stage: 'Эскиз', revision: 1, state: 'form',
      formToken: randomBytes(32).toString('hex'), roles: { manager: ctx.from.id }, history: [],
    });
    if (!p) reject('Здесь уже есть проект. Откройте /status.');
    await show(ctx, p);
    await sendForm(ctx, p);
  });

  for (const role of ['site', 'office']) bot.command(role, ctx => {
    const p = getProject(ctx);
    if (flow.assign(p, ctx.from.id, role)) projects.save(p);
    return show(ctx, p);
  });
  bot.command('status', ctx => show(ctx, getProject(ctx)));
  bot.command('form', ctx => sendForm(ctx, getProject(ctx)));
  bot.command('report', ctx => sendReport(ctx, getProject(ctx, true)));
  bot.command('history', ctx => {
    const p = getProject(ctx, true);
    const entries = p.history.filter(item => item.ref).map(item => [
      item.stage + ' · редакция ' + item.revision + ' · ' + item.note,
      item.calculationDecision && (item.calculationDecision.required
        ? 'Офис указал, что расчёт обязателен.' : 'Офис отметил расчёт как неприменимый.'),
      item.approval && 'Офис разрешил отправку.',
      item.sent && 'Отправка заказчику отмечена.',
      '/materials ' + item.ref,
    ].filter(Boolean).join('\n'));
    return sendList(ctx, [entries.join('\n\n') || 'Архивных редакций пока нет.'], 'Редакции.txt');
  });

  bot.on('document', async ctx => {
    const p = getProject(ctx);
    requireRole(p, ctx.from.id, 'site');
    checkState(p, ['draft', 'office', 'ready', 'customer']);
    if (busy.has(p.id)) reject('Идёт сверка. Дождитесь результата.');
    const upload = await parseUpload(p, ctx.message, ctx.telegram, load);
    // PDF и XLSX из одной отправки могут скачаться в разном порядке.
    // Объединяем только разные вложения того же черновика.
    const current = getProject(ctx);
    if (busy.has(p.id) || current.id !== p.id || (current.version !== p.version &&
        (current.state !== 'draft' || p.state !== 'draft' || reference(current) !== reference(p) ||
          current.localCheck !== p.localCheck || current[upload.kind] !== p[upload.kind]))) {
      reject('Комплект изменился во время загрузки. Откройте /status и проверьте файлы.');
    }
    const result = flow.attach(current, ctx.from.id, upload);
    if (result === 'duplicate') return ctx.reply('Этот файл уже принят.');
    projects.save(current);
    return show(ctx, current, result === 'reissue'
      ? 'Правки сохранены. Скачайте /checklist с вашими отметками и загрузите книгу новой редакции вместе с документами.'
      : 'Файл принят.');
  });

  async function runReview(ctx, p) {
    requireRole(p, ctx.from.id, 'site');
    checkState(p, ['draft']);
    if (busy.has(p.id)) reject('Сверка уже идёт.');
    const missing = flow.missing(p);
    if (missing.length) return sendList(ctx, missing);
    if (!compare) {
      // Локальную проверку можно показать офису. Она не создаёт отчёт модели или допуск.
      if (p.localCheck !== reference(p)) {
        p.localCheck = reference(p);
        projects.save(p);
      }
      const questions = p.rows.filter(row => row.status !== '+').map(row => row.id + ' — ' + row.status);
      await show(ctx, p);
      if (questions.length) await sendList(ctx, ['Офису нужно разобрать отметки в чек-листе', ...questions]);
      return;
    }
    busy.add(p.id);
    try {
      const pdf = await load(ctx.telegram, p.pdf);
      const result = await review(pdf, p.rows, p.stage, {
        projectId: p.id, revision: p.revision,
        compare: (...args) => {
          if (projects.byId(p.id)?.version !== p.version) reject('Проект изменился. Откройте /status.');
          return compare(...args);
        },
      });
      flow.finishReview(p, ctx.from.id, result);
      // Сравнение version в SQLite также защищает от результата после смены комплекта.
      projects.save(p);
      await show(ctx, p);
      await sendReport(ctx, p);
    } finally { busy.delete(p.id); }
  }

  async function act(ctx, action, callback) {
    const p = getProject(ctx, true);
    if (callback && (callback.id !== p.id || callback.version !== p.version)) {
      reject('Кнопка устарела. Откройте /status в теме проекта.');
    }
    if (action === 'checklist') {
      if (!p.answers) reject('Ожидается заполненная форма.');
      if (checklist.pinTemplate(p)) projects.save(p);
      return ctx.replyWithDocument({ source: checklist.workbook(p), filename: 'Чек-лист.xlsx' });
    }
    if (action === 'materials') return materials(ctx, p, ctx.payload?.trim());
    if (action === 'review') return runReview(ctx, p);
    const [ref, ...words] = callback ? [reference(p)] : ctx.payload.trim().split(/\s+/);
    if (action === 'required' || action === 'na') {
      if (!flow.decideCalculation(p, ctx.from.id, ref, action === 'required')) return show(ctx, p);
    } else flow.transition(p, ctx.from.id, action, ref, words.join(' '));
    projects.save(p);
    return show(ctx, p);
  }

  for (const command of ['checklist', 'materials', 'review', 'approve', 'revise', 'accepted', 'sent', 'quote', 'install']) {
    bot.command(command, ctx => act(ctx, command));
  }
  bot.action(/^ov:(\d+):(\d+):(checklist|materials|review|approve|accepted|sent|quote|install|required|na)$/, async ctx => {
    await ctx.answerCbQuery().catch(() => {});
    return act(ctx, ctx.match[3], { id: Number(ctx.match[1]), version: Number(ctx.match[2]) });
  });
}
module.exports = { register };
