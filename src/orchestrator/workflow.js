// Правила проекта работают с записью одной темы, без Telegram и сетевых вызовов.
const roles = { manager: 'Менеджер', site: 'Проектировщик с объекта', office: 'Проектировщик из офиса' };
const directions = { vent: 'Вентиляция', ac: 'Кондиционирование' };
const stamp = () => new Date().toISOString();
const reference = p => p.id + '-' + (p.stage === 'Эскиз' ? 's' : 'r') + p.revision;

function reject(message) {
  throw Object.assign(new Error(message), { publicMessage: message });
}

function requireRole(p, actor, role) {
  if (!actor || p.roles[role] !== actor) reject('Действие доступно роли «' + roles[role] + '».');
}

function assign(p, actor, role) {
  if (!['site', 'office'].includes(role) || !actor) reject('Неизвестная роль.');
  if (p.roles[role] === actor) return false;
  if (p.roles[role] || Object.values(p.roles).includes(actor)) reject('Роль уже закреплена.');
  p.roles[role] = actor;
  return true;
}

function checkState(p, allowed) {
  if (!allowed.includes(p.state)) reject('Действие недоступно на этом этапе. Откройте /status.');
}

function requireEdition(p, ref) {
  if (ref !== reference(p)) reject('Укажите актуальную редакцию ' + reference(p) + '. Откройте /status.');
}

function missing(p) {
  const issues = [];
  if (!p.pdf) issues.push('Приложите PDF текущей стадии.');
  if (!p.xlsx || !p.rows?.length) issues.push('Заполните и загрузите книгу из /checklist.');
  if (p.stage === 'РД') {
    if (!p.acceptedSketch) issues.push('Нет сохранённого согласованного эскиза. Нужна проверка истории.');
    if (!p.calculationDecision) issues.push('Офису нужно указать в /status, требуется ли расчёт потерь давления.');
    if (p.calculationDecision?.required && !p.calculation) {
      issues.push('Приложите отдельный XLSX с подписью «Расчёт» для этой редакции РД.');
    }
  }
  return issues;
}

function decideCalculation(p, actor, ref, required) {
  requireRole(p, actor, 'office');
  requireEdition(p, ref);
  checkState(p, ['draft']);
  if (p.stage !== 'РД' || typeof required !== 'boolean') reject('Решение относится только к РД.');
  if (p.calculationDecision?.required === required) return false;
  delete p.localCheck;
  p.calculationDecision = { required, actor, date: stamp() };
  return true;
}

function advance(p, actor, state, note = '') {
  p.history.push({ stage: p.stage, revision: p.revision, from: p.state, to: state, actor, note, date: stamp() });
  p.state = state;
}

// В историю идут только сведения конкретной редакции, без ключей и повторных копий ТЗ.
const editionKeys = ['pdf', 'xlsx', 'rows', 'calculation', 'calculationDecision', 'hashes',
  'report', 'reviewed', 'blocked', 'approval', 'sent', 'localCheck', 'pendingRows'];
function archive(p, actor, note) {
  const snapshot = { stage: p.stage, revision: p.revision, ref: reference(p), actor, date: stamp(), note };
  for (const key of editionKeys) {
    if (p[key] !== undefined) snapshot[key] = p[key];
    delete p[key];
  }
  p.history.push(snapshot);
  return snapshot;
}

function nextDraft(p, actor, note) {
  archive(p, actor, note);
  advance(p, actor, 'draft', note);
  p.revision++;
}

