const path = require('path');
const express = require('express');
const cors = require('cors');
const pool = require('./db');
const { initDB } = require('./init_db');
const auth = require('./auth');

const app = express();
const MAX_NAME_LENGTH = 45;
const MAX_INTEGER_VALUE = 2147483647;
const isProduction = process.env.NODE_ENV === 'production';

app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);

function getAllowedOrigins() {
  const configuredOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

  if (isProduction && configuredOrigins.length === 0) {
    throw new Error('CORS_ORIGINS must be configured in production');
  }

  for (const origin of configuredOrigins) {
    const parsed = new URL(origin);
    if (parsed.origin !== origin || parsed.pathname !== '/') {
      throw new Error('CORS_ORIGINS must contain origins only, without paths');
    }
  }

  return new Set(configuredOrigins);
}

const allowedOrigins = getAllowedOrigins();

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

app.use(cors({
  origin(origin, callback) {
    if (!origin || auth.isAllowedOrigin(origin, allowedOrigins)) {
      callback(null, true);
      return;
    }

    const error = new Error('Origin is not allowed');
    error.status = 403;
    callback(error);
  },
  credentials: true,
  optionsSuccessStatus: 204
}));
app.use(express.json({ limit: '20kb' }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
auth.registerAuthRoutes(app, allowedOrigins);

app.use(
  ['/api/dashboard', '/api/products', '/api/categories'],
  auth.authenticate,
  (req, res, next) => auth.requireCsrf(req, res, next, allowedOrigins)
);

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function parseId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    return null;
  }

  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

function isNonNegativeInteger(value) {
  if (typeof value !== 'number' && typeof value !== 'string') {
    return false;
  }
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) {
    return false;
  }

  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 && number <= MAX_INTEGER_VALUE;
}

function validateProductPayload(body) {
  const errors = {};
  const productName = typeof body.productName === 'string' ? body.productName.trim() : '';
  const category = typeof body.categoryOfProduct === 'string' ? body.categoryOfProduct.trim() : '';

  if (!productName) {
    errors.productName = 'Product name is required and cannot be blank.';
  } else if (productName.length > MAX_NAME_LENGTH) {
    errors.productName = `Product name cannot exceed ${MAX_NAME_LENGTH} characters.`;
  }

  if (!category) {
    errors.categoryOfProduct = 'Category is required.';
  } else if (category.length > MAX_NAME_LENGTH) {
    errors.categoryOfProduct = `Category cannot exceed ${MAX_NAME_LENGTH} characters in the existing database schema.`;
  }

  const price = typeof body.priceOfProducts === 'number' || typeof body.priceOfProducts === 'string'
    ? Number(body.priceOfProducts)
    : NaN;
  if (!Number.isSafeInteger(price) || price <= 0 || price > MAX_INTEGER_VALUE) {
    errors.priceOfProducts = 'Price must be a positive whole number that fits the existing MySQL INT column.';
  }

  if (!isNonNegativeInteger(body.quantity)) {
    errors.quantity = 'Quantity must be a non-negative whole number within the MySQL INT range.';
  }
  if (!isNonNegativeInteger(body.reorderLevel)) {
    errors.reorderLevel = 'Reorder level must be a non-negative whole number within the MySQL INT range.';
  }

  return {
    errors,
    data: {
      productName,
      category,
      price,
      quantity: Number(body.quantity),
      reorderLevel: Number(body.reorderLevel)
    }
  };
}

function validateCategoryName(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return { error: 'Category name is required and cannot be blank.' };
  }

  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    return { error: `Category name cannot exceed ${MAX_NAME_LENGTH} characters while it is stored on products.` };
  }

  return { name };
}

