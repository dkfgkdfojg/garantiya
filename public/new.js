const token = location.pathname.split('/').filter(Boolean).at(-1) ?? '';
const MAX_FILES = 5;
const MAX_FILE = 5 * 1024 * 1024;
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp'];

const $ = selector => document.querySelector(selector);
const loading = $('#loading-state');
const fatal = $('#fatal-state');
const formState = $('#form-state');
const successState = $('#success-state');
const form = $('#ticket-form');
const photoInput = $('#photo-input');
const previewGrid = $('#preview-grid');
const photoError = $('#photo-error');
const formError = $('#form-error');
const submitBtn = $('#submit-btn');

let files = [];
let previews = [];

function showFatal(message) {
  loading.hidden = true;
  formState.hidden = true;
  successState.hidden = true;
  fatal.hidden = false;
  if (message) $('#fatal-text').textContent = message;
}

function showForm(companyName) {
  loading.hidden = true;
  fatal.hidden = true;
  successState.hidden = true;
  formState.hidden = false;
  $('#company-name').textContent = companyName;
}

function showError(box, message) {
  box.textContent = message;
  box.hidden = false;
}

function clearPreviews() {
  for (const url of previews) URL.revokeObjectURL(url);
  previews = [];
  previewGrid.innerHTML = '';
}

function renderFiles() {
  clearPreviews();
  previewGrid.innerHTML = '';
  files.forEach((file, index) => {
    const url = URL.createObjectURL(file);
    previews.push(url);
    const item = document.createElement('div');
    item.className = 'preview';
    const image = document.createElement('img');
    image.src = url;
    image.alt = file.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.dataset.index = String(index);
    remove.setAttribute('aria-label', 'Удалить фото');
    remove.textContent = '×';
    item.append(image, remove);
    previewGrid.append(item);
  });
}

function validateFile(file) {
  if (!ALLOWED.includes(file.type)) return 'Можно приложить только JPEG, PNG или WebP.';
  if (file.size > MAX_FILE) return 'Каждый файл должен быть не больше 5 МБ.';
  if (file.size === 0) return 'Файл пустой.';
  return '';
}

photoInput.addEventListener('change', () => {
  photoError.hidden = true;
  const incoming = [...photoInput.files];
  for (const file of incoming) {
    if (files.length >= MAX_FILES) {
      showError(photoError, `Можно приложить не больше ${MAX_FILES} фото.`);
      break;
    }
    const problem = validateFile(file);
    if (problem) {
      showError(photoError, `${file.name}: ${problem}`);
      continue;
    }
    files.push(file);
  }
  photoInput.value = '';
  renderFiles();
});

previewGrid.addEventListener('click', event => {
  const button = event.target.closest('button[data-index]');
  if (!button) return;
  const index = Number(button.dataset.index);
  files = files.filter((_, current) => current !== index);
  photoError.hidden = true;
  renderFiles();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  formError.hidden = true;
  if (!form.reportValidity()) return;

  const phoneDigits = form.elements.phone.value.replace(/\D/g, '');
  if (phoneDigits.length < 5 || phoneDigits.length > 15) {
    showError(formError, 'Телефон: нужно от 5 до 15 цифр. Проверьте номер.');
    form.elements.phone.focus();
    return;
  }

  const data = new FormData(form);
  for (const file of files) data.append('photos', file, file.name);

  submitBtn.disabled = true;
  submitBtn.textContent = 'Отправляем…';
  try {
    const response = await fetch(`/api/public/${token}/tickets`, {
      method: 'POST',
      credentials: 'omit',
      body: data,
      headers: { Accept: 'application/json' }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error ?? 'Не удалось отправить заявку. Попробуйте ещё раз.');
    loading.hidden = true;
    formState.hidden = true;
    successState.hidden = false;
    $('#success-number').textContent = result.number;
    $('#success-status').textContent = result.statusLabel ?? 'Новая';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (error) {
    showError(formError, error.message);
    formError.scrollIntoView({ block: 'center', behavior: 'smooth' });
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Отправить заявку';
  }
});

$('#new-again').addEventListener('click', () => location.reload());

(async function init() {
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(token)) {
    showFatal('Проверьте адрес или запросите новую ссылку у компании, которая выполняла монтаж.');
    return;
  }
  try {
    const response = await fetch(`/api/public/${token}`, { headers: { Accept: 'application/json' }, credentials: 'omit' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      showFatal(data.error ?? 'Публичная ссылка не найдена. Проверьте адрес у подрядчика.');
      return;
    }
    showForm(data.companyName ?? 'Компания');
  } catch {
    showFatal('Не удалось связаться с сервисом. Проверьте соединение и обновите страницу.');
  }
})();
