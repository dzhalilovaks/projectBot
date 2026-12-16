const fs = require('node:fs');
const path = require('node:path');
const sections = require('./form-sections');
const { field, escapeHtml } = require('./form-fields');
const { directions } = require('../orchestrator/workflow');

const asset = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const css = asset('form-layout.css') + '\n' + asset('form-fields.css');
const client = asset('form-client.js');
const anchors = ['general', 'ventilation', 'conditioning', 'humidification'];
const contactFields = [
  ['customer', 'ФИО заказчика', 'text'], ['phone', 'Телефон', 'text'],
  ['email', 'Электронная почта', 'text'], ['address', 'Адрес объекта', 'text'],
  ['stage', 'Стадия готовности объекта', 'text'],
];

// Each heading starts at an existing question so the paper form keeps its numbering.
const subheadings = {
  '1.1': 'Параметры объекта', '1.5': 'Конструкции и высоты',
  '1.12': 'Исходные данные и инженерные условия', '1.21': 'Окна, потолки и коммуникации',
  '2.1': 'Установка и управление', '2.7': 'Воздухообмен и режимы',
  '2.15': 'Вытяжка и дополнительные помещения', '2.20': 'Кровля и комплектующие',
};
function fieldsGrid(fields) {
  return '<div class="field-grid">' + fields.map(field).join('') + '</div>';
}
function groupedFields(fields) {
  const groups = [];
  for (const item of fields) {
    if (!groups.length || subheadings[item[0]]) groups.push({ title: subheadings[item[0]], fields: [] });
    groups.at(-1).fields.push(item);
  }
  return groups.map(group => (group.title ? '<h3>' + group.title + '</h3>' : '') + fieldsGrid(group.fields)).join('');
}
function rooms() {
  const columns = ['Этаж', 'Назначение', 'Человек', 'Комментарий'];
  const inputs = columns.map((name, i) => '<label><span>' + name + '</span><input aria-label="' + name + '"' +
    (i === 2 ? ' type="number" min="0" step="1"' : '') + '></label>').join('');
  const row = '<div class="room-row">' + inputs + '<button type="button" class="remove" aria-label="Удалить помещение">×</button></div>';
  return `<h3><small>1.29</small> Помещения</h3>
    <div class="room-table">
      <div class="room-head" aria-hidden="true">${columns.map(name => '<span>' + name + '</span>').join('')}</div>
      <div id="roomRows">${row}</div>
    </div>
    <template id="roomTemplate">${row}</template>
    <button class="room-add" type="button" id="addRoom">+ Добавить помещение</button>`;
}
function panel(id, title, content, number) {
  return `<section class="panel" id="${id}" aria-labelledby="heading-${id}">
    <header class="panel-head">${number ? '<span class="section-number">' + number + '</span>' : '<span class="contact-icon" aria-hidden="true"></span>'}
      <h2 id="heading-${id}">${title}</h2></header>
    <div class="panel-body">${content}</div>
  </section>`;
}
function render(project, token, { preview = false } = {}) {
  const projectId = escapeHtml(project.id);
  const projectType = directions[project.direction] || '';
  const logo = preview
    ? 'data:image/svg+xml;base64,' + Buffer.from(asset('ilma_logo.svg')).toString('base64')
    : '/assets/ilma_logo.svg';
  const links = [['object', 'Заказчик и объект'], ...sections.map(([title], i) => [anchors[i], title.slice(3)])];
  const navigation = links.map(([id, title], i) => `<a href="#${id}" ${i === 0 ? 'aria-current="location"' : ''}>
    <span class="nav-index" aria-hidden="true">${i ? '0' + i : '•'}</span>${title}</a>`).join('');
  const panels = sections.map(([title, fields], i) =>
    panel(anchors[i], title.slice(3), groupedFields(fields) + (i === 0 ? rooms() : ''), '0' + (i+1))).join('');
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Техническое задание · Проект № ${projectId}</title><style>${css}</style></head>
<body><a class="skip" href="#object">К заполнению формы</a>
<header class="topbar"><div class="container bar-content"><div class="identity"><img src="${logo}" alt="Ilma"></div>
<div class="project-meta"><span>Проект № ${projectId}${projectType ? ' · ' + projectType : ''}</span></div></div></header>
<div class="container">
<header class="intro"><div><h1>Техническое задание</h1>
<p>На проектирование систем вентиляции, кондиционирования и увлажнения</p></div></header>
<div class="workspace"><aside><nav aria-label="Разделы технического задания"><h2>Разделы формы</h2>${navigation}</nav></aside>
<main><form id="form" method="post" data-project-id="${projectId}" data-preview="${preview}">
<input type="hidden" name="token" value="${escapeHtml(token)}">
${panel('object','Заказчик и объект',fieldsGrid(contactFields))}
${panels}
<footer class="submit-panel"><p>К техническому заданию приложите планировки объекта с пометками.</p>
<button type="submit">${preview ? 'Проверить заполнение' : 'Отправить ТЗ в бот'}</button>
<div id="message" role="status" aria-live="polite"></div></footer>
</form></main></div></div>
<script>${client}</script></body></html>`;
}
module.exports = { render, contactFields };
