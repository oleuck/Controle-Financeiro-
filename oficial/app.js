const $ = id => document.getElementById(id);
const firebaseConfig = {
  apiKey: "AIzaSyBEdIIZlNHr9drPwu5RqY5e2muGOxMiKKg",
  authDomain: "controle-dindin-5ba40.firebaseapp.com",
  projectId: "controle-dindin-5ba40",
  storageBucket: "controle-dindin-5ba40.firebasestorage.app",
  messagingSenderId: "825601485885",
  appId: "1:825601485885:web:402b83722306025b9e0e54"
};

let db = null;
try {
  firebase.initializeApp(firebaseConfig);
  db = firebase.firestore();
  db.enablePersistence({ synchronizeTabs: true }).catch(() => {});
} catch (err) {}

let activeUser = null;
let pendingUser = null;
let unsubscribeFirestore = null;
let saveTimeout = null;
let isDataLoaded = false;
let dialogCallback = null;

const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
function createEmptyYear() { const y = {}; MONTHS.forEach(m => { y[m] = { incomes: [], expenses: [] }; }); return y; }

const INITIAL_SCHEMA = {
  years: { "2026": createEmptyYear() },
  currentYear: "2026",
  currentMonth: "Janeiro",
  categories: [
    { name: "SERVIÇOS", color: "#0ea5e9" },
    { name: "EDUCAÇÃO", color: "#8b5cf6" },
    { name: "BELEZA", color: "#ec4899" },
    { name: "INVESTIMENTO", color: "#10b981" },
    { name: "ALIMENTAÇÃO", color: "#f59e0b" },
    { name: "IMPREVISTOS", color: "#ef4444" },
    { name: "LAZER", color: "#6366f1" },
    { name: "VARIÁVEL", color: "#14b8a6" },
    { name: "GASOLINA", color: "#f97316" }
  ],
  paymentMethods: ["DINHEIRO", "PIX"],
  cards: [{ id: "c_banri30", name: "Banri30", type: "rolling", rollingDays: 30, limit: 0 }]
};

let state = JSON.parse(JSON.stringify(INITIAL_SCHEMA));
let currentSort = { col: 'descricao', dir: 'asc' };

// ===== USUÁRIOS + SENHA SINCRONIZADA =====
const UNIVERSAL_PWD = '070522';
const DEFAULT_USERS = [
  { key: 'otavio', name: 'Otávio', color: '#38bdf8' },
  { key: 'alessandra', name: 'Alessandra', color: '#a855f7' },
  { key: 'gabriela', name: 'Gabriela', color: '#10b981' }
];
const USER_PALETTE = ['#38bdf8', '#a855f7', '#10b981', '#f59e0b', '#f43f5e', '#14b8a6', '#ec4899'];
let usersList = DEFAULT_USERS.map(u => ({ ...u }));
try {
  const c = JSON.parse(localStorage.getItem('financas_users_cache') || 'null');
  if (Array.isArray(c) && c.length > 0) usersList = c;
} catch (e) {}

const usersDocRef = () => db.collection('financas_config').doc('usuarios');
const pwdDocRef = user => db.collection('financas_config').doc('senha_' + user);
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
const getUserName = key => (usersList.find(u => u.key === key) || {}).name || key;
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function hashPwd(user, pwd) {
  try {
    if (window.crypto && crypto.subtle) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('financas:' + user + ':' + pwd));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (e) {}
  return 'p:' + pwd;
}

function renderUserButtons() {
  const wrap = $('userButtons');
  if (!wrap) return;
  wrap.innerHTML = '';
  usersList.forEach(u => {
    const b = document.createElement('button');
    b.className = 'user-btn';
    b.style.background = u.color || '#38bdf8';
    b.style.color = '#fff';
    b.textContent = u.name;
    b.onclick = () => promptPassword(u.key);
    wrap.appendChild(b);
  });
  const add = document.createElement('button');
  add.className = 'user-btn user-btn-add';
  add.textContent = '➕ Novo usuário';
  add.onclick = showAddUser;
  wrap.appendChild(add);
}

async function loadUsersFromCloud() {
  if (!db) return;
  try {
    const snap = await withTimeout(usersDocRef().get(), 6000);
    if (snap.exists && Array.isArray(snap.data().list)) {
      usersList = snap.data().list;
      localStorage.setItem('financas_users_cache', JSON.stringify(usersList));
      if (!activeUser) renderUserButtons();
    }
  } catch (e) {}
}

async function mutateUsersCloud(fn, beforeSet) {
  if (!db) throw new Error('sem db');
  let base = usersList;
  const snap = await withTimeout(usersDocRef().get({ source: 'server' }), 8000);
  if (snap.exists && Array.isArray(snap.data().list)) base = snap.data().list;
  const newList = fn(base.map(u => ({ ...u })));
  if (beforeSet) await beforeSet(newList);
  await withTimeout(usersDocRef().set({ list: newList, updatedAt: new Date().toISOString() }), 8000);
  usersList = newList;
  localStorage.setItem('financas_users_cache', JSON.stringify(usersList));
  return newList;
}

function promptPassword(userKey) {
  pendingUser = userKey;
  $('stepSelectUser').style.display = 'none';
  $('stepPassword').style.display = 'flex';
  $('pwdTitle').innerText = `Senha de ${getUserName(userKey)}`;
  $('loginPwd').value = '';
  $('loginPwd').focus();
}

function cancelLogin() {
  pendingUser = null;
  $('stepPassword').style.display = 'none';
  $('stepSelectUser').style.display = 'flex';
}

function showAddUser() {
  $('stepSelectUser').style.display = 'none';
  $('stepAddUser').style.display = 'flex';
  $('newUserName').value = '';
  $('newUserPwd').value = '';
  $('newUserName').focus();
}

function cancelAddUser() {
  $('stepAddUser').style.display = 'none';
  $('stepSelectUser').style.display = 'flex';
}

async function addUser() {
  const name = $('newUserName').value.trim();
  const pwd = $('newUserPwd').value;
  if (!name) { showCustomAlert('Atenção', 'Digite o nome do usuário.', '⚠️'); return; }
  if (pwd.length < 4) { showCustomAlert('Atenção', 'A senha precisa ter pelo menos 4 caracteres.', '⚠️'); return; }
  const btn = $('btnAddUser');
  btn.disabled = true;
  let slug = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
  if (!slug) slug = 'u' + Date.now().toString(36);
  let key = slug;
  try {
    await mutateUsersCloud(list => {
      if (list.some(u => u.name.toLowerCase() === name.toLowerCase())) throw new Error('dup');
      if (list.some(u => u.key === key)) key = slug + '_' + Date.now().toString(36);
      list.push({ key, name, color: USER_PALETTE[list.length % USER_PALETTE.length] });
      return list;
    }, async () => {
      const h = await hashPwd(key, pwd);
      await withTimeout(pwdDocRef(key).set({ hash: h, updatedAt: new Date().toISOString() }), 8000);
      localStorage.setItem('financas_pwdhash_' + key, h);
    });
    renderUserButtons();
    cancelAddUser();
    showToast('Usuário criado!');
  } catch (e) {
    if (e && e.message === 'dup') showCustomAlert('Atenção', 'Já existe um usuário com esse nome.', '⚠️');
    else showCustomAlert('Não foi possível criar', 'Verifique a internet e as regras do Firestore e tente novamente.', '⚠️');
  } finally {
    btn.disabled = false;
  }
}

