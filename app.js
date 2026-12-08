const get = (id) => document.getElementById(id);
const source = get('html');
const output = get('markdown');
const preview = get('preview');
const form = get('url-form');
const urlInput = get('url');
const error = get('error');
const errorText = get('error-text');
const copy = get('copy');
const copyLabel = get('copy-label');
const download = get('download');
const themeButton = get('theme');
const colorScheme = document.querySelector('meta[name="color-scheme"]');
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const guide = get('guide');
const copyLabels = {
  ready: ['Copy', '复制'],
  copied: ['Copied!', '已复制'],
  selected: ['Selected', '已选中']
};
const importMessages = new Map([
  ['invalid_url', ['Enter a public HTTP or HTTPS address.', '请输入公开的 HTTP 或 HTTPS 地址。']],
  ['not_html', ['This address did not return an HTML page.', '此地址未返回 HTML 网页。']],
  ['too_large', ['This page is larger than 2 MB. Paste the HTML you need instead.', '网页超过 2 MB，请改为粘贴需要转换的 HTML。']],
  ['timeout', ['The page took too long to respond. Try again or paste its HTML.', '网页响应超时，请重试或粘贴 HTML。']],
  ['upstream', ['ReturnMD could not load this page. It may require sign-in or block automated requests. Paste its HTML instead.',
    'ReturnMD 无法读取该网页。它可能需要登录或限制自动请求，请改为粘贴 HTML。']]
]);
const serviceUnavailable = ['URL import is unavailable. Try again later or paste HTML.',
  '网址导入服务暂不可用，请稍后重试或粘贴 HTML。'];
let baseUrl;
let pending;
let updateTimer;
let feedbackTimer;
let converter;
// 默认英文；仅当网址带 ?lang=zh 时显示中文
const chinese = new URLSearchParams(location.search).get('lang') === 'zh';
let words = 0;
let message = ['', ''];
let announcement = ['', ''];
let lastAnnouncement = '';
let copyState = 'ready';

function text(english, translated) {
  return chinese ? translated : english;
}

function renderStatus() {
  const errorContent = text(...message);
  errorText.textContent = errorContent;
  error.hidden = !errorContent;
  copyLabel.textContent = text(...copyLabels[copyState]);
  copy.dataset.state = copyState;
  get('feedback').textContent = text(...announcement);
  get('count').textContent = text(words + (words === 1 ? ' word' : ' words'), '字词数：' + words);
  if (!output.value && preview.firstElementChild) {
    preview.firstElementChild.textContent = text(
      'Your Markdown preview will appear here.', 'Markdown 预览将在此显示。'
    );
  }
  for (const pre of preview.querySelectorAll('pre')) {
    pre.setAttribute('aria-label', text('Code block', '代码块'));
  }
}

function showError(english = '', translated = '') {
  message = [english, translated];
  renderStatus();
}

function syncUrlAria(invalid = null) {
  const supportsUserInvalid = CSS.supports('selector(:user-invalid)');
  const isInvalid = invalid !== null ? invalid : (supportsUserInvalid && urlInput.matches(':user-invalid'));
  urlInput.setAttribute('aria-invalid', String(isInvalid));
  if (!supportsUserInvalid && invalid !== null) {
    urlInput.classList.toggle('user-invalid-fallback', isInvalid);
  }
  if (isInvalid && !error.hidden) {
    urlInput.setAttribute('aria-describedby', 'error');
  } else {
    urlInput.removeAttribute('aria-describedby');
  }
}

if (chinese) {
  document.documentElement.lang = 'zh-CN';
  for (const element of document.querySelectorAll('[data-zh]')) element.textContent = element.dataset.zh;
  for (const element of document.querySelectorAll('[data-zh-label]')) element.setAttribute('aria-label', element.dataset.zhLabel);
  for (const element of document.querySelectorAll('[data-zh-placeholder]')) element.setAttribute('placeholder', element.dataset.zhPlaceholder);
}

