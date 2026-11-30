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
function createEmptyYear() {
  const y = {};
  MONTHS.forEach(m => { y[m] = { incomes: [], expenses: [] }; });
  return y;
}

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

// ===== SENHA SINCRONIZADA (Firestore: financas_config/senha_<usuario>) =====
async function hashPwd(user, pwd) {
  try {
    if (window.crypto && crypto.subtle) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('financas:' + user + ':' + pwd));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (e) {}
  return 'p:' + pwd;
}
const pwdDocRef = user => db.collection('financas_config').doc('senha_' + user);
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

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

// ===== USUÁRIOS (Firestore: financas_config/usuarios) =====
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
const getUserName = key => (usersList.find(u => u.key === key) || {}).name || key;
const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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
    if (snap.exists && Array.isArray(snap.data().list) && snap.data().list.length > 0) {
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
  let slug = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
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
  renderYears();
  renderTabs();
  fillSelects();
  render();
  startRealtimeSync();

  setTimeout(() => {
    if (!isDataLoaded) {
      isDataLoaded = true;
      $('cloudLoadingOverlay').style.display = 'none';
    }
  }, 6000);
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

function openPwdModal() {
  $('newPwd').value = '';
  openModal('pwdModal');
}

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
  if (Object.keys(cleanYears).length === 0) cleanYears[(new Date()).getFullYear().toString()] = createEmptyYear();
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
  const acaoSalva = dialogCallback;
  closeCustomDialog();
  if (typeof acaoSalva === 'function') acaoSalva();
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
    renderYears();
    renderTabs();
    fillSelects();
    render();
    showToast("Limpo!");
  }, '🧹');
}

function deleteCurrentYear() {
  const y = state.currentYear;
  showCustomConfirm("Excluir Ano", `Deseja apagar TUDO de ${y}?`, () => {
    delete state.years[y];
    const rem = Object.keys(state.years);
    if (rem.length === 0) {
      state.years[(new Date()).getFullYear().toString()] = createEmptyYear();
      state.currentYear = (new Date()).getFullYear().toString();
    } else {
      state.currentYear = rem.sort((a, b) => parseInt(b) - parseInt(a))[0];
    }
    syncToCloud(true);
    renderYears();
    renderTabs();
    render();
    showToast(`Ano ${y} apagado!`);
  }, '🗑️');
}