function formatProduct(row) {
  const quantity = Number(row.quantity) || 0;
  const reorderLevel = Number(row.reorder_level) || 0;
  const price = Number(row.price) || 0;
  const stockStatus = quantity === 0
    ? 'Out of Stock'
    : quantity <= reorderLevel
      ? 'Low Stock'
      : 'In Stock';

  return {
    productId: row.product_id,
    productName: row.product_name,
    categoryOfProduct: row.category,
    priceOfProducts: price,
    quantity,
    reorderLevel,
    isLowStock: quantity > 0 && quantity <= reorderLevel,
    isOutOfStock: quantity === 0,
    stockStatus,
    inventoryValue: Number((price * quantity).toFixed(2)),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function withTransaction(work) {
  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error('Database rollback failed:', rollbackError.code || rollbackError.name);
      }
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function createProductRecord(data) {
  return withTransaction(async connection => {
    const [existing] = await connection.query(
      'SELECT `product_id` FROM `product_details` WHERE LOWER(TRIM(`product_name`)) = LOWER(?)',
      [data.productName]
    );
    if (existing.length) {
      return { duplicate: true };
    }

    await connection.query('INSERT IGNORE INTO `categories` (`name`) VALUES (?)', [data.category]);
    const [insert] = await connection.query(
      `INSERT INTO \`product_details\`
        (\`product_name\`, \`category\`, \`price\`, \`quantity\`, \`reorder_level\`)
        VALUES (?, ?, ?, ?, ?)`,
      [data.productName, data.category, data.price, data.quantity, data.reorderLevel]
    );
    const [rows] = await connection.query(
      'SELECT * FROM `product_details` WHERE `product_id` = ?',
      [insert.insertId]
    );
    return { product: formatProduct(rows[0]), productId: insert.insertId };
  });
}

async function updateProductRecord(id, data) {
  return withTransaction(async connection => {
    const [current] = await connection.query(
      'SELECT `product_id` FROM `product_details` WHERE `product_id` = ? FOR UPDATE',
      [id]
    );
    if (!current.length) {
      return { missing: true };
    }

    const [duplicate] = await connection.query(
      'SELECT `product_id` FROM `product_details` WHERE LOWER(TRIM(`product_name`)) = LOWER(?) AND `product_id` <> ?',
      [data.productName, id]
    );
    if (duplicate.length) {
      return { duplicate: true };
    }

    await connection.query('INSERT IGNORE INTO `categories` (`name`) VALUES (?)', [data.category]);
    await connection.query(
      `UPDATE \`product_details\`
       SET \`product_name\` = ?, \`category\` = ?, \`price\` = ?,
           \`quantity\` = ?, \`reorder_level\` = ?
       WHERE \`product_id\` = ?`,
      [data.productName, data.category, data.price, data.quantity, data.reorderLevel, id]
    );
    const [rows] = await connection.query(
      'SELECT * FROM `product_details` WHERE `product_id` = ?',
      [id]
    );
    return { product: formatProduct(rows[0]) };
  });
}

function sendError(res, error) {
  const unavailableCodes = new Set([
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ECONNRESET',
    'EHOSTUNREACH',
    'ENOTFOUND',
    'PROTOCOL_CONNECTION_LOST',
    'PROTOCOL_SEQUENCE_TIMEOUT',
    'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR',
    'POOL_CLOSED',
    'ER_CON_COUNT_ERROR',
    'ER_ACCESS_DENIED_ERROR',
    'ER_SERVER_SHUTDOWN',
    'ER_SERVER_LOST'
  ]);
  const status = error.status
    || (error.type === 'entity.too.large' ? 413 : null)
    || (error.type === 'entity.parse.failed' ? 400 : null)
    || (error.code === 'ER_DUP_ENTRY' ? 409 : null)
    || (unavailableCodes.has(error.code) ? 503 : 500);
  const message = status === 413
    ? 'Request body is too large.'
    : status === 400 && error.type === 'entity.parse.failed'
      ? 'Request body must contain valid JSON.'
      : status === 403
        ? 'Request origin is not allowed.'
        : status === 409
          ? 'A record with the same unique value already exists.'
          : status === 503
            ? 'The database is temporarily unavailable.'
            : 'An unexpected server error occurred.';

  console.error('API request failed:', error.code || error.type || error.name || 'unknown');
  res.status(status).json({ success: false, message });
}

app.get('/api/health', asyncRoute(async (req, res) => {
  await pool.query('SELECT 1');
  res.json({
    success: true,
    status: 'connected',
    timestamp: new Date().toISOString()
  });
}));

app.get('/api/dashboard/stats', asyncRoute(async (req, res) => {
  const [products] = await pool.query(
    'SELECT * FROM `product_details` ORDER BY `product_id` DESC'
  );
  const [[categoryResult]] = await pool.query(
    'SELECT COUNT(*) AS total FROM `categories`'
  );

  let totalUnitsInStock = 0;
  let totalInventoryValue = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let inStockCount = 0;
  const categoryDistribution = new Map();

  for (const product of products) {
    const quantity = Number(product.quantity) || 0;
    const reorderLevel = Number(product.reorder_level) || 0;
    const price = Number(product.price) || 0;
    const category = product.category || 'Uncategorized';
    const value = quantity * price;

    totalUnitsInStock += quantity;
    totalInventoryValue += value;

    if (quantity === 0) {
      outOfStockCount += 1;
    } else if (quantity <= reorderLevel) {
      lowStockCount += 1;
    } else {
      inStockCount += 1;
    }

    const breakdown = categoryDistribution.get(category) || {
      category,
      count: 0,
      units: 0,
      value: 0
    };
    breakdown.count += 1;
    breakdown.units += quantity;
    breakdown.value += value;
    categoryDistribution.set(category, breakdown);
  }

  const formattedProducts = products.map(formatProduct);
  res.json({
    success: true,
    stats: {
      totalProducts: products.length,
      totalUnitsInStock,
      totalInventoryValue: Number(totalInventoryValue.toFixed(2)),
      lowStockCount,
      outOfStockCount,
      inStockCount,
      totalCategories: Number(categoryResult.total) || 0
    },
    stockDistribution: [
      { label: 'In Stock', count: inStockCount, color: '#10b981' },
      { label: 'Low Stock', count: lowStockCount, color: '#f59e0b' },
      { label: 'Out of Stock', count: outOfStockCount, color: '#ef4444' }
    ],
    categoryBreakdown: Array.from(categoryDistribution.values())
      .sort((left, right) => right.units - left.units),
    recentProducts: formattedProducts.slice(0, 5),
    alertProducts: formattedProducts.filter(product => product.quantity <= product.reorderLevel)
  });
}));

app.get('/api/products', asyncRoute(async (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
  const status = typeof req.query.status === 'string' ? req.query.status : 'all';
  const statuses = new Set(['all', 'in', 'low', 'out', 'alerts']);

  if (req.query.search !== undefined && typeof req.query.search !== 'string') {
    return res.status(400).json({ success: false, message: 'Search must be a single text value.' });
  }
  if (req.query.category !== undefined && typeof req.query.category !== 'string') {
    return res.status(400).json({ success: false, message: 'Category must be a single text value.' });
  }
  if (req.query.status !== undefined && typeof req.query.status !== 'string') {
    return res.status(400).json({ success: false, message: 'Status must be a single text value.' });
  }
  if (search.length > 100) {
    return res.status(400).json({ success: false, message: 'Search cannot exceed 100 characters.' });
  }
  if (!statuses.has(status)) {
    return res.status(400).json({ success: false, message: 'Invalid stock status filter.' });
  }

  const conditions = [];
  const parameters = [];
  if (search) {
    conditions.push('(`product_name` LIKE ? OR `category` LIKE ? OR CAST(`product_id` AS CHAR) LIKE ?)');
    const term = `%${search}%`;
    parameters.push(term, term, term);
  }
  if (category && category !== 'All') {
    conditions.push('`category` = ?');
    parameters.push(category);
  }
  if (status === 'out') {
    conditions.push('`quantity` = 0');
  } else if (status === 'low') {
    conditions.push('`quantity` > 0 AND `quantity` <= `reorder_level`');
  } else if (status === 'in') {
    conditions.push('`quantity` > `reorder_level`');
  } else if (status === 'alerts') {
    conditions.push('`quantity` <= `reorder_level`');
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await pool.query(
    `SELECT * FROM \`product_details\` ${where} ORDER BY \`product_id\` DESC`,
    parameters
  );
  const data = rows.map(formatProduct);
  res.json({ success: true, count: data.length, data });
}));

app.get('/api/products/:id', asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) {
    return res.status(400).json({ success: false, message: 'Product ID must be a positive integer.' });
  }

  const [rows] = await pool.query(
    'SELECT * FROM `product_details` WHERE `product_id` = ?',
    [id]
  );
  if (rows.length === 0) {
    return res.status(404).json({ success: false, message: 'Product not found.' });
  }
  res.json({ success: true, data: formatProduct(rows[0]) });
}));

