const XLSX = require('xlsx');

function edit(buffer, change) {
  const book = XLSX.read(buffer, { type: 'buffer' });
  change(book.Sheets['Проверка'], book);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

function fill(buffer, stage = 'Эскиз', change = () => {}) {
  return edit(buffer, sheet => {
    const column = stage === 'РД' ? 'H' : 'F';
    for (let i = 2; sheet['A' + i]; i++) sheet[column + i] = { t: 's', v: '+' };
    change(sheet);
  });
}

function calculation() {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['Ветвь', 'Па'], ['A', 1]]);
  XLSX.utils.book_append_sheet(book, sheet, 'Расчёт');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

// Небольшой синтетический PDF с корректными смещениями и одной страницей.
function pdf(tag = 'test') {
  let data = '%PDF-1.4\n%' + tag + '\n';
  const offsets = [];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
  ];
  for (const object of objects) {
    offsets.push(String(data.length).padStart(10, '0') + ' 00000 n \n');
    data += offsets.length + ' 0 obj\n' + object + '\nendobj\n';
  }
  const start = data.length;
  data += 'xref\n0 4\n0000000000 65535 f \n' + offsets.join('');
  data += 'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
  return Buffer.from(data);
}

module.exports = { calculation, pdf, fill, edit };
