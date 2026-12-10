const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const testAdminPassword = randomBytes(24).toString('base64url');

process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_USER = 'stocknova_test';
process.env.DB_PASSWORD = 'test-placeholder';
process.env.DB_NAME = 'stocknova_test';
process.env.DB_PORT = '3306';
process.env.CORS_ORIGINS = '';
process.env.ADMIN_USERNAME = 'stocknova-test-admin';
process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync(testAdminPassword, 10);
process.env.AUTH_TOKEN_SECRET = randomBytes(48).toString('hex');
process.env.AUTH_COOKIE_SAME_SITE = 'lax';
process.env.TRUST_PROXY = '0';

const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../db');
const { app, parseId, validateProductPayload, validateCategoryName } = require('../server');

async function withServer(run) {
  const server = await new Promise(resolve => {
    const instance = app.listen(0, () => resolve(instance));
  });

  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

async function postLogin(baseUrl, username = process.env.ADMIN_USERNAME, password = testAdminPassword) {
  return fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
}

function getCookie(response) {
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie, 'login should set an authentication cookie');
  return cookie.split(';', 1)[0];
}

test('parseId accepts only positive safe integer IDs', () => {
  assert.equal(parseId('27'), 27);
  for (const invalidId of ['0', '-1', '1.2', '1abc', '', '9007199254740992']) {
    assert.equal(parseId(invalidId), null);
  }
});

test('product validation accepts values supported by the existing schema', () => {
  const result = validateProductPayload({
    productName: '  Mouse  ',
    categoryOfProduct: '  Accessories ',
    priceOfProducts: 250,
    quantity: 0,
    reorderLevel: '10'
  });

  assert.deepEqual(result.errors, {});
  assert.deepEqual(result.data, {
    productName: 'Mouse',
    category: 'Accessories',
    price: 250,
    quantity: 0,
    reorderLevel: 10
  });
});

test('product validation rejects missing, overlength, fractional, and negative values', () => {
  const result = validateProductPayload({
    productName: 'P'.repeat(46),
    categoryOfProduct: 'C'.repeat(46),
    priceOfProducts: 10.5,
    quantity: -1,
    reorderLevel: '2.5'
  });

  assert.deepEqual(Object.keys(result.errors).sort(), [
    'categoryOfProduct',
    'priceOfProducts',
    'productName',
    'quantity',
    'reorderLevel'
  ]);
  assert.ok(validateProductPayload({}).errors.productName);
});

test('category validation respects the product category column length', () => {
  assert.equal(validateCategoryName('C'.repeat(45)).name.length, 45);
  assert.ok(validateCategoryName('C'.repeat(46)).error);
  assert.ok(validateCategoryName('   ').error);
});

test('administrator login sets an HttpOnly short-lived cookie without returning a token', async () => {
  await withServer(async baseUrl => {
    const response = await postLogin(baseUrl);
    const body = await response.json();
    const cookie = response.headers.get('set-cookie');

    assert.equal(response.status, 200);
    assert.equal(body.authenticated, true);
    assert.equal(body.token, undefined);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    assert.match(cookie, /Max-Age=900/i);
  });
});

test('administrator login rejects invalid credentials and oversized passwords', async () => {
  await withServer(async baseUrl => {
    const invalid = await postLogin(baseUrl, 'unknown-admin', testAdminPassword);
    const invalidBody = await invalid.json();
    assert.equal(invalid.status, 401);
    assert.equal(invalidBody.message, 'Invalid username or password.');
    assert.equal(invalid.headers.get('set-cookie'), null);

    const oversized = await postLogin(baseUrl, process.env.ADMIN_USERNAME, 'p'.repeat(73));
    assert.equal(oversized.status, 400);
  });
});

test('protected dashboard, product, category, and legacy product routes reject unauthenticated requests', async () => {
  await withServer(async baseUrl => {
    for (const route of [
      '/api/dashboard/stats',
      '/api/products',
      '/api/products/not-an-id',
      '/api/categories',
      '/products'
    ]) {
      const response = await fetch(`${baseUrl}${route}`);
      const body = await response.json();
      assert.equal(response.status, 401, route);
      assert.equal(body.success, false, route);
    }

    const dashboard = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    assert.equal(dashboard.status, 302);
    assert.equal(dashboard.headers.get('location'), '/login.html');

    const legacyPage = await fetch(`${baseUrl}/list.html`, { redirect: 'manual' });
    assert.equal(legacyPage.status, 302);
    assert.equal(legacyPage.headers.get('location'), '/login.html');

    const status = await fetch(`${baseUrl}/api/auth/status`);
    assert.deepEqual(await status.json(), { success: true, authenticated: false });
  });
});

