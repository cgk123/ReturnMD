const get = (id) => document.getElementById(id);
const source = get('html');
const output = get('markdown');
const preview = get('preview');
const form = get('url-form');
const error = get('error');
const copy = get('copy');
const download = get('download');
const language = get('language');
const localized = [
  ['data-zh', 'textContent'],
  ['data-zh-label', 'aria-label'],
  ['data-zh-placeholder', 'placeholder']
].flatMap(([translation, attribute]) => (
  Array.from(document.querySelectorAll('[' + translation + ']'), (element) => ({
    element,
    attribute,
    english: attribute === 'textContent' ? element.textContent : element.getAttribute(attribute),
    chinese: element.getAttribute(translation)
  }))
));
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
const sample = '<article>\n  <h1>A cleaner way to take notes</h1>\n  <p>Turn <strong>web content</strong> into portable Markdown.</p>\n  <h2>What to save</h2>\n  <ul><li>Ideas worth keeping</li><li>Links for later</li></ul>\n  <blockquote>Keep the words that matter.</blockquote>\n</article>';
let baseUrl;
let pending;
let updateTimer;
let feedbackTimer;
let converter;
let chinese = false;
let words = 0;
let message = ['', ''];
let announcement = ['', ''];
let copyState = 'ready';

function text(english, translated) {
  return chinese ? translated : english;
}

function renderStatus() {
  error.textContent = text(...message);
  error.hidden = !error.textContent;
  copy.textContent = text(...copyLabels[copyState]);
  get('feedback').textContent = text(...announcement);
  get('count').textContent = text(words + (words === 1 ? ' word' : ' words'), '字词数：' + words);
  if (!output.value && preview.firstElementChild) {
    preview.firstElementChild.textContent = text(
      'Your Markdown preview will appear here.', 'Markdown 预览将在此显示。'
    );
  }
}

function showError(english = '', translated = '') {
  message = [english, translated];
  renderStatus();
}

language.onclick = () => {
  chinese = !chinese;
  document.documentElement.lang = text('en', 'zh-CN');
  language.textContent = text('中文', 'English');
  language.lang = text('zh-CN', 'en');
  for (const { element, attribute, english, chinese: translated } of localized) {
    const label = text(english, translated);
    if (attribute === 'textContent') element.textContent = label;
    else element.setAttribute(attribute, label);
  }
  renderStatus();
};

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
}

function cancelImport() {
  pending?.abort();
  pending = undefined;
  form.querySelector('button').disabled = false;
}

function setMode(isHtml) {
  cancelImport();
  select(get('html-mode'), get('url-mode'), isHtml);
  form.hidden = isHtml;
  showError();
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

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showError();
  let url;
  try {
    url = new URL(get('url').value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
  } catch {
    showError('Enter a valid HTTP or HTTPS address.', '请输入有效的 HTTP 或 HTTPS 地址。');
    return;
  }

  cancelImport();
  const request = new AbortController();
  pending = request;
  const timeout = setTimeout(() => request.abort(), 15000);
  const submit = form.querySelector('button');
  submit.disabled = true;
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

get('html-mode').onclick = () => { setMode(true); showPane(true); source.focus(); };
get('url-mode').onclick = () => { setMode(false); get('url').focus(); };
get('input-tab').onclick = () => showPane(true);
get('output-tab').onclick = () => showPane(false);
get('markdown-tab').onclick = () => showPreview(false);
get('preview-tab').onclick = () => showPreview(true);
source.addEventListener('input', () => {
  cancelImport();
  showError();
  clearTimeout(updateTimer);
  updateTimer = setTimeout(convert, 120);
});
get('sample').onclick = () => {
  setMode(true);
  baseUrl = undefined;
  source.value = sample;
  convert();
  showPane(false);
};
get('clear').onclick = () => {
  setMode(form.hidden);
  baseUrl = undefined;
  source.value = get('url').value = '';
  convert();
  showPane(true);
};
copy.onclick = async () => {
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
  renderStatus();
  feedbackTimer = setTimeout(() => {
    copyState = 'ready';
    announcement = ['', ''];
    renderStatus();
  }, 2000);
};
download.onclick = () => {
  const url = URL.createObjectURL(new Blob([output.value], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'returnmd.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
convert();