function fmt(val) {
  return (Number(val) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function showToast(msg) {
  const t = $('toast');
  t.innerText = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2600);
}

function setSyncStatus(isSyncing) {
  const dot = $('syncDot');
  if (dot) {
    if (isSyncing) dot.classList.add('syncing');
    else dot.classList.remove('syncing');
  }
}

function startRealtimeSync() {
  if (!db || !activeUser) {
    isDataLoaded = true;
    $('cloudLoadingOverlay').style.display = 'none';
    return;
  }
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
        renderYears();
        renderTabs();
        fillSelects();
        render();
      }
    } else {
      docRef.set(state);
    }
  }, err => {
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

function toggleTheme() {
  const html = document.documentElement;
  html.className = html.classList.contains('dark') ? 'light' : 'dark';
}

function getCycleDates(year, monthIdx) {
  if (activeUser === 'gabriela') {
    let busDaysG = 0, curDayG = 1, dSalG;
    while (busDaysG < 5) {
      dSalG = new Date(year, monthIdx, curDayG);
      if (dSalG.getDay() !== 0) busDaysG++;
      if (busDaysG < 5) curDayG++;
    }
    if (dSalG.getDay() === 6) dSalG.setDate(dSalG.getDate() - 1);
    const salDate = `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(dSalG.getDate()).padStart(2, '0')}`;
    return { c1: dSalG.getDate(), c2: 32, c3: 32, lbl1: "Ciclo Único", lbl2: "", lbl3: "", salDateStr: salDate, adiDateStr: salDate, extDateStr: salDate };
  } else if (activeUser === 'alessandra') {
    let d1 = new Date(year, monthIdx, 1);
    while (d1.getDay() !== 2) d1.setDate(d1.getDate() + 1);
    let d3 = new Date(year, monthIdx + 1, 0);
    if (d3.getDay() === 0) d3.setDate(d3.getDate() - 2);
    else if (d3.getDay() === 6) d3.setDate(d3.getDate() - 1);
    let d2 = new Date(year, monthIdx, 15);
    return {
      c1: d1.getDate(),
      c2: d2.getDate(),
      c3: d3.getDate(),
      lbl1: "Ciclo 1 (1ª Terça)",
      lbl2: "Ciclo 2 (Quinzena)",
      lbl3: "Ciclo 3 (Salário)",
      salDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(d3.getDate()).padStart(2, '0')}`,
      adiDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(d1.getDate()).padStart(2, '0')}`,
      extDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(d2.getDate()).padStart(2, '0')}`
    };
  } else {
    let busDays = 0, curDay = 1, dSal;
    while (busDays < 5) {
      dSal = new Date(year, monthIdx, curDay);
      if (dSal.getDay() !== 0) busDays++;
      if (busDays < 5) curDay++;
    }
    if (dSal.getDay() === 6) dSal.setDate(dSal.getDate() - 1);
    let dAdi = new Date(year, monthIdx, 20);
    if (dAdi.getDay() === 6) dAdi.setDate(19);
    else if (dAdi.getDay() === 0) dAdi.setDate(18);
    let lastDay = new Date(year, monthIdx + 1, 0);
    let dExt = new Date(lastDay);
    while (dExt.getDay() !== 4) dExt.setDate(dExt.getDate() - 1);
    return {
      c1: dSal.getDate(),
      c2: dAdi.getDate(),
      c3: dExt.getDate(),
      lbl1: "Ciclo 1 (Salário)",
      lbl2: "Ciclo 2 (Adiantam.)",
      lbl3: "Ciclo 3 (Flash/Ext)",
      salDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(dSal.getDate()).padStart(2, '0')}`,
      adiDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(dAdi.getDate()).padStart(2, '0')}`,
      extDateStr: `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(dExt.getDate()).padStart(2, '0')}`
    };
  }
}

function updateRealBalance() {
  try {
    const today = new Date();
    today.setHours(23, 59, 59, 999);
    let saldoReal = 0;
    for (let y in state.years) {
      for (let m in state.years[y]) {
        const incomes = state.years[y][m].incomes || [];
        const expenses = state.years[y][m].expenses || [];
        incomes.forEach(inc => {
          let incDate;
          if (inc.date && inc.date.includes('-')) {
            const [iy, im, id] = inc.date.split('-');
            incDate = new Date(iy, parseInt(im) - 1, id);
          } else {
            incDate = new Date(y, MONTHS.indexOf(m), 1);
          }
          if (incDate <= today) saldoReal += Number(inc.value) || 0;
        });
        expenses.forEach(exp => {
          if (exp.status === 'PAGO') saldoReal -= Number(exp.valor) || 0;
        });
      }
    }
    if ($('saldoRealConta')) {
      $('saldoRealConta').innerText = fmt(saldoReal);
      $('saldoRealConta').style.color = saldoReal < 0 ? 'var(--accent-red)' : 'var(--accent-green)';
    }
    if ($('hojeLabel')) $('hojeLabel').innerText = today.toLocaleDateString('pt-BR');
  } catch (e) { console.error("Erro RealBalance", e); }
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

function renderYears() {
  const sel = $('yearSelect');
  if (!sel) return;
  sel.innerHTML = '';
  Object.keys(state.years).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).forEach(y => {
    const opt = document.createElement('option');
    opt.value = y;
    opt.innerText = y;
    if (y === String(state.currentYear)) opt.selected = true;
    sel.appendChild(opt);
  });
}

function changeYear(y) {
  state.currentYear = String(y);
  render();
}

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
  const terco = periodo / 3;
  const total = periodo + terco;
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
  const catList = $('catList');
  const fcSel = $('filterCat');
  if (catList) catList.innerHTML = '';
  if (fcSel) fcSel.innerHTML = '<option value="">Todas Categorias</option>';
  state.categories.forEach(c => {
    if (catList) catList.innerHTML += `<option value="${c.name}">`;
    if (fcSel) fcSel.innerHTML += `<option value="${c.name}">${c.name}</option>`;
  });
  const pSel = $('expPay');
  const fpSel = $('filterPay');
  if (pSel) pSel.innerHTML = '';
  if (fpSel) fpSel.innerHTML = '<option value="">Todas Formas Pgto</option>';
  let geralHtml = '<optgroup label="Gerais">';
  state.paymentMethods.forEach(p => {
    geralHtml += `<option value="${p}">${p}</option>`;
    if (fpSel) fpSel.innerHTML += `<option value="${p}">${p}</option>`;
  });
  geralHtml += '</optgroup>';
  let cartoesHtml = '<optgroup label="Cartões">';
  state.cards.forEach(c => {
    cartoesHtml += `<option value="${c.name}">💳 ${c.name}</option>`;
    if (fpSel) fpSel.innerHTML += `<option value="${c.name}">💳 ${c.name}</option>`;
  });
  cartoesHtml += '</optgroup>';
  if (pSel) pSel.innerHTML = geralHtml + cartoesHtml;
}

function calcCardDueDate(buyDateStr, payName) {
  if (!buyDateStr || !payName) return null;
  const card = (state.cards || []).find(c => c.name.toLowerCase() === payName.toLowerCase());
  if (!card) return null;
  const parts = buyDateStr.split('-');
  if (parts.length !== 3) return null;
  let y = parseInt(parts[0], 10);
  let m = parseInt(parts[1], 10) - 1;
  let d = parseInt(parts[2], 10);
  let date = new Date(y, m, d);
  if (card.type === 'rolling') {
    date.setDate(date.getDate() + parseInt(card.rollingDays || 30, 10));
  } else {
    let closingDay = parseInt(card.closingDay || 1, 10);
    let dueDay = parseInt(card.dueDay || 10, 10);
    if (d >= closingDay) {
      m++;
      if (m > 11) { m = 0; y++; }
    }
    date = new Date(y, m, dueDay);
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function autoCalcVencimento() {
  const dtStr = $('expDataDespesa').value;
  const payName = $('expPay').value;
  const venc = calcCardDueDate(dtStr, payName);
  if (venc) {
    $('expVencDate').value = venc;
    const cbDateInput = $('cbDate');
    if (cbDateInput && !cbDateInput.value) cbDateInput.value = dtStr;
  }
}

function renderLimits() {
  const wrap = $('limitsList');
  if (!wrap) return;
  wrap.innerHTML = '';
  let hasCards = false;
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  state.cards.forEach(card => {
    let limit = Number(card.limit) || 0;
    if (limit === 0) return;
    hasCards = true;
    let used = 0;
    for (let y in state.years) {
      for (let m in state.years[y]) {
        (state.years[y][m].expenses || []).forEach(e => {
          if (e.formaPgto === card.name && e.status !== 'PAGO') {
            let isInst = e.parcela && e.parcela.includes('/');
            if (isInst) {
              used += Number(e.valor) || 0;
            } else {
              let dateToCompare = null;
              if (e.dataDespesa && e.dataDespesa.includes('/')) {
                const p = e.dataDespesa.split('/');
                dateToCompare = new Date(p[2], p[1] - 1, p[0]);
              } else if (e.vencimento && e.vencimento.includes('/')) {
                const p = e.vencimento.split('/');
                dateToCompare = new Date(p[2], p[1] - 1, p[0]);
              }
              if (dateToCompare && dateToCompare <= today) {
                used += Number(e.valor) || 0;
              }
            }
          }
        });
      }
    }
    let avail = limit - used;
    let pct = (used / limit) * 100;
    if (pct > 100) pct = 100;
    let color = pct > 85 ? 'var(--accent-red)' : (pct > 70 ? 'var(--accent-yellow)' : 'var(--accent-green)');
    wrap.innerHTML += `<div style="margin-bottom: 12px;"><div class="flex-between" style="font-size: 0.8rem; font-weight: 600; margin-bottom: 4px;"><span>💳 ${card.name}</span><span style="color: ${color};">Livre: ${fmt(avail)}</span></div><div style="width: 100%; height: 6px; background: var(--bg-tertiary); border-radius: 9999px; overflow: hidden;"><div style="height: 100%; width: ${pct}%; background: ${color}; transition: width 0.3s;"></div></div><div style="font-size: 0.7rem; color: var(--text-muted); text-align: right; margin-top: 2px;">Usado: ${fmt(used)} de ${fmt(limit)}</div></div>`;
  });
  if (!hasCards) wrap.innerHTML = '<div style="font-size:0.8rem; color:var(--text-muted); text-align:center;">Configure o limite nos cartões.</div>';
}

function render() {
  try {
    if ($('headerYear')) $('headerYear').innerText = state.currentYear;
    updateRealBalance();

    if (state.currentMonth === 'ANNUAL') {
      $('monthView').style.display = 'none';
      $('investView').style.display = 'none';
      $('annualView').style.display = 'flex';
      renderAnnual();
      return;
    }
    if (state.currentMonth === 'INVEST') {
      $('monthView').style.display = 'none';
      $('annualView').style.display = 'none';
      $('investView').style.display = 'flex';
      renderInvestments();
      return;
    }
    $('monthView').style.display = 'flex';
    $('annualView').style.display = 'none';
    $('investView').style.display = 'none';
    $('monthTitle').innerText = state.currentMonth;

    let saldoAnterior = 0;
    const targetYNum = parseInt(state.currentYear, 10);
    const targetMIdx = MONTHS.indexOf(state.currentMonth);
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

    if ($('kpiPrevBalance')) {
      $('kpiPrevBalance').innerText = fmt(saldoAnterior);
      $('kpiPrevBalance').style.color = saldoAnterior >= 0 ? 'var(--accent-blue)' : 'var(--accent-red)';
    }

    const data = getMonthData();
    if (Array.isArray(data.incomes)) {
      data.incomes.sort((a, b) => {
        const da = a.date ? new Date(a.date + 'T00:00:00') : new Date(0);
        const db = b.date ? new Date(b.date + 'T00:00:00') : new Date(0);
        return da - db;
      });
    }

    const totInc = (data.incomes || []).reduce((s, i) => s + (Number(i.value) || 0), 0);
    const totExp = (data.expenses || []).reduce((s, e) => s + (Number(e.valor) || 0), 0);
    const bal = totInc - totExp;
    const availableBalance = saldoAnterior + bal;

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
    let limit1 = dates.c2;
    let limit2 = dates.c3;

    (data.incomes || []).forEach(inc => {
      let day = 1;
      if (inc.date && inc.date.includes('-')) {
        day = parseInt(inc.date.split('-')[2], 10);
      } else {
        let n = (inc.name || '').toLowerCase();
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
        let d = parseInt(exp.vencimento.split('/')[0], 10);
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
        $('planInc1').innerText = fmt(incC1);
        $('planExp1').innerText = fmt(expC1);
        $('planAnt1').innerHTML = saldoAnterior !== 0 ? `+ Saldo Anterior: <strong style="color:${saldoAnterior > 0 ? 'var(--accent-blue)' : 'var(--accent-red)'}">${fmt(saldoAnterior)}</strong>` : '';
        const bC1 = saldoAnterior + incC1 - expC1;
        $('planBal1').innerText = fmt(bC1);
        $('planBal1').style.color = bC1 < 0 ? 'var(--accent-red)' : 'var(--accent-green)';
      } else {
        $('boxCiclo2').style.display = 'block';
        $('boxCiclo3').style.display = 'block';
        $('nameC1').innerText = `🗓️ ${dates.lbl1}`;
        $('nameC2').innerText = `🗓️ ${dates.lbl2}`;
        $('nameC3').innerText = `🗓️ ${dates.lbl3}`;
        $('subTitleC1').innerHTML = `Até dia <span id="lblDate1">${String(limit1 - 1).padStart(2, '0')}</span>`;

        $('planInc1').innerText = fmt(incC1);
        $('planExp1').innerText = fmt(expC1);
        $('planAnt1').innerHTML = saldoAnterior !== 0 ? `+ Saldo Anterior: <strong style="color:${saldoAnterior > 0 ? 'var(--accent-blue)' : 'var(--accent-red)'}">${fmt(saldoAnterior)}</strong>` : '';
        const bC1 = saldoAnterior + incC1 - expC1;
        $('planBal1').innerText = fmt(bC1);
        $('planBal1').style.color = bC1 < 0 ? 'var(--accent-red)' : 'var(--accent-green)';

        $('lblDate2A').innerText = String(limit1).padStart(2, '0');
        $('lblDate2B').innerText = String(limit2 - 1).padStart(2, '0');
        $('planInc2').innerText = fmt(incC2);
        $('planExp2').innerText = fmt(expC2);
        $('planAnt2').innerHTML = `+ Sobra: <strong style="color:${bC1 >= 0 ? 'var(--accent-blue)' : 'var(--accent-red)'}">${fmt(bC1)}</strong>`;
        const bC2 = bC1 + incC2 - expC2;
        $('planBal2').innerText = fmt(bC2);
        $('planBal2').style.color = bC2 < 0 ? 'var(--accent-red)' : 'var(--accent-green)';

        $('lblDate3').innerText = String(limit2).padStart(2, '0');
        $('planInc3').innerText = fmt(incC3);
        $('planExp3').innerText = fmt(expC3);
        $('planAnt3').innerHTML = `+ Sobra: <strong style="color:${bC2 >= 0 ? 'var(--accent-blue)' : 'var(--accent-red)'}">${fmt(bC2)}</strong>`;
        const bC3 = bC2 + incC3 - expC3;
        $('planBal3').innerText = fmt(bC3);
        $('planBal3').style.color = bC3 < 0 ? 'var(--accent-red)' : 'var(--accent-green)';
      }
    }

    const incList = $('incomesList');
    if (incList) {
      incList.innerHTML = '';
      (data.incomes || []).forEach((inc, idx) => {
        let dateStr = '';
        if (inc.date) {
          const p = inc.date.split('-');
          dateStr = `<small style="color:var(--text-muted); font-size:0.75rem;">(${p[2]}/${p[1]})</small> `;
        }
        incList.innerHTML += `
          <div class="income-item">
            <span style="font-weight:600; font-size:0.85rem;">${dateStr}${esc(inc.name)}</span>
            <div style="display:flex; align-items:center;">
              <strong style="color: var(--accent-green); margin-right: 0.5rem; font-size:0.9rem;">${fmt(inc.value)}</strong>
              <button class="btn btn-secondary btn-sm" onclick="openIncomeModal(${idx})">✏️</button>&nbsp;
              <button class="btn btn-danger btn-sm" onclick="delIncome(${idx})">🗑️</button>
            </div>
          </div>`;
      });
      $('incomeTotalFooter').innerText = fmt(totInc);
    }

    const catTotals = {};
    state.categories.forEach(c => { catTotals[c.name] = 0; });
    (data.expenses || []).forEach(e => {
      const c = (e.categoria || 'OUTROS').toUpperCase();
      catTotals[c] = (catTotals[c] || 0) + (Number(e.valor) || 0);
    });
    let sumCategorized = 0;
    const catList = $('categoriesList');
    if (catList) {
      catList.innerHTML = '';
      const catArray = Object.keys(catTotals).map(cName => {
        const val = catTotals[cName];
        sumCategorized += val;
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
                <span><span class="cat-dot" style="background:${item.col};"></span>${item.name}</span>
                <span><strong>${fmt(item.val)}</strong> <small style="color:var(--text-muted);">(${pct.toFixed(0)}%)</small></span>
              </div>
              <div class="cat-bar-bg"><div class="cat-bar-fill" style="width:${pct}%; background:${item.col};"></div></div>
            </div>`;
        }
      });
      if (!hasCats) catList.innerHTML = `<div style="text-align: center; padding: 1rem; color: var(--text-muted); font-size: 0.85rem;">Nenhum gasto neste mês.</div>`;
      $('catTotalFooter').innerText = fmt(sumCategorized);
    }

    renderLimits();
    renderTable();
  } catch (err) { console.error("Render Erro:", err); }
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
        if (fe.dataDespesa && fe.dataDespesa.endsWith(currentSuffix)) {
          if (!fe.vencimento.endsWith(currentSuffix)) {
            let isFutureInst = fe.parcela && fe.parcela.includes('/') && parseInt(fe.parcela.split('/')[0], 10) > 1;
            if (!isFutureInst) {
              const ghostKey = `${fe.descricao}-${fe.valor}-${fe.dataDespesa}`;
              if (!allItems.some(a => a.ghostKey === ghostKey)) {
                allItems.push({ ...fe, isFutureView: true, originalMonthName: m, originalYear: y, ghostKey });
              }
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
  const fCat = $('filterCat').value;
  const fPay = $('filterPay').value;
  const fStat = $('filterStat').value;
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
    return currentSort.dir === 'asc' ? (va > vb ? 1 : -1) : (va < vb ? 1 : -1);
  });

  let filteredSum = 0;
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align: center; color: var(--text-muted); padding: 2rem;">Nenhuma despesa.</td></tr>`;
  } else {
    list.forEach(e => {
      if (!e.isFutureView) filteredSum += (Number(e.valor) || 0);
      const catConfig = state.categories.find(c => c.name.toUpperCase() === (e.categoria || '').toUpperCase()) || { color: '#64748b' };
      const stClass = e.status === 'PAGO' ? 'status-pago' : e.status === 'GUARDADO' ? 'status-guardado' : e.status === 'NÃO APLICÁVEL' ? 'status-nao-aplicavel' : 'status-a-pagar';
      const isFuture = e.isFutureView;
      const isPast = !isFuture && e.dataDespesa && !e.dataDespesa.endsWith(currentSuffix);
      const rowClass = isFuture ? 'future-row' : '';
      let cInfo = '';
      if (isFuture) {
        cInfo = `<span style="font-size: 0.7rem; color: var(--accent-blue); display:block; margin-top: 3px; font-weight: 700;">⏭️ Fatura ${e.originalMonthName}/${e.originalYear}</span>`;
      } else if (isPast) {
        const p = e.dataDespesa.split('/');
        cInfo = `<span style="font-size: 0.7rem; color: var(--text-muted); display:block; margin-top: 3px; font-weight: 600;">🛒 Compra ${MONTHS[parseInt(p[1], 10) - 1]}/${p[2]}</span>`;
      }
      tbody.innerHTML += `
        <tr class="${rowClass}">
          <td><strong>${esc(e.formaPgto || '-')}</strong></td>
          <td><strong>${esc(e.descricao)}</strong> ${cInfo}</td>
          <td><span class="cat-tag" style="background:${catConfig.color}20; color:${catConfig.color}; border:1px solid ${catConfig.color}40;"><span class="cat-dot" style="background:${catConfig.color};"></span>${esc(e.categoria)}</span></td>
          <td><strong style="color: var(--accent-red);">${fmt(e.valor)}</strong></td>
          <td><span style="color: var(--text-muted); font-size:0.8rem;">${e.dataDespesa || '-'}</span></td>
          <td><span style="color: var(--text-muted); font-size:0.8rem; font-weight:600;">${e.vencimento || '-'}</span></td>
          <td><span class="status-badge ${stClass}" onclick="toggleStatus('${e.id}')">${e.status}</span></td>
          <td>${e.parcela ? `<span class="parcela-badge">${esc(e.parcela)}</span>` : '-'}</td>
          <td><small style="color: var(--text-muted);">${esc(e.obs || '')}</small></td>
          <td style="text-align: right;">
            ${(!isFuture && e.status !== 'PAGO' && e.status !== 'GUARDADO') ? `<button class="btn btn-success btn-sm" title="Pagamento parcial" onclick="openPartialPay('${e.id}')">💵</button>&nbsp;` : ''}
            <button class="btn btn-secondary btn-sm" onclick="openExpenseModal('${e.id}')">✏️</button>&nbsp;
            <button class="btn btn-secondary btn-sm" onclick="duplicateExpense('${e.id}')">📑</button>&nbsp;
            <button class="btn btn-danger btn-sm" onclick="delExpense('${e.id}')">🗑️</button>
          </td>
        </tr>`;
    });
  }
  $('tableCount').innerText = `${list.length} itens`;
  $('filteredTotalVal').innerText = fmt(filteredSum);
}

