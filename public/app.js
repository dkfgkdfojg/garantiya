const STATUS_LABELS = {
  new: 'Новая',
  in_progress: 'В работе',
  waiting_client: 'Ждём клиента',
  resolved: 'Решена',
  rejected: 'Отклонена'
};
const TRANSITIONS = {
  new: ['in_progress', 'rejected'],
  in_progress: ['waiting_client', 'resolved', 'rejected'],
  waiting_client: ['in_progress', 'resolved', 'rejected'],
  resolved: [],
  rejected: []
};

const state = {
  csrf: '',
  me: null,
  stats: null,
  filters: { search: '', status: '', sort: 'desc' },
  currentTicket: null
};

const $ = selector => document.querySelector(selector);
const boot = $('#boot');
const loginView = $('#login-view');
const appView = $('#app-view');
const drawer = $('#drawer');
const backdrop = $('#drawer-backdrop');
const toastEl = $('#toast');
let toastTimer = null;
let searchTimer = null;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function formatDate(ms, withTime = false) {
  if (!ms) return '—';
  return new Intl.DateTimeFormat('ru-RU', withTime
    ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: 'short', year: 'numeric' }
  ).format(new Date(Number(ms)));
}

function badge(status) {
  return `<span class="badge badge-${escapeHtml(status)}">${escapeHtml(STATUS_LABELS[status] ?? status)}</span>`;
}

function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle('error', isError);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3600);
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  const options = { method, headers, credentials: 'same-origin' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  if (!['GET', 'HEAD'].includes(method)) headers['X-CSRF-Token'] = state.csrf;
  const response = await fetch(path, options);
  const type = response.headers.get('content-type') ?? '';
  const data = type.includes('application/json') ? await response.json() : await response.text();
  if (response.status === 401) {
    showLogin();
    throw new ApiError('Сессия истекла. Войди снова.', 401);
  }
  if (!response.ok) throw new ApiError(data?.error ?? `Ошибка ${response.status}`, response.status);
  return data;
}

function showLogin() {
  boot.hidden = true;
  appView.hidden = true;
  loginView.hidden = false;
  closeDrawer();
  $('#login-error').hidden = true;
  setTimeout(() => $('#login-form input[name="email"]')?.focus(), 30);
}

function showApp() {
  boot.hidden = true;
  loginView.hidden = true;
  appView.hidden = false;
}

function applyIdentity(me) {
  state.me = me;
  state.csrf = me.csrf ?? state.csrf;
  $('#company-name').textContent = me.companyName ?? 'кабинет подрядчика';
  $('#user-email').textContent = me.email ?? '';
  $('#user-initial').textContent = (me.email ?? 'Г').slice(0, 1).toUpperCase();
  const path = me.publicPath || '';
  $('#public-link-text').textContent = me.publicUrl || path || 'Ссылка не настроена';
  $('#open-link').href = path || '#';
  $('#open-link').hidden = !path;
}

async function loadTickets() {
  const list = $('#ticket-list');
  const errorBox = $('#list-error');
  errorBox.hidden = true;
  try {
    const params = new URLSearchParams();
    if (state.filters.search) params.set('search', state.filters.search);
    if (state.filters.status) params.set('status', state.filters.status);
    params.set('sort', state.filters.sort);
    const data = await api(`/api/tickets?${params}`);
    state.stats = data.stats;
    renderStats();
    renderTickets(data.tickets);
    const query = new URLSearchParams();
    if (state.filters.search) query.set('search', state.filters.search);
    if (state.filters.status) query.set('status', state.filters.status);
    if (state.filters.sort !== 'desc') query.set('sort', state.filters.sort);
    const suffix = query.toString() ? `?${query}` : '';
    $('#export-csv').href = `/api/export.csv${suffix}`;
    $('#export-json').href = `/api/export.json${suffix}`;
  } catch (error) {
    if (error.status === 401) return;
    list.innerHTML = '';
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  }
}

function renderStats() {
  if (!state.stats) return;
  $('#stat-open').textContent = state.stats.open;
  $('#stat-overdue').textContent = state.stats.overdue;
  $('#stat-total').textContent = state.stats.total;
  $('#stat-overdue-days').textContent = state.stats.overdueDays;
}

