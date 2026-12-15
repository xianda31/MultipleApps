const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function sendError(response, statusCode, message) {
  response.writeHead(statusCode, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end(message);
}

function resolvePublicFile(publicDir, requestPath) {
  const relativePath = requestPath === '/'
    ? 'index.html'
    : requestPath.replace(/^\/+/, '');
  const resolvedRoot = path.resolve(publicDir);
  const resolvedFile = path.resolve(resolvedRoot, relativePath);
  const expectedPrefix = `${resolvedRoot}${path.sep}`;
  if (resolvedFile !== resolvedRoot && !resolvedFile.startsWith(expectedPrefix)) {
    return null;
  }
  return resolvedFile;
}

function createTrainingServer(publicDir) {
  const indexPath = path.join(publicDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Build Angular introuvable : ${indexPath}`);
  }

  return http.createServer((request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      sendError(response, 405, 'Méthode non autorisée');
      return;
    }

    let requestPath;
    try {
      requestPath = decodeURIComponent(new URL(request.url || '/', 'http://localhost').pathname);
    } catch {
      sendError(response, 400, 'URL invalide');
      return;
    }

    let filePath = resolvePublicFile(publicDir, requestPath);
    if (!filePath) {
      sendError(response, 403, 'Accès refusé');
      return;
    }

    fs.stat(filePath, (statError, stats) => {
      const shouldUseIndex = statError || !stats.isFile();
      if (!shouldUseIndex) {
        sendFile(filePath, request.method === 'HEAD', response);
        return;
      }

      const isAngularRoute = !path.posix.extname(requestPath);
      if (!isAngularRoute) {
        sendError(response, 404, 'Fichier introuvable');
        return;
      }
      sendFile(indexPath, request.method === 'HEAD', response);
    });
  });
}

function sendFile(filePath, headOnly, response) {
  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      sendError(response, 404, 'Fichier introuvable');
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    const cacheControl = path.basename(filePath) === 'index.html'
      ? 'no-cache'
      : 'public, max-age=300';
    response.writeHead(200, {
      'Cache-Control': cacheControl,
      'Content-Length': stats.size,
      'Content-Type': MIME_TYPES[extension] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    });
    if (headOnly) {
      response.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  });
}

function networkUrls(port) {
  const urls = [];
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses || []) {
      if (address.family === 'IPv4' && !address.internal) {
        urls.push(`http://${address.address}:${port}`);
      }
    }
  }
  return [...new Set(urls)];
}

module.exports = {
  createTrainingServer,
  networkUrls,
  resolvePublicFile,
};
