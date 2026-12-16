const htmlEscapes = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => htmlEscapes[char]);
}

const contactAttributes = {
  customer: 'autocomplete="name"',
  address: 'autocomplete="street-address"',
  phone: 'type="tel" autocomplete="tel"',
  email: 'type="email" autocomplete="email"',
};

function field([id, label, type, options]) {
  const name = escapeHtml(id);
  const title = escapeHtml(label.replace(/\s*— можно несколько$/, ''));
  const number = /^\d/.test(id) ? `<span class="field-number">${name}</span> ` : '';
  const caption = number + title;
  const values = type === 'choice' || type === 'multi' ? options.split('|').map(escapeHtml) : [];

  if (type === 'multi') {
    const choices = values.map(value =>
      `<label class="field-option"><input type="checkbox" name="${name}" value="${value}"><span>${value}</span></label>`
    ).join('');
    return `<fieldset class="form-field form-field--multi" data-field="${name}">
      <legend class="field-label">${caption}</legend>
      <div class="field-options">${choices}</div>
    </fieldset>`;
  }

  let control;
  if (type === 'choice') {
    const choices = values.map(value => `<option value="${value}">${value}</option>`).join('');
    control = `<span class="field-select"><select name="${name}"><option value="">Выберите вариант</option>${choices}</select></span>`;
  } else if (type === 'textarea') {
    control = `<textarea name="${name}" rows="3"></textarea>`;
  } else {
    const input = `<input name="${name}" ${contactAttributes[id] || 'type="text"'}>`;
    control = options
      ? `<span class="field-measure">${input}<span class="field-unit">${escapeHtml(options)}</span></span>`
      : input;
  }
  const className = type === 'textarea' ? 'form-field wide' : 'form-field';
  return `<label class="${className}" data-field="${name}"><span class="field-label">${caption}</span>${control}</label>`;
}

module.exports = { field, escapeHtml };