app.post('/api/products', asyncRoute(async (req, res) => {
  const { errors, data } = validateProductPayload(req.body || {});
  if (Object.keys(errors).length) {
    return res.status(400).json({ success: false, message: 'Validation failed.', errors });
  }

  const result = await createProductRecord(data);

  if (result.duplicate) {
    return res.status(409).json({
      success: false,
      message: 'A product with this name already exists.'
    });
  }
  res.status(201).json({
    success: true,
    message: 'Product created successfully.',
    data: result.product
  });
}));

app.put('/api/products/:id', asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) {
    return res.status(400).json({ success: false, message: 'Product ID must be a positive integer.' });
  }
  const { errors, data } = validateProductPayload(req.body || {});
  if (Object.keys(errors).length) {
    return res.status(400).json({ success: false, message: 'Validation failed.', errors });
  }

  const result = await updateProductRecord(id, data);

  if (result.missing) {
    return res.status(404).json({ success: false, message: 'Product not found.' });
  }
  if (result.duplicate) {
    return res.status(409).json({
      success: false,
      message: 'Another product with this name already exists.'
    });
  }
  res.json({ success: true, message: 'Product updated successfully.', data: result.product });
}));

app.delete('/api/products/:id', asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) {
    return res.status(400).json({ success: false, message: 'Product ID must be a positive integer.' });
  }

  const [result] = await pool.query(
    'DELETE FROM `product_details` WHERE `product_id` = ?',
    [id]
  );
  if (result.affectedRows === 0) {
    return res.status(404).json({ success: false, message: 'Product not found.' });
  }
  res.json({ success: true, message: 'Product deleted successfully.', id });
}));

