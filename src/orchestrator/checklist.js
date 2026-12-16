const { createHmac, randomBytes } = require('node:crypto');
const XLSX = require('xlsx');
const lists = {
  vent: require('../../seed/references/vent/items.json'),
  ac: require('../../seed/references/ac/items.json'),
};
const bindings = {
  vent: { 5: ['1.10'], 7: ['customer','address'], 9: ['1.29'], 10: ['2.9'], 17: ['1.29'], 23: ['2.2'], 28: ['2.6'], 34: ['2.24'], 102: ['2.4'], 180: ['2.14'] },
  ac: { 5: ['1.10'], 14: ['1.29','3.1'], 24: ['3.2','3.3'], 38: ['3.3'], 47: ['3.6'], 69: ['3.2'], 72: ['3.4'] },
};
const headers = ['Код', 'Раздел', 'Пункт', 'Требование', 'Из ТЗ',
  'Эскиз', 'Комментарий к эскизу', 'РД', 'Комментарий к РД'];
const { directions } = require('./workflow');

// Сохранить вместе с проектом до первой выдачи. Ключ остаётся только в БД.
function pinTemplate(project) {
  if (project.checklistTemplate) return false;
  const { direction } = project;
  const rows = lists[direction].map(row => ({
    ...row, fields: [...(bindings[direction][row.number] || [])],
  }));
  project.checklistTemplate = { direction, rows, key: randomBytes(32).toString('hex') };
  return true;
}

function fromForm(fields, answers) {
  return fields.filter(key => answers[key] != null)
    .map(key => key + ' — ' + JSON.stringify(answers[key])).join('\n');
}

function fitsWorkbook(project) {
  // Excel ограничивает длину содержимого одной ячейки. Выявляем это до записи формы.
  return project.checklistTemplate.rows.every(({ fields }) => fromForm(fields, project.answers).length <= 32767);
}

function context(project) {
  pinTemplate(project);
  const { id, stage, revision, direction, answers, checklistTemplate } = project;
  const previous = new Map((project.acceptedSketch?.rows || []).map(row => [row.id, row]));
  const items = checklistTemplate.rows.map(({ fields, ...item }) =>
    ({ ...item, expected: fromForm(fields, answers) }));
  const label = 'Проект №' + id + ' · ' + directions[direction] + ' · ' + stage + ' · ред. ' + revision;
  const signature = createHmac('sha256', checklistTemplate.key)
    .update(JSON.stringify([id, direction, stage, revision, items, project.acceptedSketch?.revision]))
    .digest('hex');
  return { items, previous, label, signature };
}

function fixedCells(item, stage, previous) {
  const cells = [item.id, item.section, item.number, item.text, item.expected];
  if (stage === 'РД') {
    const sketch = previous.get(item.id);
    cells.push(sketch?.status || '', sketch?.comment || '');
  }
  return cells;
}

