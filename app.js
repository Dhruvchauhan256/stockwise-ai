// StockWise AI — ChatGPT-Style Interactive Frontend Controller (No Database Required)

let state = structuredClone(INITIAL_STATE);
let saleCart = [];
let currentView = 'dashboard';
let dbConnected = false;
let productPage = 1;
const PRODUCT_PAGE_SIZE = 10;

function getCsrfToken() {
  const match = document.cookie.match(/(?:^|;\s*)sw_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

const _scriptPromises = {};
function loadExternalScript(src) {
  if (_scriptPromises[src]) return _scriptPromises[src];
  _scriptPromises[src] = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
  return _scriptPromises[src];
}

function ensurePlotlyLoaded() {
  if (typeof Plotly !== 'undefined') return Promise.resolve();
  return loadExternalScript('https://cdn.plot.ly/plotly-2.35.2.min.js');
}

async function ensureExportLibsLoaded(format) {
  if (format === 'xlsx' && typeof XLSX === 'undefined') {
    await loadExternalScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js');
  } else if (format === 'pdf') {
    if (!window.jspdf || !window.jspdf.jsPDF) {
      await loadExternalScript('https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js');
    }
    if (window.jspdf && window.jspdf.jsPDF && !window.jspdf.jsPDF.API?.autoTable) {
      await loadExternalScript('https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.3/dist/jspdf.plugin.autotable.min.js');
    }
  }
}

async function apiRequest(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = getCsrfToken();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  const reqOpts = { credentials: 'same-origin', ...options, headers };
  if (reqOpts.body && typeof reqOpts.body === 'object' && !(reqOpts.body instanceof FormData)) {
    reqOpts.body = JSON.stringify(reqOpts.body);
  }
  const res = await fetch(url, reqOpts);
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    if (data.reason === 'MISSING_DATABASE_URL') {
      return data;
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function hydrateFromDatabase() {
  const badge = document.getElementById('dbStatusBadge');
  try {
    const data = await apiRequest('/api/bootstrap');
    if (data && data.connected) {
      dbConnected = true;
      if (data.authenticated && data.state) {
        state = {
          ...state,
          ...data.state,
          currentUser: data.user || state.currentUser,
          currentRole: data.user?.role || state.currentRole
        };
        if (badge) badge.textContent = 'MySQL Connected • Authenticated Session';
        return true;
      } else {
        if (Array.isArray(data.demoUsers)) {
          state.users = data.demoUsers;
        }
        if (badge) badge.textContent = 'MySQL Connected • Sign In Required';
        return false;
      }
    } else {
      dbConnected = false;
      if (badge) badge.textContent = 'Local Fallback • Configure MySQL in .env';
      return false;
    }
  } catch (err) {
    dbConnected = false;
    if (badge) badge.textContent = 'Local Fallback • API Offline';
    console.warn('Bootstrap fallback:', err.message);
    return false;
  }
}

const VIEW_META = {
  dashboard: ['Dashboard & Low-Stock Alerts', 'Real-time overview of inventory, sales, gross profit & AI alerts'],
  products: ['Products & Categories', 'Manage SKUs, pricing, supplier links & reorder thresholds'],
  suppliers: ['Suppliers', 'Manage supplier contacts and delivery lead times'],
  purchases: ['Purchases & Stock Receipts', 'Create purchase orders and receive stock into inventory'],
  sales: ['Sales, Billing & Stock Deduction', 'POS billing with automatic stock deduction and unit_cost profit snapshot'],
  transactions: ['Inventory Transaction Ledger', 'Complete audit history of every stock movement'],
  forecasting: ['AI Sales Predictions', 'See how many units you are likely to sell next week or next month'],
  replenishment: ['Restock Suggestions', 'Plain-English advice on what to order, how much, and when'],
  analytics: ['Sales & Stock Insights', 'Top-earning products, slow-moving stock, and busy seasons'],
  reports: ['Reports & Exports', 'Download CSV/Excel-compatible files or print PDF summaries'],
  users: ['Users & Role Management', 'Admin (Shop Owner) has full access; Staff & Manager are optional']
};

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatInr(val) {
  const num = Number(val || 0);
  if (!Number.isFinite(num)) return '₹0';
  return '₹' + Math.round(num).toLocaleString('en-IN');
}

// ---------------- AUTHENTICATION (SIGN IN, SIGN UP & RESET CREDENTIALS) ----------------

const STORAGE_USERS_KEY = 'stockwise_users_v1';
const STORAGE_REMEMBER_KEY = 'stockwise_remember_v1';

function loadSavedAuth() {
  if (dbConnected) return;
  try {
    const savedUsers = localStorage.getItem(STORAGE_USERS_KEY);
    if (savedUsers) {
      const parsed = JSON.parse(savedUsers);
      if (Array.isArray(parsed) && parsed.length) state.users = parsed;
    }
  } catch (_) {}
}

function saveUsersToStorage() {
  try {
    localStorage.setItem(STORAGE_USERS_KEY, JSON.stringify(state.users));
  } catch (_) {}
}

function renderQuickDemoButtons() {
  const container = document.getElementById('quickDemoContainer');
  if (!container) return;
  const admin = state.users.find(u => u.role === 'admin') || state.users[0];
  const staff = state.users.find(u => u.role === 'staff');
  const mgr = state.users.find(u => u.role === 'manager');

  let html = '';
  if (admin) {
    html += `<button type="button" class="demo-login-pill" onclick="quickDemoLogin(${admin.id})">
      <div class="d-flex justify-content-between align-items-center">
        <span class="fw-semibold small text-dark"><i class="bi bi-shield-check text-primary me-1"></i> ${escapeHtml(admin.name)} (Admin)</span>
        <span class="badge badge-soft-info">Full Access</span>
      </div>
      <div class="text-muted" style="font-size: 0.74rem;">${escapeHtml(admin.email)} • Click to sign in</div>
    </button>`;
  }
  html += '<div class="row g-2">';
  if (staff) {
    html += `<div class="col-6"><button type="button" class="demo-login-pill" onclick="quickDemoLogin(${staff.id})">
      <div class="fw-semibold small text-dark"><i class="bi bi-person-badge text-success me-1"></i> ${escapeHtml(staff.name.split(' ')[0])} (Staff)</div>
      <div class="text-muted" style="font-size: 0.71rem;">${escapeHtml(staff.email)}</div>
    </button></div>`;
  }
  if (mgr) {
    html += `<div class="col-6"><button type="button" class="demo-login-pill" onclick="quickDemoLogin(${mgr.id})">
      <div class="fw-semibold small text-dark"><i class="bi bi-graph-up text-info me-1"></i> ${escapeHtml(mgr.name.split(' ')[0])} (Manager)</div>
      <div class="text-muted" style="font-size: 0.71rem;">${escapeHtml(mgr.email)}</div>
    </button></div>`;
  }
  html += '</div>';
  container.innerHTML = html;
}

function switchAuthTab(tab) {
  document.getElementById('tabSignInBtn').classList.toggle('active', tab === 'signin');
  document.getElementById('tabSignUpBtn').classList.toggle('active', tab === 'signup');
  document.getElementById('tabResetBtn').classList.toggle('active', tab === 'reset');
  document.getElementById('signInForm').classList.toggle('d-none', tab !== 'signin');
  document.getElementById('signUpForm').classList.toggle('d-none', tab !== 'signup');
  document.getElementById('resetCredsForm').classList.toggle('d-none', tab !== 'reset');
  document.getElementById('authErrorBox').classList.add('d-none');
  document.getElementById('authSuccessBox').classList.add('d-none');

  if (tab === 'signin') {
    renderQuickDemoButtons();
  }
  if (tab === 'reset') {
    const sel = document.getElementById('resetAccountSelect');
    sel.innerHTML = state.users.map(u => `<option value="${u.id}">${escapeHtml(u.name)} (${u.role.toUpperCase()}) — ${escapeHtml(u.email)}</option>`).join('');
    if (state.currentUser) sel.value = String(state.currentUser.id);
    prefillResetForm();
  }
}

function prefillResetForm() {
  const id = Number(document.getElementById('resetAccountSelect').value);
  const user = state.users.find(u => u.id === id);
  if (!user) return;
  document.getElementById('resetName').value = user.name;
  document.getElementById('resetEmail').value = user.email;
  document.getElementById('resetPassword').value = user.password || '';
}

async function handleResetCredentials(e) {
  e.preventDefault();
  const id = Number(document.getElementById('resetAccountSelect').value);
  const newName = document.getElementById('resetName').value.trim();
  const newEmail = document.getElementById('resetEmail').value.trim();
  const newPassword = document.getElementById('resetPassword').value;

  if (dbConnected) {
    try {
      const res = await apiRequest('/api/auth', {
        method: 'POST',
        body: JSON.stringify({ action: 'reset', id, name: newName, email: newEmail, password: newPassword })
      });
      const idx = state.users.findIndex(u => u.id === id);
      if (idx >= 0) state.users[idx] = res.user;
      document.getElementById('loginEmail').value = res.user.email;
      document.getElementById('loginPassword').value = res.user.password;
      enterAppAs(res.user);
      showToast(`Updated username & password for ${res.user.name}!`, 'success');
      return;
    } catch (err) {
      showAuthError(err.message);
      return;
    }
  }

  const duplicate = state.users.find(u => u.id !== id && u.email.toLowerCase() === newEmail.toLowerCase());
  if (duplicate) {
    showAuthError('Another account already uses that email/username.');
    return;
  }

  const user = state.users.find(u => u.id === id);
  if (!user) return;
  user.name = newName;
  user.email = newEmail;
  user.password = newPassword;
  saveUsersToStorage();

  document.getElementById('loginEmail').value = newEmail;
  document.getElementById('loginPassword').value = newPassword;
  enterAppAs(user);
  showToast(`Updated username & password for ${user.name}!`, 'success');
}

function openProfileResetModal() {
  const user = state.currentUser;
  document.getElementById('appShell').classList.add('d-none');
  document.getElementById('authOverlay').classList.remove('d-none');
  switchAuthTab('reset');
  if (user) {
    document.getElementById('resetAccountSelect').value = String(user.id);
    prefillResetForm();
  }
}

function showAuthError(msg) {
  const box = document.getElementById('authErrorBox');
  box.textContent = msg;
  box.classList.remove('d-none');
}

function enterAppAs(user, silent = false) {
  state.currentUser = { id: user.id, name: user.name, email: user.email, role: user.role };
  try {
    if (document.getElementById('rememberMeCheck')?.checked) {
      localStorage.setItem(STORAGE_REMEMBER_KEY, JSON.stringify({ email: user.email }));
    } else {
      localStorage.removeItem(STORAGE_REMEMBER_KEY);
    }
  } catch (_) {}

  document.getElementById('authOverlay').classList.add('d-none');
  document.getElementById('appShell').classList.remove('d-none');
  document.getElementById('sidebarBusinessName').textContent = state.businessName;
  document.getElementById('roleSwitcher').value = user.role;
  switchRole(user.role, false);
  navigateTo('dashboard');
  ensurePlotlyLoaded().then(() => renderCurrentView()).catch(() => {});
  if (!silent) showToast(`Signed in as ${user.name} (${user.role.toUpperCase()})`, 'success');
}

async function handleSignIn(e) {
  e.preventDefault();
  const email = document.getElementById('loginEmail').value.trim().toLowerCase();
  const password = document.getElementById('loginPassword').value;
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/auth', {
        method: 'POST',
        body: JSON.stringify({ action: 'signin', email, password })
      });
      await hydrateFromDatabase();
      enterAppAs(res.user);
      return;
    } catch (err) {
      showAuthError(err.message || 'Invalid email or password.');
      return;
    }
  }
  const found = state.users.find(u => u.email.toLowerCase() === email && u.password === password);
  if (!found) {
    showAuthError('Invalid email or password. Use Quick Demo Sign-In or Reset Login tab.');
    return;
  }
  enterAppAs(found);
}

async function quickDemoLogin(userId) {
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/auth', {
        method: 'POST',
        body: JSON.stringify({ action: 'demo', userId })
      });
      await hydrateFromDatabase();
      enterAppAs(res.user);
      return;
    } catch (err) {
      showAuthError(err.message || 'Demo login failed.');
      return;
    }
  }
  const found = state.users.find(u => u.id === userId);
  if (!found) return;
  document.getElementById('loginEmail').value = found.email;
  document.getElementById('loginPassword').value = found.password || '';
  enterAppAs(found);
}

async function handleSignUp(e) {
  e.preventDefault();
  const name = document.getElementById('regName').value.trim();
  const business = document.getElementById('regBusiness').value.trim();
  const email = document.getElementById('regEmail').value.trim();
  const password = document.getElementById('regPassword').value;

  if (dbConnected) {
    try {
      const res = await apiRequest('/api/auth', {
        method: 'POST',
        body: JSON.stringify({ action: 'signup', name, businessName: business, email, password })
      });
      await hydrateFromDatabase();
      state.businessName = res.businessName || business || state.businessName;
      e.target.reset();
      enterAppAs(res.user);
      return;
    } catch (err) {
      showAuthError(err.message);
      return;
    }
  }

  if (state.users.some(u => u.email.toLowerCase() === email.toLowerCase())) {
    showAuthError('An account with this email already exists. Please sign in instead.');
    return;
  }

  state.businessName = business;
  const newAdmin = {
    id: Date.now(), name, email, password, role: 'admin',
    status: 'Active', note: `Shop Owner (${business}) — Full access`
  };
  state.users.unshift(newAdmin);
  saveUsersToStorage();
  e.target.reset();
  enterAppAs(newAdmin);
}

async function signOut() {
  if (dbConnected) {
    try { await apiRequest('/api/auth', { method: 'POST', body: JSON.stringify({ action: 'signout' }) }); } catch (_) {}
  }
  state.currentUser = null;
  document.getElementById('loginPassword').value = '';
  document.getElementById('appShell').classList.add('d-none');
  document.getElementById('authOverlay').classList.remove('d-none');
  switchAuthTab('signin');
}

// ---------------- HELPERS & REPLENISHMENT MATH ----------------

function getSupplier(id) {
  return state.suppliers.find(s => s.id === id) || { name: 'Unknown', leadTime: 5 };
}

function getProduct(id) {
  return state.products.find(p => p.id === id);
}