function getSystemTheme() {
  return systemTheme.matches ? 'dark' : 'light';
}

function getTheme() {
  return document.documentElement.dataset.theme || getSystemTheme();
}

function updateThemeButton() {
  themeButton.textContent = getTheme() === 'dark' ? text('Light mode', '日间模式') : text('Dark mode', '夜间模式');
}

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') {
    root.dataset.theme = theme;
    colorScheme.content = theme;
  } else {
    delete root.dataset.theme;
    colorScheme.content = 'light dark';
  }
  updateThemeButton();
}

themeButton.addEventListener('click', () => {
  const target = getTheme() === 'dark' ? 'light' : 'dark';
  const override = target === getSystemTheme() ? null : target;
  applyTheme(override);
  try {
    if (override) localStorage.setItem('returnmd-theme', override);
    else localStorage.removeItem('returnmd-theme');
  } catch {}
});
systemTheme.addEventListener('change', updateThemeButton);
window.addEventListener('storage', (event) => {
  if (event.storageArea === localStorage && (event.key === 'returnmd-theme' || event.key === null)) {
    applyTheme(event.newValue);
  }
});
updateThemeButton();
themeButton.hidden = false;

function select(button, other, active) {
  button.setAttribute('aria-pressed', active);
  other.setAttribute('aria-pressed', !active);
}

function showPane(isInput) {
  document.querySelector('.workbench').dataset.pane = isInput ? 'input' : 'output';
  select(get('input-tab'), get('output-tab'), isInput);
}

function showPreview(active) {
  select(get('preview-tab'), get('markdown-tab'), active);
  preview.hidden = !active;
  output.hidden = active;
  if (active) preview.setAttribute('tabindex', '0');
  else preview.removeAttribute('tabindex');
}

function cancelImport() {
  pending?.abort();
  pending = undefined;
  const submit = form.querySelector('button');
  submit.disabled = false;
  submit.removeAttribute('aria-busy');
}

function setMode(isHtml) {
  cancelImport();
  select(get('html-mode'), get('url-mode'), isHtml);
  form.hidden = isHtml;
  showError();
  syncUrlAria(false);
}

function convert() {
  clearTimeout(updateTimer);
  let markdown = '';
  if (source.value.trim()) {
    if (!converter) {
      showError('Conversion libraries could not load. Check your connection and reload.', '转换组件加载失败，请检查网络并刷新页面。');
    } else {
      const content = DOMPurify.sanitize(source.value, {
        RETURN_DOM_FRAGMENT: true,
        FORBID_TAGS: ['style', 'iframe', 'template', 'noscript']
      });
      if (baseUrl) {
        for (const node of content.querySelectorAll('a[href], img[src]')) {
          const attribute = node.tagName === 'A' ? 'href' : 'src';
          try {
            node.setAttribute(attribute, new URL(node.getAttribute(attribute), baseUrl).href);
          } catch {
            node.removeAttribute(attribute);
          }
        }
      }
      markdown = converter.turndown(content);
    }
  }
  output.value = markdown;
  copy.disabled = download.disabled = !markdown;
  words = markdown ? markdown.trim().split(/\s+/u).length : 0;
  if (markdown) {
    preview.innerHTML = DOMPurify.sanitize(marked.parse(markdown), {
      FORBID_TAGS: ['style', 'iframe', 'form', 'svg', 'math'],
      FORBID_ATTR: ['style', 'srcset']
    });
    for (const pre of preview.querySelectorAll('pre')) {
      pre.setAttribute('role', 'region');
      pre.setAttribute('tabindex', '0');
    }
  } else {
    const placeholder = document.createElement('p');
    placeholder.className = 'empty';
    preview.replaceChildren(placeholder);
  }
  renderStatus();
}

if (window.TurndownService && window.turndownPluginGfm && window.marked && window.DOMPurify) {
  converter = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
  converter.use(turndownPluginGfm.gfm);
}

urlInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.isComposing) {
    event.preventDefault();
  }
});

