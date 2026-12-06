const pool = require('./db');

async function initDB() {
  // Validate the existing schema without creating, changing, or seeding tables.
  await pool.query(`
    SELECT product_id, product_name, category, price, quantity, reorder_level
    FROM \`product_details\`
    LIMIT 0
  `);
  await pool.query(`
    SELECT id, name, created_at, updated_at
    FROM \`categories\`
    LIMIT 0
  `);
}

module.exports = { initDB };
