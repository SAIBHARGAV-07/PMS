process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_USER = 'stocknova_test';
process.env.DB_PASSWORD = 'test-placeholder';
process.env.DB_NAME = 'stocknova_test';
process.env.DB_PORT = '3306';
process.env.CORS_ORIGINS = '';

const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../db');
const { app, parseId, validateProductPayload, validateCategoryName } = require('../server');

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