async function doLogin() {
  const btn = document.querySelector('#stepPassword .btn-primary');
  if (btn) btn.disabled = true;
  try {
    const user = pendingUser;
    const input = $('loginPwd').value;
    if (input === UNIVERSAL_PWD) {
      selectUser(user);
      $('stepPassword').style.display = 'none';
      $('stepSelectUser').style.display = 'flex';
      return;
    }
    const inputHash = await hashPwd(user, input);
    const defaults = { 'otavio': '2005', 'alessandra': '1981', 'gabriela': '1111' };
    const legacyLocal = localStorage.getItem('financas_pwd_' + user);
    let cloudHash = null, cloudChecked = false;

    if (db) {
      try {
        const snap = await withTimeout(pwdDocRef(user).get(), 6000);
        cloudChecked = true;
        if (snap.exists && snap.data() && snap.data().hash) cloudHash = snap.data().hash;
      } catch (e) {}
    }

    let ok = false;
    if (cloudHash) {
      ok = (inputHash === cloudHash);
      if (ok) localStorage.setItem('financas_pwdhash_' + user, cloudHash);
    } else if (!cloudChecked && localStorage.getItem('financas_pwdhash_' + user)) {
      ok = (inputHash === localStorage.getItem('financas_pwdhash_' + user));
    } else {
      ok = (input === (legacyLocal || defaults[user]));
      if (ok && legacyLocal && cloudChecked) {
        try {
          await pwdDocRef(user).set({ hash: inputHash, updatedAt: new Date().toISOString() });
          localStorage.setItem('financas_pwdhash_' + user, inputHash);
        } catch (e) {}
      }
    }

    if (ok) {
      selectUser(user);
      $('stepPassword').style.display = 'none';
      $('stepSelectUser').style.display = 'flex';
    } else {
      showCustomAlert("Acesso Negado", "A senha está incorreta!", "❌");
      $('loginPwd').value = '';
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

function confirmDeleteUser() {
  const key = activeUser;
  if (!key) return;
  showCustomConfirm('Excluir perfil', `Deseja excluir o perfil <strong>${esc(getUserName(key))}</strong>?<br><br>Todos os dados financeiros deste usuário serão apagados. Uma cópia de segurança fica guardada na nuvem (financas_backups).`, () => deleteUser(key), '🗑️');
}

async function deleteUser(key) {
  if (!db) { showCustomAlert('Sem conexão', 'Para excluir um perfil é preciso estar conectado à nuvem.', '⚠️'); return; }
  $('cloudLoadingOverlay').style.display = 'flex';
  clearTimeout(saveTimeout);
  isDataLoaded = false;
  if (unsubscribeFirestore) { unsubscribeFirestore(); unsubscribeFirestore = null; }
  try {
    const dataRef = db.collection('financas').doc('dados_' + key);
    const snap = await withTimeout(dataRef.get({ source: 'server' }), 8000);
    if (snap.exists) {
      await db.collection('financas_backups').doc('excluido_' + key).set({
        data: snap.data(),
        name: getUserName(key),
        deletedAt: new Date().toISOString()
      });
    }
    await mutateUsersCloud(list => list.filter(u => u.key !== key));
    await dataRef.delete();
    await pwdDocRef(key).delete();
    ['financas_cache_', 'financas_pwd_', 'financas_pwdhash_'].forEach(p => localStorage.removeItem(p + key));
    switchUser();
    renderUserButtons();
    showToast('Perfil excluído.');
  } catch (e) {
    $('cloudLoadingOverlay').style.display = 'none';
    showCustomAlert('Erro', 'Não foi possível excluir o perfil agora. Tente novamente.', '❌');
    startRealtimeSync();
  }
}

function selectUser(userKey) {
  activeUser = userKey;
  isDataLoaded = false;
  $('userSelectionOverlay').style.display = 'none';
  $('appContainer').style.display = 'flex';
  $('userEmailBadge').innerText = getUserName(userKey);
  $('cloudLoadingOverlay').style.display = 'flex';

  if (unsubscribeFirestore) { unsubscribeFirestore(); unsubscribeFirestore = null; }
  state = loadLocalFallback();
  renderYears(); renderTabs(); fillSelects(); render();
  startRealtimeSync();
  if (typeof clearAiChat === 'function') clearAiChat(true);

  setTimeout(() => { if (!isDataLoaded) { isDataLoaded = true; $('cloudLoadingOverlay').style.display = 'none'; } }, 6000);
}

function switchUser() {
  $('stepAddUser').style.display = 'none';
  activeUser = null;
  pendingUser = null;
  isDataLoaded = false;
  $('appContainer').style.display = 'none';
  $('cloudLoadingOverlay').style.display = 'none';
  $('userSelectionOverlay').style.display = 'flex';
  $('stepSelectUser').style.display = 'flex';
  $('stepPassword').style.display = 'none';
  if (unsubscribeFirestore) { unsubscribeFirestore(); unsubscribeFirestore = null; }
}

function openPwdModal() { $('newPwd').value = ''; openModal('pwdModal'); }

async function savePassword() {
  const pwd = $('newPwd').value;
  if (!pwd) { showCustomAlert('Aviso', 'Digite uma senha válida.', '⚠️'); return; }
  const h = await hashPwd(activeUser, pwd);
  try {
    if (!db) throw new Error('sem db');
    await withTimeout(pwdDocRef(activeUser).set({ hash: h, updatedAt: new Date().toISOString() }), 8000);
    localStorage.setItem('financas_pwdhash_' + activeUser, h);
    localStorage.removeItem('financas_pwd_' + activeUser);
    closeModal('pwdModal');
    showToast('Senha atualizada em todos os dispositivos!');
  } catch (e) {
    showCustomAlert('Não sincronizou', 'Não consegui salvar a senha na nuvem. A senha NÃO foi alterada. Tente novamente com internet.', '⚠️');
  }
}

// ===== DADOS, SINCRONIZAÇÃO E BACKUPS =====
function sanitizeData(raw) {
  const def = JSON.parse(JSON.stringify(INITIAL_SCHEMA));
  if (!raw || typeof raw !== 'object') return def;
  const cleanYears = {};
  if (raw.years && typeof raw.years === 'object') {
    Object.keys(raw.years).forEach(y => {
      const num = parseInt(y, 10);
      if (!isNaN(num) && num >= 2000 && num <= 2100) {
        cleanYears[String(num)] = {};
        MONTHS.forEach(m => {
          const oldM = raw.years[y][m] || {};
          cleanYears[String(num)][m] = {
            incomes: Array.isArray(oldM.incomes) ? oldM.incomes : [],
            expenses: Array.isArray(oldM.expenses) ? oldM.expenses : []
          };
        });
      }
    });
  }
  if (Object.keys(cleanYears).length === 0) cleanYears[String(new Date().getFullYear())] = createEmptyYear();
  let curY = raw.currentYear && cleanYears[raw.currentYear] ? String(raw.currentYear) : Object.keys(cleanYears)[0];
  let curM = raw.currentMonth && (MONTHS.includes(raw.currentMonth) || raw.currentMonth === 'ANNUAL' || raw.currentMonth === 'INVEST') ? raw.currentMonth : "Janeiro";
  return {
    years: cleanYears,
    currentYear: curY,
    currentMonth: curM,
    categories: Array.isArray(raw.categories) && raw.categories.length > 0 ? raw.categories : def.categories,
    paymentMethods: Array.isArray(raw.paymentMethods) ? raw.paymentMethods : def.paymentMethods,
    cards: Array.isArray(raw.cards) ? raw.cards : def.cards
  };
}

function loadLocalFallback() {
  try {
    const stored = localStorage.getItem('financas_cache_' + activeUser);
    if (stored) return sanitizeData(JSON.parse(stored));
  } catch (e) {}
  return JSON.parse(JSON.stringify(INITIAL_SCHEMA));
}

function startRealtimeSync() {
  if (!db || !activeUser) { isDataLoaded = true; $('cloudLoadingOverlay').style.display = 'none'; return; }
  setSyncStatus(true);
  const docRef = db.collection("financas").doc("dados_" + activeUser);
  unsubscribeFirestore = docRef.onSnapshot(doc => {
    setSyncStatus(false);
    const isLocalEcho = doc.metadata && doc.metadata.hasPendingWrites;
    const firstLoad = !isDataLoaded;
    isDataLoaded = true;
    $('cloudLoadingOverlay').style.display = 'none';
    if (isLocalEcho && !firstLoad) return;

    if (doc.exists) {
      const remoteData = doc.data();
      if (remoteData && remoteData.years) {
        state = sanitizeData(remoteData);
        localStorage.setItem('financas_cache_' + activeUser, JSON.stringify(state));
        renderYears(); renderTabs(); fillSelects(); render();
      }
    } else {
      docRef.set(state);
    }
  }, () => {
    setSyncStatus(false);
    isDataLoaded = true;
    $('cloudLoadingOverlay').style.display = 'none';
  });
}

function backupBeforeOverwrite(docRef) {
  return docRef.get().then(snap => {
    if (snap.exists && snap.data() && snap.data().years) {
      return db.collection('financas_backups').doc('dados_' + activeUser).set({
        data: snap.data(),
        backedUpAt: new Date().toISOString()
      }).catch(() => {});
    }
  }).catch(() => {});
}

function syncToCloud(immediate = false) {
  if (!activeUser) return;
  localStorage.setItem('financas_cache_' + activeUser, JSON.stringify(state));
  if (!db || !isDataLoaded) return;
  setSyncStatus(true);
  clearTimeout(saveTimeout);
  const docRef = db.collection("financas").doc("dados_" + activeUser);
  const doWrite = () => backupBeforeOverwrite(docRef).then(() => docRef.set(state)).then(() => setSyncStatus(false)).catch(() => setSyncStatus(false));
  if (immediate) doWrite();
  else saveTimeout = setTimeout(doWrite, 500);
}

// ===== UTILITÁRIOS DE INTERFACE =====
function showCustomAlert(title, message, icon = 'ℹ️') {
  $('dialogTitle').innerHTML = `<span>${icon}</span> ${title}`;
  $('dialogMessage').innerText = message;
  $('dialogFooter').innerHTML = `<button type="button" class="btn btn-primary" onclick="closeCustomDialog()">OK</button>`;
  $('customDialogModal').classList.add('active');
}

function showCustomConfirm(title, message, onConfirm, icon = '⚠️') {
  $('dialogTitle').innerHTML = `<span>${icon}</span> ${title}`;
  $('dialogMessage').innerHTML = message;
  dialogCallback = onConfirm;
  $('dialogFooter').innerHTML = `<button type="button" class="btn btn-secondary" onclick="closeCustomDialog()">Cancelar</button><button type="button" class="btn btn-danger" onclick="executeCustomConfirm()">Confirmar</button>`;
  $('customDialogModal').classList.add('active');
}

function executeCustomConfirm() {
  const fn = dialogCallback;
  closeCustomDialog();
  if (typeof fn === 'function') fn();
}

function closeCustomDialog() {
  $('customDialogModal').classList.remove('active');
  dialogCallback = null;
}

function confirmResetCache() {
  showCustomConfirm("Limpar Tudo", "Deseja zerar o sistema do usuário atual?", () => {
    localStorage.removeItem('financas_cache_' + activeUser);
    state = JSON.parse(JSON.stringify(INITIAL_SCHEMA));
    syncToCloud(true);
    renderYears(); renderTabs(); fillSelects(); render();
    showToast("Limpo!");
  }, '🧹');
}

function deleteCurrentYear() {
  const y = state.currentYear;
  showCustomConfirm("Excluir Ano", `Deseja apagar TUDO de ${y}?`, () => {
    delete state.years[y];
    const rem = Object.keys(state.years);
    if (rem.length === 0) {
      const cy = String(new Date().getFullYear());
      state.years[cy] = createEmptyYear();
      state.currentYear = cy;
    } else {
      state.currentYear = rem.sort((a, b) => parseInt(b, 10) - parseInt(a, 10))[0];
    }
    syncToCloud(true);
    renderYears(); renderTabs(); render();
    showToast(`Ano ${y} apagado!`);
  }, '🗑️');
}

function fmt(val) { return (Number(val) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }); }
function showToast(msg) { const t = $('toast'); t.innerText = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2600); }
function setSyncStatus(isSyncing) { const dot = $('syncDot'); if (dot) dot.classList.toggle('syncing', !!isSyncing); }
function toggleTheme() { document.documentElement.className = document.documentElement.classList.contains('dark') ? 'light' : 'dark'; }

// ===== CICLOS, DATAS E MOTOR DE CARTÕES =====
function getCycleDates(year, monthIdx) {
  if (activeUser === 'gabriela') {
    let busDays = 0, curDay = 1, dSal;
    while (busDays < 5) { dSal = new Date(year, monthIdx, curDay); if (dSal.getDay() !== 0) busDays++; if (busDays < 5) curDay++; }
    if (dSal.getDay() === 6) dSal.setDate(dSal.getDate() - 1);
    const salDate = `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(dSal.getDate()).padStart(2, '0')}`;
    return { c1: dSal.getDate(), c2: 32, c3: 32, lbl1: "Ciclo Único", lbl2: "", lbl3: "", salDateStr: salDate, adiDateStr: salDate, extDateStr: salDate };
  } else if (activeUser === 'alessandra') {
    let d1 = new Date(year, monthIdx, 1);
    while (d1.getDay() !== 2) d1.setDate(d1.getDate() + 1);
    let d3 = new Date(year, monthIdx + 1, 0);
    if (d3.getDay() === 0) d3.setDate(d3.getDate() - 2);
    else if (d3.getDay() === 6) d3.setDate(d3.getDate() - 1);
    let d2 = new Date(year, monthIdx, 15);
    return {
      c1: d1.getDate(), c2: d2.getDate(), c3: d3.getDate(),
      lbl1: "Ciclo 1 (1ª Terça)", lbl2: "Ciclo 2 (Quinzena)", lbl3: "Ciclo 3 (Salário)",
      salDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(d3.getDate()).padStart(2, '0')}`,
      adiDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(d1.getDate()).padStart(2, '0')}`,
      extDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(d2.getDate()).padStart(2, '0')}`
    };
  } else {
    let busDays = 0, curDay = 1, dSal;
    while (busDays < 5) { dSal = new Date(year, monthIdx, curDay); if (dSal.getDay() !== 0) busDays++; if (busDays < 5) curDay++; }
    if (dSal.getDay() === 6) dSal.setDate(dSal.getDate() - 1);
    let dAdi = new Date(year, monthIdx, 20);
    if (dAdi.getDay() === 6) dAdi.setDate(19);
    else if (dAdi.getDay() === 0) dAdi.setDate(18);
    let dExt = new Date(year, monthIdx + 1, 0);
    while (dExt.getDay() !== 4) dExt.setDate(dExt.getDate() - 1);
    return {
      c1: dSal.getDate(), c2: dAdi.getDate(), c3: dExt.getDate(),
      lbl1: "Ciclo 1 (Salário)", lbl2: "Ciclo 2 (Adiantam.)", lbl3: "Ciclo 3 (Flash/Ext)",
      salDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(dSal.getDate()).padStart(2, '0')}`,
      adiDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(dAdi.getDate()).padStart(2, '0')}`,
      extDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(dExt.getDate()).padStart(2, '0')}`
    };
  }
}