urlInput.addEventListener('blur', () => {
  if (urlInput.value) syncUrlAria(!urlInput.validity.valid);
});

urlInput.addEventListener('input', () => {
  if (urlInput.getAttribute('aria-invalid') === 'true' && urlInput.validity.valid) {
    syncUrlAria(false);
  }
});

urlInput.addEventListener('invalid', () => {
  syncUrlAria(true);
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showError();
  let url;
  try {
    url = new URL(urlInput.value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
  } catch {
    showError('Enter a valid HTTP or HTTPS address.', '请输入有效的 HTTP 或 HTTPS 地址。');
    syncUrlAria(true);
    urlInput.focus();
    return;
  }

  syncUrlAria(false);
  cancelImport();
  const request = new AbortController();
  pending = request;
  const timeout = setTimeout(() => request.abort(), 15000);
  const submit = form.querySelector('button');
  submit.disabled = true;
  submit.setAttribute('aria-busy', 'true');
  showError('Importing web page…', '正在导入网页…');
  try {
    const response = await fetch('/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url.href }),
      signal: request.signal
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      if (pending === request) showError(...(importMessages.get(data?.error) || serviceUnavailable));
      return;
    }
    const finalUrl = response.headers.get('X-ReturnMD-URL');
    if (!finalUrl) throw new Error();
    const html = await response.text();
    if (pending !== request) return;
    baseUrl = finalUrl;
    source.value = html;
    showError();
    convert();
    if (output.value) showPane(false);
  } catch {
    if (pending !== request) return;
    showError(...(request.signal.aborted ? importMessages.get('timeout') : serviceUnavailable));
  } finally {
    clearTimeout(timeout);
    if (pending === request) cancelImport();
  }
});

if (!('commandForElement' in HTMLButtonElement.prototype)) {
  get('help').addEventListener('click', () => guide.showModal());
}

if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (event) => {
    const rect = guide.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
  };
  let pressedOutside = false;
  guide.addEventListener('pointerdown', (event) => { pressedOutside = outside(event); });
  guide.addEventListener('pointerup', (event) => { if (pressedOutside && outside(event)) guide.close(); });
}

guide.addEventListener('close', () => {
  guide.returnValue = '';
});

get('html-mode').addEventListener('click', () => { setMode(true); showPane(true); source.focus(); });
get('url-mode').addEventListener('click', () => { setMode(false); urlInput.focus(); });
get('input-tab').addEventListener('click', () => showPane(true));
get('output-tab').addEventListener('click', () => showPane(false));
get('markdown-tab').addEventListener('click', () => showPreview(false));
get('preview-tab').addEventListener('click', () => showPreview(true));
source.addEventListener('input', () => {
  cancelImport();
  showError();
  clearTimeout(updateTimer);
  updateTimer = setTimeout(convert, 120);
});
get('clear').addEventListener('click', () => {
  setMode(form.hidden);
  baseUrl = undefined;
  source.value = urlInput.value = '';
  syncUrlAria(false);
  convert();
  showPane(true);
});
copy.addEventListener('click', async () => {
  clearTimeout(feedbackTimer);
  try {
    await navigator.clipboard.writeText(output.value);
    copyState = 'copied';
    announcement = ['Markdown copied.', '已复制 Markdown。'];
  } catch {
    showPreview(false);
    output.focus();
    output.select();
    copyState = 'selected';
    announcement = ['Markdown selected. Copy it using your device.', '已选中 Markdown，请使用设备的复制功能。'];
  }
  const current = text(...announcement);
  if (current === lastAnnouncement) {
    announcement = [announcement[0] + '\u00A0', announcement[1] + '\u00A0'];
  }
  lastAnnouncement = current;
  renderStatus();
  feedbackTimer = setTimeout(() => {
    copyState = 'ready';
    announcement = ['', ''];
    renderStatus();
  }, 2000);
});
download.addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([output.value], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'returnmd.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
convert();