function getOpenPoQty(productId) {
  return state.purchaseOrders
    .filter(po => po.productId === productId && (po.status === 'Pending' || po.status === 'Partially Received'))
    .reduce((sum, po) => sum + Math.max(0, Number(po.qty || 0) - Number(po.receivedQty || 0)), 0);
}

function calcReplenishment(product) {
  const supplier = getSupplier(product.supplierId);
  const leadTime = Math.max(1, Number(supplier.leadTime || 5));
  const add = Number(product.avgDailyDemand || 0);
  const safetyStock = product.safetyStock !== undefined && product.safetyStock !== null && Number(product.safetyStock) > 0
    ? Number(product.safetyStock)
    : Math.ceil(add * Number(product.bufferDays || 2));
  const rop = product.reorderThreshold && Number(product.reorderThreshold) > 0
    ? Number(product.reorderThreshold)
    : Math.ceil(add * leadTime + safetyStock);
  const openPo = getOpenPoQty(product.id);
  const reserved = Number(product.reservedStock || 0);
  const backorder = Number(product.backorderQty || 0);
  const inventoryPosition = Number(product.stock) + openPo - reserved - backorder;
  const targetStock = Math.ceil(add * (leadTime + (state.reviewPeriodDays || 7)) + safetyStock);
  const needsReorder = inventoryPosition <= rop;
  const daysCover = add > 0 ? Number((Math.max(0, Number(product.stock) - reserved - backorder) / add).toFixed(1)) : 999;
  const isUrgent = Number(product.stock) <= 0 || backorder > 0 || (needsReorder && daysCover <= leadTime);
  const rawOrder = needsReorder ? Math.max(0, Math.ceil(targetStock - inventoryPosition)) : 0;
  const moq = Math.max(1, Number(product.moq || 1));
  const packSize = Math.max(1, Number(product.packSize || 1));
  let suggestedOrder = rawOrder > 0 ? Math.max(rawOrder, moq) : 0;
  if (suggestedOrder > 0 && packSize > 1) {
    suggestedOrder = Math.ceil(suggestedOrder / packSize) * packSize;
  }

  return { leadTime, add, safetyStock, rop, openPo, reserved, backorder, inventoryPosition, targetStock, needsReorder, daysCover, isUrgent, suggestedOrder };
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast align-items-center text-bg-${type} border-0 show mb-2`;
  el.innerHTML = `<div class="d-flex"><div class="toast-body small">${message}</div>
    <button type="button" class="btn-close btn-close-white me-2 m-auto" onclick="this.parentElement.parentElement.remove()"></button></div>`;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function toggleSidebar(forceState) {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  const isOpen = typeof forceState === 'boolean' ? forceState : !sidebar.classList.contains('open');
  sidebar.classList.toggle('open', isOpen);
  if (backdrop) backdrop.classList.toggle('show', isOpen);
}

function navigateTo(view) {
  const link = document.querySelector(`.nav-link-sw[data-view="${view}"]`);
  if (link && link.classList.contains('disabled-role')) {
    showToast('Your current role does not have permission for this module.', 'warning');
    return;
  }
  currentView = view;
  const chatBtn = document.getElementById('navChatBtn');
  if (chatBtn) chatBtn.classList.toggle('active', view === 'chat');
  document.querySelectorAll('.nav-link-sw').forEach(el => el.classList.toggle('active', el.dataset.view === view));
  document.querySelectorAll('.view-section').forEach(el => el.classList.toggle('active', el.id === `view-${view}`));
  document.getElementById('pageTitle').textContent = VIEW_META[view][0];
  document.getElementById('pageSubtitle').textContent = VIEW_META[view][1];
  toggleSidebar(false);
  renderCurrentView();
}

function requestRoleSwitch(targetRole) {
  if (targetRole === state.currentRole) return;
  const targetUser = state.users.find(u => u.role === targetRole);
  signOut();
  if (targetUser) {
    document.getElementById('loginEmail').value = targetUser.email;
  } else {
    document.getElementById('loginEmail').value = '';
  }
  document.getElementById('loginPassword').value = '';
  document.getElementById('loginPassword').focus();
  const box = document.getElementById('authErrorBox');
  box.classList.add('d-none');
  const ok = document.getElementById('authSuccessBox');
  ok.textContent = `Logged out to switch to ${targetRole.toUpperCase()}. Please enter your password to sign in.`;
  ok.classList.remove('d-none');
}

function switchRole(role, notify = true) {
  state.currentRole = role;
  const matchedUser = state.users.find(u => u.role === role);
  if (matchedUser) {
    state.currentUser = { id: matchedUser.id, name: matchedUser.name, email: matchedUser.email, role: matchedUser.role };
  }
  const userName = state.currentUser ? state.currentUser.name : 'Demo User';
  const icons = { admin: 'bi-shield-check', staff: 'bi-person-badge', manager: 'bi-graph-up' };
  const roleLabel = { admin: 'Admin (Owner)', staff: 'Staff', manager: 'Manager' };
  document.getElementById('activeRoleBadge').innerHTML = `<i class="bi ${icons[role]} me-1"></i> ${userName} • ${roleLabel[role]}`;
  const switcher = document.getElementById('roleSwitcher');
  if (switcher && switcher.value !== role) switcher.value = role;
  const topSwitcher = document.getElementById('topRoleSwitcher');
  if (topSwitcher && topSwitcher.value !== role) topSwitcher.value = role;

  document.querySelectorAll('.nav-link-sw').forEach(link => {
    const allowed = link.dataset.roles.split(',');
    link.classList.toggle('disabled-role', !allowed.includes(role));
  });

  const currentLink = document.querySelector(`.nav-link-sw[data-view="${currentView}"]`);
  if (currentLink && currentLink.classList.contains('disabled-role')) {
    navigateTo('dashboard');
  } else {
    renderCurrentView();
  }
  if (notify) showToast(`Switched instantly to ${userName} (${role.toUpperCase()}) — no password required`, 'info');
}

async function resetDemoData() {
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ action: 'reset' })
      });
      if (res.state) {
        state = { ...state, ...res.state };
      }
    } catch (err) {
      showToast(`Reset failed: ${err.message}`, 'danger');
      return;
    }
  } else {
    state = structuredClone(INITIAL_STATE);
  }
  saleCart = [];
  document.getElementById('sidebarBusinessName').textContent = state.businessName;
  document.getElementById('roleSwitcher').value = 'admin';
  switchRole('admin', false);
  navigateTo('dashboard');
  showToast('Database & demo training data reset to initial state.', 'secondary');
}

function renderCurrentView() {
  populateDropdowns();
  if (currentView === 'dashboard') renderDashboard();
  if (currentView === 'products') renderProducts();
  if (currentView === 'suppliers') renderSuppliers();
  if (currentView === 'purchases') renderPurchases();
  if (currentView === 'sales') renderSales();
  if (currentView === 'transactions') renderTransactions();
  if (currentView === 'forecasting') renderForecasting();
  if (currentView === 'replenishment') renderReplenishment();
  if (currentView === 'analytics') renderAnalytics();
  if (currentView === 'reports') renderReports();
  if (currentView === 'users') renderUsers();
}

function populateDropdowns() {
  const activeProds = state.products.filter(p => p.status !== 'Inactive');
  const prodOpts = activeProds.map(p => `<option value="${p.id}">[${escapeHtml(p.sku)}] ${escapeHtml(p.name)} (Stock: ${p.stock})</option>`).join('');
  ['saleProductSelect', 'poProductSelect', 'forecastProductSelect', 'adjProductSelect'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      const prev = el.value;
      el.innerHTML = prodOpts;
      if (prev && activeProds.some(p => p.id === prev)) el.value = prev;
    }
  });

  const catList = (state.categories && state.categories.length)
    ? state.categories.map(c => c.name)
    : ['Beverages', 'Snacks', 'Dairy', 'Groceries'];
  const catFilterEl = document.getElementById('productCategoryFilter');
  if (catFilterEl) {
    const prevCat = catFilterEl.value;
    catFilterEl.innerHTML = '<option value="">All Categories</option>' + catList.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    if (prevCat && catList.includes(prevCat)) catFilterEl.value = prevCat;
  }
  ['npCategory', 'epCategory'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      const prev = el.value;
      el.innerHTML = catList.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
      if (prev && catList.includes(prev)) el.value = prev;
    }
  });

  const supEl = document.getElementById('npSupplier');
  const supOpts = state.suppliers.map(s => `<option value="${s.id}">${escapeHtml(s.name)} (${s.leadTime}d)</option>`).join('');
  if (supEl) {
    supEl.innerHTML = supOpts;
  }
  const epSup = document.getElementById('epSupplier');
  if (epSup) epSup.innerHTML = supOpts;
  const poSup = document.getElementById('poSupplierSelect');
  if (poSup) {
    poSup.innerHTML = supOpts;
    prefillPoDefaults();
  }
}

function prefillPoDefaults() {
  const prod = getProduct(document.getElementById('poProductSelect')?.value);
  if (!prod) return;
  const supSel = document.getElementById('poSupplierSelect');
  const costEl = document.getElementById('poUnitCost');
  if (supSel && prod.supplierId) supSel.value = prod.supplierId;
  if (costEl) costEl.value = prod.costPrice;
  updatePoTotalPreview();
}

function updatePoTotalPreview() {
  const qty = Number(document.getElementById('poQtyInput')?.value || 0);
  const cost = Number(document.getElementById('poUnitCost')?.value || 0);
  const el = document.getElementById('poTotalPreview');
  if (el) el.textContent = `₹${Math.round(qty * cost).toLocaleString('en-IN')}`;
}

// 1. DASHBOARD
async function renderDashboard() {
  let analyticsData = null;
  try {
    analyticsData = await apiRequest('/api/analytics');
  } catch (_) {}

  const d = analyticsData?.dashboard || {
    totalProducts: state.products.length,
    totalInventoryUnits: state.products.reduce((s, p) => s + Number(p.stock || 0), 0),
    inventoryValuationCost: state.products.reduce((s, p) => s + Number(p.stock || 0) * Number(p.costPrice || 0), 0),
    inventoryValuationRetail: state.products.reduce((s, p) => s + Number(p.stock || 0) * Number(p.sellingPrice || 0), 0),
    todaySales: state.sales.reduce((s, x) => s + x.total, 0),
    todayProfit: state.sales.reduce((s, x) => s + x.profit, 0),
    monthlySales: state.sales.reduce((s, x) => s + x.total, 0),
    totalRevenue: state.sales.reduce((s, x) => s + x.total, 0),
    grossProfit: state.sales.reduce((s, x) => s + x.profit, 0),
    lowStockProducts: state.products.filter(p => calcReplenishment(p).needsReorder && p.stock > 0).length,
    outOfStockProducts: state.products.filter(p => Number(p.stock || 0) <= 0).length,
    pendingPurchaseOrders: state.purchaseOrders.filter(po => po.status === 'Pending' || po.status === 'Partially Received').length
  };

  document.getElementById('dashboardKpis').innerHTML = `
    <div class="col-sm-6 col-xl-3"><div class="card-sw kpi-card d-flex justify-content-between align-items-start">
      <div><div class="kpi-label">Today's Sales</div><div class="kpi-value">${formatInr(d.todaySales)}</div>
      <div class="kpi-sub text-success fw-semibold">Monthly: ${formatInr(d.monthlySales)}</div></div>
      <div class="kpi-icon-wrap" style="background:#f3f4f6;color:#0d0d0d;"><i class="bi bi-currency-rupee"></i></div>
    </div></div>
    <div class="col-sm-6 col-xl-3"><div class="card-sw kpi-card d-flex justify-content-between align-items-start">
      <div><div class="kpi-label">Total Revenue &amp; AOV</div><div class="kpi-value">${formatInr(d.totalRevenue)}</div>
      <div class="kpi-sub text-success fw-semibold">Profit: ${formatInr(d.grossProfit)} &bull; AOV: ${formatInr(d.averageOrderValue || 0)}</div></div>
      <div class="kpi-icon-wrap" style="background:#dcfce7;color:#15803d;"><i class="bi bi-graph-up-arrow"></i></div>
    </div></div>
    <div class="col-sm-6 col-xl-3"><div class="card-sw kpi-card d-flex justify-content-between align-items-start">
      <div><div class="kpi-label">Inventory &amp; Purchases</div><div class="kpi-value">${formatInr(d.inventoryValuationCost)}</div>
      <div class="kpi-sub">${d.totalProducts} SKUs (${Number(d.totalInventoryUnits).toLocaleString('en-IN')}u) &bull; ${d.totalPurchasesCount || 0} POs (${formatInr(d.totalPurchasesSpend || 0)})</div></div>
      <div class="kpi-icon-wrap" style="background:#f3f4f6;color:#0d0d0d;"><i class="bi bi-box-seam"></i></div>
    </div></div>
    <div class="col-sm-6 col-xl-3"><div class="card-sw kpi-card d-flex justify-content-between align-items-start">
      <div><div class="kpi-label">Stock Alerts &amp; POs</div><div class="kpi-value text-danger">${d.lowStockProducts} <small class="fs-6 text-muted fw-normal">low</small> / ${d.outOfStockProducts} <small class="fs-6 text-muted fw-normal">OOS</small></div>
      <div class="kpi-sub text-warning fw-semibold">Pending POs: ${d.pendingPurchaseOrders}</div></div>
      <div class="kpi-icon-wrap" style="background:#fee2e2;color:#dc2626;"><i class="bi bi-exclamation-triangle"></i></div>
    </div></div>
  `;

  if (typeof Plotly === 'undefined') {
    ensurePlotlyLoaded().then(() => renderCurrentView()).catch(() => {});
    return;
  }
  const fcSeries = analyticsData?.forecastAnalytics?.actualVsPredicted?.[0];
  if (fcSeries && (fcSeries.histX?.length || fcSeries.futX?.length)) {
    Plotly.newPlot('dashboardForecastChart', [
      { x: fcSeries.histX, y: fcSeries.histY, name: `Actual (${fcSeries.productName})`, type: 'scatter', mode: 'lines+markers', fill: 'tozeroy', fillcolor: 'rgba(79,70,229,0.08)', line: { color: '#4f46e5', width: 3, shape: 'spline' } },
      { x: fcSeries.futX, y: fcSeries.futY, name: `Predicted (${fcSeries.modelName})`, type: 'scatter', mode: 'lines+markers', line: { color: '#10b981', width: 2.5, dash: 'dash', shape: 'spline' } }
    ], { margin: { t: 10, r: 15, l: 40, b: 32 }, legend: { orientation: 'h', y: 1.12 }, yaxis: { title: 'Units', gridcolor: '#f1f5f9' }, xaxis: { showgrid: false } }, { responsive: true, displayModeBar: false });
  } else {
    const daily = analyticsData?.salesAnalytics?.daily || [];
    if (daily.length > 0) {
      Plotly.newPlot('dashboardForecastChart', [
        { x: daily.map(x => x.period), y: daily.map(x => x.units), name: 'Actual Daily Units Sold', type: 'scatter', mode: 'lines+markers', fill: 'tozeroy', fillcolor: 'rgba(79,70,229,0.08)', line: { color: '#4f46e5', width: 3, shape: 'spline' } }
      ], { margin: { t: 10, r: 15, l: 40, b: 32 }, legend: { orientation: 'h', y: 1.12 }, yaxis: { title: 'Units', gridcolor: '#f1f5f9' }, xaxis: { showgrid: false } }, { responsive: true, displayModeBar: false });
    } else {
      Plotly.purge('dashboardForecastChart');
      document.getElementById('dashboardForecastChart').innerHTML = '<div class="text-muted small text-center py-5">No saved forecasts or sales history yet. Record sales or run a forecast to visualize Actual vs. Predicted demand.</div>';
    }
  }

  // Category Revenue Donut
  const catTotals = {};
  state.products.forEach(p => { catTotals[p.category] = (catTotals[p.category] || 0) + Math.round(p.avgDailyDemand * 30 * p.sellingPrice); });
  Plotly.newPlot('dashboardCategoryChart', [{
    labels: Object.keys(catTotals), values: Object.values(catTotals),
    type: 'pie', hole: 0.56, textinfo: 'label+percent',
    marker: { colors: ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b'] }
  }], { margin: { t: 10, r: 10, l: 10, b: 10 }, showlegend: false }, { responsive: true, displayModeBar: false });

  // Stock vs ROP Grouped Bar (Top 6 active items)
  const top6 = state.products.slice(0, 6);
  Plotly.newPlot('dashboardStockRopChart', [
    { x: top6.map(p => p.name.split('(')[0].trim()), y: top6.map(p => p.stock), name: 'Current Stock', type: 'bar', marker: { color: '#4f46e5' } },
    { x: top6.map(p => p.name.split('(')[0].trim()), y: top6.map(p => calcReplenishment(p).rop), name: 'Reorder Point (ROP)', type: 'bar', marker: { color: '#f59e0b' } }
  ], { barmode: 'group', margin: { t: 10, r: 15, l: 40, b: 55 }, legend: { orientation: 'h', y: 1.15 }, yaxis: { title: 'Units', gridcolor: '#f1f5f9' } }, { responsive: true, displayModeBar: false });

  document.getElementById('dashboardRecentActivity').innerHTML = state.transactions.slice(0, 5).map(tx => {
    const p = getProduct(tx.productId);
    const cls = tx.change > 0 ? 'text-success' : 'text-danger';
    return `<div class="list-group-item px-0 d-flex justify-content-between align-items-center">
      <div><div class="fw-semibold">${p ? p.name : tx.productId}</div><small class="text-muted">${tx.type} • ${tx.ref}</small></div>
      <span class="fw-bold ${cls}">${tx.change > 0 ? '+' : ''}${tx.change}</span>
    </div>`;
  }).join('');

  const alertRows = state.products
    .filter(p => p.status !== 'Inactive')
    .map(p => ({ p, r: calcReplenishment(p) }))
    .filter(x => x.r.needsReorder)
    .sort((a, b) => a.p.stock - b.p.stock || a.r.daysCover - b.r.daysCover)
    .map(({ p, r }) => {
      const badgeCls = p.stock === 0 ? 'badge-soft-danger' : (r.isUrgent ? 'badge-soft-danger' : 'badge-soft-warning');
      const label = p.stock === 0 ? 'Out of Stock' : (r.isUrgent ? `Urgent (${r.daysCover}d left)` : 'Below ROP');
      return `<tr>
        <td class="fw-semibold">${escapeHtml(p.name)}</td><td>${p.stock}</td><td>${r.openPo}</td><td>${r.rop}</td>
        <td class="fw-bold">${r.suggestedOrder} units</td>
        <td><span class="badge ${badgeCls}">${label}</span></td>
      </tr>`;
    }).join('');
  document.getElementById('dashboardAlertsBody').innerHTML = alertRows || '<tr><td colspan="6" class="text-center text-muted py-3">All active products are above their Reorder Point.</td></tr>';
}

// 2. CATEGORIES & PRODUCTS
function renderCategories() {
  const container = document.getElementById('categoriesContainer');
  if (!container) return;
  const q = (document.getElementById('categorySearch')?.value || '').toLowerCase();
  const canEdit = state.currentRole === 'admin' || state.currentRole === 'manager';
  const canDelete = state.currentRole === 'admin';
  const cats = (state.categories || []).filter(c => c.name.toLowerCase().includes(q));

  if (!cats.length) {
    container.innerHTML = '<span class="small text-muted">No categories found. Add one to organize your catalog.</span>';
    return;
  }

  container.innerHTML = cats.map(c => {
    const prodCount = state.products.filter(p => p.category === c.name && p.status !== 'Inactive').length;
    const stockVal = state.products
      .filter(p => p.category === c.name && p.status !== 'Inactive')
      .reduce((s, p) => s + p.stock * p.costPrice, 0);
    return `<div class="border rounded-pill px-3 py-1 bg-light d-inline-flex align-items-center gap-2 small">
      <a href="#" class="text-decoration-none fw-semibold text-dark" onclick="filterByCategory('${escapeHtml(c.name)}'); return false;" title="${escapeHtml(c.description || 'Filter products')}">
        ${escapeHtml(c.name)} <span class="badge bg-secondary-subtle text-dark ms-1">${prodCount}</span>
        <span class="text-muted ms-1">(₹${Math.round(stockVal).toLocaleString('en-IN')})</span>
      </a>
      ${canEdit ? `<button type="button" class="btn btn-link btn-sm p-0 text-secondary" onclick="openCategoryModal(${c.id})" title="Edit Category"><i class="bi bi-pencil"></i></button>` : ''}
      ${canDelete && prodCount === 0 ? `<button type="button" class="btn btn-link btn-sm p-0 text-danger" onclick="deleteCategory(${c.id}, '${escapeHtml(c.name)}')" title="Delete Unused Category"><i class="bi bi-x-lg"></i></button>` : ''}
    </div>`;
  }).join('');
}

function filterByCategory(catName) {
  const el = document.getElementById('productCategoryFilter');
  if (el) el.value = catName;
  productPage = 1;
  renderProducts();
}

function openCategoryModal(id = null) {
  const cat = id ? (state.categories || []).find(c => c.id === id) : null;
  document.getElementById('catModalTitle').textContent = cat ? 'Edit Category' : 'Add Category';
  document.getElementById('catId').value = cat ? cat.id : '';
  document.getElementById('catName').value = cat ? cat.name : '';
  document.getElementById('catDesc').value = cat ? (cat.description || '') : '';
  new bootstrap.Modal(document.getElementById('categoryModal')).show();
}

async function handleSaveCategory(e) {
  e.preventDefault();
  const id = document.getElementById('catId').value;
  const name = document.getElementById('catName').value.trim();
  const description = document.getElementById('catDesc').value.trim();
  if (!name) return;

  if (dbConnected) {
    try {
      const res = await apiRequest('/api/categories', {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(id ? { id: Number(id), name, description } : { name, description })
      });
      if (id) {
        const old = state.categories.find(c => c.id === Number(id));
        const oldName = old?.name;
        if (old) { old.name = name; old.description = description; }
        if (oldName && oldName !== name) {
          state.products.forEach(p => { if (p.category === oldName) p.category = name; });
        }
      } else {
        state.categories.push(res.category);
      }
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
  bootstrap.Modal.getInstance(document.getElementById('categoryModal')).hide();
  populateDropdowns();
  renderCategories();
  renderProducts();
  showToast(id ? `Updated category "${name}".` : `Added category "${name}".`);
}

async function deleteCategory(id, name) {
  if (!confirm(`Delete unused category "${name}"?`)) return;
  if (dbConnected) {
    try {
      await apiRequest(`/api/categories?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
  state.categories = (state.categories || []).filter(c => c.id !== id);
  populateDropdowns();
  renderCategories();
  showToast(`Deleted category "${name}".`, 'secondary');
}