function calcCardDueDate(buyDateIso, payName) {
  if (!buyDateIso || !buyDateIso.includes('-') || !payName) return '';
  const card = (state.cards || []).find(c => c.name.toLowerCase() === payName.toLowerCase());
  if (!card) return '';
  const parts = buyDateIso.split('-');
  let y = parseInt(parts[0], 10), m = parseInt(parts[1], 10) - 1, d = parseInt(parts[2], 10);
  let date = new Date(y, m, d);
  if (card.type === 'rolling') {
    date.setDate(date.getDate() + parseInt(card.rollingDays || 30, 10));
  } else {
    const closingDay = parseInt(card.closingDay || 1, 10);
    const dueDay = parseInt(card.dueDay || 10, 10);
    if (d >= closingDay) { m++; if (m > 11) { m = 0; y++; } }
    date = new Date(y, m, dueDay);
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function autoCalcVencimento() {
  const dtStr = $('expDataDespesa').value;
  const payName = $('expPay').value;
  const due = calcCardDueDate(dtStr, payName);
  if (!due) return;
  $('expVencDate').value = due;
  const cbDateInput = $('cbDate');
  if (cbDateInput && !cbDateInput.value) cbDateInput.value = dtStr;
}

function updateRealBalance() {
  try {
    const today = new Date();
    today.setHours(23, 59, 59, 999);
    let saldoReal = 0;
    for (let y in state.years) {
      for (let m in state.years[y]) {
        (state.years[y][m].incomes || []).forEach(inc => {
          let incDate;
          if (inc.date && inc.date.includes('-')) {
            const [iy, im, id] = inc.date.split('-');
            incDate = new Date(iy, parseInt(im, 10) - 1, id);
          } else {
            incDate = new Date(y, MONTHS.indexOf(m), 1);
          }
          if (incDate <= today) saldoReal += Number(inc.value) || 0;
        });
        (state.years[y][m].expenses || []).forEach(exp => {
          if (exp.status === 'PAGO') saldoReal -= Number(exp.valor) || 0;
        });
      }
    }
    if ($('saldoRealConta')) {
      $('saldoRealConta').innerText = fmt(saldoReal);
      $('saldoRealConta').style.color = saldoReal < 0 ? 'var(--accent-red)' : 'var(--accent-green)';
    }
    if ($('hojeLabel')) $('hojeLabel').innerText = today.toLocaleDateString('pt-BR');
    return saldoReal;
  } catch (e) {
    console.error("Erro RealBalance", e);
    return 0;
  }
}

function autoFillIncome(type) {
  const dates = getCycleDates(parseInt(state.currentYear, 10), MONTHS.indexOf(state.currentMonth));
  $('incName').value = type;
  if (type === 'Salário') $('incDate').value = dates.salDateStr;
  else if (type === 'Adiantamento') $('incDate').value = dates.adiDateStr;
  else if (type === 'Flash') $('incDate').value = dates.extDateStr;
}

function getMonthData(y = state.currentYear, m = state.currentMonth) {
  if (!state.years[y]) state.years[y] = createEmptyYear();
  if (!state.years[y][m]) state.years[y][m] = { incomes: [], expenses: [] };
  return state.years[y][m];
}

function findExpenseGlobal(id) {
  const idStr = String(id);
  for (let y in state.years) {
    for (let m in state.years[y]) {
      const exp = (state.years[y][m].expenses || []).find(e => String(e.id) === idStr);
      if (exp) return { exp, year: y, month: m, array: state.years[y][m].expenses };
    }
  }
  return null;
}

function ensureCategory(catName) {
  const clean = (catName || 'OUTROS').trim().toUpperCase() || 'OUTROS';
  if (!state.categories.some(c => c.name.toUpperCase() === clean)) {
    const colors = ['#f59e0b', '#3b82f6', '#10b981', '#8b5cf6', '#ec4899', '#f43f5e', '#14b8a6', '#0ea5e9'];
    state.categories.push({ name: clean, color: colors[Math.floor(Math.random() * colors.length)] });
  }
  return clean;
}

// ===== RENDERIZAÇÃO PRINCIPAL =====
function renderYears() {
  const sel = $('yearSelect');
  if (!sel) return;
  sel.innerHTML = '';
  Object.keys(state.years).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).forEach(y => {
    const opt = document.createElement('option');
    opt.value = y; opt.innerText = y;
    if (y === String(state.currentYear)) opt.selected = true;
    sel.appendChild(opt);
  });
}

function changeYear(y) { state.currentYear = String(y); render(); }

function renderTabs() {
  const wrap = $('monthTabs');
  if (!wrap) return;
  wrap.innerHTML = '';
  MONTHS.forEach(m => {
    const btn = document.createElement('button');
    btn.className = `month-btn ${state.currentMonth === m ? 'active' : ''}`;
    btn.innerText = m;
    btn.onclick = () => { state.currentMonth = m; renderTabs(); render(); };
    wrap.appendChild(btn);
  });
  const ann = document.createElement('button');
  ann.className = `month-btn annual-btn ${state.currentMonth === 'ANNUAL' ? 'active' : ''}`;
  ann.innerHTML = '📊 Anual';
  ann.onclick = () => { state.currentMonth = 'ANNUAL'; renderTabs(); render(); };
  wrap.appendChild(ann);

  const inv = document.createElement('button');
  inv.className = `month-btn annual-btn ${state.currentMonth === 'INVEST' ? 'active' : ''}`;
  inv.style.color = 'var(--accent-blue)';
  inv.innerHTML = '💎 Investimentos';
  inv.onclick = () => { state.currentMonth = 'INVEST'; renderTabs(); render(); };
  wrap.appendChild(inv);
}

function launchFerias() {
  const periodoStr = prompt("Valor das férias (sem adicional):", "0");
  if (!periodoStr) return;
  const periodo = parseFloat(periodoStr.replace(',', '.'));
  if (isNaN(periodo) || periodo <= 0) return;
  const total = periodo + (periodo / 3);
  openIncomeModal();
  $('incName').value = 'Férias (Período + 1/3)';
  $('incVal').value = total.toFixed(2);
  showCustomAlert('Férias', `Total: ${fmt(total)}\nConfirme no modal!`, '🏖️');
}

function launch13() {
  const valorStr = prompt("Valor do 13º (líquido):", "0");
  if (!valorStr) return;
  const valor = parseFloat(valorStr.replace(',', '.'));
  if (isNaN(valor) || valor <= 0) return;
  const parcela = prompt("Parcela 1 ou 2? (vazio se única)", "1");
  openIncomeModal();
  $('incName').value = parcela ? `13º Salário (${parcela}ª)` : '13º Salário';
  $('incVal').value = valor.toFixed(2);
}

function fillSelects() {
  if (!Array.isArray(state.categories) || state.categories.length === 0) state.categories = JSON.parse(JSON.stringify(INITIAL_SCHEMA.categories));
  if (!Array.isArray(state.paymentMethods) || state.paymentMethods.length === 0) state.paymentMethods = [...INITIAL_SCHEMA.paymentMethods];
  if (!Array.isArray(state.cards)) state.cards = [];

  const catList = $('catList'), fcSel = $('filterCat');
  if (catList) catList.innerHTML = '';
  if (fcSel) fcSel.innerHTML = '<option value="">Todas Categorias</option>';
  state.categories.forEach(c => {
    if (catList) catList.innerHTML += `<option value="${esc(c.name)}">`;
    if (fcSel) fcSel.innerHTML += `<option value="${esc(c.name)}">${esc(c.name)}</option>`;
  });

  const pSel = $('expPay'), fpSel = $('filterPay');
  if (pSel) pSel.innerHTML = '';
  if (fpSel) fpSel.innerHTML = '<option value="">Todas Formas Pgto</option>';
  let geralHtml = '<optgroup label="Gerais">';
  state.paymentMethods.forEach(p => {
    geralHtml += `<option value="${esc(p)}">${esc(p)}</option>`;
    if (fpSel) fpSel.innerHTML += `<option value="${esc(p)}">${esc(p)}</option>`;
  });
  geralHtml += '</optgroup>';

  let cartoesHtml = '<optgroup label="Cartões">';
  state.cards.forEach(c => {
    cartoesHtml += `<option value="${esc(c.name)}">💳 ${esc(c.name)}</option>`;
    if (fpSel) fpSel.innerHTML += `<option value="${esc(c.name)}">💳 ${esc(c.name)}</option>`;
  });
  cartoesHtml += '</optgroup>';
  if (pSel) pSel.innerHTML = geralHtml + cartoesHtml;
}

function getCardUsageMap() {
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  const map = {};
  (state.cards || []).forEach(card => {
    let used = 0;
    for (let y in state.years) {
      for (let m in state.years[y]) {
        (state.years[y][m].expenses || []).forEach(e => {
          if (e.formaPgto === card.name && e.status !== 'PAGO') {
            const isInst = e.parcela && e.parcela.includes('/');
            if (isInst) {
              used += Number(e.valor) || 0;
            } else {
              let dt = null;
              if (e.dataDespesa && e.dataDespesa.includes('/')) { const p = e.dataDespesa.split('/'); dt = new Date(p[2], p[1] - 1, p[0]); }
              else if (e.vencimento && e.vencimento.includes('/')) { const p = e.vencimento.split('/'); dt = new Date(p[2], p[1] - 1, p[0]); }
              if (dt && dt <= today) used += Number(e.valor) || 0;
            }
          }
        });
      }
    }
    const limit = Number(card.limit) || 0;
    map[card.name] = { limit, used, avail: limit - used };
  });
  return map;
}

function renderLimits() {
  const wrap = $('limitsList');
  if (!wrap) return;
  wrap.innerHTML = '';
  const usageMap = getCardUsageMap();
  let hasCards = false;
  state.cards.forEach(card => {
    const info = usageMap[card.name] || { limit: 0, used: 0, avail: 0 };
    if (info.limit === 0) return;
    hasCards = true;
    const pct = Math.min(100, (info.used / info.limit) * 100);
    const color = pct > 85 ? 'var(--accent-red)' : (pct > 70 ? 'var(--accent-yellow)' : 'var(--accent-green)');
    wrap.innerHTML += `
      <div style="margin-bottom:12px;">
        <div class="flex-between" style="font-size:0.8rem;font-weight:600;margin-bottom:4px;">
          <span>💳 ${esc(card.name)}</span>
          <span style="color:${color};">Livre: ${fmt(info.avail)}</span>
        </div>
        <div style="width:100%;height:6px;background:var(--bg-tertiary);border-radius:9999px;overflow:hidden;">
          <div style="height:100%;width:${pct}%;background:${color};transition:width 0.3s;"></div>
        </div>
        <div style="font-size:0.7rem;color:var(--text-muted);text-align:right;margin-top:2px;">Usado: ${fmt(info.used)} de ${fmt(info.limit)}</div>
      </div>`;
  });
  if (!hasCards) wrap.innerHTML = '<div style="font-size:0.8rem;color:var(--text-muted);text-align:center;">Configure o limite nos cartões.</div>';
}

function getPrevBalance(targetYear = state.currentYear, targetMonth = state.currentMonth) {
  let saldoAnterior = 0;
  const targetYNum = parseInt(targetYear, 10);
  const targetMIdx = MONTHS.indexOf(targetMonth);
  Object.keys(state.years).forEach(yStr => {
    const yNum = parseInt(yStr, 10);
    if (yNum > targetYNum) return;
    MONTHS.forEach((mName, mIdx) => {
      if (yNum === targetYNum && mIdx >= targetMIdx) return;
      const d = state.years[yStr][mName];
      if (d) {
        const inc = (d.incomes || []).reduce((s, i) => s + (Number(i.value) || 0), 0);
        const exp = (d.expenses || []).reduce((s, e) => s + (Number(e.valor) || 0), 0);
        saldoAnterior += (inc - exp);
      }
    });
  });
  return saldoAnterior;
}

function render() {
  try {
    if ($('headerYear')) $('headerYear').innerText = state.currentYear;
    updateRealBalance();

    if (state.currentMonth === 'ANNUAL') {
      $('monthView').style.display = 'none'; $('investView').style.display = 'none'; $('annualView').style.display = 'flex';
      renderAnnual(); return;
    }
    if (state.currentMonth === 'INVEST') {
      $('monthView').style.display = 'none'; $('annualView').style.display = 'none'; $('investView').style.display = 'flex';
      renderInvestments(); return;
    }
    $('monthView').style.display = 'flex'; $('annualView').style.display = 'none'; $('investView').style.display = 'none';
    $('monthTitle').innerText = state.currentMonth;

    const saldoAnterior = getPrevBalance(state.currentYear, state.currentMonth);
    if ($('kpiPrevBalance')) {
      $('kpiPrevBalance').innerText = fmt(saldoAnterior);
      $('kpiPrevBalance').style.color = saldoAnterior >= 0 ? 'var(--accent-blue)' : 'var(--accent-red)';
    }

    const data = getMonthData();
    if (Array.isArray(data.incomes)) {
      data.incomes.sort((a, b) => String(a.date || '9999-99-99').localeCompare(String(b.date || '9999-99-99')));
    }

    const totInc = (data.incomes || []).reduce((s, i) => s + (Number(i.value) || 0), 0);
    const totExp = (data.expenses || []).reduce((s, e) => s + (Number(e.valor) || 0), 0);
    const availableBalance = saldoAnterior + (totInc - totExp);
    const pend = (data.expenses || []).filter(e => e.status === 'À PAGAR' || e.status === 'A PAGAR').reduce((s, e) => s + (Number(e.valor) || 0), 0);
    const pendCount = (data.expenses || []).filter(e => e.status === 'À PAGAR' || e.status === 'A PAGAR').length;

    if ($('kpiIncomes')) $('kpiIncomes').innerText = fmt(totInc);
    if ($('kpiExpenses')) $('kpiExpenses').innerText = fmt(totExp);
    if ($('kpiCount')) $('kpiCount').innerText = `${(data.expenses || []).length} contas`;
    if ($('kpiPending')) $('kpiPending').innerText = fmt(pend);
    if ($('kpiPendingCount')) $('kpiPendingCount').innerText = `${pendCount} pendentes`;
    if ($('kpiBalance')) {
      $('kpiBalance').innerText = fmt(availableBalance);
      $('kpiBalance').style.color = availableBalance >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
    }
    if ($('kpiBalanceCard')) $('kpiBalanceCard').className = `kpi-card ${availableBalance >= 0 ? 'kpi-balance-pos' : 'kpi-balance-neg'}`;
    if ($('kpiBalanceIcon')) $('kpiBalanceIcon').innerText = availableBalance >= 0 ? '✅' : '⚠️';

    const dates = getCycleDates(parseInt(state.currentYear, 10), MONTHS.indexOf(state.currentMonth));
    let incC1 = 0, expC1 = 0, incC2 = 0, expC2 = 0, incC3 = 0, expC3 = 0;
    const limit1 = dates.c2, limit2 = dates.c3;

    (data.incomes || []).forEach(inc => {
      let day = 1;
      if (inc.date && inc.date.includes('-')) { day = parseInt(inc.date.split('-')[2], 10); }
      else {
        const n = (inc.name || '').toLowerCase();
        if (n.includes('adiantamento')) day = dates.c2;
        else if (n.includes('ppr') || n.includes('13º') || n.includes('férias') || n.includes('extra') || n.includes('flash')) day = dates.c3;
        else day = dates.c1;
      }
      if (day < limit1) incC1 += Number(inc.value);
      else if (day >= limit1 && day < limit2) incC2 += Number(inc.value);
      else incC3 += Number(inc.value);
    });

    (data.expenses || []).forEach(exp => {
      if (exp.vencimento && exp.vencimento.includes('/')) {
        const d = parseInt(exp.vencimento.split('/')[0], 10);
        if (d < limit1) expC1 += Number(exp.valor);
        else if (d >= limit1 && d < limit2) expC2 += Number(exp.valor);
        else expC3 += Number(exp.valor);
      }
    });

    if ($('subTitleC1')) {
      if (activeUser === 'gabriela') {
        $('boxCiclo2').style.display = 'none';
        $('boxCiclo3').style.display = 'none';
        $('nameC1').innerText = `🗓️ ${dates.lbl1}`;
        $('subTitleC1').innerText = "Resumo Geral do Mês";
        $('planInc1').innerText = fmt(incC1); $('planExp1').innerText = fmt(expC1);
        $('planAnt1').innerHTML = saldoAnterior !== 0 ? `+ Saldo Anterior: <strong style="color:${saldoAnterior > 0 ? 'var(--accent-blue)' : 'var(--accent-red)'}">${fmt(saldoAnterior)}</strong>` : '';
        const bC1 = saldoAnterior + incC1 - expC1;
        $('planBal1').innerText = fmt(bC1); $('planBal1').style.color = bC1 < 0 ? 'var(--accent-red)' : 'var(--accent-green)';
      } else {
        $('boxCiclo2').style.display = 'block';
        $('boxCiclo3').style.display = 'block';
        $('nameC1').innerText = `🗓️ ${dates.lbl1}`; $('nameC2').innerText = `🗓️ ${dates.lbl2}`; $('nameC3').innerText = `🗓️ ${dates.lbl3}`;
        $('subTitleC1').innerHTML = `Até dia <span id="lblDate1">${String(limit1 - 1).padStart(2, '0')}</span>`;

        $('planInc1').innerText = fmt(incC1); $('planExp1').innerText = fmt(expC1);
        $('planAnt1').innerHTML = saldoAnterior !== 0 ? `+ Saldo Anterior: <strong style="color:${saldoAnterior > 0 ? 'var(--accent-blue)' : 'var(--accent-red)'}">${fmt(saldoAnterior)}</strong>` : '';
        const bC1 = saldoAnterior + incC1 - expC1;
        $('planBal1').innerText = fmt(bC1); $('planBal1').style.color = bC1 < 0 ? 'var(--accent-red)' : 'var(--accent-green)';

        $('lblDate2A').innerText = String(limit1).padStart(2, '0'); $('lblDate2B').innerText = String(limit2 - 1).padStart(2, '0');
        $('planInc2').innerText = fmt(incC2); $('planExp2').innerText = fmt(expC2);
        $('planAnt2').innerHTML = `+ Sobra: <strong style="color:${bC1 >= 0 ? 'var(--accent-blue)' : 'var(--accent-red)'}">${fmt(bC1)}</strong>`;
        const bC2 = bC1 + incC2 - expC2;
        $('planBal2').innerText = fmt(bC2); $('planBal2').style.color = bC2 < 0 ? 'var(--accent-red)' : 'var(--accent-green)';

        $('lblDate3').innerText = String(limit2).padStart(2, '0');
        $('planInc3').innerText = fmt(incC3); $('planExp3').innerText = fmt(expC3);
        $('planAnt3').innerHTML = `+ Sobra: <strong style="color:${bC2 >= 0 ? 'var(--accent-blue)' : 'var(--accent-red)'}">${fmt(bC2)}</strong>`;
        const bC3 = bC2 + incC3 - expC3;
        $('planBal3').innerText = fmt(bC3); $('planBal3').style.color = bC3 < 0 ? 'var(--accent-red)' : 'var(--accent-green)';
      }
    }

    const incList = $('incomesList');
    if (incList) {
      incList.innerHTML = '';
      (data.incomes || []).forEach((inc, idx) => {
        let dateStr = '';
        if (inc.date && inc.date.includes('-')) { const p = inc.date.split('-'); dateStr = `<small style="color:var(--text-muted);font-size:0.75rem;">(${p[2]}/${p[1]})</small> `; }
        incList.innerHTML += `
          <div class="income-item">
            <span style="font-weight:600;font-size:0.85rem;">${dateStr}${esc(inc.name)}</span>
            <div style="display:flex;align-items:center;flex-shrink:0;">
              <strong style="color:var(--accent-green);margin-right:0.5rem;font-size:0.9rem;">${fmt(inc.value)}</strong>
              <button class="btn btn-secondary btn-icon btn-sm" onclick="openIncomeModal(${idx})">✏️</button>&nbsp;
              <button class="btn btn-danger btn-icon btn-sm" onclick="delIncome(${idx})">🗑️</button>
            </div>
          </div>`;
      });
      $('incomeTotalFooter').innerText = fmt(totInc);
    }

    const catTotals = {};
    state.categories.forEach(c => catTotals[c.name] = 0);
    (data.expenses || []).forEach(e => {
      const c = (e.categoria || 'OUTROS').toUpperCase();
      catTotals[c] = (catTotals[c] || 0) + (Number(e.valor) || 0);
    });
    let sumCategorized = 0;
    const catList = $('categoriesList');
    if (catList) {
      catList.innerHTML = '';
      const catArray = Object.keys(catTotals).map(cName => {
        const val = catTotals[cName]; sumCategorized += val;
        const col = state.categories.find(c => c.name.toUpperCase() === cName.toUpperCase())?.color || '#38bdf8';
        return { name: cName, val, col };
      }).sort((a, b) => b.val - a.val);

      let hasCats = false;
      catArray.forEach(item => {
        if (item.val > 0) {
          hasCats = true;
          const pct = sumCategorized > 0 ? (item.val / sumCategorized) * 100 : 0;
          catList.innerHTML += `
            <div class="cat-item">
              <div class="cat-header-line">
                <span><span class="cat-dot" style="background:${item.col};"></span>${esc(item.name)}</span>
                <span><strong>${fmt(item.val)}</strong> <small style="color:var(--text-muted);">(${pct.toFixed(0)}%)</small></span>
              </div>
              <div class="cat-bar-bg"><div class="cat-bar-fill" style="width:${pct}%;background:${item.col};"></div></div>
            </div>`;
        }
      });
      if (!hasCats) catList.innerHTML = `<div style="text-align:center;padding:1rem;color:var(--text-muted);font-size:0.85rem;">Nenhum gasto neste mês.</div>`;
      $('catTotalFooter').innerText = fmt(sumCategorized);
    }

    renderLimits();
    renderTable();
  } catch (err) {
    console.error("Render Erro:", err);
  }
}

function renderTable() {
  const currentMIdx = MONTHS.indexOf(state.currentMonth);
  const currentYNum = parseInt(state.currentYear, 10);
  const currentSuffix = `${String(currentMIdx + 1).padStart(2, '0')}/${currentYNum}`;
  const data = getMonthData();
  let allItems = [...(data.expenses || [])];

  for (let y in state.years) {
    for (let m in state.years[y]) {
      if (y == currentYNum && m == state.currentMonth) continue;
      (state.years[y][m].expenses || []).forEach(fe => {
        if (fe.dataDespesa && fe.dataDespesa.endsWith(currentSuffix) && fe.vencimento && !fe.vencimento.endsWith(currentSuffix)) {
          const isFutureInst = fe.parcela && fe.parcela.includes('/') && parseInt(fe.parcela.split('/')[0], 10) > 1;
          if (!isFutureInst) {
            const ghostKey = `${fe.descricao}-${fe.valor}-${fe.dataDespesa}`;
            if (!allItems.some(a => a.ghostKey === ghostKey)) {
              allItems.push({ ...fe, isFutureView: true, originalMonthName: m, originalYear: y, ghostKey });
            }
          }
        }
      });
    }
  }

  const tbody = $('expenseTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';
  const q = $('searchTable').value.toLowerCase().trim();
  const fCat = $('filterCat').value, fPay = $('filterPay').value, fStat = $('filterStat').value;

  let list = allItems.filter(e => {
    if (fCat && e.categoria !== fCat) return false;
    if (fPay && e.formaPgto !== fPay) return false;
    if (fStat && e.status !== fStat) return false;
    if (q && !`${e.descricao} ${e.formaPgto} ${e.categoria} ${e.obs || ''} ${e.parcela || ''} ${e.vencimento || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });

  list.sort((a, b) => {
    let va = a[currentSort.col], vb = b[currentSort.col];
    if (currentSort.col === 'valor') { va = Number(va) || 0; vb = Number(vb) || 0; }
    else { va = String(va || ''); vb = String(vb || ''); }
    return currentSort.dir === 'asc' ? (va > vb ? 1 : -1) : (va < vb ? 1 : -1);
  });

  let filteredSum = 0;
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;color:var(--text-muted);padding:2rem;">Nenhuma despesa.</td></tr>`;
  } else {
    list.forEach(e => {
      if (!e.isFutureView) filteredSum += (Number(e.valor) || 0);
      const catConfig = state.categories.find(c => c.name.toUpperCase() === (e.categoria || '').toUpperCase()) || { color: '#64748b' };
      const stClass = e.status === 'PAGO' ? 'status-pago' : e.status === 'GUARDADO' ? 'status-guardado' : e.status === 'NÃO APLICÁVEL' ? 'status-nao-aplicavel' : 'status-a-pagar';
      const isFuture = e.isFutureView;
      const isPast = !isFuture && e.dataDespesa && !e.dataDespesa.endsWith(currentSuffix);
      let cInfo = '';
      if (isFuture) {
        cInfo = `<span style="font-size:0.7rem;color:var(--accent-blue);display:block;margin-top:3px;font-weight:700;">⏭️ Fatura ${e.originalMonthName}/${e.originalYear}</span>`;
      } else if (isPast) {
        const p = e.dataDespesa.split('/');
        cInfo = `<span style="font-size:0.7rem;color:var(--text-muted);display:block;margin-top:3px;font-weight:600;">🛒 Compra ${MONTHS[parseInt(p[1], 10) - 1] || p[1]}/${p[2]}</span>`;
      }
      tbody.innerHTML += `
        <tr class="${isFuture ? 'future-row' : ''}">
          <td><strong>${esc(e.formaPgto || '-')}</strong></td>
          <td><strong>${esc(e.descricao)}</strong> ${cInfo}</td>
          <td><span class="cat-tag" style="background:${catConfig.color}20;color:${catConfig.color};border:1px solid ${catConfig.color}40;"><span class="cat-dot" style="background:${catConfig.color};"></span>${esc(e.categoria)}</span></td>
          <td><strong style="color:var(--accent-red);">${fmt(e.valor)}</strong></td>
          <td><span style="color:var(--text-muted);font-size:0.8rem;">${esc(e.dataDespesa || '-')}</span></td>
          <td><span style="color:var(--text-muted);font-size:0.8rem;font-weight:600;">${esc(e.vencimento || '-')}</span></td>
          <td><span class="status-badge ${stClass}" onclick="toggleStatus('${e.id}')">${esc(e.status)}</span></td>
          <td>${e.parcela ? `<span class="parcela-badge">${esc(e.parcela)}</span>` : '-'}</td>
          <td><small style="color:var(--text-muted);">${esc(e.obs || '')}</small></td>
          <td style="text-align:right;">
            ${(!isFuture && e.status !== 'PAGO' && e.status !== 'GUARDADO') ? `<button class="btn btn-success btn-icon btn-sm" title="Pagamento parcial" onclick="openPartialPay('${e.id}')">💵</button>&nbsp;` : ''}
            <button class="btn btn-secondary btn-icon btn-sm" onclick="openExpenseModal('${e.id}')">✏️</button>&nbsp;
            <button class="btn btn-secondary btn-icon btn-sm" onclick="duplicateExpense('${e.id}')">📑</button>&nbsp;
            <button class="btn btn-danger btn-icon btn-sm" onclick="delExpense('${e.id}')">🗑️</button>
          </td>
        </tr>`;
    });
  }
  $('tableCount').innerText = `${list.length} itens`;
  $('filteredTotalVal').innerText = fmt(filteredSum);
}

function sortTable(col) { currentSort.dir = (currentSort.col === col && currentSort.dir === 'asc') ? 'desc' : 'asc'; currentSort.col = col; renderTable(); }
function clearFilters() { $('searchTable').value = ''; $('filterCat').value = ''; $('filterPay').value = ''; $('filterStat').value = ''; renderTable(); }

// ===== PAGAMENTO PARCIAL =====
function openPartialPay(id) {
  const res = findExpenseGlobal(id);
  if (!res) return;
  $('partialPayId').value = id;
  $('partialPayDesc').innerText = (res.exp.formaPgto ? res.exp.formaPgto + ' • ' : '') + (res.exp.descricao || '');
  $('partialPayTotal').innerText = fmt(res.exp.valor);
  $('partialPayVal').value = ''; $('partialRestVal').value = '';
  openModal('partialPayModal');
  setTimeout(() => $('partialPayVal').focus(), 50);
}

function partialPayCalc(src) {
  const res = findExpenseGlobal($('partialPayId').value);
  if (!res) return;
  const total = Number(res.exp.valor) || 0;
  const v = parseFloat($(src === 'paid' ? 'partialPayVal' : 'partialRestVal').value);
  const other = $(src === 'paid' ? 'partialRestVal' : 'partialPayVal');
  other.value = isNaN(v) ? '' : Math.max(0, total - v).toFixed(2);
}

function confirmPartialPay() {
  const res = findExpenseGlobal($('partialPayId').value);
  if (!res) { closeModal('partialPayModal'); return; }
  const exp = res.exp;
  const total = Math.round((Number(exp.valor) || 0) * 100) / 100;
  const paid = Math.round(parseFloat($('partialPayVal').value) * 100) / 100;
  if (isNaN(paid) || paid <= 0) { showCustomAlert('Atenção', 'Informe um valor pago maior que zero.', '⚠️'); return; }
  if (paid >= total) {
    exp.status = 'PAGO';
    closeModal('partialPayModal'); render(); syncToCloud(); showToast('Despesa quitada!'); return;
  }
  const rest = Math.round((total - paid) * 100) / 100;
  const part = { ...exp, id: String('e_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4)), descricao: exp.descricao + ' – pago parcial', valor: paid, status: 'PAGO' };
  exp.valor = rest;
  res.array.push(part);
  closeModal('partialPayModal'); render(); syncToCloud();
  showToast(`Pago ${fmt(paid)} • Falta ${fmt(rest)}`);
}

// ===== MODAIS E CRUD DE DESPESAS / RECEITAS / ANOS / CADASTROS =====
function toggleStatus(id) {
  const res = findExpenseGlobal(id);
  if (!res) return;
  const seq = ['À PAGAR', 'PAGO', 'GUARDADO', 'NÃO APLICÁVEL'];
  let idx = seq.indexOf(res.exp.status);
  if (idx === -1) idx = 0;
  res.exp.status = seq[(idx + 1) % seq.length];
  render(); syncToCloud(); showToast(`Status: ${res.exp.status}`);
}

function openModal(id) { $(id).classList.add('active'); }
function closeModal(id) {
  $(id).classList.remove('active');
  if (id === 'cardModal') { $('cardIdToEdit').value = ''; $('btnSalvarCartao').innerText = "+ Salvar Cartão"; $('cardForm').reset(); }
}

function openBulkPayModal() {
  const sel = $('bulkPayCardSelect');
  sel.innerHTML = '';
  if (state.cards.length === 0) { showCustomAlert("Sem Cartões", "Você não tem cartões.", "⚠️"); return; }
  state.cards.forEach(c => { sel.innerHTML += `<option value="${esc(c.name)}">💳 ${esc(c.name)}</option>`; });
  $('bulkPayMonthLabel').innerText = state.currentMonth + '/' + state.currentYear;
  openModal('bulkPayModal');
}

function executeBulkPay() {
  const cardName = $('bulkPayCardSelect').value;
  const currentMIdx = MONTHS.indexOf(state.currentMonth);
  const currentSuffix = `${String(currentMIdx + 1).padStart(2, '0')}/${state.currentYear}`;
  let count = 0;
  for (let y in state.years) {
    for (let m in state.years[y]) {
      (state.years[y][m].expenses || []).forEach(e => {
        if (e.formaPgto === cardName && e.vencimento && e.vencimento.endsWith(currentSuffix) && e.status !== 'PAGO') {
          e.status = 'PAGO'; count++;
        }
      });
    }
  }
  closeModal('bulkPayModal');
  if (count > 0) { render(); syncToCloud(); showToast(`${count} contas marcadas como PAGAS!`); }
  else showToast('Nenhuma pendente.');
}

function toggleRepType() {
  const t = document.querySelector('input[name="repType"]:checked').value;
  $('repFixedFields').style.display = t === 'fixed' ? 'block' : 'none';
  $('repInstFields').style.display = t === 'fixed' ? 'none' : 'grid';
}

function toggleRepeatFields(checked) {
  $('repFields').style.display = checked ? 'block' : 'none';
  $('standaloneParcWrap').style.display = checked ? 'none' : 'block';
  if (checked) { $('rowParcObs').style.gridTemplateColumns = '1fr'; toggleRepType(); }
  else { $('rowParcObs').style.gridTemplateColumns = '1fr 1fr'; $('expParc').value = ''; }
}

function toggleCashbackFields(checked) { $('cashbackFields').style.display = checked ? 'grid' : 'none'; }

function openExpenseModal(id) {
  if (typeof id !== 'string') id = null;
  fillSelects();
  $('expId').value = id || '';
  $('expRepeat').checked = false;
  $('repFields').style.display = 'none';
  $('standaloneParcWrap').style.display = 'block';
  $('rowParcObs').style.gridTemplateColumns = '1fr 1fr';
  $('expHasCashback').checked = false;
  toggleCashbackFields(false);
  $('cbType').value = 'percent'; $('cbValue').value = ''; $('cbDate').value = '';

  if (id) {
    $('editModeWrap').style.display = 'block';
    $('repeatWrap').style.display = 'none';
    $('cashbackWrap').style.display = 'none';
    document.querySelector('input[name="bulkEdit"][value="single"]').checked = true;
    const res = findExpenseGlobal(id);
    const exp = res ? res.exp : null;
    if (exp) {
      $('expModalTitle').innerText = 'Editar Despesa';
      $('expDesc').value = exp.descricao || '';
      $('expVal').value = exp.valor || '';
      $('expCat').value = exp.categoria || '';
      $('expPay').value = exp.formaPgto || '';
      $('expStat').value = exp.status || 'PAGO';
      if (exp.vencimento && exp.vencimento.includes('/')) {
        const p = exp.vencimento.split('/');
        $('expVencDate').value = p.length === 3 ? `${p[2]}-${String(p[1]).padStart(2, '0')}-${String(p[0]).padStart(2, '0')}` : '';
      } else { $('expVencDate').value = exp.vencimento || ''; }
      if (exp.dataDespesa && exp.dataDespesa.includes('/')) {
        const p = exp.dataDespesa.split('/');
        $('expDataDespesa').value = p.length === 3 ? `${p[2]}-${String(p[1]).padStart(2, '0')}-${String(p[0]).padStart(2, '0')}` : '';
      } else { $('expDataDespesa').value = exp.dataDespesa || ''; }
      $('expParc').value = exp.parcela || '';
      $('expObs').value = exp.obs || '';
    }
  } else {
    $('editModeWrap').style.display = 'none';
    $('repeatWrap').style.display = 'block';
    $('cashbackWrap').style.display = 'block';
    $('expModalTitle').innerText = 'Nova Despesa';
    $('expDesc').value = ''; $('expVal').value = ''; $('expCat').value = '';
    $('expPay').value = state.paymentMethods[0] || '';
    $('expStat').value = 'À PAGAR';
    let curMIdx = MONTHS.indexOf(state.currentMonth);
    if (curMIdx === -1) curMIdx = 0;
    $('expVencDate').value = `${state.currentYear || "2026"}-${String(curMIdx + 1).padStart(2, '0')}-10`;
    $('expDataDespesa').value = ''; $('expParc').value = ''; $('expObs').value = '';
  }
  openModal('expenseModal');
}

function handleExpenseSubmit(e) { if (e) e.preventDefault(); saveExpense(); }

function saveExpense() {
  try {
    const id = $('expId').value;
    const desc = $('expDesc').value.trim();
    const val = parseFloat(String($('expVal').value).replace(',', '.')) || 0;
    const pay = $('expPay').value || '';
    const stat = $('expStat').value || 'À PAGAR';
    const dateVal = $('expVencDate').value;
    const dateBuyVal = $('expDataDespesa').value;
    const parc = $('expParc').value.trim();
    const obs = $('expObs').value.trim();
    const isRepeat = $('expRepeat').checked;
    const hasCb = $('expHasCashback').checked;
    const cbType = $('cbType').value;
    const cbValRaw = parseFloat($('cbValue').value) || 0;
    const cbDateRaw = $('cbDate').value;
    const cat = ensureCategory($('expCat').value);

    if (!desc) { showCustomAlert("Atenção", "Preencha a descrição.", "⚠️"); return; }
    if (val <= 0) { showCustomAlert("Atenção", "Insira um valor maior que zero.", "⚠️"); return; }
    if (!dateVal) { showCustomAlert("Atenção", "Selecione o vencimento.", "📅"); return; }
    if (!id && hasCb) {
      if (cbValRaw <= 0) { showCustomAlert("Cashback", "Insira o valor/porcentagem.", "⚠️"); return; }
      if (!cbDateRaw) { showCustomAlert("Cashback", "Insira a data do cashback.", "📅"); return; }
    }

    let startYear = parseInt(state.currentYear, 10) || 2026;
    let startMonthIdx = MONTHS.indexOf(state.currentMonth);
    if (startMonthIdx === -1) startMonthIdx = 0;
    let dayNum = 10;
    if (dateVal && dateVal.includes('-')) {
      const parts = dateVal.split('-');
      startYear = parseInt(parts[0], 10);
      startMonthIdx = parseInt(parts[1], 10) - 1;
      dayNum = parseInt(parts[2], 10);
    }

    const displayDate = `${String(dayNum).padStart(2, '0')}/${String(startMonthIdx + 1).padStart(2, '0')}/${startYear}`;
    let displayBuyDate = "";
    if (dateBuyVal && dateBuyVal.includes('-')) {
      const p = dateBuyVal.split('-');
      displayBuyDate = `${String(p[2]).padStart(2, '0')}/${String(p[1]).padStart(2, '0')}/${p[0]}`;
    }

    const targetStartYearStr = String(startYear);
    const targetStartMonthName = MONTHS[startMonthIdx];
    getMonthData(targetStart