app.get('/api/categories', asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`
    SELECT c.id, c.name, c.created_at, c.updated_at,
           COUNT(p.product_id) AS productCount
    FROM categories c
    LEFT JOIN product_details p
      ON LOWER(TRIM(p.category)) COLLATE utf8mb4_unicode_ci
       = LOWER(TRIM(c.name)) COLLATE utf8mb4_unicode_ci
    GROUP BY c.id, c.name, c.created_at, c.updated_at
    ORDER BY c.name ASC
  `);
  const data = rows.map(row => ({
    id: row.id,
    name: row.name,
    productCount: Number(row.productCount) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));
  res.json({ success: true, count: data.length, data });
}));

app.post('/api/categories', asyncRoute(async (req, res) => {
  const validation = validateCategoryName(req.body && req.body.name);
  if (validation.error) {
    return res.status(400).json({ success: false, message: validation.error });
  }

  const [existing] = await pool.query(
    'SELECT id FROM `categories` WHERE LOWER(TRIM(`name`)) = LOWER(?)',
    [validation.name]
  );
  if (existing.length) {
    return res.status(409).json({
      success: false,
      message: 'A category with this name already exists.'
    });
  }

  const [insert] = await pool.query(
    'INSERT INTO `categories` (`name`) VALUES (?)',
    [validation.name]
  );
  const [rows] = await pool.query(
    'SELECT id, name, created_at, updated_at FROM `categories` WHERE id = ?',
    [insert.insertId]
  );
  res.status(201).json({
    success: true,
    message: 'Category added successfully.',
    data: {
      id: rows[0].id,
      name: rows[0].name,
      productCount: 0,
      createdAt: rows[0].created_at,
      updatedAt: rows[0].updated_at
    }
  });
}));

