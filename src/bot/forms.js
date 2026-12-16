const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { timingSafeEqual, createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const config = require('../config');
const projects = require('../db/projects');
const checklist = require('../orchestrator/checklist');
const { render } = require('./form-page');
const { validateAnswers } = require('./form-answers');

const maxBodyBytes = 256_000;
const logo = fs.readFileSync(path.join(__dirname, 'ilma_logo.svg'));
const textType = 'text/plain; charset=utf-8';
const digest = value => createHash('sha256').update(value).digest();

function authorizedProject(id, token) {
  if (!token || !Number.isSafeInteger(id) || id < 1) return;
  const project = projects.byId(id);
  if (project?.formToken && timingSafeEqual(digest(token), digest(project.formToken))) return project;
}

async function parseBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      req.resume();
      return { status: 413, error: 'Форма слишком большая.' };
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    return { status: 400, error: 'Некорректный JSON.' };
  }
  if (!body || !Object.hasOwn(body, 'answers') || Object.keys(body).length !== 1) {
    return { status: 400, error: 'Передайте только ответы формы.' };
  }
  const error = validateAnswers(body.answers);
  return error ? { status: 400, error } : { answers: body.answers };
}

function submit(project, answers) {
  // Повтор после обрыва не должен менять ТЗ или заново отправлять книгу.
  if (project.state !== 'form' || project.answers != null) {
    if (isDeepStrictEqual(project.answers, answers)) return { ok: true, repeated: true };
    return { status: 409, error: 'Форма уже закрыта. Новые ответы не сохранены.' };
  }
  project.answers = answers;
  project.state = 'draft';
  checklist.pinTemplate(project);
  if (!checklist.fitsWorkbook(project)) {
    return { status: 400, error: 'Слишком длинный ответ для ячейки Excel. Сократите текст и отправьте форму снова.' };
  }
  projects.save(project);
}

async function deliver(telegram, project) {
  try {
    const file = { source: checklist.workbook(project), filename: 'Чек-лист.xlsx' };
    const options = { caption: 'ТЗ получено. Проектировщик с объекта заполняет чек-лист.' };
    if (project.thread) options.message_thread_id = project.thread;
    await telegram.sendDocument(project.chat, file, options);
    return true;
  } catch {
    // ТЗ уже записано. При потере темы не отправляем книгу в общую ленту.
    return false;
  }
}

function createFormHandler(telegram) {
  return async (req, res) => {
    function send(code, type, body) {
      res.writeHead(code, {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "frame-ancestors 'none'; form-action 'none'",
      });
      res.end(body);
    }
    const json = (code, body) => send(code, 'application/json; charset=utf-8', JSON.stringify(body));
    const forbidden = () => json(403, { error: 'Ссылка недействительна.' });
    try {
      if (req.method === 'GET') {
        if (req.url === '/assets/ilma_logo.svg') return send(200, 'image/svg+xml', logo);
        const match = req.url.match(/^\/form\/(\d+)\?token=([^&]+)$/);
        const project = match && authorizedProject(Number(match[1]), match[2]);
        if (!project) return send(404, textType, 'Форма не найдена.');
        if (project.state !== 'form' || project.answers != null) {
          return send(200, textType, 'Приём ответов завершён. Чек-лист можно получить в проекте командой /checklist.');
        }
        return send(200, 'text/html; charset=utf-8', render(project, project.formToken));
      }
      const match = req.url.match(/^\/forms\/(\d+)$/);
      if (req.method !== 'POST' || !match) return send(404, textType, 'Нет маршрута.');
      const id = Number(match[1]);
      const token = req.headers.authorization?.match(/^Bearer ([^\s]+)$/i)?.[1];
      if (!authorizedProject(id, token)) return forbidden();
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return json(415, { error: 'Требуется application/json.' });
      }
      const body = await parseBody(req);
      if (body.error) return json(body.status, { error: body.error });

      // Пока читали тело запроса, другая отправка или смена роли могла
      // обновить запись. От проверки актуальной версии до save нет await.
      const project = authorizedProject(id, token);
      if (!project) return forbidden();
      const previous = submit(project, body.answers);
      if (previous) return previous.ok ? json(200, previous) : json(previous.status, { error: previous.error });
      const delivered = await deliver(telegram, project);
      return json(200, { ok: true, delivered });
    } catch {
      return json(500, { error: 'Не удалось подтвердить приём ТЗ. Повторите отправку.' });
    }
  };
}

function serveForms(telegram) {
  return http.createServer(createFormHandler(telegram)).listen(config.port, '0.0.0.0');
}

module.exports = { createFormHandler, serveForms };
