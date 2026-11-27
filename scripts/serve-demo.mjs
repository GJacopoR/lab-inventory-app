import { createServer, request as httpRequest } from 'node:http';
import { existsSync, createReadStream, statSync } from 'node:fs';
import { join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const DIST_DIR = resolve(process.cwd(), 'dist');
const BACKEND_HOST = '127.0.0.1';
const BACKEND_PORT = Number(process.env.BACKEND_PORT) || 8009;
const PORT = Number(process.env.PORT) || 5173;
const HOST = '0.0.0.0';

const MIME_TYPES = {
  html: 'text/html; charset=utf-8',
  js: 'application/javascript',
  css: 'text/css',
  json: 'application/json',
  webmanifest: 'application/manifest+json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  ico: 'image/x-icon',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  txt: 'text/plain',
};

function mimeTypeFor(filePath) {
  const ext = filePath.split('.').pop().toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function isSafePath(filePath) {
  const resolved = resolve(DIST_DIR, normalize(filePath.replace(/^\//, '')));
  return resolved.startsWith(DIST_DIR + '/') || resolved === DIST_DIR;
}

function serveStatic(req, res, urlPath) {
  let cleanPath = urlPath.split('?')[0].split('#')[0];
  if (cleanPath === '/' || cleanPath === '') cleanPath = '/index.html';

  const filePath = resolve(DIST_DIR, normalize(cleanPath.replace(/^\//, '')));

  if (!isSafePath(cleanPath)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  if (!existsSync(filePath)) {
    // SPA fallback
    const indexPath = join(DIST_DIR, 'index.html');
    if (existsSync(indexPath)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      createReadStream(indexPath).pipe(res);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
    return;
  }

  try {
    const stats = statSync(filePath);
    if (stats.isDirectory()) {
      const indexPath = join(filePath, 'index.html');
      if (existsSync(indexPath)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        createReadStream(indexPath).pipe(res);
      } else {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
      }
      return;
    }

    res.writeHead(200, { 'Content-Type': mimeTypeFor(filePath) });
    createReadStream(filePath).pipe(res);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Internal Server Error');
  }
}

function proxyToBackend(req, res, backendPath) {
  const backendUrl = `http://${BACKEND_HOST}:${BACKEND_PORT}${backendPath}`;

  const options = {
    hostname: BACKEND_HOST,
    port: BACKEND_PORT,
    path: backendPath,
    method: req.method,
    headers: {},
  };

  // Inoltra gli header (tranne host e connection che verranno gestiti da node)
  for (const [key, value] of Object.entries(req.headers)) {
    if (key !== 'host' && key !== 'connection') {
      options.headers[key] = value;
    }
  }

  const backendReq = httpRequest(options, (backendRes) => {
    res.writeHead(backendRes.statusCode, backendRes.headers);
    backendRes.pipe(res);
  });

  backendReq.on('error', (err) => {
    console.error(`PROXY ERROR ${req.method} ${backendPath}: ${err.message}`);
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end('Bad Gateway');
  });

  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
    req.pipe(backendReq);
  } else {
    backendReq.end();
  }
}

const server = createServer((req, res) => {
  const url = req.url || '/';
  const parsedUrl = new URL(url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  console.log(`${req.method} ${pathname}`);

  if (pathname.startsWith('/api/v1') || pathname === '/health' || pathname === '/ready') {
    proxyToBackend(req, res, pathname);
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`Demo server listening on http://${HOST}:${PORT}`);
  console.log(`Proxying /api/v1, /health, /ready to http://${BACKEND_HOST}:${BACKEND_PORT}`);
});

server.on('error', (err) => {
  console.error('Demo server error:', err.message);
  process.exit(1);
});