app.put('/api/categories/:id', asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) {
    return res.status(400).json({ success: false, message: 'Category ID must be a positive integer.' });
  }
  const validation = validateCategoryName(req.body && req.body.name);
  if (validation.error) {
    return res.status(400).json({ success: false, message: validation.error });
  }

  const result = await withTransaction(async connection => {
    const [current] = await connection.query(
      'SELECT id, name FROM `categories` WHERE id = ? FOR UPDATE',
      [id]
    );
    if (!current.length) {
      return { missing: true };
    }

    const oldName = current[0].name;
    const [duplicate] = await connection.query(
      'SELECT id FROM `categories` WHERE LOWER(TRIM(`name`)) = LOWER(?) AND id <> ?',
      [validation.name, id]
    );
    if (duplicate.length) {
      return { duplicate: true };
    }

    await connection.query(
      'UPDATE `categories` SET `name` = ? WHERE `id` = ?',
      [validation.name, id]
    );
    await connection.query(
      'UPDATE `product_details` SET `category` = ? WHERE LOWER(TRIM(`category`)) = LOWER(TRIM(?))',
      [validation.name, oldName]
    );
    return { oldName };
  });

  if (result.missing) {
    return res.status(404).json({ success: false, message: 'Category not found.' });
  }
  if (result.duplicate) {
    return res.status(409).json({
      success: false,
      message: 'Another category with this name already exists.'
    });
  }
  res.json({
    success: true,
    message: 'Category renamed successfully, and linked products were updated.',
    data: { id, name: validation.name, oldName: result.oldName }
  });
}));

app.delete('/api/categories/:id', asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) {
    return res.status(400).json({ success: false, message: 'Category ID must be a positive integer.' });
  }

  const result = await withTransaction(async connection => {
    const [current] = await connection.query(
      'SELECT id, name FROM `categories` WHERE id = ? FOR UPDATE',
      [id]
    );
    if (!current.length) {
      return { missing: true };
    }

    const [assigned] = await connection.query(
      'SELECT COUNT(*) AS count FROM `product_details` WHERE LOWER(TRIM(`category`)) = LOWER(TRIM(?))',
      [current[0].name]
    );
    const productCount = Number(assigned[0].count) || 0;
    if (productCount > 0) {
      return { assigned: true, name: current[0].name, productCount };
    }

    await connection.query('DELETE FROM `categories` WHERE id = ?', [id]);
    return { name: current[0].name };
  });

  if (result.missing) {
    return res.status(404).json({ success: false, message: 'Category not found.' });
  }
  if (result.assigned) {
    return res.status(409).json({
      success: false,
      message: `Cannot delete category "${result.name}" because it is assigned to ${result.productCount} product(s).`
    });
  }
  res.json({
    success: true,
    message: `Category "${result.name}" deleted successfully.`
  });
}));

app.use('/api', (req, res) => {
  res.status(404).json({ success: false, message: 'API endpoint not found.' });
});

const legacyProducts = express.Router();
legacyProducts.use(
  auth.authenticate,
  (req, res, next) => auth.requireCsrf(req, res, next, allowedOrigins)
);

legacyProducts.get('/', asyncRoute(async (req, res) => {
  const [rows] = await pool.query(
    'SELECT * FROM `product_details` ORDER BY `product_id` ASC'
  );
  res.json(rows);
}));

legacyProducts.get('/:id', asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) {
    return res.status(400).json({ success: false, message: 'Product ID must be a positive integer.' });
  }
  const [rows] = await pool.query(
    'SELECT * FROM `product_details` WHERE `product_id` = ?',
    [id]
  );
  if (!rows.length) {
    return res.status(404).json({ success: false, message: 'Product not found.' });
  }
  return res.json(rows[0]);
}));

legacyProducts.post('/', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const { errors, data } = validateProductPayload({
    productName: body.product_name,
    categoryOfProduct: body.category,
    priceOfProducts: body.price,
    quantity: body.quantity,
    reorderLevel: body.reorder_level
  });
  if (Object.keys(errors).length) {
    return res.status(400).json({ success: false, message: 'Validation failed.', errors });
  }

  const result = await createProductRecord(data);

  if (result.duplicate) {
    return res.status(409).json({ success: false, message: 'A product with this name already exists.' });
  }
  return res.status(201).json({
    success: true,
    message: 'Product added successfully.',
    product_id: result.productId
  });
}));