function sortTable(col) {
  currentSort.dir = (currentSort.col === col && currentSort.dir === 'asc') ? 'desc' : 'asc';
  currentSort.col = col;
  renderTable();
}

function clearFilters() {
  $('searchTable').value = '';
  $('filterCat').value = '';
  $('filterPay').value = '';
  $('filterStat').value = '';
  renderTable();
}

function openPartialPay(id) {
  const res = findExpenseGlobal(id);
  if (!res) return;
  $('partialPayId').value = id;
  $('partialPayDesc').innerText = (res.exp.formaPgto ? res.exp.formaPgto + ' • ' : '') + (res.exp.descricao || '');
  $('partialPayTotal').innerText = fmt(res.exp.valor);
  $('partialPayVal').value = '';
  $('partialRestVal').value = '';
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
    closeModal('partialPayModal');
    render();
    syncToCloud();
    showToast('Despesa quitada!');
    return;
  }
  const rest = Math.round((total - paid) * 100) / 100;
  const part = {
    ...exp,
    id: String('e_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4)),
    descricao: exp.descricao + ' – pago parcial',
    valor: paid,
    status: 'PAGO'
  };
  exp.valor = rest;
  res.array.push(part);
  closeModal('partialPayModal');
  render();
  syncToCloud();
  showToast(`Pago ${fmt(paid)} • Falta ${fmt(rest)}`);
}