function workbook(project) {
  const { items, previous, label, signature } = context(project);
  const data = [[...headers, label, signature]];
  const pending = new Map((project.pendingRows || []).map(row => [row.id, row]));
  for (const item of items) {
    const cells = fixedCells(item, project.stage, previous);
    const entered = pending.get(item.id);
    if (entered) cells.push(entered.status, entered.comment);
    data.push(cells);
  }
  const sheet = XLSX.utils.aoa_to_sheet(data);
  sheet['!cols'] = [26, 30, 12, 90, 52, 12, 45, 10, 45, 58].map(wch => ({ wch }));
  sheet['!cols'].push({ hidden: true });
  sheet['!autofilter'] = { ref: 'A1:I' + data.length };
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Проверка');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

function invalid(issues) {
  throw Object.assign(new Error(issues.join('\n')), { issues });
}

function readSheet(buffer, stage) {
  try {
    if (Buffer.isBuffer(buffer) && buffer.readUInt32LE(0) === 0x04034b50) {
      const sheet = XLSX.read(buffer, { type: 'buffer', sheets: 'Проверка', cellHTML: false }).Sheets['Проверка'];
      if (sheet) return sheet;
    }
  } catch { /* Не показываем содержимое файла или текст ошибки парсера. */ }
  invalid([stage + ' — нужен файл XLSX из /checklist с листом «Проверка».']);
}

function read(project, buffer) {
  const { stage } = project;
  const sheet = readSheet(buffer, stage);
  const { items, previous, label, signature } = context(project);
  const cell = (row, index) => sheet[String.fromCharCode(65 + index) + row];
  const value = (row, index) => String(cell(row, index)?.v ?? '');
  const matches = (row, expected) => expected.every((v, i) =>
    !cell(row, i)?.f && value(row, i) === String(v));
  if (!matches(1, [...headers, label, signature])) {
    invalid([label + ' — другой проект, стадия, редакция или шаблон. Скачайте актуальный /checklist.']);
  }

  const issues = [];
  const required = new Set(items.map(item => item.id));
  const indexed = new Map();
  // Перебираем фактические строки, а не произвольный диапазон листа из файла.
  const numbers = new Set();
  for (const key of Object.keys(sheet)) {
    const match = /^[A-I](\d+)$/.exec(key);
    if (match && Number(match[1]) > 1 && sheet[key].v !== '') numbers.add(Number(match[1]));
  }
  for (const row of numbers) {
    const id = value(row, 0);
    if (!required.has(id)) {
      issues.push(stage + ' · строка ' + row + ' — отсутствует или неизвестен код пункта.');
    } else if (indexed.has(id)) {
      issues.push(stage + ' · ' + id + ' — повтор кода в строке ' + row + '.');
    } else {
      indexed.set(id, row);
    }
  }

  const column = stage === 'РД' ? 7 : 5;
  const rows = [];
  for (const item of items) {
    const row = indexed.get(item.id);
    const issue = text => issues.push(stage + ' · ' + item.id + ' — ' + text);
    if (!row) {
      issue('нет строки с этим кодом.');
      continue;
    }
    if (!matches(row, fixedCells(item, stage, previous))) {
      issue('изменены данные шаблона, ТЗ или принятого эскиза. Сверьтесь с /checklist.');
    }
    const status = value(row, column).trim().toUpperCase().replace('X', 'Х').replace('−', '-');
    const comment = value(row, column + 1).trim();
    if (cell(row, column)?.f || cell(row, column + 1)?.f) {
      issue('введите отметку и комментарий без формул.');
    } else if (!['+', '-', 'Х'].includes(status)) {
      issue('укажите +, − или Х.');
    } else if (status !== '+' && !comment) {
      issue('для − и Х укажите причину в комментарии.');
    }
    rows.push({ ...item, status, comment });
  }
  if (issues.length) invalid(issues);
  return rows;
}

// Назначение приложения указывает автор. Дополнительно исключаем повторную
// загрузку самого чек-листа как отдельного расчёта, даже после переименования листа.
function validateCalculation(buffer) {
  let book;
  try {
    if (buffer.readUInt32LE(0) !== 0x04034b50) throw new Error();
    book = XLSX.read(buffer, { type: 'buffer', cellHTML: false });
  } catch {
    invalid(['РД — нужен читаемый файл расчёта в формате XLSX.']);
  }
  let filled = false;
  for (const sheet of Object.values(book.Sheets)) {
    if ((sheet.A1?.v === 'Код' && sheet.D1?.v === 'Требование') ||
        /^Проект №/.test(sheet.J1?.v || '') || /^Чек-лист .+!\d+$/i.test(sheet.A2?.v || '')) {
      invalid(['РД — чек-лист не заменяет отдельный файл расчёта.']);
    }
    if (Object.entries(sheet).some(([key, cell]) => !key.startsWith('!') &&
        (cell.f || String(cell.v ?? '').trim()))) filled = true;
  }
  if (!filled) invalid(['РД — книга расчёта пуста.']);
}

module.exports = { pinTemplate, workbook, read, validateCalculation, fitsWorkbook };
