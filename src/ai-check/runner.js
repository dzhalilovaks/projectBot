const verdicts = {
  ok: 'Подтверждено',
  issue: 'Несоответствие',
  unclear: 'Нужна проверка',
  na: 'Неприменимо',
};

const oneLine = text => String(text ?? '').replace(/\s+/gu, ' ').trim();
const pageRef = /(?:^|[\s,(])(?:стр\.?|с\.|страниц[аеы]|лист[еа]?|page)\s*№?\s*(\d+)/iu;

function validateBatch(rows, answers, context) {
  if (!Array.isArray(answers)) throw new Error('В ответе нет списка проверенных пунктов.');
  const expected = new Set(rows.map(row => row.id));
  const indexed = new Map();
  for (const answer of answers) {
    if (!expected.has(answer?.id)) throw new Error('В ответе есть посторонний код.');
    if (indexed.has(answer.id)) throw new Error('Повтор кода ' + answer.id + ' в ответе.');
    for (const key of ['projectId', 'stage', 'revision']) {
      if (Object.hasOwn(answer, key) && answer[key] !== context[key])
        throw new Error('Ответ относится к другому проекту, стадии или редакции.');
    }
    if (typeof answer.result !== 'string' || !Object.hasOwn(verdicts, answer.result))
      throw new Error('Неизвестный вывод по пункту ' + answer.id + '.');
    indexed.set(answer.id, answer);
  }
  return rows.map(row => {
    const answer = indexed.get(row.id);
    if (!answer) throw new Error('В ответе пропущен пункт ' + row.id + '.');
    const { result } = answer;
    const evidence = typeof answer.evidence === 'string' ? oneLine(answer.evidence) : '';
    // В раннем формате номер страницы был частью текста evidence.
    const inline = evidence.match(pageRef);
    const page = answer.page ?? (inline && Number(inline[1]));
    const hasPage = Number.isSafeInteger(page) && page > 0;
    const description = evidence.replace(pageRef, '').replace(/^[\s,.:—()-]+|[\s,.:—()-]+$/gu, '');
    if (!/[\p{L}\p{N}]/u.test(description) ||
        (result === 'ok' && (!hasPage || (inline && Number(inline[1]) !== page) ||
          /^(?:ok|ок|да|есть|выполнено|подтверждено|нет данных)$/iu.test(description)))) {
      return { ...row, result: 'unclear', evidence: 'Нет обоснования или ссылки на страницу документа.' };
    }
    // Текст, критичность и отметка автора берутся только из локального чек-листа.
    return { ...row, result, evidence, ...(hasPage && { page }) };
  });
}

function formatReport({ projectId, stage, revision }, rows) {
  const title = `Проект №${projectId} · ${stage} · редакция ${revision}\nРешение по комплекту принимает проектировщик из офиса.`;
  const sections = rows.map(row => [
    oneLine(row.id) + ' — ' + oneLine(row.text),
    ('Отметка автора: ' + row.status + ' ' + oneLine(row.comment)).trim(),
    verdicts[row.result] + (row.page && !pageRef.test(row.evidence) ? ' · стр. ' + row.page : '') + ' — ' + row.evidence,
  ].join('\n'));
  return [title, ...sections].join('\n\n');
}

async function review(pdf, checklist, stage, { projectId, revision, compare } = {}) {
  // Пока Q5 открыт, приложение не подключает внешний адаптер автоматически.
  if (typeof compare !== 'function') throw new Error('Внешняя сверка не подключена.');
  if (!Number.isSafeInteger(projectId) || projectId < 1 || !Number.isSafeInteger(revision) ||
      revision < 1 || !['Эскиз', 'РД'].includes(stage))
    throw new Error('Не указан проект, стадия или редакция сверки.');
  if (!Array.isArray(checklist) || !checklist.length ||
      checklist.some(row => typeof row?.id !== 'string' || !row.id.trim()) ||
      new Set(checklist.map(row => row.id)).size !== checklist.length)
    throw new Error('Для сверки нужен чек-лист с уникальными кодами.');

  const context = { projectId, stage, revision };
  const results = [];
  for (let i = 0; i < checklist.length; i += 30) {
    const rows = checklist.slice(i, i + 30);
    const answers = await compare(pdf, rows.map(row => ({ ...row })), stage, { projectId, revision });
    results.push(...validateBatch(rows, answers, context));
  }
  // Неопределённость, расхождения и исключения остаются на разбор офиса (BR-05).
  const blocked = results.some(row => row.result !== 'ok' || row.status !== '+');
  return { ...context, results, blocked, report: formatReport(context, results) };
}
module.exports = { review };