function toggleStatus(id) {
  const res = findExpenseGlobal(id);
  if (!res) return;
  const exp = res.exp;
  const seq = ['À PAGAR', 'PAGO', 'GUARDADO', 'NÃO APLICÁVEL'];
  let idx = seq.indexOf(exp.status);
  if (idx === -1) idx = 0;
  exp.status = seq[(idx + 1) % seq.length];
  render();
  syncToCloud();
  showToast(`Status: ${exp.status}`);
}

function openModal(id) { $(id).classList.add('active'); }
function closeModal(id) {
  $(id).classList.remove('active');
  if (id === 'cardModal') {
    $('cardIdToEdit').value = '';
    $('btnSalvarCartao').innerText = "+ Salvar Cartão";
    $('cardForm').reset();
  }
}

function openBulkPayModal() {
  const sel = $('bulkPayCardSelect');
  sel.innerHTML = '';
  if (state.cards.length === 0) { showCustomAlert("Sem Cartões", "Você não tem cartões.", "⚠️"); return; }
  state.cards.forEach(c => { sel.innerHTML += `<option value="${c.name}">💳 ${c.name}</option>`; });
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
          e.status = 'PAGO';
          count++;
        }
      });
    }
  }
  closeModal('bulkPayModal');
  if (count > 0) {
    render();
    syncToCloud();
    showToast(`${count} contas marcadas como PAGAS!`);
  } else {
    showToast("Nenhuma pendente.");
  }
}

function toggleRepType() {
  const t = document.querySelector('input[name="repType"]:checked').value;
  if (t === 'fixed') {
    $('repFixedFields').style.display = 'block';
    $('repInstFields').style.display = 'none';
  } else {
    $('repFixedFields').style.display = 'none';
    $('repInstFields').style.display = 'grid';
  }
}

function toggleRepeatFields(checked) {
  $('repFields').style.display = checked ? 'block' : 'none';
  $('standaloneParcWrap').style.display = checked ? 'none' : 'block';
  if (checked) {
    $('rowParcObs').style.gridTemplateColumns = '1fr';
    toggleRepType();
  } else {
    $('rowParcObs').style.gridTemplateColumns = '1fr 1fr';
    $('expParc').value = '';
  }
}

function toggleCashbackFields(checked) {
  $('cashbackFields').style.display = checked ? 'grid' : 'none';
}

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
  $('cbType').value = 'percent';
  $('cbValue').value = '';
  $('cbDate').value = '';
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
      } else {
        $('expVencDate').value = exp.vencimento || '';
      }
      if (exp.dataDespesa && exp.dataDespesa.includes('/')) {
        const p = exp.dataDespesa.split('/');
        $('expDataDespesa').value = p.length === 3 ? `${p[2]}-${String(p[1]).padStart(2, '0')}-${String(p[0]).padStart(2, '0')}` : '';
      } else {
        $('expDataDespesa').value = exp.dataDespesa || '';
      }
      $('expParc').value = exp.parcela || '';
      $('expObs').value = exp.obs || '';
    }
  } else {
    $('editModeWrap').style.display = 'none';
    $('repeatWrap').style.display = 'block';
    $('cashbackWrap').style.display = 'block';
    $('expModalTitle').innerText = 'Nova Despesa';
    $('expDesc').value = '';
    $('expVal').value = '';
    $('expCat').value = '';
    $('expPay').value = state.paymentMethods[0] || '';
    $('expStat').value = 'À PAGAR';
    let curMIdx = MONTHS.indexOf(state.currentMonth);
    if (curMIdx === -1) curMIdx = 0;
    const mStr = String(curMIdx + 1).padStart(2, '0');
    const yStr = state.currentYear || "2026";
    $('expVencDate').value = `${yStr}-${mStr}-10`;
    $('expDataDespesa').value = '';
    $('expParc').value = '';
    $('expObs').value = '';
  }
  openModal('expenseModal');
}

function handleExpenseSubmit(e) {
  if (e) e.preventDefault();
  saveExpense();
}

