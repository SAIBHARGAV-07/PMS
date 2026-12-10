/* =====================================================================
   STOCKNOVA — PRODUCT MANAGEMENT SYSTEM (PMS)
   Professional Vanilla JavaScript Client Application
   Fully wired to Express.js REST API & MySQL
   ===================================================================== */

// State Management
const state = {
  currentView: 'dashboard',
  products: [],
  categories: [],
  stockAlerts: [],
  stats: null,
  isDbConnected: false,
  searchDebounceTimer: null
};

const API_BASE_URL = String(window.STOCKNOVA_CONFIG && window.STOCKNOVA_CONFIG.apiBaseUrl || '')
  .replace(/\/+$/, '');
let csrfToken = null;
let authenticationReady = false;

async function apiRequest(path, options = {}) {
  let response;
  const method = String(options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) {
    headers.set('X-CSRF-Token', csrfToken);
  }
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      method,
      headers,
      credentials: 'include'
    });
  } catch {
    throw new Error('Unable to reach the StockNova API. Check the backend connection and API URL.');
  }

  if (response.status === 401 && window.location.pathname !== '/login.html') {
    window.location.replace('/login.html');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('The server returned an invalid response.');
  }

  if (!response.ok || result.success === false) {
    const error = new Error(result.message || `Request failed with status ${response.status}.`);
    error.response = result;
    throw error;
  }
  return result;
}

// Currency Formatter: Indian Rupee (₹) with 2 decimals
function formatCurrencyINR(amount) {
  const num = Number(amount) || 0;
  return '₹' + num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

// Utility: HTML Escaping
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ---------------------------------------------------------------------
// 1. NOTIFICATIONS & MODALS (No browser alert/confirm)
// ---------------------------------------------------------------------

function showToast(message, type = 'success') {
  const shelf = document.getElementById('toast-shelf');
  if (!shelf) return;

  const toast = document.createElement('div');
  toast.className = `toast-item toast-${type}`;

  const icon = type === 'success' ? '✅' : (type === 'error' ? '❌' : '⚠️');
  toast.innerHTML = `
    <span style="font-size: 1.15rem; line-height: 1;">${icon}</span>
    <span style="flex-grow: 1; word-break: break-word;">${escapeHtml(message)}</span>
  `;

  shelf.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(40px)';
    toast.style.transition = 'all 0.25s ease';
    setTimeout(() => toast.remove(), 250);
  }, 4000);
}

let confirmCallback = null;

function showConfirmDialog({ title, message, confirmBtnText = 'Delete', onConfirm }) {
  document.getElementById('confirm-modal-title').textContent = title;
  document.getElementById('confirm-modal-message').textContent = message;
  const btn = document.getElementById('confirm-modal-action-btn');
  btn.textContent = confirmBtnText;

  confirmCallback = onConfirm;
  document.getElementById('confirm-modal').classList.add('active');
}

function closeConfirmModal() {
  document.getElementById('confirm-modal').classList.remove('active');
  confirmCallback = null;
}

document.getElementById('confirm-modal-action-btn').addEventListener('click', () => {
  if (confirmCallback) {
    confirmCallback();
  }
  closeConfirmModal();
});

// ---------------------------------------------------------------------
// 2. DATABASE HEALTH CHECK
// ---------------------------------------------------------------------

