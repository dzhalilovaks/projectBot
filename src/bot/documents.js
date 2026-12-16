const { createHash } = require('node:crypto');
const checklist = require('../orchestrator/checklist');
const { reject } = require('../orchestrator/workflow');

// Сохраняем ограничение существующего приёмника до уточнения Q2.
const maxBytes = 19 * 1024 * 1024;
function checkSize(size) {
  if (size > maxBytes) reject('Размер файла превышает 19 МиБ.');
}

async function download(telegram, id) {
  const url = await telegram.getFileLink(id);
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok || !response.body) reject('Не удалось получить файл из Telegram.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    checkSize(size);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function validatePdf(buffer) {
  if (!buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) reject('Нужен документ PDF. Проверьте формат файла.');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({ data: new Uint8Array(buffer), verbosity: 0, isEvalSupported: false });
  try {
    const document = await loading.promise;
    if (!document.numPages) reject('В PDF нет страниц.');
    await document.getPage(1);
  } catch {
    reject('Не удалось открыть PDF. Проверьте файл и защиту паролем.');
  } finally {
    await loading.destroy();
  }
}

async function parseUpload(p, message, telegram, load = download) {
  const { file_name: name, file_id: id, file_size: size } = message.document;
  checkSize(size);
  const calculation = /^расч[её]т$/iu.test(message.caption?.trim() || '');
  if (!id || !/\.(pdf|xlsx)$/i.test(name) || (calculation && !/\.xlsx$/i.test(name))) {
    reject('Прикрепите PDF проекта или файл XLSX. Для расчёта укажите подпись «Расчёт».');
  }
  const kind = calculation ? 'calculation' : /\.pdf$/i.test(name) ? 'pdf' : 'xlsx';
  if (kind === 'calculation' && p.stage !== 'РД') reject('Расчёт относится к РД.');
  const buffer = await load(telegram, id);
  checkSize(buffer.length);
  const file = { id, kind, hash: createHash('sha256').update(buffer).digest('hex') };
  if (kind === 'pdf') await validatePdf(buffer);
  if (kind === 'xlsx') file.rows = checklist.read(p, buffer);
  if (kind === 'calculation') checklist.validateCalculation(buffer);
  return file;
}

module.exports = { parseUpload, download };
