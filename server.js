import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8'
};

const ALLOWED_FILES = new Set([
  'index.html',
  'style.css',
  'script.js',
  'ringbuffer.js',
  'worker.js',
  'blocking-worker.js'
]);

const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff'
};

function sendResponse(res, statusCode, headers, body = '') {
  res.writeHead(statusCode, { ...ISOLATION_HEADERS, ...headers });
  res.end(body);
}

export function createServer(rootDir = __dirname) {
  const resolvedRoot = path.resolve(rootDir);

  return http.createServer(async (req, res) => {
    try {
      if (!req.url) {
        sendResponse(res, 400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Bad Request');
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendResponse(res, 405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' }, 'Method Not Allowed');
        return;
      }

      const requestUrl = new URL(req.url, 'http://localhost');
      let relativePath = decodeURIComponent(requestUrl.pathname);

      if (relativePath === '/') {
        relativePath = 'index.html';
      } else {
        relativePath = relativePath.replace(/^\/+/, '');
      }

      if (relativePath === 'favicon.ico') {
        sendResponse(res, 204, {});
        return;
      }

      const normalizedPath = path.normalize(relativePath);
      if (normalizedPath.startsWith('..') || path.isAbsolute(normalizedPath) || !ALLOWED_FILES.has(normalizedPath)) {
        sendResponse(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
        return;
      }

      const filePath = path.resolve(resolvedRoot, normalizedPath);
      if (!filePath.startsWith(resolvedRoot + path.sep)) {
        sendResponse(res, 403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden');
        return;
      }

      const content = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';

      res.writeHead(200, {
        ...ISOLATION_HEADERS,
        'Content-Type': contentType,
        'Cache-Control': 'no-cache'
      });

      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        sendResponse(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not Found');
        return;
      }
      sendResponse(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Internal Server Error');
    }
  });
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  const port = Number(process.env.PORT) || 8080;
  const host = process.env.HOST || '127.0.0.1';
  const server = createServer();
  server.listen(port, host, () => {
    console.log(`SAB RingBuffer dev server running at http://${host}:${port} (COOP/COEP enabled)`);
  });
}