function addExpenseProgrammatic(item) {
  const desc = (item.descricao || '').trim();
  const val = parseFloat(item.valor) || 0;
  const catInput = (item.categoria || 'OUTROS').trim().toUpperCase();
  if (!desc || val <= 0) return;

  if (catInput && !state.categories.some(c => c.name.toUpperCase() === catInput)) {
    const colors = ['#f59e0b', '#3b82f6', '#10b981', '#8b5cf6', '#ec4899', '#f43f5e', '#14b8a6', '#0ea5e9'];
    state.categories.push({ name: catInput, color: colors[Math.floor(Math.random() * colors.length)] });
  }

  let pay = item.formaPgto || state.paymentMethods[0] || 'PIX';
  const matchedCard = state.cards.find(c => c.name.toLowerCase() === pay.toLowerCase());
  const matchedPay = state.paymentMethods.find(p => p.toLowerCase() === pay.toLowerCase());
  if (matchedCard) pay = matchedCard.name;
  else if (matchedPay) pay = matchedPay;
  else {
    state.paymentMethods.push(pay.toUpperCase());
    pay = pay.toUpperCase();
  }

  let buyDateISO = item.dataCompra || '';
  let vencDateISO = item.vencimento || '';
  if (!vencDateISO && buyDateISO && matchedCard) {
    vencDateISO = calcCardDueDate(buyDateISO, pay) || buyDateISO;
  }
  if (!vencDateISO) {
    let curMIdx = MONTHS.indexOf(state.currentMonth);
    if (curMIdx === -1) curMIdx = new Date().getMonth();
    vencDateISO = `${state.currentYear}-${String(curMIdx + 1).padStart(2, '0')}-10`;
  }

  const parts = vencDateISO.split('-');
  const startYear = parseInt(parts[0], 10);
  const startMonthIdx = parseInt(parts[1], 10) - 1;
  const dayNum = parseInt(parts[2], 10);

  let displayBuyDate = "";
  if (buyDateISO && buyDateISO.includes('-')) {
    const p = buyDateISO.split('-');
    displayBuyDate = `${String(p[2]).padStart(2, '0')}/${String(p[1]).padStart(2, '0')}/${p[0]}`;
  }

  const totalParcelas = parseInt(item.totalParcelas, 10) || 1;
  const parcelaInicial = parseInt(item.parcelaInicial, 10) || 1;
  const status = item.status || 'À PAGAR';
  const obs = item.obs || '';

  if (totalParcelas > 1 && parcelaInicial <= totalParcelas) {
    const countToGen = totalParcelas - parcelaInicial + 1;
    for (let i = 0; i < countToGen; i++) {
      const curInst = parcelaInicial + i;
      const totalMonthIndex = startMonthIdx + i;
      const targetYearStr = String(startYear + Math.floor(totalMonthIndex / 12));
      const targetMonthIndexInYear = totalMonthIndex % 12;
      const targetMonthName = MONTHS[targetMonthIndexInYear];
      if (!state.years[targetYearStr]) state.years[targetYearStr] = createEmptyYear();
      const targetDueDate = `${String(dayNum).padStart(2, '0')}/${String(targetMonthIndexInYear + 1).padStart(2, '0')}/${targetYearStr}`;
      state.years[targetYearStr][targetMonthName].expenses.push({
        id: String('e_' + Date.now() + '_' + i + '_' + Math.random().toString(36).substr(2, 4)),
        descricao: desc,
        valor: val,
        categoria: catInput,
        formaPgto: pay,
        status: i === 0 ? status : 'À PAGAR',
        vencimento: targetDueDate,
        dataDespesa: displayBuyDate,
        parcela: `${curInst}/${totalParcelas}`,
        obs
      });
    }
  } else {
    const targetYearStr = String(startYear);
    const targetMonthName = MONTHS[startMonthIdx];
    if (!state.years[targetYearStr]) state.years[targetYearStr] = createEmptyYear();
    const displayDate = `${String(dayNum).padStart(2, '0')}/${String(startMonthIdx + 1).padStart(2, '0')}/${targetYearStr}`;
    state.years[targetYearStr][targetMonthName].expenses.push({
      id: String('e_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5)),
      descricao: desc,
      valor: val,
      categoria: catInput,
      formaPgto: pay,
      status,
      vencimento: displayDate,
      dataDespesa: displayBuyDate,
      parcela: item.parcela || '',
      obs
    });
  }
}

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
    const catInput = $('expCat').value.trim().toUpperCase();
    const cat = catInput || 'OUTROS';

    if (catInput && !state.categories.some(c => c.name.toUpperCase() === catInput)) {
      const colors = ['#f59e0b', '#3b82f6', '#10b981', '#8b5cf6', '#ec4899', '#f43f5e', '#14b8a6', '#0ea5e9'];
      state.categories.push({ name: catInput, color: colors[Math.floor(Math.random() * colors.length)] });
    }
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
    if (!state.years[targetStartYearStr]) state.years[targetStartYearStr] = createEmptyYear();
    if (!state.years[targetStartYearStr][targetStartMonthName]) state.years[targetStartYearStr][targetStartMonthName] = { incomes: [], expenses: [] };

    function processCashback(expenseDesc, expenseVal, loopIndex) {
      if (!hasCb || cbValRaw <= 0 || !cbDateRaw) return;
      let finalCbAmt = cbType === 'percent' ? (expenseVal * (cbValRaw / 100)) : cbValRaw;
      let parts = cbDateRaw.split('-');
      let cbY = parseInt(parts[0], 10);
      let cbM = parseInt(parts[1], 10) - 1;
      let cbD = parseInt(parts[2], 10);
      let targetCbM = cbM + loopIndex;
      let targetCbY = cbY + Math.floor(targetCbM / 12);
      targetCbM = targetCbM % 12;
      const targetMName = MONTHS[targetCbM];
      const targetYStr = String(targetCbY);
      if (!state.years[targetYStr]) state.years[targetYStr] = createEmptyYear();
      if (!state.years[targetYStr][targetMName]) state.years[targetYStr][targetMName] = { incomes: [], expenses: [] };
      const finalCbDate = `${targetYStr}-${String(targetCbM + 1).padStart(2, '0')}-${String(cbD).padStart(2, '0')}`;
      state.years[targetYStr][targetMName].incomes.push({ name: `Cashback: ${expenseDesc}`, value: finalCbAmt, date: finalCbDate });
    }

    if (id) {
      const result = findExpenseGlobal(id);
      const item = result ? result.exp : null;
      if (item) {
        const originalDesc = item.descricao;
        const originalYNum = parseInt(result.year, 10);
        const originalMIdx = MONTHS.indexOf(result.month);
        const bulkEdit = document.querySelector('input[name="bulkEdit"]:checked') ? document.querySelector('input[name="bulkEdit"]:checked').value : 'single';
        Object.assign(item, { descricao: desc, valor: val, categoria: cat, formaPgto: pay, status: stat, vencimento: displayDate, dataDespesa: displayBuyDate, parcela: parc, obs });

        if (bulkEdit !== 'single') {
          Object.keys(state.years).forEach(yStr => {
            const yNum = parseInt(yStr, 10);
            MONTHS.forEach((mName, mIdx) => {
              if (bulkEdit === 'future') {
                if (yNum < originalYNum) return;
                if (yNum === originalYNum && mIdx < originalMIdx) return;
              }
              if (state.years[yStr][mName] && state.years[yStr][mName].expenses) {
                state.years[yStr][mName].expenses.forEach(e => {
                  const eDescBase = e.descricao.replace(/\s*\(\d+\/\d+\)$/, '');
                  const origDescBase = originalDesc.replace(/\s*\(\d+\/\d+\)$/, '');
                  if (eDescBase === origDescBase && String(e.id) !== String(id)) {
                    e.descricao = desc;
                    e.valor = val;
                    e.categoria = cat;
                    e.formaPgto = pay;
                    e.obs = obs;
                    if (e.parcela && e.parcela.includes('/')) e.dataDespesa = displayBuyDate;
                    else e.dataDespesa = '';
                    const card = (state.cards || []).find(c => c.name === pay);
                    if (card && e.dataDespesa) {
                      const parts = e.dataDespesa.split('/');
                      if (parts.length === 3) {
                        const isoBuy = `${parts[2]}-${parts[1]}-${parts[0]}`;
                        const newVenc = calcCardDueDate(isoBuy, pay);
                        if (newVenc) {
                          const vp = newVenc.split('-');
                          e.vencimento = `${vp[2]}/${vp[1]}/${vp[0]}`;
                        }
                      }
                    }
                  }
                });
              }
            });
          });
        }
        showToast('Atualizado!');
      }
    } else {
      if (isRepeat) {
        const repType = document.querySelector('input[name="repType"]:checked').value;
        const countToGen = repType === 'installments' ? (parseInt($('repTotal').value, 10) || 12) - (parseInt($('repStart').value, 10) || 1) + 1 : (parseInt($('repMonths').value, 10) || 12);
        const stInst = parseInt($('repStart').value, 10) || 1;
        const totInst = parseInt($('repTotal').value, 10) || 12;

        for (let i = 0; i < countToGen; i++) {
          const currentInstNum = stInst + i;
          const totalMonthIndex = startMonthIdx + i;
          const targetYearNum = startYear + Math.floor(totalMonthIndex / 12);
          const targetYearStr = String(targetYearNum);
          const targetMonthIndexInYear = totalMonthIndex % 12;
          const targetMonthName = MONTHS[targetMonthIndexInYear];

          if (!state.years[targetYearStr]) state.years[targetYearStr] = createEmptyYear();
          if (!state.years[targetYearStr][targetMonthName]) state.years[targetYearStr][targetMonthName] = { incomes: [], expenses: [] };

          const targetDueDate = `${String(dayNum).padStart(2, '0')}/${String(targetMonthIndexInYear + 1).padStart(2, '0')}/${targetYearStr}`;
          let parcStr = parc;
          if (repType === 'installments') parcStr = `${currentInstNum}/${totInst}`;
          let buyDateToSave = displayBuyDate;
          if (repType === 'fixed' && i > 0) buyDateToSave = '';

          state.years[targetYearStr][targetMonthName].expenses.push({
            id: String('e_' + Date.now() + '_' + i + '_' + Math.random().toString(36).substr(2, 4)),
            descricao: desc,
            valor: val,
            categoria: cat,
            formaPgto: pay,
            status: i === 0 ? stat : 'À PAGAR',
            vencimento: targetDueDate,
            dataDespesa: buyDateToSave,
            parcela: parcStr,
            obs
          });
          processCashback(desc, val, i);
        }
        state.currentYear = targetStartYearStr;
        state.currentMonth = targetStartMonthName;
        showToast(`${countToGen} repetições geradas!`);
      } else {
        state.years[targetStartYearStr][targetStartMonthName].expenses.push({
          id: String('e_' + Date.now() + Math.random()),
          descricao: desc,
          valor: val,
          categoria: cat,
          formaPgto: pay,
          status: stat,
          vencimento: displayDate,
          dataDespesa: displayBuyDate,
          parcela: parc,
          obs
        });
        processCashback(desc, val, 0);
        state.currentYear = targetStartYearStr;
        state.currentMonth = targetStartMonthName;
        showToast('Salvo!');
      }
    }
    closeModal('expenseModal');
    try { localStorage.setItem('financas_cache_' + activeUser, JSON.stringify(state)); } catch (e) {}
    try { renderYears(); renderTabs(); fillSelects(); render(); } catch (e) {}
    try { syncToCloud(); } catch (e) {}
  } catch (err) {
    showCustomAlert("Erro ao Salvar", "Ocorreu um erro: " + err, "❌");
  }
}

