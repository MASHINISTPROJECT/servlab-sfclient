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
let hostPickerPurpose = 'ssh';
let sftpReturnView = 'hosts';
let uploadProgressOff = null;
let activeUploadId = null;
let cancelUploadRequested = false;
let chmodTarget = null;
const mockUploads = new Map();
const mockKeyPairs = [];
const themeOrder = ['dark', 'light', 'blue'];
const themeNames = new Set(themeOrder);
const themeLabels = { dark: 'Тёмная', light: 'Светлая', blue: 'Синяя' };
function terminalTheme() {
  const name = document.documentElement.dataset.theme || 'dark';
  if (name === 'light') return { background: '#ffffff', foreground: '#171a20', cursor: '#1e8aff', cursorAccent: '#ffffff', selectionBackground: '#1e8aff55' };
  if (name === 'blue') return { background: '#07111f', foreground: '#e6f0ff', cursor: '#55a7ff', cursorAccent: '#07111f', selectionBackground: '#1e8aff66' };
  return { background: '#0b0b0b', foreground: '#ffffff', cursor: '#1e8aff', cursorAccent: '#0b0b0b', selectionBackground: '#1e8aff66', black: '#111111', red: '#ffffff', green: '#ffffff', yellow: '#ffffff', blue: '#1e8aff', magenta: '#ffffff', cyan: '#1e8aff', white: '#ffffff', brightBlack: '#777777', brightRed: '#ffffff', brightGreen: '#ffffff', brightYellow: '#ffffff', brightBlue: '#63aaff', brightMagenta: '#ffffff', brightCyan: '#63aaff', brightWhite: '#ffffff' };
}
function applyTheme(name) {
  const theme = themeNames.has(name) ? name : 'dark';
  document.documentElement.dataset.theme = theme;
  const cycleLabel = $('#themeCycleLabel'); if (cycleLabel) cycleLabel.textContent = `Тема · ${themeLabels[theme]}`;
  try { localStorage.setItem('servlab-theme', theme); } catch (_) {}
  if (API.SetAppTheme) Promise.resolve(API.SetAppTheme(theme)).catch(() => {});
  for (const session of sessions.values()) if (session.terminal) session.terminal.options.theme = terminalTheme();
}

const mockHosts = [
  { id: 'demo-1', name: 'Production API', address: 'api-01.servlab.dev', port: 22, username: 'deploy', group: 'Production', color: 'blue', authType: 'key' },
  { id: 'demo-2', name: 'Staging · EU', address: '10.14.2.18', port: 22, username: 'ubuntu', group: 'Staging', color: 'green', authType: 'password' },
  { id: 'demo-3', name: 'Build node', address: 'build-04.internal', port: 2222, username: 'ci-runner', group: 'Infrastructure', color: 'orange', authType: 'key' },
];