function renderTickets(tickets) {
  const list = $('#ticket-list');
  if (!tickets.length) {
    list.innerHTML = `
      <div class="empty">
        <div class="empty-mark">Г</div>
        <h3>${state.filters.search || state.filters.status ? 'Ничего не найдено' : 'Заявок пока нет'}</h3>
        <p>${state.filters.search || state.filters.status
          ? 'Попробуй изменить поиск или сбросить фильтр статуса.'
          : 'Отправь клиенту публичную ссылку — новая заявка появится здесь.'}</p>
      </div>`;
    return;
  }
  list.innerHTML = tickets.map(ticket => `
    <button class="ticket-row" type="button" data-id="${ticket.id}">
      <div class="num">${escapeHtml(ticket.number)}</div>
      <div class="client-cell">
        <div class="client">${escapeHtml(ticket.client_name)}</div>
        <div class="desc">${escapeHtml(ticket.address)}</div>
      </div>
      <div class="status-cell">
        ${badge(ticket.status)}
        <div class="photo-pill">${ticket.photoCount ? `${ticket.photoCount} фото` : 'без фото'}</div>
      </div>
      <div class="when">${formatDate(ticket.created)}</div>
      <div class="chev">›</div>
    </button>
  `).join('');
  for (const row of list.querySelectorAll('.ticket-row')) {
    row.addEventListener('click', () => openTicket(Number(row.dataset.id)));
  }
}

function closeDrawer() {
  drawer.hidden = true;
  backdrop.hidden = true;
  drawer.innerHTML = '';
  state.currentTicket = null;
  document.body.classList.remove('no-scroll');
}

async function openTicket(id) {
  backdrop.hidden = false;
  drawer.hidden = false;
  drawer.innerHTML = '<div class="loading">Открываем заявку…</div>';
  document.body.classList.add('no-scroll');
  try {
    const ticket = await api(`/api/tickets/${id}`);
    state.currentTicket = ticket;
    renderDrawer(ticket);
  } catch (error) {
    if (error.status !== 401) toast(error.message, true);
    closeDrawer();
  }
}

function eventTitle(event) {
  if (event.type === 'created') return 'Заявка создана';
  if (event.type === 'photo') return 'Добавлено фото';
  if (event.type === 'comment') return `Комментарий · ${event.author || 'клиент'}`;
  if (event.type === 'status') {
    return `${STATUS_LABELS[event.fromStatus] ?? event.fromStatus} → ${STATUS_LABELS[event.toStatus] ?? event.toStatus}`;
  }
  return 'Событие';
}

