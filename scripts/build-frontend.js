const fs = require('fs');
const path = require('path');

const apiBaseUrl = process.env.API_BASE_URL;
if (!apiBaseUrl) {
  throw new Error('API_BASE_URL is required when building the static frontend.');
}

let parsedApiUrl;
try {
  parsedApiUrl = new URL(apiBaseUrl);
} catch {
  throw new Error('API_BASE_URL must be an absolute HTTP or HTTPS URL.');
}
if (!['http:', 'https:'].includes(parsedApiUrl.protocol)) {
  throw new Error('API_BASE_URL must use HTTP or HTTPS.');
}
if (parsedApiUrl.username || parsedApiUrl.password || parsedApiUrl.search || parsedApiUrl.hash) {
  throw new Error('API_BASE_URL cannot contain credentials, a query string, or a fragment.');
}

const projectRoot = path.resolve(__dirname, '..');
const publicDirectory = path.join(projectRoot, 'public');
const outputDirectory = path.join(projectRoot, 'dist');

fs.cpSync(publicDirectory, outputDirectory, { recursive: true });
fs.writeFileSync(
  path.join(outputDirectory, 'js', 'config.js'),
  `window.STOCKNOVA_CONFIG = Object.freeze({ apiBaseUrl: ${JSON.stringify(apiBaseUrl.replace(/\/+$/, ''))} });\n`
);

const legacyPageViews = {
  'list.html': 'products',
  'listOne.html': 'products',
  'insert.html': 'add-product',
  'update.html': 'products',
  'delete.html': 'products'
};
for (const [fileName, view] of Object.entries(legacyPageViews)) {
  const destination = path.join(outputDirectory, fileName);
  fs.writeFileSync(
    destination,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/#${view}"><title>StockNova</title></head><body><script>window.location.replace('/#${view}');</script></body></html>\n`
  );
}

console.log(`Static frontend built in dist/ with API base URL ${parsedApiUrl.origin}.`);
