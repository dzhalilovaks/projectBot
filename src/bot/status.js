const { directions, roles, reference, missing } = require('../orchestrator/workflow');

function status(p) {
  const ref = reference(p);
  const title = 'Проект №' + p.id + ' · ' + directions[p.direction] + '\n' + p.stage + ' · редакция ' + p.revision;
  const lines = [title];
  const buttons = [];
  function button(text, action) {
    buttons.push([{ text, callback_data: 'ov:' + p.id + ':' + p.version + ':' + action }]);
  }
  switch (p.state) {
    case 'form':
      lines.push('Менеджер и заказчик заполняют форму ТЗ. Менеджер может получить ссылку через /form.');
      break;
    case 'draft': {
      if (p.localCheck === ref) {
        lines.push('Комплект собран. ИИ-сверка ещё не подключена. Допуск к отправке не выдан.',
          'Офис может посмотреть документы и вернуть их на исправление командой /revise ' + ref + ' замечание.');
        break;
      }
      lines.push('Проектировщик с объекта готовит комплект.');
      const issues = missing(p);
      if (issues.length) lines.push(...issues);
      else lines.push('Все файлы получены. Проверьте комплект командой /review.');
      if (p.stage === 'РД') {
        if (p.calculationDecision) {
          lines.push(p.calculationDecision.required ? 'Расчёт обязателен.' : 'Офис отметил расчёт как неприменимый.');
        }
        button('Офис · расчёт нужен', 'required');
        button('Офис · расчёт неприменим', 'na');
      }
      button(p.pendingRows ? 'Получить исправленную книгу' : 'Получить чек-лист', 'checklist');
      button('Проверить комплект', 'review');
      break;
    }
    case 'office':
      lines.push('Офис проверяет комплект и отчёт /report. Возврат на доработку — /revise ' + ref + ' замечание.');
      if (p.blocked || p.reviewed !== ref) lines.push('Допуск закрыт. Требуется разбор замечаний.');
      else button('Офис · разрешить отправку', 'approve');
      break;
    case 'ready':
      lines.push('Проектировщик с объекта отправляет проверенные документы заказчику вручную.');
      button('Я отправил заказчику', 'sent');
      break;
    case 'customer':
      if (p.stage === 'Эскиз') {
        lines.push('Проектировщик с объекта фиксирует ответ заказчика. Замечание — /revise ' + ref + ' текст.');
        button('Заказчик согласовал эскиз', 'accepted');
      } else lines.push('Отправка РД отмечена. Условия перехода к смете ещё не согласованы.');
      break;
    case 'estimate':
      lines.push('Менеджер отправляет смету и отмечает отправку.');
      button('Смета отправлена', 'quote');
      break;
    case 'price':
      lines.push('Менеджер ожидает согласия заказчика по цене.');
      button('Цена согласована · передать в монтаж', 'install');
      break;
    case 'install': lines.push('Передано в монтаж. Последняя отметка пока не согласована.'); break;
    case 'done': lines.push('Проект завершён.'); break;
    default: lines.push('Не удалось определить этап. Требуется проверка проекта.');
  }
  if (p.pdf || p.xlsx || p.calculation) button('Документы редакции', 'materials');
  if (p.acceptedSketch) lines.push('Согласованный эскиз — /materials ' + p.id + '-s' + p.acceptedSketch.revision);
  if (p.history.some(item => item.ref)) lines.push('Прошлые редакции — /history');
  lines.push('', ...Object.entries(roles).map(([key, title]) =>
    title + ' — ' + (p.roles[key] ? 'назначен' : 'свободно · /' + key)));
  return { text: lines.join('\n'), options: buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {} };
}
module.exports = { status };