function duplicateExpense(id) {
  const res = findExpenseGlobal(id);
  if (!res) return;
  const exp = res.exp;
  const dup = { ...exp, id: String('e_' + Date.now()), descricao: exp.descricao + ' (Cópia)' };
  state.years[res.year][res.month].expenses.push(dup);
  render();
  syncToCloud();
  showToast('Duplicada!');
}

function delExpense(id) {
  const result = findExpenseGlobal(id);
  if (!result) return;
  const exp = result.exp;
  const msgHtml = `<div style="margin-bottom: 1rem;">Deseja excluir <strong>${esc(exp.descricao)}</strong>?</div><div style="padding: 0.75rem; background: var(--bg-tertiary); border-radius: 0.5rem; border: 1px solid var(--border-color);"><label style="display: flex; align-items: center; gap: 0.5rem; cursor: pointer; font-size: 0.85rem; font-weight: 600;"><input type="checkbox" id="delFutureCheckbox" style="width: 16px; height: 16px;">Excluir também dos meses seguintes</label></div>`;
  showCustomConfirm("Excluir Despesa", msgHtml, () => {
    const deleteFuture = $('delFutureCheckbox') && $('delFutureCheckbox').checked;
    state.years[result.year][result.month].expenses = state.years[result.year][result.month].expenses.filter(e => e.id !== id);
    if (deleteFuture) {
      const startMonthIdx = MONTHS.indexOf(result.month);
      const startYearNum = parseInt(result.year, 10);
      Object.keys(state.years).forEach(yStr => {
        const yNum = parseInt(yStr, 10);
        if (yNum < startYearNum) return;
        MONTHS.forEach((mName, mIdx) => {
          if (yNum === startYearNum && mIdx <= startMonthIdx) return;
          if (state.years[yStr][mName] && state.years[yStr][mName].expenses) {
            state.years[yStr][mName].expenses = state.years[yStr][mName].expenses.filter(e => e.descricao !== exp.descricao);
          }
        });
      });
    }
    render();
    syncToCloud();
    showToast('Excluída!');
  }, '🗑️');
}

function openIncomeModal(idx = -1) {
  $('incIdx').value = idx;
  $('incAll').checked = false;
  if (idx >= 0) {
    const inc = getMonthData().incomes[idx];
    $('incModalTitle').innerText = 'Editar Receita';
    $('incName').value = inc.name;
    $('incVal').value = inc.value;
    $('incDate').value = inc.date || '';
  } else {
    $('incModalTitle').innerText = 'Nova Receita';
    $('incName').value = '';
    $('incVal').value = '';
    const currentYNum = parseInt(state.currentYear, 10);
    const currentMIdx = MONTHS.indexOf(state.currentMonth);
    $('incDate').value = `${currentYNum}-${String(currentMIdx + 1).padStart(2, '0')}-01`;
  }
  openModal('incomeModal');
}

function handleIncomeSubmit(e) {
  if (e) e.preventDefault();
  const idx = parseInt($('incIdx').value, 10);
  const name = $('incName').value.trim();
  const val = parseFloat($('incVal').value) || 0;
  const dateVal = $('incDate').value;
  const all = $('incAll').checked;
  if (!name || val <= 0) {
    showCustomAlert("Atenção", "Preencha o nome e um valor maior que zero.", "⚠️");
    return;
  }
  if (all) {
    MONTHS.forEach((m, mIdx) => {
      const d = getMonthData(state.currentYear, m);
      let dateToSave = dateVal;
      if (dateVal && dateVal.includes('-')) {
        const parts = dateVal.split('-');
        dateToSave = `${parts[0]}-${String(mIdx + 1).padStart(2, '0')}-${parts[2]}`;
      }
      if (idx >= 0 && d.incomes[idx]) d.incomes[idx] = { name, value: val, date: dateToSave };
      else d.incomes.push({ name, value: val, date: dateToSave });
    });
  } else {
    const d = getMonthData();
    if (idx >= 0 && d.incomes[idx]) d.incomes[idx] = { name, value: val, date: dateVal };
    else d.incomes.push({ name, value: val, date: dateVal });
  }
  closeModal('incomeModal');
  render();
  syncToCloud();
  showToast('Receita salva!');
}