const Mock = {
  DefaultVaultPath: () => '/home/you/.config/ServLab/SFClient/vault.sfv',
  SetAppTheme: () => {},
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
    { name: '..', type: 'directory', size: 0, mode: 493, permissions: 'drwxr-xr-x', modified: '' },
    { name: 'app', type: 'directory', size: 0, mode: 493, permissions: 'drwxr-xr-x', modified: '' },
    { name: 'logs', type: 'directory', size: 0, mode: 493, permissions: 'drwxr-xr-x', modified: '' },
    { name: 'deploy.sh', type: 'file', size: 1820, mode: 420, permissions: '-rw-r--r--', modified: '2026-12-11T14:20:00Z' },
    { name: '.env', type: 'file', size: 243, mode: 384, permissions: '-rw-------', modified: '2026-12-10T08:12:00Z' },
  ],
  SFTPDownload: () => btoa('Demo file from ServLab SFClient\n'), SFTPUpload: () => {}, SFTPDelete: () => {}, SFTPChmod: () => {},
  SFTPDownloadDirectory: () => '',
  SFTPMkdirAll: () => {},
  SFTPUploadStart: (_host, _path, total) => { const id = `demo-upload-${Date.now()}`; mockUploads.set(id, { total, written: 0 }); return id; },
  SFTPUploadChunk: (id, encoded) => { const t = mockUploads.get(id); t.written += atob(encoded).length; return t.written; },
  SFTPUploadFinish: (id) => { mockUploads.delete(id); }, SFTPUploadCancel: (id) => { mockUploads.delete(id); },
  OpenSFTPFileWithOS: () => '/tmp/ServLab-demo-file.txt',
  ListKeyPairs: () => mockKeyPairs.map(({ id, name, algorithm, comment, createdAt }) => ({ id, name, algorithm, comment, fingerprint: 'SHA256:demo', createdAt })),
  GetKeyPair: (id) => ({ ...mockKeyPairs.find((pair) => pair.id === id) }),
  SaveKeyPair: (pair) => { const saved = { ...pair, id: pair.id || `demo-key-${Date.now()}`, createdAt: pair.createdAt || new Date().toISOString() }; mockKeyPairs.push(saved); return { id: saved.id, name: saved.name, algorithm: saved.algorithm, comment: saved.comment, fingerprint: 'SHA256:demo', createdAt: saved.createdAt }; },
  DeleteKeyPair: (id) => { const i = mockKeyPairs.findIndex((pair) => pair.id === id); if (i >= 0) mockKeyPairs.splice(i, 1); },
  GenerateSSHKeyPair: (algorithm, passphrase, comment) => ({ privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\\nDemo ${algorithm} private key\\n-----END OPENSSH PRIVATE KEY-----\\n`, publicKey: `${algorithm === 'rsa' ? 'ssh-rsa' : 'ssh-ed25519'} AAAADEMOservlab ${comment}\\n` }),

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
async function loadKeyManager() {
  const list = $('#keyManagerList');
  try {
    const pairs = await API.ListKeyPairs() || [];
    $('#keyCount').textContent = String(pairs.length);
    list.innerHTML = pairs.length ? pairs.map((pair) => `<article class="key-card"><div class="key-card-main"><div class="key-card-icon">⚿</div><div class="key-card-info"><strong>${escapeHTML(pair.name)}</strong><span>${escapeHTML(pair.algorithm)}${pair.comment ? ` · ${escapeHTML(pair.comment)}` : ''}</span><code>${escapeHTML(pair.fingerprint || 'Fingerprint недоступен')}</code></div></div><div class="key-card-actions"><button class="button button-quiet" data-key-details="${escapeHTML(pair.id)}">Открыть</button><button class="button button-quiet" data-key-delete="${escapeHTML(pair.id)}">Удалить</button></div></article>`).join('') : '<div class="key-empty"><strong>Ключей пока нет</strong><span>Создай пару — приватная часть будет сохранена в зашифрованном хранилище.</span></div>';
  } catch (err) {
    $('#keyCount').textContent = '0';
    list.innerHTML = `<div class="key-empty">${escapeHTML(errText(err))}</div>`;
  }
}
async function openManagedKey(id) {
  try {
    const pair = await API.GetKeyPair(id);
    $('#keyDetailsTitle').textContent = pair.name;
    $('#keyDetailsMeta').textContent = `${pair.algorithm} · создан ${new Date(pair.createdAt).toLocaleString()}`;
    $('#keyDetailsPrivate').value = pair.privateKey;
    $('#keyDetailsPublic').value = pair.publicKey;
    managedKeyDetail = pair;
    openModal('keyDetailsModal');
  } catch (err) { showToast(errText(err), 'error'); }
}
let managedKeyDetail = null;
$('#keyManagerGenerate').addEventListener('click', () => {
  keygenOrigin = 'manager'; resetKeygenDialog(); openModal('keygenModal');
});
$('#keyManagerList').addEventListener('click', (e) => {
  const details = e.target.closest('[data-key-details]'), remove = e.target.closest('[data-key-delete]');
  if (details) openManagedKey(details.dataset.keyDetails);
  if (remove) {
    const id = remove.dataset.keyDelete;
    showToast('Удалить эту пару ключей из зашифрованного хранилища?', 'confirm', [
      { label: 'Удалить', primary: true, run: async () => { try { await API.DeleteKeyPair(id); await loadKeyManager(); showToast('Ключ удалён.'); } catch (err) { showToast(errText(err), 'error'); } } },
      { label: 'Отмена' },
    ]);
  }
});
function resetKeygenDialog() {
  $('#keygenError').textContent = ''; $('#keygenControls').hidden = false; $('#keygenResult').hidden = true;
  $('#keygenName').value = ''; $('#keygenPassphrase').value = ''; $('#keygenComment').value = 'ServLab SFClient';
  $('#keygenSaveManager').disabled = false; $('#keygenSaveManager').textContent = 'Сохранить в менеджер';
  $('#keygenSaveManager').hidden = false; $('#keygenUse').hidden = keygenOrigin !== 'host';
  generatedKeyPair = null;
}
let keygenOrigin = 'host';
let generatedKeyPair = null;
$('#keygenOpen').addEventListener('click', () => {
  keygenOrigin = 'host'; resetKeygenDialog(); openModal('keygenModal');
});
$('#keygenGenerate').addEventListener('click', async () => {
  $('#keygenError').textContent = ''; $('#keygenControls').hidden = false; $('#keygenResult').hidden = true;
  generatedKeyPair = null; openModal('keygenModal');
});
$('#keygenGenerate').addEventListener('click', async () => {
  const button = $('#keygenGenerate'); button.disabled = true; $('#keygenError').textContent = '';
  try {
    const name = $('#keygenName').value.trim() || (keygenOrigin === 'host' ? `${$('#hostName').value.trim() || 'ssh'}-key` : '');
    if (!name) throw new Error('Укажи имя ключа.');
    $('#keygenName').value = name;
    const algorithm = $('#keygenAlgorithm').value;
    const passphrase = $('#keygenPassphrase').value;
    const comment = $('#keygenComment').value.trim();
    const generated = await API.GenerateSSHKeyPair(algorithm, passphrase, comment);
    generatedKeyPair = { ...generated, name, algorithm, comment, passphrase };
    $('#generatedPrivateKey').value = generatedKeyPair.privateKey;
    $('#generatedPublicKey').value = generatedKeyPair.publicKey;
    $('#keygenSaveManager').hidden = false;
    $('#keygenUse').hidden = keygenOrigin !== 'host';
    $('#keygenControls').hidden = true; $('#keygenResult').hidden = false;
  } catch (err) { $('#keygenError').textContent = errText(err); }
  finally { button.disabled = false; }
});
function downloadTextFile(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('#keygenPrivateDownload').addEventListener('click', () => { if (generatedKeyPair) downloadTextFile($('#keygenAlgorithm').value === 'rsa' ? 'id_rsa' : 'id_ed25519', generatedKeyPair.privateKey); });
$('#keygenPublicDownload').addEventListener('click', () => { if (generatedKeyPair) downloadTextFile(`${$('#keygenAlgorithm').value === 'rsa' ? 'id_rsa' : 'id_ed25519'}.pub`, generatedKeyPair.publicKey); });
$('#keygenSaveManager').addEventListener('click', async () => {
  if (!generatedKeyPair) return;
  const button = $('#keygenSaveManager'); button.disabled = true;
  try {
    const info = await API.SaveKeyPair(generatedKeyPair);
    generatedKeyPair.id = info.id;
    button.textContent = 'Сохранено в менеджер';
    await loadKeyManager();
    showToast(`Ключ «${generatedKeyPair.name}» сохранён в зашифрованном хранилище.`);
    if (keygenOrigin === 'manager') closeModal('keygenModal');
  } catch (err) { showToast(errText(err), 'error'); button.disabled = false; }
});
$('#keygenUse').addEventListener('click', () => {
  if (!generatedKeyPair) return;
  $('#hostPrivateKey').value = generatedKeyPair.privateKey;
  $('#hostKeyPassphrase').value = $('#keygenPassphrase').value;
  currentAuth = 'key'; $$('.auth-tab').forEach((x) => x.classList.toggle('active', x.dataset.auth === 'key'));
  $('#passwordFields').hidden = true; $('#keyFields').hidden = false;
  closeModal('keygenModal'); showToast('Приватный ключ перенесён в параметры хоста.');
});
function managedKeyFilename(suffix = '') {
  const safe = String(managedKeyDetail?.name || 'ssh-key').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'ssh-key';
  return `${safe}${suffix}`;
}
$('#keyCopyPrivate').addEventListener('click', async () => { try { await writeClipboardText($('#keyDetailsPrivate').value); showToast('Приватный ключ скопирован.'); } catch (err) { showToast(errText(err), 'error'); } });
$('#keyCopyPublic').addEventListener('click', async () => { try { await writeClipboardText($('#keyDetailsPublic').value); showToast('Публичный ключ скопирован.'); } catch (err) { showToast(errText(err), 'error'); } });
$('#keyDownloadPrivate').addEventListener('click', () => { if (managedKeyDetail) downloadTextFile(managedKeyFilename(), managedKeyDetail.privateKey); });
$('#keyDownloadPublic').addEventListener('click', () => { if (managedKeyDetail) downloadTextFile(managedKeyFilename('.pub'), managedKeyDetail.publicKey); });
$('#keyDetailsUse').addEventListener('click', async () => {
  if (!managedKeyDetail) return;
  const pair = managedKeyDetail;
  closeModal('keyDetailsModal');
  await showHostForm();
  $('#hostName').value = pair.name;
  $('#hostPrivateKey').value = pair.privateKey;
  $('#hostKeyPassphrase').value = pair.passphrase || '';
  currentAuth = 'key';
  $$('.auth-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.auth === 'key'));
  $('#passwordFields').hidden = true; $('#keyFields').hidden = false;
});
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
  else if (sftp) openSftp(sftp.dataset.sftp, 'hosts');
  else if (del) deleteHost(del.dataset.delete);
  else if (pick) { closeModal('connectModal'); if (hostPickerPurpose === 'sftp') openSftp(pick.dataset.openHost, 'hosts'); else connectHost(pick.dataset.openHost); }
});
$('#searchInput').addEventListener('input', renderHosts);
$('#filterAll').addEventListener('click', () => { $('#searchInput').value = ''; renderHosts(); });
$$('.nav-item').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.view === 'sftp') {
    if (currentSftpHost) openSftp(currentSftpHost.id, activeSessionId && sessions.get(activeSessionId)?.host.id === currentSftpHost.id ? 'terminal' : 'hosts'); else showHostPicker('sftp');
  } else if (b.dataset.view === 'keys') { switchView('keys'); loadKeyManager(); }
  else switchView(b.dataset.view);
}));
function switchView(name) {
  const showingHosts = name === 'hosts', terminal = name === 'terminal', sftp = name === 'sftp', keys = name === 'keys';
  $('#hostsView').hidden = !showingHosts; $('#terminalView').hidden = !terminal; $('#sftpView').hidden = !sftp; $('#keysView').hidden = !keys;
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $('#crumbCurrent').textContent = terminal ? 'Терминал' : sftp ? 'SFTP' : keys ? 'Менеджер ключей' : 'Хосты';
}
function showHostPicker(purpose = 'ssh') {
  hostPickerPurpose = purpose;
  $('#connectModalTitle').textContent = purpose === 'sftp' ? 'Выбери SFTP-хост' : 'Новое SSH-подключение';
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
    theme: terminalTheme(),
  });
  const fitAddon = new FitAddonCtor();
  terminal.loadAddon(fitAddon); terminal.open(pane);
  session.pane = pane; session.terminal = terminal; session.fitAddon = fitAddon; session.inputQueue = ''; session.inputTimer = null; session.mockCommand = '';
  terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown' || !(event.ctrlKey || event.metaKey) || !event.shiftKey) return true;
    const key = event.key.toLowerCase();
    if (key === 'c') {
      event.preventDefault();
      const selected = terminal.getSelection();
      if (selected) writeClipboardText(selected).catch((err) => showToast(errText(err), 'error'));
      return false;
    }
    if (key === 'v') {
      event.preventDefault();
      readClipboardText().then((text) => { if (text) queueTerminalInput(session, text); }).catch((err) => showToast(errText(err), 'error'));
      return false;
    }
    return true;
  });
  terminal.onData((data) => queueTerminalInput(session, data));
  terminal.onResize(({ cols, rows }) => { Promise.resolve(API.ResizeTerminal(session.id, cols, rows)).catch(() => {}); });
  setTimeout(() => fitTerminal(session), 0);
}
function fitTerminal(session) {
  if (!session?.fitAddon || !session.pane?.isConnected || session.pane.offsetParent === null) return;
  try { session.fitAddon.fit(); } catch (_) {}
}
async function writeClipboardText(text) {
  if (Runtime?.ClipboardSetText) return Runtime.ClipboardSetText(text);
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  throw new Error('Буфер обмена недоступен');
}
async function readClipboardText() {
  if (Runtime?.ClipboardGetText) return Runtime.ClipboardGetText();
  if (navigator.clipboard?.readText) return navigator.clipboard.readText();
  throw new Error('Буфер обмена недоступен');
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
$('#termSftp').addEventListener('click', () => { const session = sessions.get(activeSessionId); if (session) openSftp(session.host.id, 'terminal'); });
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
async function openSftp(id, returnView) {
  currentSftpHost = hosts.find((x) => x.id === id); if (!currentSftpHost) return;
  sftpReturnView = returnView || (activeSessionId && sessions.get(activeSessionId)?.host.id === id ? 'terminal' : 'hosts');
  $('#sftpHostName').textContent = `${currentSftpHost.name} · ${currentSftpHost.address}`;
  $('#sftpPath').value = '/'; $('#sftpBack').textContent = sftpReturnView === 'terminal' ? '← Терминал' : '← Хосты';
  switchView('sftp'); await loadSftp();
}
async function loadSftp() {
  const path = $('#sftpPath').value || '.'; $('#sftpFiles').innerHTML = '<div class="sftp-empty">Загрузка…</div>';
  try {
    const files = await API.SFTPList(currentSftpHost.id, path);
    $('#sftpFiles').innerHTML = files.map((f) => `<div class="sftp-row"><div class="sftp-name" data-name="${escapeHTML(f.name)}" data-type="${f.type}"><span class="file-icon">${f.type === 'directory' ? '▰' : '▧'}</span>${escapeHTML(f.name)}</div><span class="sftp-size">${f.type === 'directory' ? '—' : formatSize(f.size)}</span><button class="permission-button" data-chmod="${escapeHTML(f.name)}" data-mode="${Number(f.mode ?? 420)}" ${f.name === '..' ? 'disabled' : ''}>${escapeHTML(f.permissions || permissionsText(Number(f.mode ?? 420), f.type))}</button><span class="sftp-date">${f.modified ? new Date(f.modified).toLocaleString() : '—'}</span><div class="sftp-file-actions">${f.type === 'directory' ? (f.name === '..' ? '' : `<button data-dir-download="${escapeHTML(f.name)}" title="Скачать папку ZIP">⇩</button>`) : `<button data-file-edit="${escapeHTML(f.name)}" title="Открыть в редакторе">✎</button><button data-file-open="${escapeHTML(f.name)}" title="Открыть приложением Windows">↗</button><button data-file-download="${escapeHTML(f.name)}" title="Скачать">↓</button>`}</div></div>`).join('') || '<div class="sftp-empty">Папка пуста</div>';
    $('#sftpStatus').textContent = `${files.length} элементов · ${path}`;
  } catch (e) { $('#sftpFiles').innerHTML = `<div class="sftp-empty">${escapeHTML(errText(e))}</div>`; $('#sftpStatus').textContent = 'Не удалось прочитать каталог'; }
}
function remotePath(name) { return joinRemote($('#sftpPath').value, name); }
function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
async function downloadRemoteDirectory(name) {
  const localPath = await API.SFTPDownloadDirectory(currentSftpHost.id, remotePath(name));
  if (localPath) showToast(`Папка скачана в архив: ${localPath}`);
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
function permissionsText(mode, type = 'file') {
  const bits = [256,128,64,32,16,8,4,2,1], chars = ['r','w','x','r','w','x','r','w','x'];
  return (type === 'directory' ? 'd' : '-') + bits.map((bit, i) => mode & bit ? chars[i] : '-').join('');
}
function formatSize(n) { if (n < 1024) return `${n} Б`; if (n < 1048576) return `${(n / 1024).toFixed(1)} КБ`; return `${(n / 1048576).toFixed(1)} МБ`; }
function joinRemote(base, name) { return (base === '/' ? '' : base.replace(/\/$/, '')) + '/' + name; }
$('#sftpGo').addEventListener('click', loadSftp);
$('#sftpRefresh').addEventListener('click', loadSftp);
$('#sftpBack').addEventListener('click', () => switchView(sftpReturnView));
$('#sftpPath').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadSftp(); });
$('#sftpUp').addEventListener('click', () => { let p = $('#sftpPath').value.replace(/\/$/, ''); p = p.slice(0, p.lastIndexOf('/')) || '/'; $('#sftpPath').value = p; loadSftp(); });
$('#sftpFiles').addEventListener('click', async (e) => {
  const chmod = e.target.closest('[data-chmod]');
  const item = e.target.closest('.sftp-name');
  const edit = e.target.closest('[data-file-edit]');
  const open = e.target.closest('[data-file-open]');
  const download = e.target.closest('[data-file-download]');
  const dirDownload = e.target.closest('[data-dir-download]');
  if (chmod) { openChmod(chmod.dataset.chmod, Number(chmod.dataset.mode)); return; }
  if (edit) { await openRemoteEditor(edit.dataset.fileEdit); return; }
  if (open) { await openRemoteWithOS(open.dataset.fileOpen); return; }
  if (download) { try { await downloadRemoteFile(download.dataset.fileDownload); } catch (err) { showToast(errText(err), 'error'); } return; }
  if (dirDownload) { try { await downloadRemoteDirectory(dirDownload.dataset.dirDownload); } catch (err) { showToast(errText(err), 'error'); } return; }
  if (item) {
    const name = item.dataset.name;
    if (name === '..') { $('#sftpUp').click(); return; }
    if (item.dataset.type === 'directory') {
      const p = $('#sftpPath').value.replace(/\/$/, ''); $('#sftpPath').value = (p === '/' ? '' : p) + '/' + name; await loadSftp();
    } else await openRemoteEditor(name);
  }
});
$('#sftpUpload').addEventListener('click', () => $('#uploadFile').click());
const uploadChunkSize = 1 << 20;
const maxUploadSize = 10 * 1024 * 1024 * 1024;
function setUploadProgress(name, bytes, total, visible = true) {
  const percent = total ? Math.min(100, Math.floor(bytes * 100 / total)) : 0;
  $('#sftpProgress').hidden = !visible;
  $('#sftpProgressName').textContent = `${name} · ${formatSize(bytes)} / ${formatSize(total)}`;
  $('#sftpProgressPercent').textContent = `${percent}%`;
  $('#sftpProgressFill').style.width = `${percent}%`;
}
function ensureSFTPUploadProgressListener() {
  if (demo || !Runtime?.EventsOn || uploadProgressOff) return;
  uploadProgressOff = Runtime.EventsOn('sftp:upload-progress', (evt) => {
    if (evt?.id !== activeUploadId) return;
    setUploadProgress(evt.path.split('/').pop(), Number(evt.bytes), Number(evt.total));
  });
}
async function uploadOneFile(file, destination, relativePath = '') {
  if (file.size > maxUploadSize) throw new Error(`${file.name}: лимит загрузки 10 ГБ`);
  const remote = joinRemote(destination || '/', relativePath || file.name);
  ensureSFTPUploadProgressListener();
  const transferId = await API.SFTPUploadStart(currentSftpHost.id, remote, file.size);
  activeUploadId = transferId;
  setUploadProgress(file.name, 0, file.size);
  try {
    for (let offset = 0; offset < file.size; offset += uploadChunkSize) {
      if (cancelUploadRequested) throw new Error('Загрузка отменена');
      const chunk = new Uint8Array(await file.slice(offset, Math.min(offset + uploadChunkSize, file.size)).arrayBuffer());
      const written = await API.SFTPUploadChunk(transferId, bytesToBase64(chunk));
      setUploadProgress(file.name, Number(written), file.size);
    }
    if (cancelUploadRequested) throw new Error('Загрузка отменена');
    await API.SFTPUploadFinish(transferId);
    setUploadProgress(file.name, file.size, file.size);
  } catch (e) {
    try { await API.SFTPUploadCancel(transferId); } catch (_) {}
    throw e;
  } finally { activeUploadId = null; }
}
async function readDroppedEntry(entry, parentPath, files, directories) {
  const relativePath = parentPath ? `${parentPath}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    files.push({ file, relativePath });
    return;
  }
  if (!entry.isDirectory) return;
  directories.add(relativePath);
  const reader = entry.createReader();
  let children;
  do {
    children = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    for (const child of children) await readDroppedEntry(child, relativePath, files, directories);
  } while (children.length);
}
async function droppedItemsToUpload(dataTransfer) {
  const files = [], directories = new Set();
  for (const item of [...(dataTransfer.items || [])]) {
    if (item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry) await readDroppedEntry(entry, '', files, directories);
    else {
      const file = item.getAsFile?.();
      if (file) files.push({ file, relativePath: file.name });
    }
  }
  if (!files.length && !directories.size) {
    for (const file of [...(dataTransfer.files || [])]) files.push({ file, relativePath: file.webkitRelativePath || file.name });
  }
  return { files, directories: [...directories] };
}
async function uploadFiles(inputFiles, destination = $('#sftpPath').value, inputDirectories = []) {
  if (!currentSftpHost || !inputFiles.length && !inputDirectories.length) return;
  const files = inputFiles.map((item) => item?.file ? item : { file: item, relativePath: item.webkitRelativePath || '' });
  const directories = new Set(inputDirectories);
  for (const { relativePath } of files) {
    const parts = relativePath.split('/').filter(Boolean);
    parts.pop();
    for (let i = 1; i <= parts.length; i++) directories.add(parts.slice(0, i).join('/'));
  }
  cancelUploadRequested = false; $('#sftpCancelUpload').disabled = false;
  let uploaded = 0, cancelled = false; const errors = [];
  try {
    for (const path of [...directories].sort((a, b) => a.split('/').length - b.split('/').length)) {
      await API.SFTPMkdirAll(currentSftpHost.id, joinRemote(destination || '/', path));
    }
    for (const { file, relativePath } of files) {
      try { await uploadOneFile(file, destination, relativePath); uploaded++; }
      catch (err) { if (cancelUploadRequested) { cancelled = true; break; } errors.push(errText(err)); }
    }
  } catch (err) { errors.push(errText(err)); }
  await loadSftp();
  if (uploaded) showToast(`Загружено файлов: ${uploaded}`);
  if (cancelled) showToast('Загрузка отменена; незавершённый файл удалён.');
  errors.forEach((message) => showToast(message, 'error'));
  if (activeUploadId === null) {
    $('#sftpCancelUpload').disabled = true;
    setTimeout(() => { if (!activeUploadId) $('#sftpProgress').hidden = true; }, 1200);
  }
}
$('#sftpCancelUpload').addEventListener('click', () => {
  cancelUploadRequested = true; $('#sftpCancelUpload').disabled = true;
  $('#sftpProgressName').textContent = 'Останавливаем загрузку…';
});
$('#uploadFile').addEventListener('change', async (e) => {
  try { await uploadFiles([...e.target.files]); }
  finally { e.target.value = ''; }
});
function sftpDropPath(target) {
  const directory = target.closest('.sftp-name[data-type="directory"]');
  if (!directory || directory.dataset.name === '..') return $('#sftpPath').value || '/';
  return joinRemote($('#sftpPath').value, directory.dataset.name);
}
function openChmod(name, mode) {
  chmodTarget = { hostId: currentSftpHost.id, remote: remotePath(name) };
  $('#chmodPath').textContent = `${currentSftpHost.address}:${chmodTarget.remote}`;
  $('#chmodError').textContent = '';
  $$('[data-perm-bit]').forEach((input) => { input.checked = (mode & Number(input.dataset.permBit)) !== 0; });
  openModal('chmodModal');
}
$('#chmodSave').addEventListener('click', async () => {
  if (!chmodTarget) return;
  const mode = $$('[data-perm-bit]').filter((input) => input.checked).reduce((sum, input) => sum + Number(input.dataset.permBit), 0);
  const button = $('#chmodSave'); button.disabled = true;
  try {
    await API.SFTPChmod(chmodTarget.hostId, chmodTarget.remote, mode);
    closeModal('chmodModal'); showToast(`Права установлены: ${permissionsText(mode)}`); await loadSftp();
  } catch (e) { $('#chmodError').textContent = errText(e); }
  finally { button.disabled = false; }
});
const sftpModalElement = $('#sftpView');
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
  try {
    const dropped = await droppedItemsToUpload(e.dataTransfer);
    await uploadFiles(dropped.files, destination, dropped.directories);
  } catch (err) { showToast(errText(err), 'error'); }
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
$('#themeCycle').addEventListener('click', () => {
  const active = document.documentElement.dataset.theme || 'dark';
  applyTheme(themeOrder[(themeOrder.indexOf(active) + 1) % themeOrder.length]);
});
let savedTheme = 'dark';
try { savedTheme = localStorage.getItem('servlab-theme') || 'dark'; } catch (_) {}
applyTheme(savedTheme);
ensureSSHListeners();
initVault();
