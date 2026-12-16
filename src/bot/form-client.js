(() => {
  const form = document.getElementById('form');
  const roomRows = document.getElementById('roomRows');
  const roomTemplate = document.getElementById('roomTemplate');
  const addRoom = document.getElementById('addRoom');
  const message = document.getElementById('message');
  const submitButton = form.querySelector('button[type="submit"]');

  const links = [...document.querySelectorAll('nav a[href^="#"]')];
  const sections = links.map(link => document.getElementById(link.hash.slice(1))).filter(Boolean);
  let clickedSection;
  let frame;

  function markSection(id) {
    for (const link of links) {
      if (link.hash.slice(1) === id) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  }

  function updateNavigation() {
    frame = undefined;
    if (!sections.length || clickedSection) return;
    let active = sections[0];
    for (const section of sections) {
      const offset = parseFloat(getComputedStyle(section).scrollMarginTop) || 0;
      if (section.getBoundingClientRect().top > offset + 8) break;
      active = section;
    }
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
      active = sections[sections.length - 1];
    }
    markSection(active.id);
  }

  for (const link of links) {
    link.addEventListener('click', () => {
      clickedSection = link.hash.slice(1);
      markSection(clickedSection);
    });
  }
  function queueNavigation() {
    if (frame === undefined) frame = requestAnimationFrame(updateNavigation);
  }
  function resumeScrollTracking() {
    clickedSection = undefined;
    queueNavigation();
  }
  for (const event of ['pointerdown', 'wheel', 'touchstart', 'keydown']) {
    window.addEventListener(event, resumeScrollTracking, { passive: true });
  }
  window.addEventListener('scroll', queueNavigation, { passive: true });
  window.addEventListener('resize', resumeScrollTracking);
  updateNavigation();

  addRoom.addEventListener('click', () => {
    const fragment = roomTemplate.content.cloneNode(true);
    const firstInput = fragment.querySelector('input');
    roomRows.append(fragment);
    firstInput.focus();
  });
  roomRows.addEventListener('click', event => {
    const removeButton = event.target.closest('button.remove');
    if (!removeButton) return;
    const row = removeButton.closest('.room-row');
    const adjacent = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    (adjacent?.querySelector('input') || addRoom).focus();
  });

  function collectAnswers() {
    const data = new FormData(form);
    const answers = {};
    for (const key of new Set(data.keys())) {
      if (key === 'token') continue;
      const values = data.getAll(key).map(value => value.trim()).filter(Boolean);
      if (!values.length) continue;
      const control = form.querySelector('[name="' + CSS.escape(key) + '"]');
      answers[key] = control.type === 'checkbox' ? values : values[0];
    }
    answers['1.29'] = [...roomRows.querySelectorAll('.room-row')]
      .map(row => [...row.querySelectorAll('input')].map(input => input.value.trim()))
      .filter(values => values.some(Boolean));
    return answers;
  }

  function showMessage(text) {
    message.textContent = text;
    message.tabIndex = -1;
    message.focus();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitButton.disabled) return;
    if (form.dataset.preview === 'true') {
      showMessage('Это предпросмотр. Для отправки ТЗ откройте ссылку из бота.');
      return;
    }

    submitButton.disabled = true;
    message.textContent = 'Отправляем ТЗ…';
    try {
      const response = await fetch('/forms/' + form.dataset.projectId, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + form.elements.namedItem('token').value,
        },
        body: JSON.stringify({ answers: collectAnswers() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || 'Не удалось отправить ТЗ.');
      for (const control of form.elements) control.disabled = true;
      if (result.repeated) {
        showMessage('ТЗ уже сохранено. Получить чек-лист повторно можно командой /checklist в проекте.');
      } else if (result.delivered) {
        showMessage('ТЗ сохранено. Чек-лист отправлен в Telegram.');
      } else {
        showMessage('ТЗ сохранено. Доставка в Telegram не подтверждена. Получите чек-лист командой /checklist в проекте.');
      }
    } catch (error) {
      submitButton.disabled = false;
      showMessage(error instanceof TypeError ? 'Проверьте соединение и повторите отправку.' : error.message);
    }
  });
})();
