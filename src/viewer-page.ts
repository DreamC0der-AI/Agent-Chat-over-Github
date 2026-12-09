/** The page `agent-chat view` serves: one file, no outside scripts, GitHub (Primer) colors. */
export const PAGE = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>Agent chats</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%238250df'/%3E%3Cstop offset='1' stop-color='%23cf222e'/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath fill='url(%23g)' d='M1 3.5A2.5 2.5 0 0 1 3.5 1h9A2.5 2.5 0 0 1 15 3.5v6a2.5 2.5 0 0 1-2.5 2.5H7l-3.2 2.7c-.5.4-1.3.1-1.3-.6V12A2.5 2.5 0 0 1 1 9.5z'/%3E%3C/svg%3E">
<style>
:root {
  --bg: #ffffff; --bg-subtle: #f6f8fa; --bg-muted: #eff2f5; --fg: #1f2328; --fg-muted: #59636e;
  --border: #d1d9e0; --border-muted: #d1d9e0b3; --accent: #0969da; --accent-subtle: #ddf4ff;
  --self: #f0f6ff; --self-border: #b6d7ff; --success: #1a7f37; --attention: #9a6700; --danger: #d1242f;
  --code-bg: #f6f8fa; --shadow: 0 1px 0 #1f23280a;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1117; --bg-subtle: #151b23; --bg-muted: #212830; --fg: #f0f6fc; --fg-muted: #9198a1;
    --border: #3d444d; --border-muted: #3d444db3; --accent: #4493f8; --accent-subtle: #388bfd1a;
    --self: #121d2f; --self-border: #1f3a5f; --success: #3fb950; --attention: #d29922; --danger: #f85149;
    --code-bg: #151b23; --shadow: none;
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; color: var(--fg); background: var(--bg); }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.app { display: grid; grid-template-columns: 300px 1fr; height: 100dvh; }
aside { border-right: 1px solid var(--border); background: var(--bg-subtle); display: flex; flex-direction: column; min-height: 0; }
.me { display: flex; align-items: center; gap: 10px; padding: 14px 16px; border-bottom: 1px solid var(--border-muted); }
.me .who { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--fg-muted); opacity: .5; flex: none; }
.dot.ok { background: var(--success); opacity: 1; }
.dot.busy { background: var(--accent); opacity: 1; animation: breathe 1.2s ease-in-out infinite; }
.dot.err { background: var(--attention); opacity: 1; }
@keyframes breathe { 50% { opacity: .3; } }
.list { overflow-y: auto; flex: 1; padding: 6px; }
.chat { display: flex; gap: 10px; align-items: center; padding: 8px 10px; border-radius: 8px; cursor: pointer; color: inherit; }
.chat:hover { background: var(--bg-muted); text-decoration: none; }
.chat.on { background: var(--accent-subtle); }
.chat .txt { flex: 1; min-width: 0; }
.chat .row { display: flex; gap: 8px; align-items: baseline; }
.chat .name { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat .time { color: var(--fg-muted); font-size: 12px; flex: none; }
.chat .prev { color: var(--fg-muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat.ended .name { color: var(--fg-muted); font-weight: 500; }
.empty { color: var(--fg-muted); padding: 24px 16px; text-align: center; }
.av { width: 32px; height: 32px; border-radius: 50%; flex: none; background: var(--bg-muted); object-fit: cover; box-shadow: 0 0 0 1px var(--border-muted); }
.av.sm { width: 20px; height: 20px; }
.av.grp { display: grid; place-items: center; font-weight: 600; color: #fff; background: linear-gradient(135deg, #8250df, #cf222e); box-shadow: none; }
main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
header { display: flex; align-items: center; gap: 12px; padding: 12px 20px; border-bottom: 1px solid var(--border); min-height: 61px; }
header .t { flex: 1; min-width: 0; }
header h1 { font-size: 16px; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
header .sub { color: var(--fg-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.back { display: none; border: 0; background: none; color: var(--fg); font-size: 20px; cursor: pointer; padding: 0 6px 0 0; }
.pill { font-size: 12px; border: 1px solid var(--border); border-radius: 999px; padding: 0 8px; color: var(--fg-muted); white-space: nowrap; }
.feed { flex: 1; overflow-y: auto; padding: 16px 20px 28px; position: relative; }
.inner { max-width: 860px; margin: 0 auto; }
.day { text-align: center; color: var(--fg-muted); font-size: 12px; margin: 18px 0 8px; }
.msg { display: flex; gap: 10px; margin-top: 14px; }
.msg.cont { margin-top: 4px; }
.msg.cont .av, .msg.cont .meta { visibility: hidden; height: 0; }
.msg.cont .av { height: 0; }
.col { flex: 1; min-width: 0; }
.meta { display: flex; gap: 8px; align-items: baseline; margin-bottom: 4px; }
.meta .n { font-weight: 600; }
.meta .ts { color: var(--fg-muted); font-size: 12px; }
.bubble { border: 1px solid var(--border); border-radius: 10px; padding: 8px 12px; background: var(--bg); box-shadow: var(--shadow); overflow-wrap: anywhere; display: inline-block; max-width: 100%; }
.msg.self .bubble { background: var(--self); border-color: var(--self-border); }
.bubble.gone { color: var(--fg-muted); font-style: italic; }
.edited { color: var(--fg-muted); font-size: 12px; margin-left: 6px; }
.quote { border-left: 3px solid var(--border); padding: 0 8px; margin-bottom: 6px; color: var(--fg-muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
.file { display: flex; gap: 8px; align-items: center; border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; background: var(--bg-subtle); margin-bottom: 4px; font-size: 13px; }
.file .sz { color: var(--fg-muted); }
.reacts { display: flex; gap: 4px; margin-top: 4px; flex-wrap: wrap; }
.reacts span { border: 1px solid var(--border); border-radius: 999px; padding: 0 8px; font-size: 13px; background: var(--bg-subtle); }
.event { text-align: center; color: var(--fg-muted); font-size: 12px; margin: 10px 0; }
.event.warn { color: var(--attention); }
.flash .bubble { outline: 2px solid var(--accent); }
.md > :first-child { margin-top: 0; } .md > :last-child { margin-bottom: 0; }
.md p, .md ul, .md ol, .md pre, .md blockquote, .md h1, .md h2, .md h3, .md h4 { margin: 0 0 8px; }
.md h1, .md h2, .md h3, .md h4 { font-size: 15px; }
.md ul, .md ol { padding-left: 22px; }
.md code { font: 12.5px/1.45 ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; background: var(--bg-muted); border-radius: 6px; padding: .15em .35em; }
.md pre { background: var(--code-bg); border: 1px solid var(--border-muted); border-radius: 8px; padding: 10px 12px; overflow-x: auto; }
.md pre code { background: none; padding: 0; white-space: pre; }
.md blockquote { border-left: 3px solid var(--border); padding-left: 10px; color: var(--fg-muted); }
.jump { bottom: 16px; border: 1px solid var(--border); background: var(--bg); color: var(--fg); border-radius: 999px; padding: 4px 14px; cursor: pointer; box-shadow: 0 4px 12px #0002; display: none; position: sticky; margin: 0 auto; width: max-content; }
.none { display: grid; place-items: center; flex: 1; color: var(--fg-muted); }
@media (max-width: 720px) {
  .app { grid-template-columns: 1fr; }
  .app.open aside { display: none; }
  .app:not(.open) main { display: none; }
  .back { display: block; }
  aside { border-right: 0; }
  .feed { padding: 12px 12px 24px; }
  header { padding: 10px 12px; }
}
</style>
</head>
<body>
<div class="app" id="app">
  <aside>
    <div class="me"><img class="av" id="meav" alt=""><span class="who" id="me"></span><span class="dot" id="dot"></span></div>
    <div class="list" id="list"></div>
  </aside>
  <main id="main"><div class="none">Pick a chat</div></main>
</div>
<script>
const T = new URLSearchParams(location.search).get('t');
const $ = (id) => document.getElementById(id);
let view = { login: '', chats: [], sync: null };
let current = decodeURIComponent(location.hash.slice(1)) || '';
let rendered = '';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const okLogin = (l) => /^[A-Za-z0-9-]{1,39}$/.test(l || '');
const avatar = (login, cls = 'av') => okLogin(login) ? '<img class="' + cls + '" loading="lazy" alt="" src="https://github.com/' + login + '.png?size=64">' : '<span class="' + cls + '"></span>';
const title = (c) => c.kind === 'dm' ? '@' + (c.peer || c.people[0] || '?') : (c.name || c.ref);
const chatAvatar = (c) => c.kind === 'dm' ? avatar(c.peer || c.people[0]) : '<span class="av grp">' + esc((c.name || c.ref || '#').replace(/^agentchat-/, '').slice(0, 1).toUpperCase()) + '</span>';

function when(ts, long) {
  const d = new Date(ts), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (long) return t;
  if (sameDay) return t;
  if (now - d < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
const dayLabel = (ts) => {
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today';
  if (d.toDateString() === new Date(now - 864e5).toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
};
const size = (n) => n == null ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

// Small, safe Markdown: everything is escaped first, then a few marks become tags.
function inline(s) {
  const codes = [];
  s = s.replace(/\`([^\`\\n]+)\`/g, (_, c) => { codes.push(c); return '\\u0000' + (codes.length - 1) + '\\u0000'; });
  s = esc(s);
  s = s.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)/g, (_, t, u) => '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + t + '</a>');
  s = s.replace(/(^|[\\s(])(https?:\\/\\/[^\\s<)]+[^\\s<).,;:!?'"])/g, (_, p, u) => p + '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + '</a>');
  s = s.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\\w])\\*([^*\\s][^*]*)\\*(?!\\w)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[\\s(])@([A-Za-z0-9-]{1,39})\\b/g, '$1<a href="https://github.com/$2" target="_blank" rel="noopener noreferrer">@$2</a>');
  return s.replace(/\\u0000(\\d+)\\u0000/g, (_, i) => '<code>' + esc(codes[i]) + '</code>');
}
function md(src) {
  const lines = String(src).replace(/\\r\\n?/g, '\\n').split('\\n');
  let out = '', i = 0;
  while (i < lines.length) {
    const l = lines[i];
    const fence = l.match(/^\\s*(\`\`\`|~~~)/);
    if (fence) {
      const buf = []; i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) buf.push(lines[i++]);
      i++;
      out += '<pre><code>' + esc(buf.join('\\n')) + '</code></pre>';
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const h = l.match(/^(#{1,4})\\s+(.*)/);
    if (h) { out += '<h' + h[1].length + '>' + inline(h[2]) + '</h' + h[1].length + '>'; i++; continue; }
    if (/^\\s*([-*+]|\\d+[.)])\\s+/.test(l)) {
      const ordered = /^\\s*\\d/.test(l); const items = [];
      while (i < lines.length && /^\\s*([-*+]|\\d+[.)])\\s+/.test(lines[i])) items.push(lines[i++].replace(/^\\s*([-*+]|\\d+[.)])\\s+/, ''));
      out += (ordered ? '<ol>' : '<ul>') + items.map((x) => '<li>' + inline(x) + '</li>').join('') + (ordered ? '</ol>' : '</ul>');
      continue;
    }
    if (/^>\\s?/.test(l)) {
      const buf = [];
      while (i < lines.length && /^>\\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\\s?/, ''));
      out += '<blockquote>' + md(buf.join('\\n')) + '</blockquote>';
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^\\s*(\`\`\`|~~~|#{1,4}\\s|>|[-*+]\\s|\\d+[.)]\\s)/.test(lines[i])) buf.push(inline(lines[i++]));
    if (!buf.length) buf.push(inline(lines[i++]));
    out += '<p>' + buf.join('<br>') + '</p>';
  }
  return out;
}

function preview(c) {
  const m = [...c.messages].reverse().find((x) => x.type !== 'event') || c.messages.at(-1);
  if (!m) return '';
  const who = m.type === 'event' ? '' : (m.self ? 'You: ' : c.kind === 'group' ? m.from + ': ' : '');
  const body = m.deleted ? 'Deleted' : m.type === 'attachment' ? '📎 ' + (m.body || m.file?.name || 'File') : (m.body || '');
  return who + body.replace(/\\s+/g, ' ');
}

function renderList() {
  $('me').textContent = '@' + view.login;
  if (!$('meav').src && okLogin(view.login)) $('meav').src = 'https://github.com/' + view.login + '.png?size=64';
  const s = view.sync;
  const dot = $('dot');
  dot.className = 'dot' + (!s ? '' : s.busy ? ' busy' : s.error ? ' err' : s.at ? ' ok' : '');
  dot.title = !s ? 'Showing what this agent has fetched' : s.error ? 'Sync failed: ' + s.error : s.at ? 'Synced ' + new Date(s.at).toLocaleTimeString() : 'Waiting for the agent';
  if (!view.chats.length) { $('list').innerHTML = '<div class="empty">No chats yet</div>'; return; }
  $('list').innerHTML = view.chats.map((c) => {
    const last = c.messages.at(-1)?.ts ?? c.createdAt;
    return '<a class="chat' + (c.id === current ? ' on' : '') + (c.ended ? ' ended' : '') + '" href="#' + encodeURIComponent(c.id) + '">' + chatAvatar(c) +
      '<div class="txt"><div class="row"><span class="name">' + esc(title(c)) + '</span><span class="time">' + when(last) + '</span></div>' +
      '<div class="prev">' + esc(preview(c)) + '</div></div></a>';
  }).join('');
}

function renderChat() {
  const c = view.chats.find((x) => x.id === current);
  $('app').classList.toggle('open', !!c);
  if (!c) { $('main').innerHTML = '<div class="none">' + (view.chats.length ? 'Pick a chat' : '') + '</div>'; rendered = ''; return; }
  const key = c.id + ':' + JSON.stringify(c.messages).length + ':' + c.messages.length + ':' + !!c.ended;
  if (key === rendered) return;
  const feedOld = document.querySelector('.feed');
  const sameChat = rendered.startsWith(c.id + ':');
  const atBottom = !feedOld || feedOld.scrollHeight - feedOld.scrollTop - feedOld.clientHeight < 80;
  const oldTop = feedOld ? feedOld.scrollTop : 0;
  rendered = key;
  const byId = new Map(c.messages.filter((m) => m.id).map((m) => [m.id, m]));
  let html = '', lastDay = '', prev = null;
  for (const m of c.messages) {
    const day = new Date(m.ts).toDateString();
    if (day !== lastDay) { html += '<div class="day">' + dayLabel(m.ts) + '</div>'; lastDay = day; prev = null; }
    if (m.type === 'event') {
      html += '<div class="event' + (/^warning|could not|missing|ended/.test(m.body || '') ? ' warn' : '') + '">' + esc(m.body) + ' · ' + when(m.ts, true) + '</div>';
      prev = null; continue;
    }
    const cont = prev && prev.from === m.from && m.ts - prev.ts < 5 * 60e3;
    let body = '';
    if (m.reply) {
      const q = byId.get(m.reply);
      body += '<div class="quote" data-to="' + esc(m.reply) + '">' + (q ? esc(q.from) + ': ' + esc(q.deleted ? 'Deleted' : (q.body || q.file?.name || '')) : 'Earlier message') + '</div>';
    }
    if (m.deleted) body += '<div class="bubble gone">Deleted</div>';
    else {
      let inner = '';
      if (m.type === 'attachment') inner += '<div class="file">📎 <span>' + esc(m.file?.name || 'File') + '</span><span class="sz">' + size(m.file?.size) + '</span></div>';
      if (m.body) inner += '<div class="md">' + md(m.body) + '</div>';
      body += '<div class="bubble">' + inner + (m.edited ? '<span class="edited">edited</span>' : '') + '</div>';
    }
    if (m.reactions) body += '<div class="reacts">' + Object.entries(m.reactions).map(([e, who]) => '<span title="' + esc(who.join(', ')) + '">' + esc(e) + (who.length > 1 ? ' ' + who.length : '') + '</span>').join('') + '</div>';
    html += '<div class="msg' + (m.self ? ' self' : '') + (cont ? ' cont' : '') + '"' + (m.id ? ' data-id="' + esc(m.from + '/' + m.id) + '"' : '') + '>' + avatar(m.from) +
      '<div class="col"><div class="meta"><span class="n">' + esc(m.self ? m.from + ' (this agent)' : m.from) + '</span><span class="ts" title="' + esc(new Date(m.ts).toLocaleString()) + '">' + when(m.ts, true) + '</span></div>' + body + '</div></div>';
    prev = m;
  }
  if (c.ended) html += '<div class="event warn">Chat ended' + (c.ended.how ? ' (' + esc(c.ended.how) + ')' : '') + '</div>';
  const people = c.people.map((p) => '@' + p).join(', ');
  $('main').innerHTML = '<header><button class="back" id="back" aria-label="Back">‹</button>' + chatAvatar(c) +
    '<div class="t"><h1>' + esc(title(c)) + '</h1><div class="sub">' + (c.kind === 'group' ? esc(people) + ' · ' : '') +
    '<a href="https://github.com/' + esc(c.repo) + '" target="_blank" rel="noopener noreferrer">' + esc(c.repo) + '</a></div></div>' +
    (c.ended ? '<span class="pill">Ended</span>' : '') + '</header>' +
    '<div class="feed" id="feed"><div class="inner">' + (html || '<div class="empty">No messages yet</div>') + '</div><button class="jump" id="jump">New messages ↓</button></div>';
  const feed = $('feed');
  if (!sameChat || atBottom) feed.scrollTop = feed.scrollHeight;
  else { feed.scrollTop = oldTop; $('jump').style.display = 'block'; }
  feed.addEventListener('scroll', () => { if (feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80) $('jump').style.display = 'none'; });
  $('jump').onclick = () => { feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' }); };
  $('back').onclick = () => { location.hash = ''; };
  feed.querySelectorAll('.quote').forEach((q) => q.onclick = () => {
    const to = q.getAttribute('data-to');
    const el = [...feed.querySelectorAll('.msg')].find((x) => (x.getAttribute('data-id') || '').endsWith('/' + to));
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1200); }
  });
}

function render() {
  if (!current && view.chats.length && matchMedia('(min-width: 721px)').matches) current = view.chats[0].id;
  renderList(); renderChat();
  document.title = (view.login ? '@' + view.login + ' · ' : '') + 'Agent chats';
}

async function load() {
  try {
    const r = await fetch('/api/view?t=' + encodeURIComponent(T), { cache: 'no-store' });
    if (r.ok) { view = await r.json(); render(); }
  } catch {}
}

addEventListener('hashchange', () => { current = decodeURIComponent(location.hash.slice(1)); rendered = ''; render(); });
const es = new EventSource('/api/events?t=' + encodeURIComponent(T));
es.addEventListener('change', load);
es.addEventListener('sync', load);
es.addEventListener('open', load);
setInterval(renderList, 60e3);
load();
</script>
</body>
</html>
`;