function renderProducts() {
  renderCategories();
  const q = (document.getElementById('productSearch').value || '').toLowerCase();
  const cat = document.getElementById('productCategoryFilter').value;
  const statusFilter = document.getElementById('productStatusFilter')?.value || '';
  const sortBy = document.getElementById('productSortSelect')?.value || 'newest';

  let filtered = state.products.filter(p =>
    (!cat || p.category === cat) &&
    (!statusFilter || (p.status || 'Active') === statusFilter) &&
    (p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q))
  );

  if (sortBy === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name));
  else if (sortBy === 'stock_asc') filtered.sort((a, b) => a.stock - b.stock);
  else if (sortBy === 'price_desc') filtered.sort((a, b) => b.sellingPrice - a.sellingPrice);

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / PRODUCT_PAGE_SIZE));
  if (productPage > totalPages) productPage = totalPages;
  const startIdx = (productPage - 1) * PRODUCT_PAGE_SIZE;
  const pageItems = filtered.slice(startIdx, startIdx + PRODUCT_PAGE_SIZE);

  document.getElementById('productsTableBody').innerHTML = pageItems.length
    ? pageItems.map(p => {
        const r = calcReplenishment(p);
        const sup = getSupplier(p.supplierId);
        const isInactive = p.status === 'Inactive';
        const badge = isInactive
          ? '<span class="badge bg-secondary-subtle text-dark">Inactive</span>'
          : (p.stock === 0 ? '<span class="badge badge-soft-danger">Out of Stock</span>'
            : (r.isUrgent ? '<span class="badge badge-soft-danger">Urgent</span>'
              : (r.needsReorder ? '<span class="badge badge-soft-warning">Low Stock</span>' : '<span class="badge badge-soft-success">Healthy</span>')));
        const canEdit = state.currentRole === 'admin' || state.currentRole === 'manager';
        const canDelete = state.currentRole === 'admin';
        const actionsHtml = `<td class="text-nowrap">
          <button class="btn btn-sm btn-outline-primary py-0 px-1 me-1" onclick="openProductDetailsModal('${p.id}')" title="Details"><i class="bi bi-eye"></i></button>
          ${canEdit ? `<button class="btn btn-sm btn-outline-secondary py-0 px-1 me-1" onclick="openEditProductModal('${p.id}')" title="Edit"><i class="bi bi-pencil"></i></button>` : ''}
          ${canDelete ? `<button class="btn btn-sm btn-outline-warning py-0 px-1 me-1" onclick="toggleProductStatus('${p.id}')" title="${isInactive ? 'Activate' : 'Deactivate'}"><i class="bi ${isInactive ? 'bi-play-circle' : 'bi-pause-circle'}"></i></button>` : ''}
          ${canDelete ? `<button class="btn btn-sm btn-outline-danger py-0 px-1" onclick="deleteProduct('${p.id}')" title="Delete"><i class="bi bi-trash"></i></button>` : ''}
        </td>`;
        return `<tr class="${isInactive ? 'opacity-75' : ''}"><td><code>${escapeHtml(p.sku)}</code></td><td class="fw-semibold">${escapeHtml(p.name)}</td><td>${escapeHtml(p.category)}</td>
          <td>${escapeHtml(sup.name)} <small class="text-muted">(${sup.leadTime}d)</small></td>
          <td>₹${p.costPrice} / <strong>₹${p.sellingPrice}</strong></td><td class="fw-bold">${p.stock}</td><td>${r.rop}</td><td>${badge}</td>
          ${actionsHtml}</tr>`;
      }).join('')
    : '<tr><td colspan="9" class="text-center text-muted py-3">No matching products found.</td></tr>';

  const pagEl = document.getElementById('productsPagination');
  if (pagEl) {
    const showFrom = total ? startIdx + 1 : 0;
    const showTo = Math.min(startIdx + PRODUCT_PAGE_SIZE, total);
    pagEl.innerHTML = `
      <span>Showing ${showFrom}–${showTo} of ${total} products</span>
      <div class="btn-group btn-group-sm">
        <button class="btn btn-outline-secondary" ${productPage <= 1 ? 'disabled' : ''} onclick="productPage--; renderProducts()">Prev</button>
        <button class="btn btn-outline-secondary disabled">Page ${productPage} / ${totalPages}</button>
        <button class="btn btn-outline-secondary" ${productPage >= totalPages ? 'disabled' : ''} onclick="productPage++; renderProducts()">Next</button>
      </div>
    `;
  }
}