async function checkDatabaseHealth() {
  const dot = document.getElementById('db-status-dot');
  const text = document.getElementById('db-status-text');
  const schema = document.getElementById('db-status-schema');
  const btn = document.getElementById('btn-recheck-db');

  if (btn) btn.disabled = true;
  text.textContent = 'Verifying connection...';

  try {
    const data = await apiRequest('/api/health');

    if (data.success) {
      state.isDbConnected = true;
      dot.className = 'status-dot online';
      text.textContent = 'MySQL: Online';
      schema.textContent = 'Database connection verified';
    } else {
      throw new Error(data.error || 'Database unavailable');
    }
  } catch (err) {
    state.isDbConnected = false;
    dot.className = 'status-dot offline';
    text.textContent = 'MySQL: Disconnected';
    schema.textContent = 'Connection Error';
    showToast(err.message || 'MySQL database is unreachable.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---------------------------------------------------------------------
// 3. NAVIGATION & VIEW SWITCHING
// ---------------------------------------------------------------------

function navigateTo(viewName, params = {}) {
  const allowedViews = new Set(['dashboard', 'products', 'add-product', 'edit-product', 'categories', 'alerts']);
  if (!allowedViews.has(viewName)) {
    viewName = 'dashboard';
  }

  // Update state
  state.currentView = viewName;

  // View sections
  const viewSections = document.querySelectorAll('.view-section');
  viewSections.forEach(section => {
    section.style.display = 'none';
  });

  const targetSection = document.getElementById(`view-${viewName}`);
  if (targetSection) {
    targetSection.style.display = 'flex';
  }

  // Update Sidebar active link
  document.querySelectorAll('.nav-link').forEach(link => {
    link.classList.remove('active');
  });

  const activeLink = document.getElementById(`nav-${viewName}`);
  if (activeLink) {
    activeLink.classList.add('active');
  }

  // Headings
  const headings = {
    'dashboard': { title: 'Dashboard', sub: 'Overview of your catalog performance and inventory metrics' },
    'products': { title: 'All Products', sub: 'Comprehensive inventory list with search, filters, and actions' },
    'add-product': { title: 'Add Product', sub: 'Register new inventory items into MySQL database' },
    'edit-product': { title: 'Edit Product', sub: 'Modify existing item details while preserving database integrity' },
    'categories': { title: 'Categories', sub: 'Manage product departments, classifications, and associations' },
    'alerts': { title: 'Stock Alerts', sub: 'Restock notifications for low stock and depleted inventory' }
  };

  const info = headings[viewName] || headings['dashboard'];
  document.getElementById('page-heading').textContent = info.title;
  document.getElementById('page-subheading').textContent = info.sub;

  // Load view-specific content
  if (viewName === 'dashboard') {
    fetchDashboardStats();
  } else if (viewName === 'products') {
    fetchProducts();
  } else if (viewName === 'add-product') {
    resetAddProductForm();
    populateCategorySelects();
  } else if (viewName === 'edit-product' && params.productId) {
    loadProductForEditing(params.productId);
  } else if (viewName === 'categories') {
    fetchCategories();
  } else if (viewName === 'alerts') {
    fetchStockAlerts();
  }

  // Close mobile sidebar if open
  const sidebar = document.getElementById('app-sidebar');
  if (sidebar) sidebar.classList.remove('mobile-open');

  // Push hash
  window.location.hash = viewName;
}

function toggleSidebar() {
  const sidebar = document.getElementById('app-sidebar');
  if (sidebar) sidebar.classList.toggle('mobile-open');
}

function refreshCurrentView() {
  if (state.currentView === 'dashboard') {
    fetchDashboardStats();
  } else if (state.currentView === 'products') {
    fetchProducts();
  } else if (state.currentView === 'categories') {
    fetchCategories();
  } else if (state.currentView === 'alerts') {
    fetchStockAlerts();
  } else {
    checkDatabaseHealth();
    populateCategorySelects();
  }
}

// ---------------------------------------------------------------------
// 4. CATEGORIES API & MANAGEMENT
// ---------------------------------------------------------------------

async function fetchCategories() {
  try {
    const result = await apiRequest('/api/categories');

    state.categories = result.data || [];
    renderCategoriesView();
    populateCategorySelects();
  } catch (err) {
    console.error('Error fetching categories:', err);
    showToast(err.message || 'Failed to load categories from database', 'error');
  }
}

function renderCategoriesView() {
  const container = document.getElementById('categories-grid-container');
  const emptyState = document.getElementById('categories-empty-state');
  const countBadge = document.getElementById('categories-count-badge');

  if (!container) return;
  container.innerHTML = '';
  countBadge.textContent = `${state.categories.length} categories`;

  if (state.categories.length === 0) {
    emptyState.style.display = 'block';
    return;
  }

  emptyState.style.display = 'none';

  state.categories.forEach(cat => {
    const card = document.createElement('div');
    card.className = 'category-card';
    card.innerHTML = `
      <div class="category-card-info">
        <h4>${escapeHtml(cat.name)}</h4>
        <span>${cat.productCount} linked ${cat.productCount === 1 ? 'product' : 'products'}</span>
      </div>
      <div class="category-card-actions">
        <button class="btn btn-sm btn-outline-edit" type="button" title="Rename Category">
          ✏️
        </button>
        <button class="btn btn-sm btn-outline-danger" type="button" title="Delete Category">
          🗑️
        </button>
      </div>
    `;
    card.querySelector('.btn-outline-edit').addEventListener('click', () => {
      openRenameCategoryModal(cat.id, cat.name);
    });
    card.querySelector('.btn-outline-danger').addEventListener('click', () => {
      confirmDeleteCategory(cat.id, cat.name, cat.productCount);
    });
    container.appendChild(card);
  });
}

function populateCategorySelects() {
  const catNames = state.categories.map(c => c.name);

  // Products filter
  const prodFilter = document.getElementById('products-category-filter');
  if (prodFilter) {
    const prevVal = prodFilter.value;
    prodFilter.innerHTML = '<option value="All">All Categories</option>';
    catNames.forEach(name => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      prodFilter.appendChild(opt);
    });
    if (catNames.includes(prevVal)) prodFilter.value = prevVal;
  }

  // Add Product Category Select
  const addSelect = document.getElementById('add-prod-category');
  if (addSelect) {
    const prev = addSelect.value;
    addSelect.innerHTML = '<option value="">-- Select Category --</option>';
    catNames.forEach(name => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      addSelect.appendChild(opt);
    });
    if (catNames.includes(prev)) addSelect.value = prev;
  }

  // Edit Product Category Select
  const editSelect = document.getElementById('edit-prod-category');
  if (editSelect) {
    const prev = editSelect.value;
    editSelect.innerHTML = '<option value="">-- Select Category --</option>';
    catNames.forEach(name => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      editSelect.appendChild(opt);
    });
    if (catNames.includes(prev)) editSelect.value = prev;
  }
}