function attach(p, actor, { kind, id, hash, rows }) {
  requireRole(p, actor, 'site');
  checkState(p, ['draft', 'office', 'ready', 'customer']);
  if (!['pdf', 'xlsx', 'calculation'].includes(kind) || !id || !hash) reject('Не удалось определить вложение.');
  if (kind === 'calculation' && p.stage !== 'РД') reject('Расчёт относится к рабочей документации.');
  if (p.hashes?.[kind] === hash || p[kind] === id) return 'duplicate';
  if (kind === 'calculation' && p.history.some(item => item.hashes?.calculation === hash || item.calculation === id)) {
    reject('Этот расчёт уже приложен к прошлой редакции. Нужен файл текущей РД.');
  }
  if (p.state !== 'draft' || p.localCheck) {
    nextDraft(p, actor, 'Замена документа после проверки');
    // У старой книги подпись предыдущей редакции. Сохраняем введённые автором
    // исправления для перевыпуска, но не засчитываем неподписанный комплект.
    if (kind === 'xlsx') {
      p.pendingRows = rows.map(({ id, status, comment }) => ({ id, status, comment }));
      return 'reissue';
    }
  }
  p[kind] = id;
  (p.hashes ??= {})[kind] = hash;
  if (kind === 'xlsx') {
    p.rows = rows;
    delete p.pendingRows;
  }
  return 'saved';
}

function finishReview(p, actor, result) {
  requireRole(p, actor, 'site');
  checkState(p, ['draft']);
  if (missing(p).length || result.projectId !== p.id || result.stage !== p.stage ||
      result.revision !== p.revision || !result.report || typeof result.blocked !== 'boolean') {
    reject('Результат не соответствует текущему комплекту. Откройте /status.');
  }
  p.report = result.report;
  delete p.localCheck;
  p.blocked = result.blocked;
  p.reviewed = reference(p);
  advance(p, actor, 'office');
}

function transition(p, actor, action, ref, note = '') {
  requireEdition(p, ref);
  if (action === 'revise') {
    if (p.state !== 'draft' || p.localCheck !== ref) checkState(p, ['office', 'customer']);
    requireRole(p, actor, p.state === 'customer' ? 'site' : 'office');
    if (!note.trim()) reject('После номера редакции укажите замечание.');
    nextDraft(p, actor, note.trim());
    return;
  }
  if (action === 'approve') {
    requireRole(p, actor, 'office');
    checkState(p, ['office']);
    if (actor === p.roles.site || !p.report || p.reviewed !== ref || p.blocked !== false ||
        missing(p).length || p.rows.some(row => row.status !== '+')) {
      reject('Допуск закрыт. Проверьте комплект, отчёт и спорные пункты. Для возврата используйте /revise.');
    }
    p.approval = { actor, ref, date: stamp() };
    advance(p, actor, 'ready');
    return;
  }
  if (action === 'sent') {
    requireRole(p, actor, 'site');
    checkState(p, ['ready']);
    if (p.approval?.ref !== ref || p.approval.actor !== p.roles.office || p.approval.actor === actor) {
      reject('Нет решения офиса по этой редакции.');
    }
    p.sent = { actor, ref, date: stamp() };
    advance(p, actor, 'customer');
    return;
  }
  if (action === 'accepted') {
    requireRole(p, actor, 'site');
    checkState(p, ['customer']);
    if (p.stage !== 'Эскиз') reject('Переход от РД к смете ожидает согласования.');
    if (p.sent?.ref !== ref) reject('Нет отметки об отправке этой редакции.');
    const sketch = archive(p, actor, 'Эскиз согласован заказчиком');
    sketch.acceptedBy = actor;
    p.acceptedSketch = { revision: sketch.revision, pdf: sketch.pdf, xlsx: sketch.xlsx, rows: sketch.rows };
    advance(p, actor, 'draft', 'Переход к РД');
    p.stage = 'РД';
    p.revision = 1;
    return;
  }
  // Для существующих проектов на этапах сметы и цены сохраняем действия менеджера.
  requireRole(p, actor, 'manager');
  if (action === 'quote') {
    checkState(p, ['estimate']);
    advance(p, actor, 'price', 'Смета отправлена');
  } else if (action === 'install') {
    checkState(p, ['price']);
    advance(p, actor, 'install', 'Менеджер подтвердил согласие заказчика с ценой');
  } else reject('Действие не определено. Откройте /status.');
}

module.exports = { roles, directions, reference, requireRole, requireEdition, checkState, reject,
  assign, missing, decideCalculation, attach, finishReview, transition };