function openProductDetailsModal(id) {
  const p = getProduct(id);
  if (!p) return;
  const r = calcReplenishment(p);
  const sup = getSupplier(p.supplierId);
  const margin = p.sellingPrice > 0 ? (((p.sellingPrice - p.costPrice) / p.sellingPrice) * 100).toFixed(1) : '0.0';
  const recentTx = state.transactions.filter(t => t.productId === p.id).slice(0, 5);
  document.getElementById('pdModalTitle').textContent = `${p.name} (${p.sku})`;
  document.getElementById('pdModalBody').innerHTML = `
    <div class="row g-3 small mb-3">
      <div class="col-md-6">
        <div><strong>Product Code:</strong> <code>${escapeHtml(p.sku)}</code></div>
        <div><strong>Category:</strong> ${escapeHtml(p.category)}</div>
        <div><strong>Supplier:</strong> ${escapeHtml(sup.name)} (${sup.leadTime}d lead)</div>
        <div><strong>Status:</strong> ${escapeHtml(p.status || 'Active')}</div>
        <div><strong>Description:</strong> ${escapeHtml(p.description || '—')}</div>
      </div>
      <div class="col-md-6">
        <div><strong>Cost / Selling:</strong> ₹${p.costPrice} / ₹${p.sellingPrice} (${margin}% margin)</div>
        <div><strong>Available Stock:</strong> ${p.stock} units (${r.daysCover}d cover)</div>
        <div><strong>Safety Stock / ROP:</strong> ${r.safetyStock} / ${r.rop} units</div>
        <div><strong>Created / Updated:</strong> ${p.createdAt || '—'} / ${p.updatedAt || '—'}</div>
      </div>
    </div>
    <h6 class="fw-bold small mb-2">Recent Inventory Ledger Entries</h6>
    <div class="table-responsive"><table class="table table-sm table-bordered mb-0">
      <thead class="table-light"><tr><th>TX ID</th><th>Date</th><th>Type</th><th>Prev</th><th>Change</th><th>New Bal</th><th>Ref</th></tr></thead>
      <tbody>${recentTx.length ? recentTx.map(t => `<tr><td><code>${escapeHtml(t.id)}</code></td><td>${escapeHtml(t.date)}</td><td>${escapeHtml(t.type)}</td><td>${t.previousBalance ?? '—'}</td><td>${t.change > 0 ? '+' + t.change : t.change}</td><td>${t.balance}</td><td><code>${escapeHtml(t.ref)}</code></td></tr>`).join('') : '<tr><td colspan="7" class="text-center text-muted">No ledger movements yet.</td></tr>'}</tbody>
    </table></div>
  `;
  new bootstrap.Modal(document.getElementById('productDetailsModal')).show();
}

async function toggleProductStatus(id) {
  const p = getProduct(id);
  if (!p) return;
  const nextStatus = p.status === 'Inactive' ? 'Active' : 'Inactive';
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/products', {
        method: 'PATCH',
        body: JSON.stringify({ id, status: nextStatus })
      });
      const idx = state.products.findIndex(x => x.id === id);
      if (idx >= 0) state.products[idx] = res.product;
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  } else {
    p.status = nextStatus;
  }
  renderCurrentView();
  showToast(`${p.name} marked ${nextStatus}.`);
}

function openEditProductModal(id) {
  const p = getProduct(id);
  if (!p) return;
  document.getElementById('epId').value = p.id;
  document.getElementById('epName').value = p.name;
  document.getElementById('epSku').value = p.sku;
  document.getElementById('epCategory').value = p.category;
  document.getElementById('epSupplier').value = p.supplierId;
  document.getElementById('epCost').value = p.costPrice;
  document.getElementById('epPrice').value = p.sellingPrice;
  document.getElementById('epStock').value = p.stock;
  document.getElementById('epSafety').value = p.safetyStock ?? Math.round(p.avgDailyDemand * p.bufferDays);
  document.getElementById('epRop').value = p.reorderThreshold || calcReplenishment(p).rop;
  document.getElementById('epStatus').value = p.status || 'Active';
  document.getElementById('epDesc').value = p.description || '';
  new bootstrap.Modal(document.getElementById('editProductModal')).show();
}

async function handleEditProduct(e) {
  e.preventDefault();
  const payload = {
    id: document.getElementById('epId').value,
    name: document.getElementById('epName').value.trim(),
    sku: document.getElementById('epSku').value.trim(),
    category: document.getElementById('epCategory').value,
    supplierId: document.getElementById('epSupplier').value,
    costPrice: Number(document.getElementById('epCost').value),
    sellingPrice: Number(document.getElementById('epPrice').value),
    safetyStock: Number(document.getElementById('epSafety').value),
    reorderThreshold: Number(document.getElementById('epRop').value),
    status: document.getElementById('epStatus').value,
    description: document.getElementById('epDesc').value.trim()
  };
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/products', { method: 'PUT', body: JSON.stringify(payload) });
      const idx = state.products.findIndex(x => x.id === payload.id);
      if (idx >= 0) state.products[idx] = res.product;
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  } else {
    const p = getProduct(payload.id);
    if (p) Object.assign(p, payload);
  }
  bootstrap.Modal.getInstance(document.getElementById('editProductModal')).hide();
  renderCurrentView();
  showToast(`Updated "${payload.name}".`);
}

