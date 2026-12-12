const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createTrainingServer, networkUrls, resolvePublicFile } = require('./training-server.cjs');

function request(port, requestPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: requestPath, method }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({
        body: Buffer.concat(chunks).toString('utf8'),
        headers: response.headers,
        statusCode: response.statusCode,
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('serves files and Angular route fallbacks', async t => {
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcsto-training-'));
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<app-root></app-root>');
  fs.writeFileSync(path.join(publicDir, 'main.js'), 'console.log("training");');
  const server = createTrainingServer(publicDir);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    fs.rmSync(publicDir, { recursive: true, force: true });
  });
  const port = server.address().port;

  const asset = await request(port, '/main.js');
  assert.equal(asset.statusCode, 200);
  assert.match(asset.headers['content-type'], /^text\/javascript/);
  assert.equal(asset.body, 'console.log("training");');

  const route = await request(port, '/back/fees');
  assert.equal(route.statusCode, 200);
  assert.match(route.body, /<app-root>/);

  const missingAsset = await request(port, '/missing.js');
  assert.equal(missingAsset.statusCode, 404);
});

test('rejects escaping paths and deduplicates network URLs', () => {
  const root = path.join('C:', 'portable', 'site');
  assert.equal(resolvePublicFile(root, '/../../secret.txt'), null);
  assert.deepEqual(networkUrls(4200), [...new Set(networkUrls(4200))]);
});

test('rejects unsupported methods', async t => {
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcsto-training-method-'));
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<html></html>');
  const server = createTrainingServer(publicDir);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    fs.rmSync(publicDir, { recursive: true, force: true });
  });

  const response = await request(server.address().port, '/', 'POST');
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.allow, 'GET, HEAD');
});

test('answers HEAD without a response body', async t => {
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcsto-training-head-'));
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<html></html>');
  const server = createTrainingServer(publicDir);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    fs.rmSync(publicDir, { recursive: true, force: true });
  });

  const response = await request(server.address().port, '/', 'HEAD');
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, '');
});
