const sections = require('./form-sections');
const { contactFields } = require('./form-page');

// Используем те же типы и варианты, что и при отрисовке формы. Обязательные
// вопросы по направлениям добавятся отдельно после решения Q1.
const definitions = new Map(
  [...contactFields, ...sections.flatMap(([, fields]) => fields)]
    .map(([id, , type, options]) => [id, { type, values: options?.split('|') }])
);

function validField(id, value) {
  if (id === '1.29') {
    return Array.isArray(value) && value.every(row =>
      Array.isArray(row) && row.length === 4 && row.every(cell => typeof cell === 'string'));
  }
  const field = definitions.get(id);
  if (!field) return false;
  if (field.type === 'multi') {
    return Array.isArray(value) && value.every(option => field.values.includes(option))
      && new Set(value).size === value.length;
  }
  return typeof value === 'string' && (field.type !== 'choice' || field.values.includes(value));
}

function validateAnswers(answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return 'Нужен объект ответов формы.';
  let answered = false;
  for (const [id, value] of Object.entries(answers)) {
    if (!validField(id, value)) return 'Проверьте поля и формат ответов. Используйте форму из бота.';
    const cells = Array.isArray(value) ? value.flat() : [value];
    if (cells.some(cell => cell.trim())) answered = true;
  }
  return answered ? null : 'Форма пустая. Введите исходные данные.';
}

module.exports = { validateAnswers };
