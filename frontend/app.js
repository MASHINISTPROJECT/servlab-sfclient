const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const W = window.go?.main?.App;
const Runtime = window.runtime;
const demo = !W;

let hosts = [];
let activeSessionId = null;
let currentAuth = 'password';
let currentSftpHost = null;
let sessions = new Map();
let sessionOrder = [];
let earlyEvents = new Map();
let outputOff = null;
let closedOff = null;
let connectionAttempt = 0;

const mockHosts = [
  { id: 'demo-1', name: 'Production API', address: 'api-01.servlab.dev', port: 22, username: 'deploy', group: 'Production', color: 'blue', authType: 'key' },
  { id: 'demo-2', name: 'Staging · EU', address: '10.14.2.18', port: 22, username: 'ubuntu', group: 'Staging', color: 'green', authType: 'password' },
  { id: 'demo-3', name: 'Build node', address: 'build-04.internal', port: 2222, username: 'ci-runner', group: 'Infrastructure', color: 'orange', authType: 'key' },
];

const Mock = {
  DefaultVaultPath: () => '/home/you/.config/ServLab/SFClient/vault.sfv',
  VaultExists: () => true,
  VaultStatus: () => ({ unlocked: true, path: '/home/you/.config/ServLab/SFClient/vault.sfv' }),
  ListHosts: () => mockHosts,
  GetHost: (id) => ({ ...mockHosts.find((h) => h.id === id), password: 'demo', privateKey: '', keyPassphrase: '' }),
  UnlockVault: () => {}, InitializeVault: () => {}, LockVault: () => {},
  SaveHost: (h) => {
    if (!h.id) h.id = `demo-${Date.now()}`;
    const i = mockHosts.findIndex((x) => x.id === h.id);
    if (i < 0) mockHosts.push(h); else mockHosts[i] = h;
    return h;
  },
  DeleteHost: (id) => { const i = mockHosts.findIndex((h) => h.id === id); if (i >= 0) mockHosts.splice(i, 1); },
  ConnectHost: (id) => `demo-session-${id}-${Date.now()}`,
  SendInput: (id, data) => mockSendInput(id, data),
  ResizeTerminal: () => {}, CloseSession: () => {},
  SFTPList: () => [
    { name: '..', type: 'directory', size: 0, modified: '' },
    { name: 'app', type: 'directory', size: 0, modified: '' },
    { name: 'logs', type: 'directory', size: 0, modified: '' },
    { name: 'deploy.sh', type: 'file', size: 1820, modified: '2026-12-11T14:20:00Z' },
    { name: '.env', type: 'file', size: 243, modified: '2026-12-10T08:12:00Z' },
  ],
  SFTPDownload: () => btoa('Demo file from ServLab SFClient\n'), SFTPUpload: () => {}, SFTPDelete: () => {}, OpenSFTPFileWithOS: () => '/tmp/ServLab-demo-file.txt',
};
const API = W || Mock;