function delIncome(idx) {
  showCustomConfirm("Excluir Receita", "Deseja excluir esta entrada de renda?", () => {
    getMonthData().incomes.splice(idx, 1);
    render();
    syncToCloud();
    showToast('Removida!');
  }, '🗑️');
}

function openNewYearModal() { openModal('yearModal'); }

function handleYearSubmit(e) {
  if (e) e.preventDefault();
  const y = $('yearNum').value.trim();
  if (!y) return;
  if (state.years[y]) { showCustomAlert("Existente", `O ano ${y} já existe.`, "ℹ️"); return; }
  const type = document.querySelector('input[name="yType"]:checked').value;
  if (type === 'zero') {
    state.years[y] = createEmptyYear();
  } else {
    const currentData = state.years[state.currentYear] || {};
    const newY = {};
    MONTHS.forEach(m => {
      const src = currentData[m] || { incomes: [], expenses: [] };
      newY[m] = {
        incomes: JSON.parse(JSON.stringify(src.incomes || [])),
        expenses: (src.expenses || []).map(exp => ({
          ...exp,
          id: String('e_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4)),
          status: 'À PAGAR'
        }))
      };
    });
    state.years[y] = newY;
  }
  state.currentYear = y;
  closeModal('yearModal');
  renderYears();
  renderTabs();
  render();
  syncToCloud();
  showToast(`Ano ${y} criado!`);
}

function openCatModal() {
  renderCatList();
  openModal('catModal');
}

function renderCatList() {
  const wrap = $('catListWrap');
  wrap.innerHTML = '';
  state.categories.forEach((c, i) => {
    wrap.innerHTML += `<div class="income-item" style="flex-direction:row;"><span style="display:flex; align-items:center; gap:0.4rem;"><input type="color" value="${c.color}" onchange="updateCatCol(${i}, this.value)" style="width:24px; height:24px; padding:0; border:none; cursor:pointer; border-radius:4px;"><strong>${esc(c.name)}</strong></span><button class="btn btn-danger btn-sm" onclick="delCat(${i})">🗑️</button></div>`;
  });
}

function addCatBtn() {
  const n = $('catNewName').value.trim().toUpperCase();
  const c = $('catNewCol').value;
  if (n) {
    if (state.categories.some(x => x.name.toUpperCase() === n)) return;
    state.categories.push({ name: n, color: c });
    $('catNewName').value = '';
    renderCatList();
    fillSelects();
    render();
    syncToCloud();
  }
}

function updateCatCol(idx, col) {
  if (state.categories[idx]) {
    state.categories[idx].color = col;
    fillSelects();
    render();
    syncToCloud();
  }
}

function delCat(idx) {
  showCustomConfirm("Excluir", "Deseja excluir esta categoria?", () => {
    state.categories.splice(idx, 1);
    renderCatList();
    fillSelects();
    render();
    syncToCloud();
  }, '🏷️');
}

function openPayModal() {
  renderPayList();
  openModal('payModal');
}

function renderPayList() {
  const wrap = $('payListWrap');
  wrap.innerHTML = '';
  state.paymentMethods.forEach((p, i) => {
    wrap.innerHTML += `<div class="income-item" style="flex-direction:row;"><strong>${esc(p)}</strong> <button class="btn btn-danger btn-sm" onclick="delPay(${i})">🗑️</button></div>`;
  });
}

function addPay() {
  const n = $('payNewName').value.trim().toUpperCase();
  if (n) {
    if (state.paymentMethods.includes(n)) return;
    state.paymentMethods.push(n);
    $('payNewName').value = '';
    renderPayList();
    fillSelects();
    render();
    syncToCloud();
  }
}

function delPay(idx) {
  showCustomConfirm("Excluir", "Deseja excluir esta forma de pagamento?", () => {
    state.paymentMethods.splice(idx, 1);
    renderPayList();
    fillSelects();
    render();
    syncToCloud();
  }, '💳');
}

function openCardModal() {
  renderCardList();
  toggleCardTypeUI();
  openModal('cardModal');
}

function toggleCardTypeUI() {
  const type = $('cardType').value;
  const fixedFields = $('cardFixedFields');
  const rollingFields = $('cardRollingFields');
  if (type === 'rolling') {
    fixedFields.style.display = 'none';
    rollingFields.style.display = 'grid';
    $('closingDay').required = false;
    $('dueDay').required = false;
  } else {
    fixedFields.style.display = 'grid';
    rollingFields.style.display = 'none';
    $('closingDay').required = true;
    $('dueDay').required = true;
  }
}

function editCard(idx) {
  const c = state.cards[idx];
  $('cardIdToEdit').value = c.id;
  $('cardName').value = c.name;
  $('cardType').value = c.type;
  $('cardLimit').value = c.limit || '';
  toggleCardTypeUI();
  if (c.type === 'rolling') {
    $('rollingDays').value = c.rollingDays || '';
  } else {
    $('closingDay').value = c.closingDay || '';
    $('dueDay').value = c.dueDay || '';
  }
  $('btnSalvarCartao').innerText = "💾 Atualizar";
}

function saveCardFromModal(e) {
  e.preventDefault();
  const type = $('cardType').value;
  const name = $('cardName').value.trim();
  if (!name) return;
  const editId = $('cardIdToEdit').value;
  if (editId) {
    const card = state.cards.find(c => c.id === editId);
    if (card) {
      const oldName = card.name;
      card.name = name;
      card.type = type;
      card.limit = parseFloat($('cardLimit').value) || 0;
      if (type === 'rolling') {
        card.rollingDays = $('rollingDays').value || 30;
      } else {
        card.closingDay = $('closingDay').value || 1;
        card.dueDay = $('dueDay').value || 10;
      }
      for (let y in state.years) {
        for (let m in state.years[y]) {
          (state.years[y][m].expenses || []).forEach(exp => {
            if (exp.formaPgto === oldName) exp.formaPgto = name;
          });
        }
      }
    }
  } else {
    const newCard = {
      id: 'card_' + Date.now(),
      name,
      type,
      limit: parseFloat($('cardLimit').value) || 0
    };
    if (type === 'rolling') {
      newCard.rollingDays = $('rollingDays').value || 30;
    } else {
      newCard.closingDay = $('closingDay').value || 1;
      newCard.dueDay = $('dueDay').value || 10;
    }
    state.cards.push(newCard);
  }
  $('cardIdToEdit').value = '';
  $('btnSalvarCartao').innerText = "+ Salvar Cartão";
  $('cardForm').reset();
  toggleCardTypeUI();
  renderCardList();
  fillSelects();
  syncToCloud();
  render();
  showToast('Cartão salvo!');
}

function delCard(idx) {
  showCustomConfirm("Excluir", "Deseja excluir este cartão?", () => {
    state.cards.splice(idx, 1);
    renderCardList();
    fillSelects();
    syncToCloud();
    render();
  }, '💳');
}

function renderCardList() {
  const wrap = $('cardListWrap');
  wrap.innerHTML = '';
  if (state.cards.length === 0) {
    wrap.innerHTML = '<div style="color:var(--text-muted); font-size: 0.8rem; text-align: center;">Nenhum cartão.</div>';
    return;
  }
  state.cards.forEach((c, i) => {
    const isRolling = c.type === 'rolling';
    const ruleText = isRolling ? `Cobra ${c.rollingDays} dias após compra` : `Fecha dia ${c.closingDay} / Vence dia ${c.dueDay}`;
    wrap.innerHTML += `<div class="income-item" style="flex-direction:row;"><div style="display: flex; flex-direction: column;"><strong>💳 ${esc(c.name)}</strong><small style="color: var(--text-muted); font-size: 0.75rem;">Regra: ${ruleText}</small></div><div style="display: flex; gap: 5px;"><button type="button" class="btn btn-secondary btn-sm" onclick="editCard(${i})">✏️</button><button type="button" class="btn btn-danger btn-sm" onclick="delCard(${i})">🗑️</button></div></div>`;
  });
}

function renderInvestments() {
  let total = 0;
  let invList = [];
  for (let y in state.years) {
    for (let m in state.years[y]) {
      (state.years[y][m].expenses || []).forEach(e => {
        if (e.status === 'GUARDADO' || (e.categoria || '').toUpperCase() === 'INVESTIMENTO') {
          total += Number(e.valor);
          invList.push(e);
        }
      });
    }
  }
  $('invTotal').innerText = fmt(total);
  invList.sort((a, b) => {
    let da = a.dataDespesa || a.vencimento;
    let db = b.dataDespesa || b.vencimento;
    if (!da) return 1;
    if (!db) return -1;
    let pa = da.split('/');
    let pb = db.split('/');
    return new Date(pb[2], pb[1] - 1, pb[0]) - new Date(pa[2], pa[1] - 1, pa[0]);
  });
  const tbody = $('investTableBody');
  tbody.innerHTML = '';
  if (invList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding: 2rem; color: var(--text-muted);">Nenhum investimento registrado.</td></tr>`;
  } else {
    invList.forEach(e => {
      tbody.innerHTML += `<tr><td>${e.dataDespesa || e.vencimento}</td><td><strong>${esc(e.descricao)}</strong></td><td>${esc(e.formaPgto)}</td><td style="color: var(--accent-blue); font-weight: bold;">${fmt(e.valor)}</td><td style="text-align:center;"><span class="status-badge status-guardado">GUARDADO</span></td></tr>`;
    });
  }
}

function renderAnnual() {
  let totI = 0, totE = 0, totP = 0, totPend = 0;
  const tbody = $('annualTableBody');
  tbody.innerHTML = '';
  MONTHS.forEach(m => {
    const d = getMonthData(state.currentYear, m);
    const inc = (d.incomes || []).reduce((s, x) => s + (Number(x.value) || 0), 0);
    const exp = (d.expenses || []).reduce((s, x) => s + (Number(x.valor) || 0), 0);
    const bal = inc - exp;
    const pct = inc > 0 ? ((exp / inc) * 100).toFixed(0) : (exp > 0 ? 100 : 0);
    const paid = (d.expenses || []).filter(x => x.status === 'PAGO').reduce((s, x) => s + (Number(x.valor) || 0), 0);
    const pend = (d.expenses || []).filter(x => x.status === 'À PAGAR' || x.status === 'A PAGAR').reduce((s, x) => s + (Number(x.valor) || 0), 0);

    totI += inc;
    totE += exp;
    totP += paid;
    totPend += pend;

    tbody.innerHTML += `<tr><td><strong>${m}</strong></td><td style="color: var(--accent-green); font-weight:600;">${fmt(inc)}</td><td style="color: var(--accent-red); font-weight:600;">${fmt(exp)}</td><td style="font-weight: 700; color: ${bal >= 0 ? 'var(--accent-green)' : 'var(--accent-red)'};">${fmt(bal)}</td><td><span class="parcela-badge">${pct}%</span></td><td><span style="color: var(--accent-green);">${fmt(paid)}</span></td><td><span style="color: var(--accent-yellow);">${fmt(pend)}</span></td><td style="text-align: center;"><button class="btn btn-secondary btn-sm" onclick="state.currentMonth='${m}'; renderTabs(); render();">Abrir</button></td></tr>`;
  });
  $('annIncomes').innerText = fmt(totI);
  $('annExpenses').innerText = fmt(totE);
  const annBal = totI - totE;
  $('annBalance').innerText = fmt(annBal);
  $('annBalance').style.color = annBal >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
  $('annualTableFoot').innerHTML = `<tr><td>TOTAL ANUAL</td><td style="color: var(--accent-green);">${fmt(totI)}</td><td style="color: var(--accent-red);">${fmt(totE)}</td><td style="color: ${annBal >= 0 ? 'var(--accent-green)' : 'var(--accent-red)'};">${fmt(annBal)}</td><td>-</td><td>${fmt(totP)}</td><td>${fmt(totPend)}</td><td></td></tr>`;
}

function exportDataJSON() {
  const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(state, null, 2));
  const a = document.createElement('a');
  a.href = dataStr;
  a.download = `backup_financas_${activeUser}_completo.json`;
  a.click();
  showToast('Backup gerado!');
}