legacyProducts.put('/:id', asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) {
    return res.status(400).json({ success: false, message: 'Product ID must be a positive integer.' });
  }
  const body = req.body || {};
  const { errors, data } = validateProductPayload({
    productName: body.product_name,
    categoryOfProduct: body.category,
    priceOfProducts: body.price,
    quantity: body.quantity,
    reorderLevel: body.reorder_level
  });
  if (Object.keys(errors).length) {
    return res.status(400).json({ success: false, message: 'Validation failed.', errors });
  }

  const result = await updateProductRecord(id, data);

  if (result.missing) {
    return res.status(404).json({ success: false, message: 'Product not found.' });
  }
  if (result.duplicate) {
    return res.status(409).json({ success: false, message: 'Another product with this name already exists.' });
  }
  return res.json({ success: true, message: 'Product updated successfully.' });
}));

legacyProducts.delete('/:id', asyncRoute(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) {
    return res.status(400).json({ success: false, message: 'Product ID must be a positive integer.' });
  }
  const [result] = await pool.query(
    'DELETE FROM `product_details` WHERE `product_id` = ?',
    [id]
  );
  if (result.affectedRows === 0) {
    return res.status(404).json({ success: false, message: 'Product not found.' });
  }
  return res.json({ success: true, message: 'Product deleted successfully.' });
}));

legacyProducts.all('*', (req, res) => {
  res.status(405).json({ success: false, message: 'Method not allowed.' });
});
app.use('/products', legacyProducts);

const publicDirectory = path.join(__dirname, 'public');
const staticFiles = express.static(publicDirectory, { index: false });
app.use((req, res, next) => {
  if (path.extname(req.path).toLowerCase() === '.html') {
    return next();
  }
  return staticFiles(req, res, next);
});

app.get(['/login', '/login.html'], auth.optionalAuthentication, (req, res) => {
  if (req.auth) {
    return res.redirect('/');
  }
  return res.sendFile(path.join(publicDirectory, 'login.html'));
});

app.get(['/', '/index.html'], auth.optionalAuthentication, (req, res) => {
  if (!req.auth) {
    return res.redirect('/login.html');
  }
  return res.sendFile(path.join(publicDirectory, 'index.html'));
});

const legacyPageViews = new Map([
  ['/list.html', 'products'],
  ['/listone.html', 'products'],
  ['/insert.html', 'add-product'],
  ['/update.html', 'products'],
  ['/delete.html', 'products']
]);
app.get(Array.from(legacyPageViews.keys()), auth.optionalAuthentication, (req, res) => {
  if (!req.auth) {
    return res.redirect('/login.html');
  }
  return res.redirect(`/#${legacyPageViews.get(req.path.toLowerCase())}`);
});

app.get('*', auth.optionalAuthentication, (req, res) => {
  if (path.extname(req.path)) {
    return res.status(404).send('Not found.');
  }
  if (!req.auth) {
    return res.redirect('/login.html');
  }
  return res.sendFile(path.join(publicDirectory, 'index.html'));
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }
  sendError(res, error);
});

async function startServer() {
  await initDB();
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  return new Promise((resolve, reject) => {
    const server = app.listen(port);
    server.once('error', reject);
    server.once('listening', () => {
      console.log(`StockNova API listening on port ${port}`);
      resolve(server);
    });
  });
}

async function closeServer(server) {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
  await pool.end();
}

if (require.main === module) {
  startServer()
    .then(server => {
      const shutdown = signal => {
        console.log(`Received ${signal}; closing server and database pool.`);
        closeServer(server).catch(error => {
          console.error('Shutdown failed:', error.code || error.name);
          process.exitCode = 1;
        });
      };
      process.once('SIGINT', () => shutdown('SIGINT'));
      process.once('SIGTERM', () => shutdown('SIGTERM'));
    })
    .catch(async error => {
      console.error('Startup failed:', error.code || error.message);
      try {
        await pool.end();
      } catch (closeError) {
        console.error('Database pool cleanup failed:', closeError.code || closeError.name);
      }
      process.exitCode = 1;
    });
}

module.exports = {
  app,
  startServer,
  closeServer,
  parseId,
  validateProductPayload,
  validateCategoryName
};