function setStatus(text, error = false) {
  if (!text || text === 'Готово') return;
  showToast(text, error ? 'error' : 'info');
}
function showToast(message, type = 'info', actions = []) {
  const stack = $('#toastStack');
  const toast = document.createElement('div'); toast.className = `toast toast-${type}`;
  const text = document.createElement('div'); text.className = 'toast-message'; text.textContent = message; toast.append(text);
  if (actions.length) {
    const row = document.createElement('div'); row.className = 'toast-actions';
    for (const action of actions) {
      const button = document.createElement('button'); button.textContent = action.label;
      if (action.primary) button.className = 'toast-primary';
      button.addEventListener('click', async () => { toast.remove(); await action.run?.(); }); row.append(button);
    }
    toast.append(row);
  }
  const close = document.createElement('button'); close.className = 'toast-close'; close.textContent = '×'; close.setAttribute('aria-label', 'Закрыть');
  close.addEventListener('click', () => toast.remove()); toast.append(close); stack.append(toast);
  if (!actions.length) setTimeout(() => toast.remove(), type === 'error' ? 6000 : 4000);
}
function errText(e) { return e?.message || String(e); }
function escapeHTML(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function initials(name = '?') { return name.split(/[\s·-]+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase(); }
function openModal(id) { $('#'+id).hidden = false; document.body.classList.add('modal-open'); }
function closeModal(id) {
  $('#'+id).hidden = true;
  if (!$$('.modal-backdrop:not([hidden])').length) document.body.classList.remove('modal-open');
}

async function refreshHosts() {
  try { hosts = await API.ListHosts() || []; }
  catch (e) { setStatus(errText(e), true); hosts = []; }
  renderHosts();
}
function renderHosts() {
  const query = $('#searchInput').value.trim().toLowerCase();
  const filtered = hosts.filter((h) => [h.name, h.address, h.username, h.group].join(' ').toLowerCase().includes(query));
  $('#hostCount').textContent = hosts.length;
  $('#sideHosts').innerHTML = hosts.map((h) => `<button class="side-host" data-connect="${escapeHTML(h.id)}"><span class="host-avatar">${escapeHTML(initials(h.name))}</span><span class="side-host-name">${escapeHTML(h.name)}</span></button>`).join('');
  if (!filtered.length) {
    $('#hostsContent').innerHTML = hosts.length
      ? '<div class="empty-state"><strong>Ничего не найдено</strong><p>Измени поисковый запрос.</p></div>'
      : '<div class="empty-state"><strong>Подключений пока нет</strong><p>Добавь первый SSH-хост.</p><button class="button button-primary" id="emptyAdd">＋ Добавить хост</button></div>';
    $('#emptyAdd')?.addEventListener('click', showHostFormSafe);
    return;
  }
  $('#hostsContent').innerHTML = `<table class="host-table"><thead><tr><th>ХОСТ</th><th>АДРЕС</th><th>ГРУППА</th><th>АУТЕНТИФИКАЦИЯ</th><th></th></tr></thead><tbody>${filtered.map((h) => `<tr class="host-row"><td><div class="host-primary"><span class="host-avatar">${escapeHTML(initials(h.name))}</span><div><div class="host-title">${escapeHTML(h.name)}</div><div class="host-subtitle">${escapeHTML(h.username)} · SSH</div></div></div></td><td><div class="host-location">${escapeHTML(h.address)}:${h.port || 22}</div></td><td>${h.group ? `<span class="group-tag">${escapeHTML(h.group)}</span>` : '—'}</td><td><span class="auth-icon">${h.authType === 'key' ? '⚿' : '●'}</span> ${h.authType === 'key' ? 'SSH-ключ' : 'Пароль'}</td><td><div class="host-actions"><button class="action-btn connect" title="Открыть SSH-вкладку" data-connect="${escapeHTML(h.id)}">↗</button><button class="action-btn" title="SFTP" data-sftp="${escapeHTML(h.id)}">▤</button><button class="action-btn" title="Редактировать" data-edit="${escapeHTML(h.id)}">···</button><button class="action-btn" title="Удалить" data-delete="${escapeHTML(h.id)}">×</button></div></td></tr>`).join('')}</tbody></table>`;
}

async function showHostForm(id = '') {
  currentAuth = 'password';
  $$('.auth-tab').forEach((b) => b.classList.toggle('active', b.dataset.auth === 'password'));
  $('#hostForm').reset(); $('#hostId').value = ''; $('#hostPort').value = 22; $('#hostColor').value = 'blue'; $('#hostError').textContent = '';
  $('#hostModalTitle').textContent = id ? 'Редактировать хост' : 'Новый хост';
  if (id) {
    try {
      const h = await API.GetHost(id);
      $('#hostId').value = h.id; $('#hostName').value = h.name || ''; $('#hostAddress').value = h.address || '';
      $('#hostPort').value = h.port || 22; $('#hostUsername').value = h.username || ''; $('#hostGroup').value = h.group || '';
      $('#hostPassword').value = h.password || ''; $('#hostPrivateKey').value = h.privateKey || ''; $('#hostKeyPassphrase').value = h.keyPassphrase || '';
      currentAuth = h.authType || 'password';
      $$('.auth-tab').forEach((b) => b.classList.toggle('active', b.dataset.auth === currentAuth));
    } catch (e) { setStatus(errText(e), true); }
  }
  $('#passwordFields').hidden = currentAuth !== 'password'; $('#keyFields').hidden = currentAuth !== 'key';
  openModal('hostModal');
}
function showVault(mode, path) {
  $('#vaultError').textContent = ''; $('#vaultPath').value = path || '';
  $('#confirmLabel').hidden = mode !== 'create'; $('#vaultConfirm').required = mode === 'create';
  $('#vaultTitle').textContent = mode === 'create' ? 'Создать хранилище' : 'Открыть хранилище';
  $('#vaultDescription').textContent = mode === 'create' ? 'Задай мастер-пароль для локального SSH-хранилища.' : 'Введи мастер-пароль для доступа к хранилищу.';
  $('#vaultSubmit').innerHTML = mode === 'create' ? 'Создать <span>→</span>' : 'Разблокировать <span>→</span>';
  $('#vaultForm').dataset.mode = mode; $('#vaultPassword').value = ''; $('#vaultConfirm').value = '';
  openModal('vaultModal');
}
async function initVault() {
  if (demo) {
    $('#vaultModal').hidden = true; document.body.classList.remove('modal-open'); $('#lockBtn').hidden = true;
    $('#vaultLabel').textContent = 'Демо-просмотр'; hosts = [...mockHosts]; renderHosts(); return;
  }
  try { const path = await API.DefaultVaultPath(); showVault(await API.VaultExists(path) ? 'unlock' : 'create', path); }
  catch (e) { showVault('create', ''); $('#vaultError').textContent = errText(e); }
}
$('#vaultForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const mode = e.currentTarget.dataset.mode, path = $('#vaultPath').value.trim(), password = $('#vaultPassword').value;
  $('#vaultError').textContent = '';
  if (mode === 'create' && password !== $('#vaultConfirm').value) { $('#vaultError').textContent = 'Пароли не совпадают.'; return; }
  const btn = $('#vaultSubmit'); btn.disabled = true;
  try {
    if (mode === 'create') await API.InitializeVault(path, password); else await API.UnlockVault(path, password);
    closeModal('vaultModal'); $('#lockBtn').hidden = false; $('#vaultLabel').textContent = 'Хранилище открыто';
    await refreshHosts(); setStatus('Хранилище открыто');
  } catch (err) { $('#vaultError').textContent = errText(err); }
  finally { btn.disabled = false; }
});
$('#lockBtn').addEventListener('click', async () => {
  try {
    for (const id of [...sessionOrder]) await closeTerminalSession(id);
    await API.LockVault(); hosts = []; renderHosts(); $('#lockBtn').hidden = true;
    $('#vaultLabel').textContent = 'Локальное хранилище'; showVault('unlock', $('#vaultPath').value);
  } catch (e) { setStatus(errText(e), true); }
});
function showHostFormSafe() {
  if (!demo && !$('#vaultModal').hidden) { $('#vaultError').textContent = 'Сначала открой хранилище.'; return; }
  showHostForm();
}
$('#quickAdd').addEventListener('click', showHostFormSafe);
$('#addHostSide').addEventListener('click', showHostFormSafe);
$('#termConnect').addEventListener('click', showHostPicker);
$('#termAddTab').addEventListener('click', showHostPicker);
$('#termChoose').addEventListener('click', showHostPicker);
$$('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(b.dataset.close)));
$$('.modal-backdrop').forEach((back) => back.addEventListener('click', (e) => { if (e.target === back && back.id !== 'vaultModal') closeModal(back.id); }));
$$('.auth-tab').forEach((b) => b.addEventListener('click', () => {
  currentAuth = b.dataset.auth; $$('.auth-tab').forEach((x) => x.classList.toggle('active', x === b));
  $('#passwordFields').hidden = currentAuth !== 'password'; $('#keyFields').hidden = currentAuth !== 'key';
}));
$('#hostForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const h = { id: $('#hostId').value, name: $('#hostName').value, address: $('#hostAddress').value, port: Number($('#hostPort').value) || 22, username: $('#hostUsername').value, group: $('#hostGroup').value, color: 'blue', authType: currentAuth, password: $('#hostPassword').value, privateKey: $('#hostPrivateKey').value, keyPassphrase: $('#hostKeyPassphrase').value };
  $('#hostError').textContent = '';
  try { await API.SaveHost(h); closeModal('hostModal'); await refreshHosts(); setStatus('Хост сохранён'); }
  catch (err) { $('#hostError').textContent = errText(err); }
});
document.addEventListener('click', (e) => {
  const connect = e.target.closest('[data-connect]'), edit = e.target.closest('[data-edit]'), sftp = e.target.closest('[data-sftp]'), del = e.target.closest('[data-delete]'), pick = e.target.closest('[data-open-host]');
  if (connect) connectHost(connect.dataset.connect);
  else if (edit) showHostForm(edit.dataset.edit);
  else if (sftp) openSftp(sftp.dataset.sftp);
  else if (del) deleteHost(del.dataset.delete);
  else if (pick) { closeModal('connectModal'); connectHost(pick.dataset.openHost); }
});
$('#searchInput').addEventListener('input', renderHosts);
$('#filterAll').addEventListener('click', () => { $('#searchInput').value = ''; renderHosts(); });
$$('.nav-item').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
function switchView(name) {
  const terminal = name === 'terminal'; $('#hostsView').hidden = terminal; $('#terminalView').hidden = !terminal;
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $('#crumbCurrent').textContent = terminal ? 'Терминал' : 'Хосты';
}
function showHostPicker() {
  $('#connectChoices').innerHTML = hosts.length
    ? hosts.map((h) => `<button class="connect-choice" data-open-host="${escapeHTML(h.id)}"><span class="host-avatar">${escapeHTML(initials(h.name))}</span><span><strong>${escapeHTML(h.name)}</strong><small>${escapeHTML(h.username)}@${escapeHTML(h.address)}:${h.port || 22}</small></span></button>`).join('')
    : '<div class="sftp-empty">Сначала добавь SSH-хост.</div>';
  openModal('connectModal');
}

function renderTerminalTabs() {
  const container = $('#terminalTabs');
  container.querySelectorAll('.terminal-tab').forEach((el) => el.remove());
  for (const id of sessionOrder) {
    const session = sessions.get(id); if (!session) continue;
    const tab = document.createElement('div'); tab.className = `terminal-tab${id === activeSessionId ? ' active' : ''}`;
    tab.innerHTML = `<button class="terminal-tab-select" data-session-select="${escapeHTML(id)}" title="${escapeHTML(session.host.address)}">${escapeHTML(session.tabName || session.host.name)}</button><button class="terminal-tab-close" data-session-close="${escapeHTML(id)}" title="Закрыть вкладку">×</button>`;
    container.insertBefore(tab, $('#termAddTab'));
  }
}
function createTerminalForSession(session) {
  const TerminalCtor = window.Terminal;
  const FitAddonCtor = window.FitAddon?.FitAddon;
  if (!TerminalCtor || !FitAddonCtor) throw new Error('Терминальный модуль не загружен. Пересобери приложение.');
  $('#termOutput').querySelector('.welcome-terminal')?.remove();
  const pane = document.createElement('div'); pane.className = 'terminal-pane'; pane.dataset.session = session.id;
  $('#termOutput').append(pane);
  const terminal = new TerminalCtor({
    cursorBlink: true, convertEol: false, scrollback: 5000, fontSize: 12,
    fontFamily: 'Cascadia Mono, Consolas, "SFMono-Regular", monospace',
    allowTransparency: false,
    theme: { background: '#0b0b0b', foreground: '#ffffff', cursor: '#1e8aff', cursorAccent: '#0b0b0b', selectionBackground: '#1e8aff66', black: '#111111', red: '#ffffff', green: '#ffffff', yellow: '#ffffff', blue: '#1e8aff', magenta: '#ffffff', cyan: '#1e8aff', white: '#ffffff', brightBlack: '#777777', brightRed: '#ffffff', brightGreen: '#ffffff', brightYellow: '#ffffff', brightBlue: '#63aaff', brightMagenta: '#ffffff', brightCyan: '#63aaff', brightWhite: '#ffffff' },
  });
  const fitAddon = new FitAddonCtor();
  terminal.loadAddon(fitAddon); terminal.open(pane);
  session.pane = pane; session.terminal = terminal; session.fitAddon = fitAddon; session.inputQueue = ''; session.inputTimer = null; session.mockCommand = '';
  terminal.onData((data) => queueTerminalInput(session, data));
  terminal.onResize(({ cols, rows }) => { Promise.resolve(API.ResizeTerminal(session.id, cols, rows)).catch(() => {}); });
  setTimeout(() => fitTerminal(session), 0);
}
function fitTerminal(session) {
  if (!session?.fitAddon || !session.pane?.isConnected || session.pane.offsetParent === null) return;
  try { session.fitAddon.fit(); } catch (_) {}
}
function queueTerminalInput(session, data) {
  session.inputQueue += data;
  if (session.inputTimer) return;
  session.inputTimer = setTimeout(async () => {
    session.inputTimer = null;
    const chunk = session.inputQueue; session.inputQueue = '';
    if (!sessions.has(session.id) || !chunk) return;
    try { await API.SendInput(session.id, chunk); }
    catch (e) { setStatus(errText(e), true); }
    if (session.inputQueue) queueTerminalInput(session, '');
  }, 5);
}
function switchTerminalSession(id) {
  const session = sessions.get(id); if (!session) return;
  activeSessionId = id;
  $('#termTitle').textContent = `${session.host.username}@${session.host.address}`;
  $('#termClose').hidden = false; $('#termSftp').hidden = false; $('#termConnect').hidden = true;
  for (const [sessionId, item] of sessions) if (item.pane) item.pane.style.display = sessionId === id ? 'block' : 'none';
  renderTerminalTabs(); switchView('terminal');
  requestAnimationFrame(() => { fitTerminal(session); session.terminal?.focus(); });
}
function writeToSession(session, data) { if (session?.terminal) session.terminal.write(data); }
function mockSendInput(id, data) {
  const session = sessions.get(id); if (!session?.terminal) return;
  for (const ch of data) {
    if (ch === '\r' || ch === '\n') {
      const cmd = session.mockCommand.trim(); session.mockCommand = '';
      if (cmd === 'clear') { session.terminal.clear(); continue; }
      session.terminal.write('\r\n');
      const answer = cmd === 'whoami' ? 'servlab\r\n' : cmd === 'pwd' ? '/home/deploy\r\n' : cmd === 'ls' ? 'apps  logs  .ssh  deploy.sh\r\n' : cmd ? `bash: ${cmd}: command not found\r\n` : '';
      if (answer) session.terminal.write(answer);
      session.terminal.write(`${session.host.username}@${session.host.name.split(' ')[0]}:~$ `);
    } else if (ch === '\u007f' || ch === '\b') {
      if (session.mockCommand.length) { session.mockCommand = session.mockCommand.slice(0, -1); session.terminal.write('\b \b'); }
    } else if (ch === '\u0003') {
      session.mockCommand = ''; session.terminal.write('^C\r\n');
      session.terminal.write(`${session.host.username}@${session.host.name.split(' ')[0]}:~$ `);
    } else if (ch >= ' ') { session.mockCommand += ch; session.terminal.write(ch); }
  }
}
function ensureSSHListeners() {
  if (demo || !Runtime?.EventsOn || outputOff) return;
  outputOff = Runtime.EventsOn('ssh:output', (evt) => {
    const session = sessions.get(evt.id);
    if (session) writeToSession(session, evt.text);
    else earlyEvents.set(evt.id, (earlyEvents.get(evt.id) || '') + evt.text);
  });
  closedOff = Runtime.EventsOn('ssh:closed', (id) => removeTerminalSession(id));
}
function showSshLoader(host) {
  $('#sshLoadingHost').textContent = `${host.username}@${host.address}:${host.port || 22}`;
  $('#sshLoading').hidden = false;
}
function hideSshLoader() { $('#sshLoading').hidden = true; }
async function connectHost(id) {
  const host = hosts.find((h) => h.id === id); if (!host) return;
  const attempt = ++connectionAttempt;
  switchView('terminal'); showSshLoader(host);
  try {
    ensureSSHListeners();
    const sid = await API.ConnectHost(id);
    const duplicateCount = sessionOrder.filter((sessionId) => sessions.get(sessionId)?.host.id === id).length + 1;
    const session = { id: sid, host, tabName: duplicateCount > 1 ? `${host.name} (${duplicateCount})` : host.name, terminal: null, pane: null };
    sessions.set(sid, session); sessionOrder.push(sid);
    createTerminalForSession(session);
    if (attempt === connectionAttempt) {
      hideSshLoader(); switchTerminalSession(sid); setStatus(`SSH · ${host.address}`);
    } else if (session.pane) session.pane.style.display = 'none';
    if (earlyEvents.has(sid)) { const pending = earlyEvents.get(sid); earlyEvents.delete(sid); writeToSession(session, pending); }
  } catch (e) {
    if (attempt === connectionAttempt) {
      hideSshLoader();
      if (activeSessionId && sessions.has(activeSessionId)) switchTerminalSession(activeSessionId);
      else if (sessionOrder.length) switchTerminalSession(sessionOrder[sessionOrder.length - 1]);
    }
    setStatus(errText(e), true);
  }
}
function removeTerminalSession(id) {
  const session = sessions.get(id); if (!session) return;
  session.terminal?.dispose(); session.pane?.remove();
  sessions.delete(id); sessionOrder = sessionOrder.filter((x) => x !== id); earlyEvents.delete(id);
  if (activeSessionId === id) {
    activeSessionId = null;
    if (sessionOrder.length) switchTerminalSession(sessionOrder[sessionOrder.length - 1]);
    else {
      $('#termTitle').innerHTML = 'Терминал <span>— не подключён</span>'; $('#termClose').hidden = true; $('#termSftp').hidden = true; $('#termConnect').hidden = false;
      $('#termOutput').innerHTML = '<div class="welcome-terminal"><b>SSH-терминал</b><span>Выбери хост, чтобы открыть сессию.</span><button id="termChoose" class="button button-quiet">Подключиться</button></div>';
      $('#termChoose').addEventListener('click', showHostPicker);
    }
  }
  renderTerminalTabs();
}
async function closeTerminalSession(id) {
  if (!sessions.has(id)) return;
  try { await API.CloseSession(id); } catch (_) {}
  removeTerminalSession(id);
}
$('#terminalTabs').addEventListener('click', (e) => {
  const close = e.target.closest('[data-session-close]');
  const select = e.target.closest('[data-session-select]');
  if (close) closeTerminalSession(close.dataset.sessionClose);
  else if (select) switchTerminalSession(select.dataset.sessionSelect);
});
$('#termClose').addEventListener('click', () => { if (activeSessionId) closeTerminalSession(activeSessionId); });
$('#termSftp').addEventListener('click', () => { const session = sessions.get(activeSessionId); if (session) openSftp(session.host.id); });
const terminalResizeObserver = new ResizeObserver(() => { if (activeSessionId) fitTerminal(sessions.get(activeSessionId)); });
terminalResizeObserver.observe($('#termOutput'));
window.addEventListener('resize', () => { if (activeSessionId) fitTerminal(sessions.get(activeSessionId)); });

async function deleteHost(id) {
  const h = hosts.find((x) => x.id === id); if (!h) return;
  showToast(`Удалить подключение «${h.name}»?`, 'confirm', [
    { label: 'Удалить', primary: true, run: async () => { try { await API.DeleteHost(id); await refreshHosts(); setStatus('Хост удалён'); } catch (e) { setStatus(errText(e), true); } } },
    { label: 'Отмена' },
  ]);
}
async function openSftp(id) {
  currentSftpHost = hosts.find((x) => x.id === id); if (!currentSftpHost) return;
  $('#sftpHostName').textContent = `· ${currentSftpHost.name}`; $('#sftpPath').value = '/'; openModal('sftpModal'); await loadSftp();
}
async function loadSftp() {
  const path = $('#sftpPath').value || '.'; $('#sftpFiles').innerHTML = '<div class="sftp-empty">Загрузка…</div>';
  try {
    const files = await API.SFTPList(currentSftpHost.id, path);
    $('#sftpFiles').innerHTML = files.map((f) => `<div class="sftp-row"><div class="sftp-name" data-name="${escapeHTML(f.name)}" data-type="${f.type}"><span class="file-icon">${f.type === 'directory' ? '▰' : '▧'}</span>${escapeHTML(f.name)}</div><span class="sftp-size">${f.type === 'directory' ? '—' : formatSize(f.size)}</span><span class="sftp-date">${f.modified ? new Date(f.modified).toLocaleString() : '—'}</span><div class="sftp-file-actions">${f.type === 'directory' ? '' : `<button data-file-edit="${escapeHTML(f.name)}" title="Открыть в редакторе">✎</button><button data-file-open="${escapeHTML(f.name)}" title="Открыть приложением Windows">↗</button><button data-file-download="${escapeHTML(f.name)}" title="Скачать">↓</button>`}</div></div>`).join('') || '<div class="sftp-empty">Папка пуста</div>';
    $('#sftpStatus').textContent = `${files.length} элементов · ${path}`;
  } catch (e) { $('#sftpFiles').innerHTML = `<div class="sftp-empty">${escapeHTML(errText(e))}</div>`; $('#sftpStatus').textContent = 'Не удалось прочитать каталог'; }
}
function remotePath(name) { return joinRemote($('#sftpPath').value, name); }
function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
async function downloadRemoteFile(name) {
  const encoded = await API.SFTPDownload(currentSftpHost.id, remotePath(name));
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('#sftpStatus').textContent = `Скачан ${name}`;
}
let editorTarget = null;
async function openRemoteEditor(name) {
  try {
    const encoded = await API.SFTPDownload(currentSftpHost.id, remotePath(name));
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    if (bytes.byteLength > 2 * 1024 * 1024) { showToast('Файл больше 2 МБ — открой его внешним приложением.', 'error'); return; }
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (_) { showToast('Файл не текстовый. Используй «Открыть приложением».', 'error'); return; }
    editorTarget = { hostId: currentSftpHost.id, remote: remotePath(name) };
    $('#editorTitle').textContent = name; $('#editorPath').textContent = `${currentSftpHost.address}:${editorTarget.remote}`;
    $('#editorText').value = text; $('#editorInfo').textContent = `${bytes.byteLength.toLocaleString()} байт · UTF-8`;
    openModal('editorModal'); setTimeout(() => $('#editorText').focus(), 0);
  } catch (e) { showToast(errText(e), 'error'); }
}
async function openRemoteWithOS(name) {
  try {
    const path = await API.OpenSFTPFileWithOS(currentSftpHost.id, remotePath(name));
    showToast(`Временная копия открыта через Windows. Для загрузки изменений перетащи её обратно в SFTP.`, 'info');
    $('#sftpStatus').textContent = `Локальная копия: ${path}`;
  } catch (e) { showToast(errText(e), 'error'); }
}
$('#editorSave').addEventListener('click', async () => {
  if (!editorTarget) return;
  const button = $('#editorSave'); button.disabled = true;
  try {
    const bytes = new TextEncoder().encode($('#editorText').value);
    await API.SFTPUpload(editorTarget.hostId, editorTarget.remote, bytesToBase64(bytes));
    closeModal('editorModal'); showToast('Файл сохранён на сервере.'); await loadSftp();
  } catch (e) { showToast(errText(e), 'error'); }
  finally { button.disabled = false; }
});
function formatSize(n) { if (n < 1024) return `${n} Б`; if (n < 1048576) return `${(n / 1024).toFixed(1)} КБ`; return `${(n / 1048576).toFixed(1)} МБ`; }
function joinRemote(base, name) { return (base === '/' ? '' : base.replace(/\/$/, '')) + '/' + name; }
$('#sftpGo').addEventListener('click', loadSftp);
$('#sftpPath').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadSftp(); });
$('#sftpUp').addEventListener('click', () => { let p = $('#sftpPath').value.replace(/\/$/, ''); p = p.slice(0, p.lastIndexOf('/')) || '/'; $('#sftpPath').value = p; loadSftp(); });
$('#sftpFiles').addEventListener('click', async (e) => {
  const item = e.target.closest('.sftp-name');
  const edit = e.target.closest('[data-file-edit]');
  const open = e.target.closest('[data-file-open]');
  const download = e.target.closest('[data-file-download]');
  if (edit) { await openRemoteEditor(edit.dataset.fileEdit); return; }
  if (open) { await openRemoteWithOS(open.dataset.fileOpen); return; }
  if (download) { try { await downloadRemoteFile(download.dataset.fileDownload); } catch (err) { showToast(errText(err), 'error'); } return; }
  if (item) {
    const name = item.dataset.name;
    if (name === '..') { $('#sftpUp').click(); return; }
    if (item.dataset.type === 'directory') {
      const p = $('#sftpPath').value.replace(/\/$/, ''); $('#sftpPath').value = (p === '/' ? '' : p) + '/' + name; await loadSftp();
    } else await openRemoteEditor(name);
  }
});
$('#sftpUpload').addEventListener('click', () => $('#uploadFile').click());
async function uploadFiles(files, destination = $('#sftpPath').value) {
  if (!currentSftpHost || !files.length) return;
  let uploaded = 0; const errors = [];
  for (const file of files) {
    try {
      if (file.size > 50 * 1024 * 1024) throw new Error(`${file.name}: превышен лимит 50 МБ`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const remote = joinRemote(destination || '/', file.name);
      $('#sftpStatus').textContent = `Загрузка ${file.name}…`;
      await API.SFTPUpload(currentSftpHost.id, remote, bytesToBase64(bytes)); uploaded++;
    } catch (err) { errors.push(errText(err)); }
  }
  await loadSftp();
  if (uploaded) showToast(`Загружено файлов: ${uploaded}`);
  errors.forEach((message) => showToast(message, 'error'));
}
$('#uploadFile').addEventListener('change', async (e) => {
  try { await uploadFiles([...e.target.files]); }
  finally { e.target.value = ''; }
});
function sftpDropPath(target) {
  const directory = target.closest('.sftp-name[data-type="directory"]');
  if (!directory || directory.dataset.name === '..') return $('#sftpPath').value || '/';
  return joinRemote($('#sftpPath').value, directory.dataset.name);
}
const sftpModalElement = $('#sftpModal');
const sftpDropOverlay = $('#sftpDropOverlay');
sftpModalElement.addEventListener('dragover', (e) => {
  if ([...(e.dataTransfer?.types || [])].includes('Files')) {
    e.preventDefault(); sftpDropOverlay.hidden = false;
    const target = sftpDropPath(e.target);
    sftpDropOverlay.textContent = target !== ($('#sftpPath').value || '/') ? `Загрузить в ${target}` : 'Перетащи файлы сюда для загрузки';
  }
});
sftpModalElement.addEventListener('dragleave', (e) => {
  if (!sftpModalElement.contains(e.relatedTarget)) sftpDropOverlay.hidden = true;
});
sftpModalElement.addEventListener('drop', async (e) => {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
  e.preventDefault(); const destination = sftpDropPath(e.target); sftpDropOverlay.hidden = true;
  await uploadFiles([...e.dataTransfer.files], destination);
});
$('#sftpFiles').addEventListener('click', async (e) => {
  const deleteButton = e.target.closest('[data-file-delete]'); if (!deleteButton) return;
  try { await API.SFTPDelete(currentSftpHost.id, joinRemote($('#sftpPath').value, deleteButton.dataset.fileDelete)); await loadSftp(); }
  catch (err) { showToast(errText(err), 'error'); }
});

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#searchInput').focus(); }
  if (e.key === 'Escape') $$('.modal-backdrop:not([hidden])').forEach((m) => { if (m.id !== 'vaultModal') closeModal(m.id); });
});
ensureSSHListeners();
initVault();