function importDataJSON(e) {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = ev => {
    try {
      const imported = JSON.parse(ev.target.result);
      if (Array.isArray(imported)) {
        showCustomAlert("Aviso", "Backup antigo incompatível.", "⚠️");
      } else if (imported && imported.years) {
        showCustomConfirm("Restaurar Backup?", "Isso irá substituir todos os dados da nuvem por este arquivo. Deseja continuar?", () => {
          localStorage.setItem('financas_backup_seguranca_' + activeUser, JSON.stringify(state));
          state = sanitizeData(imported);
          renderYears();
          renderTabs();
          fillSelects();
          render();
          syncToCloud(true);
          showToast('Restaurado com sucesso!');
        }, '⚠️');
      } else {
        showCustomAlert("Erro", "Formato inválido.", "❌");
      }
    } catch (err) {
      showCustomAlert("Erro", "JSON inválido: " + err.message, "❌");
    } finally {
      e.target.value = '';
    }
  };
  r.readAsText(f);
}

function restoreAutoBackup() {
  if (!db || !activeUser) { showCustomAlert("Indisponível", "Sem conexão com a nuvem no momento.", "⚠️"); return; }
  db.collection('financas_backups').doc('dados_' + activeUser).get().then(snap => {
    if (!snap.exists || !snap.data() || !snap.data().data) {
      showCustomAlert("Nada encontrado", "Ainda não existe um backup automático salvo para este usuário.", "🛟");
      return;
    }
    const backup = snap.data();
    const when = backup.backedUpAt ? new Date(backup.backedUpAt).toLocaleString('pt-BR') : 'data desconhecida';
    showCustomConfirm("Restaurar Backup Automático?", `Isso irá substituir os dados atuais pela versão salva em ${when}. Deseja continuar?`, () => {
      localStorage.setItem('financas_backup_seguranca_' + activeUser, JSON.stringify(state));
      state = sanitizeData(backup.data);
      renderYears();
      renderTabs();
      fillSelects();
      render();
      syncToCloud(true);
      showToast('Backup automático restaurado!');
    }, '🛟');
  }).catch(() => showCustomAlert("Erro", "Não foi possível buscar o backup automático.", "❌"));
}

function exportCSV() {
  const d = getMonthData();
  let csv = "Forma Pgto;Descricao;Categoria;Valor;Data Compra;Vencimento;Status;Parcela;Obs\n";
  (d.expenses || []).forEach(e => {
    csv += `"${e.formaPgto || ''}";"${e.descricao || ''}";"${e.categoria || ''}";"${e.valor || 0}";"${e.dataDespesa || ''}";"${e.vencimento || ''}";"${e.status || ''}";"${e.parcela || ''}";"${e.obs || ''}"\n`;
  });
  const blob = new Blob(["\ufeff" + csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `despesas_${activeUser}_${state.currentYear}_${state.currentMonth}.csv`;
  a.click();
  showToast('CSV exportado!');
}

// ===== INICIALIZAÇÃO DA TELA INICIAL =====
renderUserButtons();
loadUsersFromCloud();
$('loginPwd').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
$('newUserName').addEventListener('keydown', e => { if (e.key === 'Enter') $('newUserPwd').focus(); });
$('newUserPwd').addEventListener('keydown', e => { if (e.key === 'Enter') addUser(); });