async function handleAddCategorySubmit(e) {
  e.preventDefault();
  const input = document.getElementById('new-category-name');
  const errorSpan = document.getElementById('error-add-cat-name');
  const submitBtn = document.getElementById('btn-submit-cat');

  errorSpan.textContent = '';
  errorSpan.classList.remove('visible');

  const name = input.value.trim();
  if (!name) {
    errorSpan.textContent = 'Category name cannot be empty.';
    errorSpan.classList.add('visible');
    return;
  }

  // Check case-insensitive locally first
  const exists = state.categories.some(c => c.name.toLowerCase() === name.toLowerCase());
  if (exists) {
    errorSpan.textContent = `Category "${name}" already exists.`;
    errorSpan.classList.add('visible');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving...';

  try {
    const data = await apiRequest('/api/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    });

    showToast(`Category "${name}" added successfully.`);
    input.value = '';
    fetchCategories();
  } catch (err) {
    errorSpan.textContent = err.message || 'Failed to add category';
    errorSpan.classList.add('visible');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Add Category';
  }
}

function openRenameCategoryModal(id, currentName) {
  document.getElementById('rename-cat-id').value = id;
  const input = document.getElementById('rename-cat-input');
  input.value = currentName;
  input.dataset.oldName = currentName;

  const errorSpan = document.getElementById('error-rename-cat');
  errorSpan.textContent = '';
  errorSpan.classList.remove('visible');

  document.getElementById('rename-category-modal').classList.add('active');
  input.focus();
}

function closeRenameCategoryModal() {
  document.getElementById('rename-category-modal').classList.remove('active');
}

async function handleRenameCategorySubmit(e) {
  e.preventDefault();
  const id = document.getElementById('rename-cat-id').value;
  const input = document.getElementById('rename-cat-input');
  const oldName = input.dataset.oldName;
  const errorSpan = document.getElementById('error-rename-cat');
  const submitBtn = document.getElementById('btn-submit-rename-cat');

  const newName = input.value.trim();
  if (!newName) {
    errorSpan.textContent = 'Category name cannot be empty.';
    errorSpan.classList.add('visible');
    return;
  }

  if (newName.toLowerCase() === oldName.toLowerCase()) {
    closeRenameCategoryModal();
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Updating...';

  try {
    await apiRequest(`/api/categories/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName })
    });

    showToast(`Category renamed to "${newName}".`);
    closeRenameCategoryModal();
    fetchCategories();
    // Also refresh products in background if cached
    fetchProducts();
  } catch (err) {
    errorSpan.textContent = err.message || 'Failed to rename category';
    errorSpan.classList.add('visible');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Rename';
  }
}

function confirmDeleteCategory(id, name, productCount) {
  if (productCount > 0) {
    showToast(`Cannot delete category "${name}" because it is currently assigned to ${productCount} product(s). Please reassign them first.`, 'warning');
    return;
  }

  showConfirmDialog({
    title: 'Delete Category',
    message: `Are you sure you want to permanently delete the category "${name}"? This action cannot be undone.`,
    confirmBtnText: 'Delete Category',
    onConfirm: async () => {
      try {
        const data = await apiRequest(`/api/categories/${id}`, { method: 'DELETE' });
        showToast(data.message || `Category "${name}" deleted.`);
        fetchCategories();
      } catch (err) {
        showToast(err.message || 'Failed to delete category', 'error');
      }
    }
  });
}

// ---------------------------------------------------------------------
// 5. DASHBOARD STATS & ANALYTICS
// ---------------------------------------------------------------------

async function fetchDashboardStats() {
  [
    'dash-total-products',
    'dash-total-units',
    'dash-total-val',
    'dash-low-stock',
    'dash-out-stock',
    'dash-total-categories',
    'dist-in-num',
    'dist-low-num',
    'dist-out-num'
  ].forEach(id => {
    document.getElementById(id).textContent = '—';
  });

  try {
    const data = await apiRequest('/api/dashboard/stats');

    state.stats = data;
    renderDashboardView(data);
  } catch (err) {
    console.error('Failed to load dashboard:', err);
    showToast(err.message || 'Failed to load dashboard statistics', 'error');
  }
}

function renderDashboardView(data) {
  const { stats, stockDistribution, categoryBreakdown, recentProducts, alertProducts } = data;

  // 1. Fill 6 KPIs
  document.getElementById('dash-total-products').textContent = stats.totalProducts;
  document.getElementById('dash-total-units').textContent = stats.totalUnitsInStock.toLocaleString();
  document.getElementById('dash-total-val').textContent = formatCurrencyINR(stats.totalInventoryValue);
  document.getElementById('dash-low-stock').textContent = stats.lowStockCount;
  document.getElementById('dash-out-stock').textContent = stats.outOfStockCount;
  document.getElementById('dash-total-categories').textContent = stats.totalCategories;

  // Update badges in sidebar
  const alertBadge = document.getElementById('sidebar-alert-badge');
  const totalAlerts = stats.lowStockCount + stats.outOfStockCount;
  if (totalAlerts > 0) {
    alertBadge.textContent = totalAlerts;
    alertBadge.style.display = 'inline-block';
  } else {
    alertBadge.style.display = 'none';
  }

  const prodBadge = document.getElementById('sidebar-product-count');
  prodBadge.textContent = stats.totalProducts;
  prodBadge.style.display = stats.totalProducts > 0 ? 'inline-block' : 'none';

  // 2. Stock Distribution Bar
  const totalItems = stats.totalProducts;
  let inPct = 0, lowPct = 0, outPct = 0;
  if (totalItems > 0) {
    inPct = ((stats.inStockCount / totalItems) * 100).toFixed(1);
    lowPct = ((stats.lowStockCount / totalItems) * 100).toFixed(1);
    outPct = ((stats.outOfStockCount / totalItems) * 100).toFixed(1);
  }

  document.getElementById('dist-seg-in').style.width = `${inPct}%`;
  document.getElementById('dist-seg-low').style.width = `${lowPct}%`;
  document.getElementById('dist-seg-out').style.width = `${outPct}%`;

  document.getElementById('dist-in-num').textContent = `${stats.inStockCount} (${inPct}%)`;
  document.getElementById('dist-low-num').textContent = `${stats.lowStockCount} (${lowPct}%)`;
  document.getElementById('dist-out-num').textContent = `${stats.outOfStockCount} (${outPct}%)`;

  // 3. Category Breakdown List
  const catContainer = document.getElementById('cat-breakdown-container');
  catContainer.innerHTML = '';

  if (!categoryBreakdown || categoryBreakdown.length === 0) {
    catContainer.innerHTML = '<p style="color: var(--text-dim); font-size: 0.85rem; padding: 1rem 0;">No category inventory recorded yet.</p>';
  } else {
    const maxUnits = Math.max(...categoryBreakdown.map(c => c.units), 1);
    categoryBreakdown.forEach(cat => {
      const pct = Math.min(100, Math.round((cat.units / maxUnits) * 100));
      const row = document.createElement('div');
      row.className = 'cat-item';
      row.innerHTML = `
        <div class="cat-item-header">
          <span class="cat-item-name">${escapeHtml(cat.category)}</span>
          <span class="cat-item-stats">${cat.units} units &bull; ${formatCurrencyINR(cat.value)}</span>
        </div>
        <div class="cat-progress-track">
          <div class="cat-progress-fill" style="width: ${pct}%;"></div>
        </div>
      `;
      catContainer.appendChild(row);
    });
  }

  // 4. Recent Products Table
  const recentTable = document.getElementById('dash-recent-table-body');
  recentTable.innerHTML = '';

  if (!recentProducts || recentProducts.length === 0) {
    recentTable.innerHTML = `
      <tr>
        <td colspan="6" style="text-align: center; color: var(--text-dim); padding: 2rem;">
          No products in the catalog yet. Click "Add New Product" to get started.
        </td>
      </tr>
    `;
    return;
  }

  recentProducts.forEach(p => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="cell-id">#${p.productId}</td>
      <td class="cell-name">${escapeHtml(p.productName)}</td>
      <td><span class="cell-category">${escapeHtml(p.categoryOfProduct)}</span></td>
      <td class="cell-price">${formatCurrencyINR(p.priceOfProducts)}</td>
      <td><strong>${p.quantity}</strong></td>
      <td>${renderStatusBadge(p.stockStatus)}</td>
    `;
    recentTable.appendChild(tr);
  });
}

function renderStatusBadge(status) {
  if (status === 'Out of Stock') {
    return `<span class="badge-status status-out">🚫 Out of Stock</span>`;
  } else if (status === 'Low Stock') {
    return `<span class="badge-status status-low">⚠️ Low Stock</span>`;
  }
  return `<span class="badge-status status-in">✅ In Stock</span>`;
}

// ---------------------------------------------------------------------
// 6. ALL PRODUCTS VIEW (Search, Filter, Full List)
// ---------------------------------------------------------------------

async function fetchProducts() {
  const loading = document.getElementById('products-loading');
  const emptyState = document.getElementById('products-empty-state');
  const tbody = document.getElementById('all-products-table-body');
  const countBadge = document.getElementById('products-count-badge');

  tbody.innerHTML = '';
  loading.style.display = 'flex';
  emptyState.style.display = 'none';

  const search = document.getElementById('products-search-input').value.trim();
  const category = document.getElementById('products-category-filter').value;
  const status = document.getElementById('products-status-filter').value;

  const params = new URLSearchParams();
  if (search) params.append('search', search);
  if (category && category !== 'All') params.append('category', category);
  if (status && status !== 'all') params.append('status', status);

  try {
    const result = await apiRequest(`/api/products?${params.toString()}`);

    state.products = result.data || [];
    renderAllProductsTable(state.products);
  } catch (err) {
    console.error('Error fetching products:', err);
    showToast(err.message || 'Failed to load products from database', 'error');
  } finally {
    loading.style.display = 'none';
  }
}

function renderAllProductsTable(products) {
  const tbody = document.getElementById('all-products-table-body');
  const emptyState = document.getElementById('products-empty-state');
  const countBadge = document.getElementById('products-count-badge');

  tbody.innerHTML = '';
  countBadge.textContent = `${products.length} ${products.length === 1 ? 'item' : 'items'}`;

  if (products.length === 0) {
    emptyState.style.display = 'block';
    return;
  }

  emptyState.style.display = 'none';

  products.forEach(p => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="cell-id">#${p.productId}</td>
      <td class="cell-name">${escapeHtml(p.productName)}</td>
      <td><span class="cell-category">${escapeHtml(p.categoryOfProduct)}</span></td>
      <td class="cell-price">${formatCurrencyINR(p.priceOfProducts)}</td>
      <td><strong>${p.quantity}</strong> units</td>
      <td>${p.reorderLevel} units</td>
      <td>${renderStatusBadge(p.stockStatus)}</td>
      <td style="text-align: right;">
        <div class="actions-cell">
          <button class="btn btn-sm btn-outline-edit" type="button" title="Edit Product">
            ✏️ Edit
          </button>
          <button class="btn btn-sm btn-outline-danger" type="button" title="Delete Product">
            🗑️ Delete
          </button>
        </div>
      </td>
    `;
    tr.querySelector('.btn-outline-edit').addEventListener('click', () => {
      navigateTo('edit-product', { productId: p.productId });
    });
    tr.querySelector('.btn-outline-danger').addEventListener('click', () => {
      confirmDeleteProduct(p.productId, p.productName);
    });
    tbody.appendChild(tr);
  });
}

function clearSearch() {
  const input = document.getElementById('products-search-input');
  input.value = '';
  document.getElementById('btn-clear-search').style.display = 'none';
  fetchProducts();
}

// Debounced Search input handler
document.getElementById('products-search-input').addEventListener('input', (e) => {
  const val = e.target.value.trim();
  const clearBtn = document.getElementById('btn-clear-search');
  clearBtn.style.display = val ? 'block' : 'none';

  clearTimeout(state.searchDebounceTimer);
  state.searchDebounceTimer = setTimeout(() => {
    fetchProducts();
  }, 250);
});

// ---------------------------------------------------------------------
// 7. ADD PRODUCT VIEW
// ---------------------------------------------------------------------

function resetAddProductForm() {
  document.getElementById('add-product-form').reset();
  ['name', 'category', 'price', 'qty', 'reorder'].forEach(field => {
    const err = document.getElementById(`error-add-${field}`);
    if (err) {
      err.textContent = '';
      err.classList.remove('visible');
    }
  });
}

async function handleAddProductSubmit(e) {
  e.preventDefault();

  const nameInput = document.getElementById('add-prod-name');
  const catInput = document.getElementById('add-prod-category');
  const priceInput = document.getElementById('add-prod-price');
  const qtyInput = document.getElementById('add-prod-qty');
  const reorderInput = document.getElementById('add-prod-reorder');
  const submitBtn = document.getElementById('btn-submit-add');

  // Reset errors
  let hasError = false;
  const setErr = (id, msg) => {
    const el = document.getElementById(id);
    el.textContent = msg;
    el.classList.add('visible');
    hasError = true;
  };
  ['name', 'category', 'price', 'qty', 'reorder'].forEach(f => {
    const el = document.getElementById(`error-add-${f}`);
    el.textContent = '';
    el.classList.remove('visible');
  });

  const productName = nameInput.value.trim();
  const categoryOfProduct = catInput.value.trim();
  const priceOfProducts = Number(priceInput.value);
  const quantity = Number(qtyInput.value);
  const reorderLevel = Number(reorderInput.value);

  if (!productName) setErr('error-add-name', 'Product name cannot be empty.');
  else if (productName.length > 45) setErr('error-add-name', 'Product name cannot exceed 45 characters.');
  if (!categoryOfProduct) setErr('error-add-category', 'Please select a product category.');
  if (!Number.isInteger(priceOfProducts) || priceOfProducts <= 0) setErr('error-add-price', 'Price must be a positive whole number in the current database schema.');
  if (!Number.isSafeInteger(quantity) || quantity < 0) setErr('error-add-qty', 'Quantity must be a non-negative whole number.');
  if (!Number.isSafeInteger(reorderLevel) || reorderLevel < 0) setErr('error-add-reorder', 'Reorder level must be a non-negative whole number.');

  if (hasError) return;

  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving to database...';

  try {
    const result = await apiRequest('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productName,
        categoryOfProduct,
        priceOfProducts,
        quantity,
        reorderLevel
      })
    });
    showToast(`Product "${productName}" created successfully!`);
    resetAddProductForm();
    navigateTo('products');
  } catch (err) {
    const fields = {
      productName: 'error-add-name',
      categoryOfProduct: 'error-add-category',
      priceOfProducts: 'error-add-price',
      quantity: 'error-add-qty',
      reorderLevel: 'error-add-reorder'
    };
    const errors = err.response && err.response.errors;
    if (errors) {
      Object.keys(fields).forEach(field => {
        if (errors[field]) setErr(fields[field], errors[field]);
      });
    } else {
      setErr('error-add-name', err.message || 'Failed to create product.');
    }
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Create Product';
  }
}

// ---------------------------------------------------------------------
// 8. EDIT PRODUCT VIEW
// ---------------------------------------------------------------------

async function loadProductForEditing(productId) {
  try {
    populateCategorySelects();
    const result = await apiRequest(`/api/products/${productId}`);
    if (!result.data) {
      showToast('Product not found in database', 'error');
      navigateTo('products');
      return;
    }

    const p = result.data;
    document.getElementById('edit-prod-id').value = p.productId;
    document.getElementById('edit-prod-id-badge').textContent = `#${p.productId}`;
    document.getElementById('edit-prod-name').value = p.productName;
    document.getElementById('edit-prod-category').value = p.categoryOfProduct;
    document.getElementById('edit-prod-price').value = p.priceOfProducts;
    document.getElementById('edit-prod-qty').value = p.quantity;
    document.getElementById('edit-prod-reorder').value = p.reorderLevel;

    // Clear error states
    ['name', 'category', 'price', 'qty', 'reorder'].forEach(f => {
      const err = document.getElementById(`error-edit-${f}`);
      if (err) {
        err.textContent = '';
        err.classList.remove('visible');
      }
    });
  } catch (err) {
    showToast(err.message || 'Failed to load product details', 'error');
    navigateTo('products');
  }
}

async function handleEditProductSubmit(e) {
  e.preventDefault();

  const id = document.getElementById('edit-prod-id').value;
  const nameInput = document.getElementById('edit-prod-name');
  const catInput = document.getElementById('edit-prod-category');
  const priceInput = document.getElementById('edit-prod-price');
  const qtyInput = document.getElementById('edit-prod-qty');
  const reorderInput = document.getElementById('edit-prod-reorder');
  const submitBtn = document.getElementById('btn-submit-edit');

  let hasError = false;
  const setErr = (errId, msg) => {
    const el = document.getElementById(errId);
    el.textContent = msg;
    el.classList.add('visible');
    hasError = true;
  };
  ['name', 'category', 'price', 'qty', 'reorder'].forEach(f => {
    const el = document.getElementById(`error-edit-${f}`);
    el.textContent = '';
    el.classList.remove('visible');
  });

  const productName = nameInput.value.trim();
  const categoryOfProduct = catInput.value.trim();
  const priceOfProducts = Number(priceInput.value);
  const quantity = Number(qtyInput.value);
  const reorderLevel = Number(reorderInput.value);

  if (!productName) setErr('error-edit-name', 'Product name cannot be empty.');
  else if (productName.length > 45) setErr('error-edit-name', 'Product name cannot exceed 45 characters.');
  if (!categoryOfProduct) setErr('error-edit-category', 'Please select a category.');
  if (!Number.isInteger(priceOfProducts) || priceOfProducts <= 0) setErr('error-edit-price', 'Price must be a positive whole number in the current database schema.');
  if (!Number.isSafeInteger(quantity) || quantity < 0) setErr('error-edit-qty', 'Quantity must be a non-negative whole number.');
  if (!Number.isSafeInteger(reorderLevel) || reorderLevel < 0) setErr('error-edit-reorder', 'Reorder level must be a non-negative whole number.');

  if (hasError) return;

  submitBtn.disabled = true;
  submitBtn.textContent = 'Updating MySQL...';

  try {
    await apiRequest(`/api/products/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productName,
        categoryOfProduct,
        priceOfProducts,
        quantity,
        reorderLevel
      })
    });
    showToast(`Product #${id} updated successfully!`);
    navigateTo('products');
  } catch (err) {
    const fields = {
      productName: 'error-edit-name',
      categoryOfProduct: 'error-edit-category',
      priceOfProducts: 'error-edit-price',
      quantity: 'error-edit-qty',
      reorderLevel: 'error-edit-reorder'
    };
    const errors = err.response && err.response.errors;
    if (errors) {
      Object.keys(fields).forEach(field => {
        if (errors[field]) setErr(fields[field], errors[field]);
      });
    } else {
      setErr('error-edit-name', err.message || 'Failed to update product.');
    }
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Save Changes';
  }
}

// Delete Product Confirmation
function confirmDeleteProduct(id, name) {
  showConfirmDialog({
    title: 'Delete Product',
    message: `Are you sure you want to permanently delete "${name}" (ID #${id}) from the database?`,
    confirmBtnText: 'Delete Permanently',
    onConfirm: async () => {
      try {
        await apiRequest(`/api/products/${id}`, { method: 'DELETE' });
        showToast(`Product #${id} deleted successfully.`);
        fetchProducts();
        fetchDashboardStats();
      } catch (err) {
        showToast(err.message || 'Failed to delete product', 'error');
      }
    }
  });
}

// ---------------------------------------------------------------------
// 9. STOCK ALERTS VIEW
// ---------------------------------------------------------------------

async function fetchStockAlerts() {
  try {
    const result = await apiRequest('/api/products?status=alerts');

    state.stockAlerts = result.data || [];
    renderStockAlertsTable();
  } catch (err) {
    console.error('Error fetching alerts:', err);
    showToast(err.message || 'Failed to load stock alerts', 'error');
  }
}

function renderStockAlertsTable() {
  const tbody = document.getElementById('alerts-table-body');
  const emptyState = document.getElementById('alerts-empty-state');
  const countBadge = document.getElementById('alerts-count-badge');
  const filterVal = document.getElementById('alerts-type-filter').value;

  tbody.innerHTML = '';

  let filtered = state.stockAlerts;
  if (filterVal === 'out') {
    filtered = state.stockAlerts.filter(p => p.quantity === 0);
  } else if (filterVal === 'low') {
    filtered = state.stockAlerts.filter(p => p.quantity > 0 && p.quantity <= p.reorderLevel);
  }

  countBadge.textContent = `${filtered.length} ${filtered.length === 1 ? 'alert' : 'alerts'}`;

  if (filtered.length === 0) {
    emptyState.style.display = 'block';
    return;
  }

  emptyState.style.display = 'none';

  filtered.forEach(p => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="cell-id">#${p.productId}</td>
      <td class="cell-name">${escapeHtml(p.productName)}</td>
      <td><span class="cell-category">${escapeHtml(p.categoryOfProduct)}</span></td>
      <td><strong style="color: ${p.quantity === 0 ? 'var(--stock-out)' : 'var(--stock-low)'};">${p.quantity}</strong> units</td>
      <td>${p.reorderLevel} units</td>
      <td>${renderStatusBadge(p.stockStatus)}</td>
      <td style="text-align: right;">
        <button class="btn btn-sm btn-primary" type="button">
          ✏️ Restock / Edit
        </button>
      </td>
    `;
    tr.querySelector('.btn-primary').addEventListener('click', () => {
      navigateTo('edit-product', { productId: p.productId });
    });
    tbody.appendChild(tr);
  });
}

async function logout() {
  try {
    await apiRequest('/api/auth/logout', { method: 'POST' });
  } catch (error) {
    showToast(error.message || 'Unable to log out cleanly.', 'error');
  } finally {
    csrfToken = null;
    window.location.replace('/login.html');
  }
}

// ---------------------------------------------------------------------
// 10. INITIALIZATION
// ---------------------------------------------------------------------

window.addEventListener('DOMContentLoaded', async () => {
  try {
    const session = await apiRequest('/api/auth/status');
    if (!session.authenticated || !session.csrfToken) {
      window.location.replace('/login.html');
      return;
    }
    csrfToken = session.csrfToken;
    authenticationReady = true;
    document.body.classList.remove('auth-pending');
    const expiresInMs = Number(session.expiresAt) * 1000 - Date.now();
    if (Number.isFinite(expiresInMs) && expiresInMs > 0) {
      window.setTimeout(() => window.location.replace('/login.html'), expiresInMs);
    }
  } catch (error) {
    document.body.classList.remove('auth-pending');
    showToast(error.message || 'Unable to verify your administrator session.', 'error');
    return;
  }

  // Check MySQL connectivity
  checkDatabaseHealth();

  // Load initial categories for dropdowns
  fetchCategories();

  // Route according to hash or default to dashboard
  const hash = window.location.hash.slice(1) || 'dashboard';
  navigateTo(hash);
});

// Support back/forward browser history
window.addEventListener('hashchange', () => {
  if (!authenticationReady) return;
  const hash = window.location.hash.slice(1) || 'dashboard';
  if (hash !== state.currentView) {
    navigateTo(hash);
  }
});