test('authenticated sessions can read protected APIs and writes require a CSRF token', async () => {
  const originalQuery = pool.query;
  const originalGetConnection = pool.getConnection;
  pool.query = async sql => {
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }], []];
    if (sql.includes('SELECT id FROM `categories` WHERE LOWER')) return [[], []];
    if (sql.includes('INSERT INTO `categories`')) return [{ insertId: 7 }, []];
    if (sql.includes('WHERE id = ?')) {
      return [[{ id: 7, name: 'Test category', created_at: null, updated_at: null }], []];
    }
    return [[], []];
  };
  const productRow = {
    product_id: 7,
    product_name: 'Test Mouse',
    category: 'Accessories',
    price: 250,
    quantity: 3,
    reorder_level: 1
  };
  pool.getConnection = async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    query: async (sql, values) => {
      if (sql.includes('FOR UPDATE')) return [[{ product_id: 7 }], []];
      if (sql.includes('LOWER(TRIM(`product_name`))')) return [[], []];
      if (sql.includes('INSERT INTO `product_details`')) return [{ insertId: 7 }, []];
      if (sql.trim().startsWith('UPDATE `product_details`')) {
        [
          productRow.product_name,
          productRow.category,
          productRow.price,
          productRow.quantity,
          productRow.reorder_level
        ] = values;
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('SELECT * FROM `product_details`')) return [[productRow], []];
      return [{ affectedRows: 1 }, []];
    }
  });

  try {
    await withServer(async baseUrl => {
      const login = await postLogin(baseUrl);
      const cookie = getCookie(login);
      const status = await fetch(`${baseUrl}/api/auth/status`, {
        headers: { Cookie: cookie }
      });
      const session = await status.json();

      assert.equal(session.authenticated, true);
      assert.equal(typeof session.csrfToken, 'string');
      assert.ok(session.expiresAt > Math.floor(Date.now() / 1000));

      for (const route of ['/api/dashboard/stats', '/api/products', '/api/categories', '/products']) {
        const response = await fetch(`${baseUrl}${route}`, {
          headers: { Cookie: cookie }
        });
        assert.equal(response.status, 200, route);
      }

      const deniedWrite = await fetch(`${baseUrl}/api/categories`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ name: 'No database write' })
      });
      assert.equal(deniedWrite.status, 403);
      assert.match((await deniedWrite.json()).message, /CSRF/);

      const malformedCsrf = await fetch(`${baseUrl}/api/categories`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
          'X-CSRF-Token': 'é'.repeat(session.csrfToken.length)
        },
        body: JSON.stringify({ name: 'No database write' })
      });
      assert.equal(malformedCsrf.status, 403);

      const allowedWrite = await fetch(`${baseUrl}/api/categories`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
          'X-CSRF-Token': session.csrfToken
        },
        body: JSON.stringify({ name: 'Test category' })
      });
      assert.equal(allowedWrite.status, 201);
      assert.equal((await allowedWrite.json()).data.name, 'Test category');

      const createProduct = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
          'X-CSRF-Token': session.csrfToken
        },
        body: JSON.stringify({
          productName: 'Test Mouse',
          categoryOfProduct: 'Accessories',
          priceOfProducts: 250,
          quantity: 3,
          reorderLevel: 1
        })
      });
      assert.equal(createProduct.status, 201);
      assert.equal((await createProduct.json()).data.productId, 7);

      const updateProduct = await fetch(`${baseUrl}/api/products/7`, {
        method: 'PUT',
        headers: {
          Cookie: cookie,
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
          'X-CSRF-Token': session.csrfToken
        },
        body: JSON.stringify({
          productName: 'Updated Mouse',
          categoryOfProduct: 'Accessories',
          priceOfProducts: 275,
          quantity: 4,
          reorderLevel: 2
        })
      });
      assert.equal(updateProduct.status, 200);
      assert.equal((await updateProduct.json()).data.productName, 'Updated Mouse');
    });
  } finally {
    pool.query = originalQuery;
    pool.getConnection = originalGetConnection;
  }
});

test('logout clears the authentication cookie', async () => {
  await withServer(async baseUrl => {
    const login = await postLogin(baseUrl);
    const cookie = getCookie(login);
    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: 'http://localhost:3000'
      }
    });
    const logoutCookie = logout.headers.get('set-cookie');

    assert.equal(logout.status, 200);
    assert.equal((await logout.json()).success, true);
    assert.match(logoutCookie, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/i);

    const status = await fetch(`${baseUrl}/api/auth/status`);
    assert.equal((await status.json()).authenticated, false);
  });
});

test('login attempts are rate limited with a consistent JSON response', async () => {
  await withServer(async baseUrl => {
    let response;
    for (let attempt = 0; attempt < 7; attempt += 1) {
      response = await postLogin(baseUrl, 'wrong-admin', 'wrong-password');
      if (response.status === 429) break;
      await response.json();
    }

    assert.equal(response.status, 429);
    assert.match((await response.json()).message, /Too many login attempts/);
  });
});

test('health endpoint returns a generic unavailable response when MySQL disconnects', async () => {
  const originalQuery = pool.query;
  pool.query = async () => {
    const error = new Error('do-not-leak-database-details');
    error.code = 'ECONNREFUSED';
    throw error;
  };

  const server = await new Promise(resolve => {
    const instance = app.listen(0, () => resolve(instance));
  });

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    const body = await response.text();
    assert.equal(response.status, 503);
    assert.match(body, /temporarily unavailable/);
    assert.doesNotMatch(body, /do-not-leak-database-details/);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});