function renderDrawer(ticket) {
  const transitions = TRANSITIONS[ticket.status] ?? [];
  const photos = ticket.photos.length
    ? `<div class="photo-grid">${ticket.photos.map(photo => `
        <a href="/api/tickets/${ticket.id}/photos/${photo.id}" target="_blank" rel="noopener" title="${escapeHtml(photo.originalName || 'Фото')}">
          <img src="/api/tickets/${ticket.id}/photos/${photo.id}" alt="${escapeHtml(photo.originalName || 'Фото заявки')}" loading="lazy">
        </a>`).join('')}</div>`
    : '<div class="notice">Клиент не приложил фото. При необходимости запросите их в комментарии.</div>';

  const statusControls = transitions.length
    ? `<form id="status-form" class="status-form">
        <label class="field">
          <span>Новый статус</span>
          <select class="select" name="status">
            ${transitions.map(status => `<option value="${status}">${STATUS_LABELS[status]}</option>`).join('')}
          </select>
        </label>
        <label class="field">
          <span>Комментарий к смене статуса <em class="muted optional">(необязательно)</em></span>
          <textarea class="textarea" name="comment" maxlength="1000" placeholder="Например: мастер выедет в четверг после 15:00"></textarea>
        </label>
        <button class="btn btn-accent" type="submit">Сохранить статус</button>
      </form>`
    : '<div class="notice">Заявка закрыта. Из этого статуса переходы недоступны.</div>';

  const history = [...ticket.events].reverse().map(event => `
    <li class="${escapeHtml(event.type)}">
      <div class="event-head">
        <b>${escapeHtml(eventTitle(event))}</b>
        <time>${formatDate(event.created, true)}</time>
      </div>
      ${event.comment ? `<div class="event-body">${escapeHtml(event.comment)}</div>` : ''}
      ${event.author ? `<div class="small muted mt-3">${escapeHtml(event.author)}</div>` : ''}
    </li>`).join('');

  drawer.innerHTML = `
    <div class="drawer-head">
      <div>
        <div class="num">${escapeHtml(ticket.number)}</div>
        <h2>${escapeHtml(ticket.client_name)}</h2>
        <div class="detail-meta">
          ${badge(ticket.status)}
          <span>создана ${formatDate(ticket.created, true)}</span>
          <span>обновлена ${formatDate(ticket.updated, true)}</span>
        </div>
      </div>
      <button class="close-btn" type="button" id="close-drawer" aria-label="Закрыть">×</button>
    </div>
    <div class="drawer-body">
      <div class="detail-grid">
        <div class="detail-box"><span class="label">Телефон</span><div class="value"><a href="tel:${escapeHtml(ticket.phone.replace(/[^\d+]/g, ''))}">${escapeHtml(ticket.phone)}</a></div></div>
        <div class="detail-box"><span class="label">Дата монтажа</span><div class="value">${ticket.install_date ? escapeHtml(formatDate(new Date(ticket.install_date + 'T00:00:00Z').getTime())) : 'не указана'}</div></div>
        <div class="detail-box wide"><span class="label">Адрес</span><div class="value">${escapeHtml(ticket.address)}</div></div>
        <div class="detail-box wide"><span class="label">Описание проблемы</span><div class="value pre">${escapeHtml(ticket.description)}</div></div>
      </div>

      <section>
        <div class="section-title"><h3>Статус</h3><span>текущий: ${escapeHtml(STATUS_LABELS[ticket.status])}</span></div>
        ${statusControls}
      </section>

      <section>
        <div class="section-title"><h3>Фото</h3><span>${ticket.photos.length} из 5</span></div>
        ${photos}
      </section>

      <section>
        <div class="section-title"><h3>Комментарий</h3><span>виден только компании</span></div>
        <form id="comment-form" class="comment-form">
          <textarea class="textarea" name="body" maxlength="2000" required placeholder="Что сделано, что нужно уточнить, договорённости с клиентом…"></textarea>
          <div class="row">
            <span class="small muted">Событие попадёт в историю заявки.</span>
            <button class="btn btn-soft" type="submit">Добавить</button>
          </div>
        </form>
      </section>

      <section>
        <div class="section-title"><h3>История</h3><span>${ticket.events.length} событий</span></div>
        <ul class="timeline">${history}</ul>
      </section>
    </div>`;

  $('#close-drawer').addEventListener('click', closeDrawer);
  $('#status-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const updated = await api(`/api/tickets/${ticket.id}/status`, {
        method: 'POST',
        body: {
          status: form.elements.status.value,
          comment: form.elements.comment.value
        }
      });
      state.currentTicket = updated;
      renderDrawer(updated);
      await loadTickets();
      toast('Статус обновлён');
    } catch (error) {
      if (error.status !== 401) toast(error.message, true);
      button.disabled = false;
    }
  });
  $('#comment-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const updated = await api(`/api/tickets/${ticket.id}/comments`, {
        method: 'POST',
        body: { body: form.elements.body.value }
      });
      state.currentTicket = updated;
      renderDrawer(updated);
      await loadTickets();
      toast('Комментарий добавлен');
    } catch (error) {
      if (error.status !== 401) toast(error.message, true);
      button.disabled = false;
    }
  });
}

async function bootstrap() {
  try {
    const response = await fetch('/api/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!response.ok) {
      showLogin();
      return;
    }
    const me = await response.json();
    applyIdentity(me);
    showApp();
    await loadTickets();
  } catch {
    showLogin();
  }
}

$('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $('#login-submit');
  const errorBox = $('#login-error');
  errorBox.hidden = true;
  button.disabled = true;
  button.textContent = 'Проверяем…';
  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email: form.elements.email.value, password: form.elements.password.value })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? 'Не удалось войти.');
    state.csrf = data.csrf;
    applyIdentity(data);
    form.reset();
    showApp();
    await loadTickets();
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = 'Войти';
  }
});

$('#logout-btn').addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST', body: {} });
  } catch {}
  state.csrf = '';
  state.me = null;
  showLogin();
});

$('#copy-link').addEventListener('click', async () => {
  const value = $('#public-link-text').textContent;
  if (!value || value === 'Ссылка не настроена') return;
  try {
    await navigator.clipboard.writeText(value);
    toast('Ссылка скопирована');
  } catch {
    const area = document.createElement('textarea');
    area.value = value;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
    toast('Ссылка скопирована');
  }
});

$('#search-input').addEventListener('input', event => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.filters.search = event.target.value.trim();
    loadTickets();
  }, 260);
});

$('#status-filter').addEventListener('change', event => {
  state.filters.status = event.target.value;
  loadTickets();
});

$('#sort-filter').addEventListener('change', event => {
  state.filters.sort = event.target.value;
  loadTickets();
});

backdrop.addEventListener('click', closeDrawer);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeDrawer();
});

bootstrap();