async function deleteProduct(id) {
  const p = getProduct(id);
  if (!p || !confirm(`Delete product "${p.name}"?`)) return;
  if (dbConnected) {
    try {
      await apiRequest(`/api/products?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
  state.products = state.products.filter(x => x.id !== id);
  renderCurrentView();
  showToast(`Deleted "${p.name}".`, 'secondary');
}

async function handleAddProduct(e) {
  e.preventDefault();
  const payload = {
    sku: document.getElementById('npSku')?.value.trim() || '',
    name: document.getElementById('npName').value.trim(),
    category: document.getElementById('npCategory').value,
    supplierId: document.getElementById('npSupplier').value,
    costPrice: Number(document.getElementById('npCost').value),
    sellingPrice: Number(document.getElementById('npPrice').value),
    stock: Number(document.getElementById('npStock').value),
    safetyStock: Number(document.getElementById('npSafety')?.value || 6),
    description: document.getElementById('npDesc')?.value.trim() || ''
  };
  let newProd;
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/products', { method: 'POST', body: JSON.stringify(payload) });
      newProd = res.product;
      if (res.transaction) state.transactions.unshift(res.transaction);
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  } else {
    const nextNum = state.products.reduce((max, p) => {
      const m = String(p.sku || '').match(/^P(\d+)$/);
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0) + 1;
    const autoSku = payload.sku || `P${String(nextNum).padStart(3, '0')}`;
    newProd = {
      id: 'P' + (101 + state.products.length),
      ...payload,
      sku: autoSku,
      bufferDays: 2, avgDailyDemand: 3.0, historyDays: 0, abcClass: 'C', daysSinceLastSale: 0,
      status: 'Active', modelUsed: 'Moving Average (Cold-Start <14d)'
    };
  }
  state.products.unshift(newProd);
  bootstrap.Modal.getInstance(document.getElementById('addProductModal')).hide();
  e.target.reset();
  renderCurrentView();
  showToast(`Added "${newProd.name}" (${newProd.sku || newProd.id})${newProd.stock > 0 ? ' + Opening Balance logged' : ''}.`);
}

// 3. SUPPLIERS
function renderSuppliers() {
  const canDelete = state.currentRole === 'admin';
  document.getElementById('suppliersGrid').innerHTML = state.suppliers.map(s => {
    const count = state.products.filter(p => p.supplierId === s.id && p.status !== 'Inactive').length;
    return `<div class="col-md-6 col-xl-3"><div class="card-sw p-3 h-100 d-flex flex-column justify-content-between">
      <div>
        <div class="d-flex justify-content-between align-items-start mb-2"><h6 class="fw-bold mb-0"><code class="me-1">${escapeHtml(s.supplierCode || s.id)}</code>${escapeHtml(s.name)}</h6>
        <span class="badge badge-soft-info">${s.leadTime}d Lead</span></div>
        <div class="small text-muted mb-1"><i class="bi bi-geo-alt me-1"></i>${escapeHtml(s.city)}${s.address ? ` — ${escapeHtml(s.address)}` : ''}</div>
        <div class="small text-muted mb-1"><i class="bi bi-telephone me-1"></i>${escapeHtml(s.contact)}</div>
        <div class="small text-muted mb-2"><i class="bi bi-envelope me-1"></i>${escapeHtml(s.email)}</div>
        <div class="small fw-semibold mb-2">${count} linked product(s)</div>
      </div>
      <div class="d-flex gap-1 pt-2 border-top">
        <button class="btn btn-sm btn-outline-primary" onclick="openSupplierDetailsModal('${s.id}')" title="Performance & History"><i class="bi bi-bar-chart"></i></button>
        <button class="btn btn-sm btn-outline-secondary flex-fill" onclick="openEditSupplierModal('${s.id}')"><i class="bi bi-pencil me-1"></i>Edit</button>
        ${canDelete ? `<button class="btn btn-sm btn-outline-danger" onclick="deleteSupplier('${s.id}')" title="Delete"><i class="bi bi-trash"></i></button>` : ''}
      </div>
    </div></div>`;
  }).join('') || '<div class="col-12 text-muted small">No suppliers yet. Click Add Supplier to register one.</div>';
}

async function openSupplierDetailsModal(id) {
  const s = getSupplier(id);
  document.getElementById('sdModalTitle').textContent = `${s.name} — Performance & History`;
  const bodyEl = document.getElementById('sdModalBody');
  bodyEl.innerHTML = '<div class="text-muted small">Loading supplier analytics...</div>';
  new bootstrap.Modal(document.getElementById('supplierDetailsModal')).show();

  if (dbConnected) {
    try {
      const res = await apiRequest(`/api/suppliers?id=${encodeURIComponent(id)}`);
      const perf = res.performance;
      bodyEl.innerHTML = `
        <div class="row g-2 mb-3 small">
          <div class="col-md-3"><div class="p-2 border rounded bg-light"><strong>Total POs</strong><div class="fs-5 fw-bold">${perf.totalPos}</div></div></div>
          <div class="col-md-3"><div class="p-2 border rounded bg-light"><strong>Received</strong><div class="fs-5 fw-bold text-success">${perf.receivedPos}</div></div></div>
          <div class="col-md-3"><div class="p-2 border rounded bg-light"><strong>Fulfillment</strong><div class="fs-5 fw-bold">${perf.fulfillmentRate}%</div></div></div>
          <div class="col-md-3"><div class="p-2 border rounded bg-light"><strong>Total Spend</strong><div class="fs-5 fw-bold">₹${Math.round(perf.totalSpend).toLocaleString('en-IN')}</div></div></div>
        </div>
        <h6 class="fw-bold small">Supplied Products (${res.products.length})</h6>
        <ul class="small mb-3">${res.products.length ? res.products.map(p => `<li><strong>${escapeHtml(p.name)}</strong> (<code>${escapeHtml(p.sku)}</code>) — Stock: ${p.stock}</li>`).join('') : '<li class="text-muted">No products linked.</li>'}</ul>
        <h6 class="fw-bold small">Purchase History (${res.purchaseOrders.length})</h6>
        <div class="table-responsive"><table class="table table-sm table-bordered mb-0">
          <thead class="table-light"><tr><th>PO ID</th><th>Date</th><th>Qty</th><th>Unit Cost</th><th>Status</th></tr></thead>
          <tbody>${res.purchaseOrders.length ? res.purchaseOrders.map(po => `<tr><td><code>${po.id}</code></td><td>${po.date}</td><td>${po.qty}</td><td>₹${po.unitCost}</td><td>${po.status}</td></tr>`).join('') : '<tr><td colspan="5" class="text-center text-muted">No POs yet.</td></tr>'}</tbody>
        </table></div>
      `;
      return;
    } catch (err) {
      bodyEl.innerHTML = `<div class="text-danger small">${escapeHtml(err.message)}</div>`;
      return;
    }
  }
}

function openEditSupplierModal(id) {
  const s = getSupplier(id);
  if (!s) return;
  document.getElementById('esId').value = s.id;
  document.getElementById('esName').value = s.name;
  document.getElementById('esContact').value = s.contact;
  document.getElementById('esEmail').value = s.email;
  document.getElementById('esLead').value = s.leadTime;
  document.getElementById('esCity').value = s.city;
  document.getElementById('esAddress').value = s.address || '';
  new bootstrap.Modal(document.getElementById('editSupplierModal')).show();
}

async function handleEditSupplier(e) {
  e.preventDefault();
  const payload = {
    id: document.getElementById('esId').value,
    name: document.getElementById('esName').value.trim(),
    contact: document.getElementById('esContact').value.trim(),
    email: document.getElementById('esEmail').value.trim(),
    leadTime: Number(document.getElementById('esLead').value),
    city: document.getElementById('esCity').value.trim(),
    address: document.getElementById('esAddress').value.trim()
  };
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/suppliers', { method: 'PUT', body: JSON.stringify(payload) });
      const idx = state.suppliers.findIndex(x => x.id === payload.id);
      if (idx >= 0) state.suppliers[idx] = res.supplier;
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  } else {
    const s = getSupplier(payload.id);
    if (s) Object.assign(s, payload);
  }
  bootstrap.Modal.getInstance(document.getElementById('editSupplierModal')).hide();
  renderCurrentView();
  showToast(`Updated supplier "${payload.name}".`);
}

async function deleteSupplier(id) {
  const s = getSupplier(id);
  if (!s || !confirm(`Delete supplier "${s.name}"?`)) return;
  if (dbConnected) {
    try {
      await apiRequest(`/api/suppliers?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
  state.suppliers = state.suppliers.filter(x => x.id !== id);
  renderCurrentView();
  showToast(`Deleted supplier "${s.name}".`, 'secondary');
}

async function handleAddSupplier(e) {
  e.preventDefault();
  const payload = {
    name: document.getElementById('nsName').value.trim(),
    contact: document.getElementById('nsContact').value.trim(),
    email: document.getElementById('nsEmail').value.trim(),
    leadTime: Number(document.getElementById('nsLead').value),
    city: document.getElementById('nsCity').value.trim(),
    address: document.getElementById('nsAddress')?.value.trim() || ''
  };
  let supplier;
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/suppliers', { method: 'POST', body: JSON.stringify(payload) });
      supplier = res.supplier;
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  } else {
    supplier = { id: 'S0' + (state.suppliers.length + 1), ...payload };
  }
  state.suppliers.push(supplier);
  bootstrap.Modal.getInstance(document.getElementById('addSupplierModal')).hide();
  e.target.reset();
  renderSuppliers();
  showToast('Supplier added successfully.');
}

// 4. PURCHASES
function renderPurchases() {
  const canApprove = state.currentRole === 'admin' || state.currentRole === 'manager';
  const canDelete = state.currentRole === 'admin';
  document.getElementById('purchasesTableBody').innerHTML = state.purchaseOrders.map(po => {
    const p = getProduct(po.productId);
    const s = getSupplier(po.supplierId);
    const received = Number(po.receivedQty || (po.status === 'Received' ? po.qty : 0));
    const isPending = po.status === 'Pending';
    const isReceivable = ['Pending', 'Approved', 'Partially Received'].includes(po.status);
    const badgeCls = po.status === 'Received'
      ? 'badge-soft-success'
      : (po.status === 'Cancelled' ? 'bg-secondary-subtle text-dark' : (po.status === 'Approved' || po.status === 'Partially Received' ? 'badge-soft-info' : 'badge-soft-warning'));
    return `<tr><td><code>${escapeHtml(po.poNumber || po.id)}</code></td><td>${escapeHtml(po.date)}</td><td class="fw-semibold">${p ? `<code>${escapeHtml(p.sku)}</code> ${escapeHtml(p.name)}` : escapeHtml(po.productId)}</td>
      <td>${escapeHtml(s.name)}</td><td>${received} / ${po.qty}</td><td>₹${Math.round(po.qty * po.unitCost).toLocaleString('en-IN')}</td>
      <td><span class="badge ${badgeCls}">${escapeHtml(po.status)}</span></td>
      <td class="text-nowrap">${isReceivable
        ? `${isPending && canApprove ? `<button class="btn btn-sm btn-outline-primary me-1" onclick="approvePo('${po.id}')">Approve</button>` : ''}<button class="btn btn-sm btn-success me-1" onclick="openPartialReceiveModal('${po.id}')"><i class="bi bi-box-arrow-in-down me-1"></i>Receive</button>${received === 0 && canApprove ? `<button class="btn btn-sm btn-outline-warning me-1" onclick="cancelPo('${po.id}')" title="Cancel PO">Cancel</button>` : ''}${received === 0 && canDelete ? `<button class="btn btn-sm btn-outline-danger" onclick="deletePo('${po.id}')" title="Delete PO"><i class="bi bi-trash"></i></button>` : ''}`
        : '<span class="text-muted small">Closed</span>'}</td></tr>`;
  }).join('') || '<tr><td colspan="8" class="text-center text-muted py-3">No purchase orders yet.</td></tr>';
}

async function approvePo(poId) {
  const po = state.purchaseOrders.find(x => x.id === poId);
  if (!po || po.status !== 'Pending') return;
  if (dbConnected) {
    try {
      await apiRequest('/api/purchases', {
        method: 'PATCH',
        body: JSON.stringify({ poId, action: 'approve' })
      });
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
  po.status = 'Approved';
  renderPurchases();
  showToast(`Approved Purchase Order ${poId}.`, 'info');
}

async function cancelPo(poId) {
  if (!confirm(`Cancel Purchase Order ${poId}?`)) return;
  const po = state.purchaseOrders.find(x => x.id === poId);
  if (!po) return;
  if (dbConnected) {
    try {
      await apiRequest('/api/purchases', { method: 'PATCH', body: JSON.stringify({ poId, action: 'cancel' }) });
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
  po.status = 'Cancelled';
  renderPurchases();
  showToast(`Cancelled PO ${poId}.`, 'secondary');
}

function handleCreatePo(e) {
  e.preventDefault();
  const prod = getProduct(document.getElementById('poProductSelect').value);
  if (!prod) { showToast('Add a product first before creating a PO.', 'warning'); return; }
  const qty = Number(document.getElementById('poQtyInput').value);
  const supplierId = document.getElementById('poSupplierSelect')?.value || prod.supplierId;
  const unitCost = document.getElementById('poUnitCost')?.value !== '' ? Number(document.getElementById('poUnitCost').value) : prod.costPrice;
  createPoInternal(prod, qty, supplierId, unitCost);
  bootstrap.Modal.getInstance(document.getElementById('createPoModal')).hide();
}

async function createPoInternal(prod, qty, supplierId = null, unitCost = null) {
  const idempotencyKey = `po_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/purchases', {
        method: 'POST',
        body: JSON.stringify({ productId: prod.id, qty, supplierId: supplierId || prod.supplierId, unitCost: unitCost ?? prod.costPrice, idempotencyKey })
      });
      state.purchaseOrders.unshift(res.po);
      showToast(`Created Pending ${res.po.id} for ${qty} × ${prod.name}.`);
      renderCurrentView();
      return;
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
  const poId = `PO-2026-0${12 + state.purchaseOrders.length}`;
  state.purchaseOrders.unshift({
    id: poId, productId: prod.id, supplierId: supplierId || prod.supplierId,
    qty, receivedQty: 0, unitCost: unitCost ?? prod.costPrice, status: 'Pending', date: '2026-12-07'
  });
  showToast(`Created Pending ${poId} for ${qty} × ${prod.name}.`);
  renderCurrentView();
}

function openPartialReceiveModal(poId) {
  const po = state.purchaseOrders.find(x => x.id === poId);
  if (!po) return;
  const prod = getProduct(po.productId);
  const remaining = Number(po.qty) - Number(po.receivedQty || 0);
  document.getElementById('recPoId').value = poId;
  document.getElementById('recPoInfo').textContent = `${poId} — ${prod ? prod.name : po.productId} (Remaining: ${remaining} of ${po.qty})`;
  const qtyEl = document.getElementById('recQtyInput');
  qtyEl.max = String(remaining);
  qtyEl.value = String(remaining);
  new bootstrap.Modal(document.getElementById('partialReceiveModal')).show();
}

async function handlePartialReceiveSubmit(e) {
  e.preventDefault();
  const poId = document.getElementById('recPoId').value;
  const receiveQty = Number(document.getElementById('recQtyInput').value);
  await receivePo(poId, receiveQty);
  bootstrap.Modal.getInstance(document.getElementById('partialReceiveModal')).hide();
}

async function receivePo(poId, receiveQty = null) {
  const po = state.purchaseOrders.find(x => x.id === poId);
  if (!po || !['Pending', 'Approved', 'Partially Received'].includes(po.status)) return;
  const prod = getProduct(po.productId);
  const remaining = Number(po.qty) - Number(po.receivedQty || 0);
  const qtyNow = receiveQty !== null ? Number(receiveQty) : remaining;
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/purchases', {
        method: 'PATCH',
        body: JSON.stringify({ poId, action: 'receive', receiveQty: qtyNow })
      });
      po.status = res.status;
      po.receivedQty = res.receivedQty;
      if (prod) prod.stock = res.newStock;
      state.transactions.unshift(res.transaction);
      renderCurrentView();
      showToast(`Received ${qtyNow} units of ${prod ? prod.name : po.productId}. Status: ${res.status}.`);
      return;
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
}

async function deletePo(poId) {
  if (!confirm(`Cancel & delete Purchase Order ${poId}?`)) return;
  if (dbConnected) {
    try {
      await apiRequest(`/api/purchases?poId=${encodeURIComponent(poId)}`, { method: 'DELETE' });
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
  state.purchaseOrders = state.purchaseOrders.filter(x => x.id !== poId);
  renderPurchases();
  showToast(`Deleted PO ${poId}.`, 'secondary');
}

// 5. SALES, POS & RETURNS
function filterSaleProducts() {
  const q = (document.getElementById('saleProductSearch')?.value || '').toLowerCase();
  const sel = document.getElementById('saleProductSelect');
  if (!sel) return;
  const activeProds = state.products.filter(p => p.status !== 'Inactive' && (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)));
  sel.innerHTML = activeProds.map(p => `<option value="${p.id}">${escapeHtml(p.name)} [${escapeHtml(p.sku)}] (Stock: ${p.stock})</option>`).join('');
}

function renderSales() {
  document.getElementById('saleCartBody').innerHTML = saleCart.length
    ? saleCart.map((item, idx) => `<tr><td><code>${escapeHtml(item.sku || '')}</code> ${escapeHtml(item.name)}</td>
        <td class="text-nowrap">
          <button class="btn btn-sm btn-outline-secondary py-0 px-1" onclick="changeCartQty(${idx}, -1)">-</button>
          <span class="mx-1 fw-semibold">${item.qty}</span>
          <button class="btn btn-sm btn-outline-secondary py-0 px-1" onclick="changeCartQty(${idx}, 1)">+</button>
        </td>
        <td>₹${item.unitPrice}</td><td>₹${(item.qty * item.unitPrice).toLocaleString('en-IN')}</td>
        <td><button class="btn btn-sm btn-link text-danger p-0" onclick="removeCartItem(${idx})"><i class="bi bi-trash"></i></button></td></tr>`).join('')
    : '<tr><td colspan="5" class="text-center text-muted py-3">No items added to bill yet.</td></tr>';

  const subtotal = saleCart.reduce((s, i) => s + i.qty * i.unitPrice, 0);
  const totalCost = saleCart.reduce((s, i) => s + i.qty * i.unitCost, 0);
  const discPct = Number(document.getElementById('saleDiscountPct')?.value || 0);
  const taxPct = Number(document.getElementById('saleTaxPct')?.value || 0);
  const discAmt = (subtotal * discPct) / 100;
  const taxable = subtotal - discAmt;
  const taxAmt = (taxable * taxPct) / 100;
  const finalTotal = taxable + taxAmt;
  const profit = taxable - totalCost;

  const subEl = document.getElementById('saleCartSubtotal');
  const discEl = document.getElementById('saleCartDiscount');
  const taxEl = document.getElementById('saleCartTax');
  if (subEl) subEl.textContent = `₹${Math.round(subtotal).toLocaleString('en-IN')}`;
  if (discEl) discEl.textContent = `₹${Math.round(discAmt).toLocaleString('en-IN')}`;
  if (taxEl) taxEl.textContent = `₹${Math.round(taxAmt).toLocaleString('en-IN')}`;
  document.getElementById('saleCartTotal').textContent = `₹${Math.round(finalTotal).toLocaleString('en-IN')}`;
  document.getElementById('saleCartProfit').textContent = `₹${Math.round(profit).toLocaleString('en-IN')}`;

  document.getElementById('salesHistoryBody').innerHTML = state.sales.map(s => `<tr>
    <td><code>${escapeHtml(s.invoiceNumber || s.id)}</code></td><td class="small">${escapeHtml(s.date)}</td><td class="small">${escapeHtml(s.user)}</td>
    <td class="fw-semibold">₹${Math.round(s.total).toLocaleString('en-IN')}</td>
    <td class="text-success fw-semibold">₹${Math.round(s.profit).toLocaleString('en-IN')}</td>
    <td class="text-nowrap">
      <button class="btn btn-sm btn-outline-primary py-0 px-1 me-1" onclick="openInvoiceModal('${s.id}')" title="View / Print Invoice"><i class="bi bi-receipt"></i></button>
      <button class="btn btn-sm btn-outline-warning py-0 px-1" onclick="openReturnModal('${s.id}')" title="Customer Return"><i class="bi bi-arrow-return-left"></i></button>
    </td></tr>`).join('') || '<tr><td colspan="6" class="text-center text-muted py-3">No sales recorded yet.</td></tr>';
}

function addSaleLineItem() {
  const prod = getProduct(document.getElementById('saleProductSelect').value);
  if (!prod) { showToast('Add a product first before billing.', 'warning'); return; }
  const qty = Number(document.getElementById('saleQtyInput').value);
  if (!Number.isInteger(qty) || qty <= 0) return;
  const existingIdx = saleCart.findIndex(i => i.productId === prod.id);
  const existingQty = existingIdx >= 0 ? saleCart[existingIdx].qty : 0;
  if (existingQty + qty > prod.stock) {
    showToast(`Insufficient stock for ${prod.name} (Available: ${prod.stock}).`, 'danger');
    return;
  }
  if (existingIdx >= 0) {
    saleCart[existingIdx].qty += qty;
  } else {
    saleCart.push({ productId: prod.id, sku: prod.sku, name: prod.name, qty, unitPrice: prod.sellingPrice, unitCost: prod.costPrice });
  }
  renderSales();
}

function changeCartQty(idx, delta) {
  const item = saleCart[idx];
  if (!item) return;
  const prod = getProduct(item.productId);
  const nextQty = item.qty + delta;
  if (nextQty <= 0) {
    saleCart.splice(idx, 1);
  } else if (prod && nextQty > prod.stock) {
    showToast(`Max available stock for ${prod.name} is ${prod.stock}.`, 'warning');
    return;
  } else {
    item.qty = nextQty;
  }
  renderSales();
}

function removeCartItem(idx) { saleCart.splice(idx, 1); renderSales(); }

let saleSubmitting = false;
async function completeSale() {
  if (saleSubmitting) return;
  if (!saleCart.length) { showToast('Add at least one item to complete a sale.', 'warning'); return; }
  const discountPct = Number(document.getElementById('saleDiscountPct')?.value || 0);
  const taxPct = Number(document.getElementById('saleTaxPct')?.value || 0);
  const paymentMethod = document.getElementById('salePaymentMethod')?.value || 'Cash';
  const idempotencyKey = `sale_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const btn = document.getElementById('btnCompleteSale');

  if (dbConnected) {
    saleSubmitting = true;
    if (btn) btn.disabled = true;
    try {
      const res = await apiRequest('/api/sales', {
        method: 'POST',
        body: JSON.stringify({
          items: saleCart.map(i => ({ productId: i.productId, qty: i.qty })),
          discountPct,
          taxPct,
          paymentMethod,
          idempotencyKey
        })
      });
      Object.entries(res.updatedStocks || {}).forEach(([pid, newStock]) => {
        const prod = getProduct(pid);
        if (prod) {
          prod.stock = newStock;
          prod.daysSinceLastSale = 0;
        }
      });
      (res.transactions || []).reverse().forEach(tx => state.transactions.unshift(tx));
      state.sales.unshift(res.sale);
      saleCart = [];
      renderCurrentView();
      showToast(`Invoice ${res.sale.id} completed! Stock deducted & ₹${Math.round(res.sale.profit)} profit logged.`);
      openInvoiceModal(res.sale.id);
    } catch (err) {
      showToast(err.message, 'danger');
    } finally {
      saleSubmitting = false;
      if (btn) btn.disabled = false;
    }
  }
}

function openInvoiceModal(saleId) {
  const s = state.sales.find(x => x.id === saleId);
  if (!s) return;
  const invLabel = s.invoiceNumber || s.id;
  document.getElementById('invModalTitle').textContent = `Invoice ${invLabel}`;
  document.getElementById('invModalBody').innerHTML = `
    <div id="printableInvoiceArea" class="p-2">
      <div class="d-flex justify-content-between border-bottom pb-2 mb-3">
        <div>
          <h5 class="fw-bold mb-0">${escapeHtml(state.businessName || 'StockWise AI')}</h5>
          <div class="small text-muted">Retail Inventory &amp; POS Tax Invoice</div>
        </div>
        <div class="text-end small">
          <div><strong>Invoice No.:</strong> <code>${escapeHtml(invLabel)}</code></div>
          <div><strong>Date:</strong> ${escapeHtml(s.date)}</div>
          <div><strong>Payment:</strong> ${escapeHtml(s.paymentMethod || 'Cash')}</div>
        </div>
      </div>
      <div class="small mb-2"><strong>Billed By:</strong> ${escapeHtml(s.user)}</div>
      <table class="table table-sm table-bordered mb-3">
        <thead class="table-light"><tr><th>Description</th><th>Qty</th><th>Unit Price</th><th>Amount</th></tr></thead>
        <tbody>
          ${s.items.map(i => `<tr><td>${escapeHtml(i.name)}</td><td>${i.qty}</td><td>₹${i.unitPrice}</td><td>₹${(i.qty * i.unitPrice).toLocaleString('en-IN')}</td></tr>`).join('')}
        </tbody>
      </table>
      <div class="text-end small">
        <div>Subtotal: <strong>₹${Math.round(s.subtotal ?? s.total).toLocaleString('en-IN')}</strong></div>
        <div>Discount (${s.discountPct || 0}%): <strong>-₹${Math.round(s.discountAmount || 0).toLocaleString('en-IN')}</strong></div>
        <div>Tax / GST (${s.taxPct || 0}%): <strong>+₹${Math.round(s.taxAmount || 0).toLocaleString('en-IN')}</strong></div>
        <div class="fs-5 fw-bold mt-1">Grand Total: ₹${Math.round(s.total).toLocaleString('en-IN')}</div>
      </div>
    </div>
  `;
  new bootstrap.Modal(document.getElementById('invoiceModal')).show();
}

function printInvoiceModal() {
  const area = document.getElementById('printableInvoiceArea');
  if (!area) return;
  const win = window.open('', '_blank', 'width=800,height=650');
  win.document.write(`<html><head><title>Invoice</title><link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet"/></head><body class="p-4">${area.innerHTML}<script>window.onload=()=>{window.print();}</script></body></html>`);
  win.document.close();
}

function openReturnModal(saleId) {
  const s = state.sales.find(x => x.id === saleId);
  if (!s || !s.items.length) return;
  document.getElementById('retSaleId').value = s.id;
  document.getElementById('retSaleInfo').textContent = `Invoice ${s.id} (${s.date}) — Total ₹${Math.round(s.total)}`;
  document.getElementById('retProductSelect').innerHTML = s.items.map(i => `<option value="${i.productId}">${escapeHtml(i.name)} (Sold: ${i.qty})</option>`).join('');
  document.getElementById('retQtyInput').value = 1;
  document.getElementById('retReasonInput').value = '';
  new bootstrap.Modal(document.getElementById('returnModal')).show();
}

async function handleReturnSubmit(e) {
  e.preventDefault();
  const payload = {
    saleId: document.getElementById('retSaleId').value,
    productId: document.getElementById('retProductSelect').value,
    qty: Number(document.getElementById('retQtyInput').value),
    condition: document.getElementById('retConditionSelect').value,
    refundMethod: document.getElementById('retRefundMethod').value,
    reason: document.getElementById('retReasonInput').value.trim()
  };
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/returns', { method: 'POST', body: JSON.stringify(payload) });
      const prod = getProduct(payload.productId);
      if (prod) prod.stock = res.newStock;
      const sale = state.sales.find(x => x.id === payload.saleId);
      if (sale) sale.total = Math.max(0, sale.total - res.returnRecord.refundAmount);
      state.transactions.unshift(res.transaction);
      bootstrap.Modal.getInstance(document.getElementById('returnModal')).hide();
      renderCurrentView();
      showToast(`Return ${res.returnRecord.id} processed (₹${res.returnRecord.refundAmount} refund).`);
    } catch (err) {
      showToast(err.message, 'danger');
    }
  }
}

// 6. TRANSACTIONS
function renderTransactions() {
  const filter = document.getElementById('txTypeFilter').value;
  document.getElementById('transactionsTableBody').innerHTML = state.transactions
    .filter(tx => !filter || tx.type === filter)
    .map(tx => {
      const p = getProduct(tx.productId);
      const cls = tx.change > 0 ? 'text-success' : 'text-danger';
      return `<tr><td><code>${escapeHtml(tx.txNumber || tx.id)}</code></td><td class="small">${escapeHtml(tx.date)}</td><td class="fw-semibold">${p ? `<code>${escapeHtml(p.sku)}</code> ${escapeHtml(p.name)}` : escapeHtml(tx.productId)}</td>
        <td>${escapeHtml(tx.type)}</td><td>${tx.previousBalance ?? '—'}</td><td class="fw-bold ${cls}">${tx.change > 0 ? '+' : ''}${tx.change}</td><td>${tx.balance}</td>
        <td><code>${escapeHtml(tx.ref)}</code></td><td><span class="badge bg-light text-dark border">${escapeHtml(tx.actor)}</span></td><td class="small text-muted">${escapeHtml(tx.notes || '')}</td></tr>`;
    }).join('') || '<tr><td colspan="10" class="text-center text-muted py-3">No inventory movements recorded yet.</td></tr>';
}

async function handleStockAdjustment(e) {
  e.preventDefault();
  const payload = {
    productId: document.getElementById('adjProductSelect').value,
    type: document.getElementById('adjTypeSelect').value,
    qty: Number(document.getElementById('adjQtyInput').value),
    ref: document.getElementById('adjRefInput').value.trim(),
    notes: document.getElementById('adjNotesInput').value.trim()
  };
  if (!payload.productId || !Number.isInteger(payload.qty) || payload.qty === 0) {
    showToast('Enter a valid non-zero integer quantity.', 'warning');
    return;
  }
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/inventory', { method: 'POST', body: JSON.stringify(payload) });
      const prod = getProduct(payload.productId);
      if (prod) prod.stock = res.newStock;
      state.transactions.unshift(res.transaction);
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
  bootstrap.Modal.getInstance(document.getElementById('stockAdjustmentModal')).hide();
  e.target.reset();
  renderCurrentView();
  showToast('Inventory ledger entry recorded & stock updated.');
}

// 7. AI DEMAND FORECASTING
async function renderForecasting(notify = false) {
  await ensurePlotlyLoaded();
  const prod = getProduct(document.getElementById('forecastProductSelect').value) || state.products[0];
  const errBanner = document.getElementById('forecastErrorBanner');
  const coldBanner = document.getElementById('coldStartBanner');
  if (!prod) {
    if (errBanner) errBanner.classList.add('d-none');
    if (coldBanner) coldBanner.classList.add('d-none');
    document.getElementById('forecastSummaryBox').innerHTML = '<div class="text-muted small">No products yet. Add a product first to run forecasts.</div>';
    document.getElementById('modelComparisonBody').innerHTML = '';
    return;
  }
  const horizon = Number(document.getElementById('forecastHorizonSelect').value);
  const selectedModel = document.getElementById('forecastModelSelect').value;

  const renderBenchmarksTable = (productTestMetrics = null) => {
    const benchmarks = Array.isArray(productTestMetrics) && productTestMetrics.length > 0
      ? productTestMetrics
      : (Array.isArray(state.modelBenchmarks) ? state.modelBenchmarks : []);
    if (benchmarks.length > 0) {
      Plotly.newPlot('modelErrorChart', [
        { x: benchmarks.map(m => m.model), y: benchmarks.map(m => Number(m.mae) || 0), name: 'MAE', type: 'bar', marker: { color: '#4f46e5' } },
        { x: benchmarks.map(m => m.model), y: benchmarks.map(m => Number(m.rmse) || 0), name: 'RMSE', type: 'bar', marker: { color: '#0ea5e9' } }
      ], { barmode: 'group', margin: { t: 10, r: 10, l: 35, b: 35 }, legend: { orientation: 'h', y: 1.15 }, yaxis: { title: 'Error (Units)', gridcolor: '#f1f5f9' } }, { responsive: true, displayModeBar: false });

      document.getElementById('modelComparisonBody').innerHTML = benchmarks.map(m => `<tr>
        <td class="fw-semibold">${escapeHtml(m.model)}</td><td>${m.mae}</td><td>${m.rmse}</td><td>${escapeHtml(String(m.wape))}${typeof m.wape === 'number' ? '%' : ''}</td><td>${escapeHtml(String(m.bias))}${typeof m.bias === 'number' ? '%' : ''}</td>
        <td><span class="badge ${String(m.status).includes('Primary') ? 'badge-soft-success' : 'badge-soft-info'}">${escapeHtml(m.status)}</span></td></tr>`).join('');
    } else {
      Plotly.purge('modelErrorChart');
      document.getElementById('modelComparisonBody').innerHTML = '<tr><td colspan="6" class="text-muted small text-center py-3">No measured model evaluations yet. Click <strong>Retrain AI</strong> to train and evaluate models on real database sales history.</td></tr>';
    }
  };

  let data = null;
  let apiError = null;
  try {
    const resp = await fetch(`/api/forecast?productId=${encodeURIComponent(prod.id)}&horizon=${horizon}&model=${encodeURIComponent(selectedModel)}`, {
      credentials: 'same-origin'
    });
    data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok || !data.forecast) {
      apiError = (data && data.error) ? data.error : `ML forecasting request failed (HTTP ${resp.status}).`;
    }
  } catch (err) {
    apiError = `ML forecasting service unavailable: ${err.message}`;
  }

  if (apiError) {
    if (coldBanner) coldBanner.classList.add('d-none');
    if (errBanner) {
      errBanner.innerHTML = `<i class="bi bi-exclamation-triangle me-1"></i> <strong>Forecast Unavailable:</strong> ${escapeHtml(apiError)}`;
      errBanner.classList.remove('d-none');
    }
    document.getElementById('forecastActiveModelBadge').textContent = 'Unavailable';
    document.getElementById('forecastChartTitle').textContent = `${prod.name} — Forecast Unavailable`;
    Plotly.purge('forecastMainChart');
    document.getElementById('forecastSummaryBox').innerHTML = `
      <div class="alert alert-light border small mb-3">${escapeHtml(apiError)}</div>
      <div class="mb-2"><small class="text-muted">Training History Available</small><div class="fw-semibold">${prod.historyDays || 0} days</div></div>
      <div class="mb-3"><small class="text-muted">Current Stock</small><div class="fw-semibold">${prod.stock} units</div></div>
      <button class="btn btn-sm btn-outline-dark w-100" onclick="retrainAllModels()">Train Models on Database History</button>
    `;
    renderBenchmarksTable();
    if (notify) showToast(apiError, 'danger');
    return;
  }

  if (errBanner) errBanner.classList.add('d-none');
  const fc = data.forecast;
  const activeModel = fc.activeModel || 'Moving Average';
  const isColdStart = Boolean(fc.isColdStart);
  const histX = fc.histX || [];
  const histY = fc.histY || [];
  const futX = fc.futX || [];
  const futY = fc.futY || [];
  const futUpper = fc.futUpper || [];
  const futLower = fc.futLower || [];
  const totalPred = futY.reduce((a, b) => a + b, 0);

  if (coldBanner) coldBanner.classList.toggle('d-none', !isColdStart);
  document.getElementById('forecastActiveModelBadge').textContent = fc.modelVersion ? `${activeModel} (${fc.modelVersion})` : activeModel;
  document.getElementById('forecastChartTitle').textContent = `${prod.name} — ${horizon}-Day Demand Forecast`;

  Plotly.newPlot('forecastMainChart', [
    { x: futX, y: futUpper, name: '95% Upper', type: 'scatter', mode: 'lines', line: { width: 0 }, showlegend: false, hoverinfo: 'skip' },
    { x: futX, y: futLower, name: 'Prediction Band (95% CI)', type: 'scatter', mode: 'lines', fill: 'tonexty', fillcolor: 'rgba(16, 185, 129, 0.14)', line: { width: 0 } },
    { x: histX, y: histY, name: 'Historical Sales (DB)', type: 'scatter', mode: 'lines+markers', line: { color: '#64748b', width: 2.5, shape: 'spline' } },
    { x: futX, y: futY, name: `Predicted (${activeModel})`, type: 'scatter', mode: 'lines+markers', line: { color: '#4f46e5', width: 3, shape: 'spline' } }
  ], { margin: { t: 10, r: 15, l: 40, b: 35 }, legend: { orientation: 'h', y: 1.12 }, yaxis: { title: 'Units / Day', gridcolor: '#f1f5f9' } }, { responsive: true, displayModeBar: false });

  renderBenchmarksTable(fc.testMetrics);

  const r = calcReplenishment(prod);
  const prep = fc.preprocessingSummary || {};
  const range = fc.dataRange || {};
  const activeMetrics = Array.isArray(fc.testMetrics)
    ? (fc.testMetrics.find(m => m.model === activeModel || String(m.status).includes('Primary')) || fc.testMetrics[0])
    : null;
  document.getElementById('forecastSummaryBox').innerHTML = `
    <div class="mb-2"><small class="text-muted">Expected Sales (Next ${horizon} Days)</small><div class="fs-4 fw-bold">${totalPred} units</div></div>
    <div class="mb-2"><small class="text-muted">Typical Daily Sales</small><div class="fw-semibold">${prod.avgDailyDemand} units/day</div></div>
    <div class="mb-2"><small class="text-muted">Based On Past Sales</small><div class="fw-semibold">${range.start ? `${escapeHtml(range.start)} to ${escapeHtml(range.end)}` : `${prod.historyDays} days`} (${prep.clean_rows ?? prod.historyDays} days)</div></div>
    ${activeMetrics ? `<div class="mb-2"><small class="text-muted">Prediction Accuracy Check</small><div class="small fw-semibold">Typical Error: ±${activeMetrics.mae} units/day (${activeMetrics.wape}% avg error)</div></div>` : ''}
    <div class="mb-3"><small class="text-muted">Current Stock Check</small><div class="fw-semibold">${prod.stock} units in stock <small class="text-muted">(Order when ≤ ${r.rop})</small></div></div>
    <button class="btn btn-sm btn-outline-dark w-100" onclick="navigateTo('replenishment')">See Restock Suggestion</button>
  `;

  if (notify) showToast(`Updated ${horizon}-day sales prediction for ${prod.name}.`, 'info');
}

async function retrainAllModels() {
  const btn = document.getElementById('btnRetrainModels');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Training...'; }
  try {
    const res = await apiRequest('/api/forecast', { method: 'POST', body: { action: 'retrain' } });
    if (res && Array.isArray(res.modelBenchmarks)) {
      state.modelBenchmarks = res.modelBenchmarks;
    }
    if (res && Array.isArray(res.products)) {
      state.products = res.products;
    }
    showToast(`Python ML retrained models for ${res.trainedProducts || 0} product(s) on MySQL history.`, 'success');
    await renderForecasting(false);
  } catch (err) {
    showToast(`Model training failed: ${err.message}`, 'danger');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="bi bi-arrow-repeat me-1"></i> Retrain AI'; }
  }
}

// 8. REPLENISHMENT ENGINE (Phase 5)
let latestReplenishmentRows = [];

async function renderReplenishment() {
  const tbody = document.getElementById('replenishmentTableBody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="12" class="text-center text-muted py-3">Calculating recommendations from inventory, supplier lead times &amp; saved ML forecasts...</td></tr>';

  try {
    const res = await apiRequest('/api/replenishment');
    const summary = res.summary || {};
    latestReplenishmentRows = res.recommendations || [];

    const rpInput = document.getElementById('repReviewPeriodInput');
    if (rpInput && summary.reviewPeriodDays) rpInput.value = summary.reviewPeriodDays;
    state.reviewPeriodDays = Number(summary.reviewPeriodDays || state.reviewPeriodDays || 7);

    document.getElementById('repKpiCritical').textContent = summary.criticalCount ?? 0;
    document.getElementById('repKpiReorder').textContent = summary.reorderCount ?? 0;
    document.getElementById('repKpiUnits').textContent = summary.totalSuggestedUnits ?? 0;
    document.getElementById('repKpiCost').textContent = formatInr(summary.totalEstimatedCost ?? 0);

    if (latestReplenishmentRows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="12" class="text-center text-muted py-3">No active products found. Add products to generate replenishment recommendations.</td></tr>';
      return;
    }

    const urgencyBadge = (u) => {
      if (u === 'Critical') return '<span class="badge bg-danger">Order Now!</span>';
      if (u === 'High') return '<span class="badge badge-soft-danger">Order Soon</span>';
      if (u === 'Medium') return '<span class="badge badge-soft-warning">Plan Order</span>';
      return '<span class="badge badge-soft-success">Stock OK</span>';
    };

    tbody.innerHTML = latestReplenishmentRows.map(r => {
      const dec = r.latestDecision
        ? `<div class="text-muted mt-1" style="font-size:0.72rem;">Last: <strong>${escapeHtml(r.latestDecision.status)}</strong></div>`
        : '';
      const constraintNote = (r.moq > 1 || r.packSize > 1)
        ? `<div class="text-muted" style="font-size:0.7rem;">Min ${r.moq} &bull; Pack ${r.packSize}</div>`
        : '';
      const actionHtml = r.needsReorder && r.suggestedQty > 0
        ? `<button class="btn btn-sm btn-primary" onclick="openReplenishReviewModal('${escapeHtml(r.productId)}')">Order / Review</button>${dec}`
        : `<span class="badge badge-soft-success">Stock OK</span>${dec}`;

      const ssLabel = r.safetyStockPolicy.includes('Statistical') ? 'Smart Buffer' : 'Fixed Buffer';
      const stockExtra = (r.reservedStock > 0 || r.backorderQty > 0)
        ? `<small class="text-muted">Res ${r.reservedStock} / BO ${r.backorderQty}</small>`
        : '<small class="text-muted">Ready to sell</small>';

      return `<tr>
        <td>
          <div class="fw-semibold">${escapeHtml(r.productName)}</div>
          <small class="text-muted"><code>${escapeHtml(r.sku)}</code> &bull; ${escapeHtml(r.supplierName)}</small>
        </td>
        <td>
          <div class="fw-semibold">${r.availableStock}</div>
          ${stockExtra}
        </td>
        <td>
          <div class="fw-semibold">${r.dailyDemand}/day</div>
          <small class="text-muted">~${Math.round(r.forecastDemandProtection)} needed next ${r.protectionPeriod}d</small>
        </td>
        <td>${r.leadTime} days</td>
        <td title="${escapeHtml(r.safetyStockPolicy)}">
          <div class="fw-semibold">${r.safetyStock} units</div>
          <small class="text-muted" style="font-size:0.7rem;">${ssLabel}</small>
        </td>
        <td class="fw-bold">${r.rop}</td>
        <td>
          <div class="fw-semibold">${r.inventoryPosition}</div>
          <small class="text-muted">${r.availableStock} here${r.confirmedIncomingQty > 0 ? ` + ${r.confirmedIncomingQty} coming` : ''}</small>
        </td>
        <td>${r.targetStock}</td>
        <td class="fw-bold ${r.needsReorder ? 'text-danger' : 'text-success'}">${r.suggestedQty} units${constraintNote}</td>
        <td class="fw-semibold">${formatInr(r.estimatedCost)}</td>
        <td>${urgencyBadge(r.urgency)}</td>
        <td>${actionHtml}</td>
      </tr>`;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="12" class="text-center text-danger py-3">Failed to load replenishment engine: ${escapeHtml(err.message)}</td></tr>`;
  }
}

function openReplenishReviewModal(productId) {
  const rec = latestReplenishmentRows.find(r => r.productId === productId);
  if (!rec) return;
  document.getElementById('repRevProductId').value = rec.productId;
  document.getElementById('repRevSuggestedQty').value = rec.suggestedQty;
  document.getElementById('repRevUnitCost').value = rec.unitCost;
  document.getElementById('repRevQtyInput').value = rec.suggestedQty;
  document.getElementById('repRevReasonInput').value = '';
  document.getElementById('repRevSummary').innerHTML = `
    <div class="fw-bold mb-1">${escapeHtml(rec.productName)} (<code>${escapeHtml(rec.sku)}</code>)</div>
    <div>Supplier: <strong>${escapeHtml(rec.supplierName)}</strong> (Delivers in ${rec.leadTime} days)</div>
    <div>Sales Speed: <strong>${rec.dailyDemand} units/day</strong></div>
    <div>Effective Stock: <strong>${rec.inventoryPosition}</strong> (Order when &le; <strong>${rec.rop}</strong>, Ideal Stock: <strong>${rec.targetStock}</strong>)</div>
    <div>Minimum Order: <strong>${rec.moq}</strong> &bull; Pack Size: <strong>${rec.packSize}</strong> &bull; Cost/Unit: <strong>${formatInr(rec.unitCost)}</strong></div>
  `;
  updateReplenishModalCost();
  bootstrap.Modal.getOrCreateInstance(document.getElementById('replenishReviewModal')).show();
}

function updateReplenishModalCost() {
  const qty = Math.max(0, Number(document.getElementById('repRevQtyInput').value || 0));
  const unitCost = Number(document.getElementById('repRevUnitCost').value || 0);
  document.getElementById('repRevEstCost').textContent = formatInr(qty * unitCost);
}

async function handleReplenishApproveSubmit(event) {
  event.preventDefault();
  const productId = document.getElementById('repRevProductId').value;
  const suggestedQty = Number(document.getElementById('repRevSuggestedQty').value || 0);
  const approvedQty = Number(document.getElementById('repRevQtyInput').value || 0);
  const reason = document.getElementById('repRevReasonInput').value.trim();

  try {
    const res = await apiRequest('/api/replenishment', {
      method: 'POST',
      body: { action: 'approve', productId, suggestedQty, approvedQty, reason }
    });
    bootstrap.Modal.getOrCreateInstance(document.getElementById('replenishReviewModal')).hide();
    await hydrateFromDatabase();
    await renderReplenishment();
    showToast(`Approved & created Pending PO ${res.poId} for ${res.approvedQty} units (${formatInr(res.estimatedCost)}).`, 'success');
  } catch (err) {
    showToast(`Approval failed: ${err.message}`, 'danger');
  }
}

async function handleReplenishReject() {
  const productId = document.getElementById('repRevProductId').value;
  const suggestedQty = Number(document.getElementById('repRevSuggestedQty').value || 0);
  const reason = document.getElementById('repRevReasonInput').value.trim() || 'Rejected by Manager/Admin';

  try {
    await apiRequest('/api/replenishment', {
      method: 'POST',
      body: { action: 'reject', productId, suggestedQty, reason }
    });
    bootstrap.Modal.getOrCreateInstance(document.getElementById('replenishReviewModal')).hide();
    await renderReplenishment();
    showToast('Replenishment recommendation rejected and logged.', 'warning');
  } catch (err) {
    showToast(`Reject failed: ${err.message}`, 'danger');
  }
}

async function updateReplenishmentReviewPeriod() {
  const rp = Number(document.getElementById('repReviewPeriodInput').value || 7);
  try {
    await apiRequest('/api/replenishment', {
      method: 'POST',
      body: { action: 'update_policy', reviewPeriodDays: rp }
    });
    state.reviewPeriodDays = rp;
    await renderReplenishment();
    showToast(`Review period updated to ${rp} days.`, 'info');
  } catch (err) {
    showToast(`Failed to update review period: ${err.message}`, 'danger');
  }
}

function approveSuggestedPo(productId, qty) {
  openReplenishReviewModal(productId);
}

// 9. ANALYTICS
// 9. BUSINESS, SALES, ABC & SEASONAL ANALYTICS (Phase 6)
async function renderAnalytics() {
  await ensurePlotlyLoaded();
  const startDate = document.getElementById('analyticsStartDate')?.value || '';
  const endDate = document.getElementById('analyticsEndDate')?.value || '';
  const gran = document.getElementById('salesGranularitySelect')?.value || 'daily';

  try {
    const qs = new URLSearchParams();
    if (startDate) qs.set('startDate', startDate);
    if (endDate) qs.set('endDate', endDate);
    const data = await apiRequest(`/api/analytics${qs.toString() ? `?${qs.toString()}` : ''}`);

    // 1. Sales Revenue & Gross Profit Trend
    const series = data.salesAnalytics?.[gran] || [];
    if (series.length > 0) {
      Plotly.newPlot('salesTrendChart', [
        { x: series.map(s => s.period), y: series.map(s => s.revenue), name: 'Revenue (₹)', type: 'bar', marker: { color: '#4f46e5' } },
        { x: series.map(s => s.period), y: series.map(s => s.profit), name: 'Gross Profit (₹)', type: 'scatter', mode: 'lines+markers', line: { color: '#10b981', width: 3 } }
      ], { margin: { t: 15, r: 15, l: 50, b: 40 }, legend: { orientation: 'h', y: 1.15 }, yaxis: { title: '₹', gridcolor: '#f1f5f9' } }, { responsive: true, displayModeBar: false });
    } else {
      Plotly.purge('salesTrendChart');
      document.getElementById('salesTrendChart').innerHTML = '<div class="text-muted small text-center py-5">No sales recorded in the selected date range.</div>';
    }

    // 2. Top-Selling vs Low-Performing Products & AOV
    const top = data.salesAnalytics?.topSellingProducts || [];
    const low = data.salesAnalytics?.lowPerformingProducts || [];
    const aov = data.salesAnalytics?.averageOrderValue || 0;
    document.getElementById('topLowProductsBox').innerHTML = `
      <div class="alert alert-light border py-1 px-2 mb-2 d-flex justify-content-between"><span>Avg Order Value (AOV)</span><strong>${formatInr(aov)}</strong></div>
      <div class="fw-semibold text-success mb-1">Top-Selling Products</div>
      ${top.length ? top.map(p => `<div class="d-flex justify-content-between border-bottom py-1"><span>${escapeHtml(p.name)}</span><span class="fw-semibold">${formatInr(p.revenue)} (${p.marginPct}%)</span></div>`).join('') : '<div class="text-muted mb-2">No sales data</div>'}
      <div class="fw-semibold text-danger mt-2 mb-1">Low-Performing Products</div>
      ${low.length ? low.map(p => `<div class="d-flex justify-content-between border-bottom py-1"><span>${escapeHtml(p.name)}</span><span class="text-muted">${formatInr(p.revenue)} (${p.unitsSold}u)</span></div>`).join('') : '<div class="text-muted">No product data</div>'}
    `;

    // 2B. Category-Wise Sales Chart
    const catSales = data.salesAnalytics?.categorySales || [];
    if (catSales.length && document.getElementById('categorySalesChart')) {
      Plotly.newPlot('categorySalesChart', [
        { x: catSales.map(c => c.category), y: catSales.map(c => c.revenue), name: 'Revenue (₹)', type: 'bar', marker: { color: '#4f46e5' } },
        { x: catSales.map(c => c.category), y: catSales.map(c => c.profit), name: 'Profit (₹)', type: 'bar', marker: { color: '#10b981' } }
      ], { barmode: 'group', margin: { t: 10, r: 10, l: 45, b: 35 }, legend: { orientation: 'h', y: 1.15 }, yaxis: { title: '₹', gridcolor: '#f1f5f9' } }, { responsive: true, displayModeBar: false });
    } else if (document.getElementById('categorySalesChart')) {
      Plotly.purge('categorySalesChart');
      document.getElementById('categorySalesChart').innerHTML = '<div class="text-muted small text-center py-5">No category sales data in range.</div>';
    }

    // 2C. Stock-In vs Stock-Out Trend
    const ioTrend = data.inventoryAnalytics?.stockInOutTrend || [];
    if (ioTrend.length && document.getElementById('stockInOutChart')) {
      Plotly.newPlot('stockInOutChart', [
        { x: ioTrend.map(x => x.date), y: ioTrend.map(x => x.stockIn), name: 'Stock In', type: 'bar', marker: { color: '#10b981' } },
        { x: ioTrend.map(x => x.date), y: ioTrend.map(x => x.stockOut), name: 'Stock Out', type: 'bar', marker: { color: '#ef4444' } }
      ], { barmode: 'group', margin: { t: 10, r: 10, l: 40, b: 35 }, legend: { orientation: 'h', y: 1.15 }, yaxis: { title: 'Units', gridcolor: '#f1f5f9' } }, { responsive: true, displayModeBar: false });
    } else if (document.getElementById('stockInOutChart')) {
      Plotly.purge('stockInOutChart');
      document.getElementById('stockInOutChart').innerHTML = '<div class="text-muted small text-center py-5">No stock movement data in range.</div>';
    }

    // 3. Computed ABC Pareto Analysis (from actual sales/consumption value)
    const abcSummary = data.abcAnalysis?.summary || [];
    const abcItems = data.abcAnalysis?.items || [];
    let cumRun = 0;
    const totAbc = abcSummary.reduce((s, c) => s + c.revenue, 0) || 1;
    const cumPcts = abcSummary.map(c => { cumRun += c.revenue; return Math.round((cumRun / totAbc) * 100); });
    Plotly.newPlot('abcChart', [
      { x: abcSummary.map(c => `Class ${c.abcClass}`), y: abcSummary.map(c => c.revenue), name: 'Sales Value (₹)', type: 'bar', marker: { color: ['#4f46e5', '#0ea5e9', '#94a3b8'] } },
      { x: abcSummary.map(c => `Class ${c.abcClass}`), y: cumPcts, name: 'Cumulative %', type: 'scatter', mode: 'lines+markers', yaxis: 'y2', line: { color: '#10b981', width: 3 } }
    ], {
      margin: { t: 15, r: 45, l: 50, b: 35 },
      legend: { orientation: 'h', y: 1.15 },
      yaxis: { title: 'Value (₹)', gridcolor: '#f1f5f9' },
      yaxis2: { title: 'Cum %', overlaying: 'y', side: 'right', range: [0, 110] }
    }, { responsive: true, displayModeBar: false });

    document.getElementById('abcTableBody').innerHTML = abcItems.length
      ? abcItems.map(i => `<tr><td>${escapeHtml(i.name)}</td><td>${formatInr(i.revenue)}</td><td>${i.contributionPct}%</td><td>${i.cumulativePct}%</td><td><span class="badge ${i.abcClass === 'A' ? 'badge-soft-success' : i.abcClass === 'B' ? 'badge-soft-info' : 'badge-soft-warning'}">Class ${i.abcClass}</span></td></tr>`).join('')
      : '<tr><td colspan="5" class="text-center text-muted py-3">No historical sales value yet to compute ABC.</td></tr>';

    // 4. Seasonal Analytics (Strictly DB-driven)
    const seas = data.seasonalAnalytics || {};
    if (seas.monthlyTrend?.length) {
      Plotly.newPlot('seasonalChart', [{
        x: seas.monthlyTrend.map(m => m.month),
        y: seas.monthlyTrend.map(m => m.units),
        type: 'scatter', mode: 'lines+markers', fill: 'tozeroy',
        fillcolor: 'rgba(16, 185, 129, 0.14)', line: { color: '#10b981', width: 3, shape: 'spline' }
      }], { margin: { t: 10, r: 15, l: 45, b: 35 }, yaxis: { title: 'Monthly Units', gridcolor: '#f1f5f9' } }, { responsive: true, displayModeBar: false });
    } else {
      Plotly.purge('seasonalChart');
      document.getElementById('seasonalChart').innerHTML = '<div class="text-muted small text-center py-5">No historical monthly sales data in database.</div>';
    }
    document.getElementById('seasonalNoteBox').innerHTML = `
      ${seas.weekendAvgUnits !== null ? `Weekend avg: <strong>${seas.weekendAvgUnits}/d</strong> vs Weekday avg: <strong>${seas.weekdayAvgUnits}/d</strong>. ` : ''}
      ${escapeHtml(seas.festivalPatternNote || '')}
    `;

    // 5. Inventory Stock Value by Health
    let valHealthy = 0, valLow = 0, valSlow = 0;
    const slowIds = new Set((data.slowMoving || []).map(s => s.productId));
    state.products.forEach(p => {
      const val = p.stock * p.costPrice;
      if (slowIds.has(p.id)) valSlow += val;
      else if (calcReplenishment(p).needsReorder) valLow += val;
      else valHealthy += val;
    });
    Plotly.newPlot('inventoryHealthChart', [{
      labels: ['Healthy Stock', 'Below ROP', 'Slow-Moving / Excess'],
      values: [valHealthy, valLow, valSlow],
      type: 'pie', hole: 0.55,
      marker: { colors: ['#10b981', '#f59e0b', '#ef4444'] }
    }], { margin: { t: 10, r: 10, l: 10, b: 25 }, legend: { orientation: 'h', y: -0.05 } }, { responsive: true, displayModeBar: false });

    // 6. Slow-Moving Inventory Table
    const slow = data.slowMoving || [];
    document.getElementById('slowMovingBody').innerHTML = slow.length
      ? slow.map(p => `<tr>
        <td><code>${escapeHtml(p.sku)}</code></td><td class="fw-semibold">${escapeHtml(p.name)}</td>
        <td>${p.stock}</td><td>${formatInr(p.tiedUpValue)}</td><td>${p.avgDailyDemand}/d</td>
        <td class="text-danger fw-bold">${p.daysSinceLastSale}d</td>
        <td><span class="small text-muted">${escapeHtml(p.reasons)}</span></td></tr>`).join('')
      : '<tr><td colspan="7" class="text-center text-muted py-3">No slow-moving or excess inventory detected.</td></tr>';

    // 7. Forecast Analytics Table
    const models = data.forecastAnalytics?.modelComparison || [];
    document.getElementById('analyticsForecastBody').innerHTML = models.length
      ? models.map(m => `<tr>
        <td class="fw-semibold">${escapeHtml(m.modelName)}</td><td>${m.mae}</td><td>${m.rmse}</td>
        <td>${escapeHtml(m.wape)}</td><td>${escapeHtml(m.bias)}</td>
        <td class="text-muted">${m.trainedAt ? new Date(m.trainedAt).toISOString().slice(0, 10) : '-'}</td></tr>`).join('')
      : '<tr><td colspan="6" class="text-center text-muted py-3">No trained model evaluations yet.</td></tr>';
  } catch (err) {
    showToast(`Analytics load failed: ${err.message}`, 'danger');
  }
}

// 10. REPORTS & MULTI-FORMAT EXPORTS (Phase 6)
let currentReportPayload = null;

async function fetchReportData(type, startDate, endDate) {
  const qs = new URLSearchParams({ type });
  if (startDate) qs.set('startDate', startDate);
  if (endDate) qs.set('endDate', endDate);
  return apiRequest(`/api/reports?${qs.toString()}`);
}

async function loadReportPreview() {
  const type = document.getElementById('reportTypeSelect')?.value || 'inventory';
  const startDate = document.getElementById('reportStartDate')?.value || '';
  const endDate = document.getElementById('reportEndDate')?.value || '';
  const head = document.getElementById('reportPreviewHead');
  const body = document.getElementById('reportPreviewBody');
  const title = document.getElementById('reportPreviewTitle');
  if (!head || !body) return;

  try {
    const res = await fetchReportData(type, startDate, endDate);
    currentReportPayload = res;
    if (title) title.textContent = `Live Report Preview — ${type.toUpperCase()} (${res.rows.length} rows)`;
    head.innerHTML = `<tr>${res.columns.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr>`;
    body.innerHTML = res.rows.length
      ? res.rows.map(r => `<tr>${Object.values(r).map(v => `<td>${escapeHtml(String(v ?? ''))}</td>`).join('')}</tr>`).join('')
      : `<tr><td colspan="${res.columns.length}" class="text-center text-muted py-3">No records found for this report and date range.</td></tr>`;
  } catch (err) {
    body.innerHTML = `<tr><td class="text-danger py-3">Failed to load report: ${escapeHtml(err.message)}</td></tr>`;
  }
}

function renderReports() {
  loadReportPreview();
}

async function downloadReport(format, overrideType = null) {
  const type = overrideType || document.getElementById('reportTypeSelect')?.value || 'inventory';
  const startDate = document.getElementById('reportStartDate')?.value || '';
  const endDate = document.getElementById('reportEndDate')?.value || '';

  try {
    const res = await fetchReportData(type, startDate, endDate);
    const cols = res.columns || [];
    const rows = (res.rows || []).map(r => Object.values(r));
    const fileBase = `stockwise_${type}_report`;

    if (format === 'xlsx' || format === 'pdf') {
      await ensureExportLibsLoaded(format);
    }
    if (format === 'csv') {
      const csvEsc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const csv = [cols.map(csvEsc).join(','), ...rows.map(r => r.map(csvEsc).join(','))].join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileBase}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Downloaded ${fileBase}.csv`);
    } else if (format === 'xlsx') {
      if (typeof XLSX === 'undefined') throw new Error('Excel library (SheetJS) not loaded.');
      const ws = XLSX.utils.aoa_to_sheet([cols, ...rows]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, type.slice(0, 31));
      XLSX.writeFile(wb, `${fileBase}.xlsx`);
      showToast(`Downloaded ${fileBase}.xlsx`);
    } else if (format === 'pdf') {
      if (window.jspdf && window.jspdf.jsPDF) {
        const doc = new window.jspdf.jsPDF({ orientation: cols.length > 6 ? 'landscape' : 'portrait' });
        doc.setFontSize(13);
        doc.text(`StockWise AI — ${type.toUpperCase()} Report`, 14, 15);
        doc.setFontSize(9);
        doc.text(`Generated: ${new Date().toISOString().slice(0, 10)}${startDate || endDate ? ` | Filter: ${startDate || '...'} to ${endDate || '...'}` : ''}`, 14, 21);
        if (typeof doc.autoTable === 'function') {
          doc.autoTable({ head: [cols], body: rows, startY: 26, styles: { fontSize: 8 } });
        }
        doc.save(`${fileBase}.pdf`);
        showToast(`Downloaded ${fileBase}.pdf`);
      } else {
        window.print();
      }
    }
  } catch (err) {
    showToast(`Export failed: ${err.message}`, 'danger');
  }
}

function exportCsv(kind) {
  return downloadReport('csv', kind === 'models' ? 'forecast' : kind);
}

// 11. USERS
function renderUsers() {
  document.getElementById('usersTableBody').innerHTML = state.users.map(u => `<tr>
    <td class="fw-semibold">${u.name}</td><td>${u.email}</td>
    <td><span class="badge badge-soft-info text-uppercase">${u.role}</span></td>
    <td class="small text-muted">${u.note}</td><td><span class="badge badge-soft-success">${u.status}</span></td>
    <td class="text-nowrap">
      <button class="btn btn-sm btn-outline-secondary py-0 px-1 me-1" onclick="openEditUserModal(${u.id})" title="Edit"><i class="bi bi-pencil"></i></button>
      <button class="btn btn-sm btn-outline-danger py-0 px-1" onclick="deleteUser(${u.id})" title="Delete"><i class="bi bi-trash"></i></button>
    </td></tr>`).join('');
}

function openEditUserModal(id) {
  const u = state.users.find(x => x.id === id);
  if (!u) return;
  document.getElementById('euId').value = u.id;
  document.getElementById('euName').value = u.name;
  document.getElementById('euEmail').value = u.email;
  document.getElementById('euPassword').value = '';
  document.getElementById('euRole').value = u.role;
  document.getElementById('euStatus').value = u.status || 'Active';
  new bootstrap.Modal(document.getElementById('editUserModal')).show();
}

async function handleEditUser(e) {
  e.preventDefault();
  const newPassword = document.getElementById('euPassword').value;
  const payload = {
    id: Number(document.getElementById('euId').value),
    name: document.getElementById('euName').value.trim(),
    email: document.getElementById('euEmail').value.trim(),
    role: document.getElementById('euRole').value,
    status: document.getElementById('euStatus').value
  };
  if (newPassword) payload.password = newPassword;
  if (dbConnected) {
    try {
      const res = await apiRequest('/api/auth', { method: 'PUT', body: JSON.stringify(payload) });
      const idx = state.users.findIndex(x => x.id === payload.id);
      if (idx >= 0) state.users[idx] = res.user;
      if (state.currentUser && state.currentUser.id === payload.id) {
        state.currentUser = { ...state.currentUser, name: res.user.name, email: res.user.email, role: res.user.role };
      }
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  } else {
    const u = state.users.find(x => x.id === payload.id);
    if (u) Object.assign(u, payload);
  }
  bootstrap.Modal.getInstance(document.getElementById('editUserModal')).hide();
  renderUsers();
  renderQuickDemoButtons();
  showToast(`Updated "${payload.name}"${newPassword ? ' (password updated)' : ''}.`);
}

async function deleteUser(id) {
  if (state.currentUser && state.currentUser.id === id) {
    showToast('You cannot delete the currently signed-in account.', 'warning');
    return;
  }
  const u = state.users.find(x => x.id === id);
  if (!u || !confirm(`Remove user "${u.name}"?`)) return;
  if (dbConnected) {
    try {
      await apiRequest(`/api/auth?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  }
  state.users = state.users.filter(x => x.id !== id);
  renderUsers();
  showToast(`Removed user "${u.name}".`, 'secondary');
}

async function handleAddUser(e) {
  e.preventDefault();
  const role = document.getElementById('nuRole').value;
  const name = document.getElementById('nuName').value.trim();
  const email = document.getElementById('nuEmail').value.trim();
  const password = document.getElementById('nuPassword').value;
  const noteMap = { admin: 'Full access', staff: 'Invited by Admin — Daily billing & receipts', manager: 'Invited by Admin — Forecasts & PO approvals' };

  if (dbConnected) {
    try {
      const res = await apiRequest('/api/auth', {
        method: 'POST',
        body: JSON.stringify({ action: 'invite', name, email, password, role })
      });
      state.users.push(res.user);
    } catch (err) {
      showToast(err.message, 'danger');
      return;
    }
  } else {
    state.users.push({
      id: Date.now(), name, email, password,
      role, status: 'Active', note: noteMap[role]
    });
    saveUsersToStorage();
  }
  bootstrap.Modal.getInstance(document.getElementById('addUserModal')).hide();
  e.target.reset();
  renderUsers();
  showToast('Team member invited! They can now sign in on the login screen.');
}

// Initialize app
document.addEventListener('DOMContentLoaded', async () => {
  const authenticated = await hydrateFromDatabase();
  loadSavedAuth();
  renderQuickDemoButtons();
  if (authenticated && state.currentUser) {
    enterAppAs(state.currentUser, true);
  } else {
    document.getElementById('appShell').classList.add('d-none');
    document.getElementById('authOverlay').classList.remove('d-none');
    if (!dbConnected) {
      const badge = document.getElementById('dbStatusBadge');
      if (badge) badge.textContent = 'Database unavailable • Sign in once backend is configured';
    }
  }
});
