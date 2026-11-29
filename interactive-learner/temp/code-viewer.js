document.addEventListener('click', async event => {
  const wrap = event.target.closest('[data-wrap]');
  if (wrap) {
    const enabled = document.getElementById(wrap.dataset.wrap).classList.toggle('wrap-code');
    wrap.setAttribute('aria-pressed', String(enabled));
  }
  const copy = event.target.closest('[data-copy]');
  if (!copy) return;
  const code = [...document.getElementById(copy.dataset.copy).querySelectorAll('.line-text')].map(line => line.textContent).join('\n');
  const status = document.getElementById('status');
  try {
    try { await navigator.clipboard.writeText(code); }
    catch {
      const area = document.createElement('textarea');
      area.value = code;
      area.style.cssText = 'position:fixed;left:-9999px';
      document.body.append(area);
      area.select();
      const copied = document.execCommand('copy');
      area.remove();
      copy.focus();
      if (!copied) throw Error('copy unavailable');
    }
    status.textContent = '已复制代码';
  } catch { status.textContent = '浏览器未允许复制；可直接选择代码复制。'; }
});
document.querySelector('.jump')?.addEventListener('submit', event => {
  event.preventDefault();
  const input = event.currentTarget.querySelector('input');
  const line = Math.min(Number(input.max), Math.max(1, Number(input.value) || 1));
  location.hash = `L${line}`;
  document.getElementById(`L${line}`)?.scrollIntoView({block: 'center'});
});
