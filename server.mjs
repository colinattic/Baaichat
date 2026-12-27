import http from 'node:http';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('./index.html', import.meta.url));
const port = Number(process.env.PORT || 3000);
const server = http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  res.setHeader('Cache-Control', 'no-store');
  const path = req.url?.split('?')[0];
  if (!['GET','HEAD'].includes(req.method)) {res.writeHead(405, {Allow:'GET, HEAD'});return res.end();}
  if (path === '/healthz') {res.writeHead(200, {'Content-Type':'application/json'});return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({status:'ok'}));}
  if (path !== '/') {res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'});return res.end('Not found');}
  res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
  res.end(req.method === 'HEAD' ? undefined : html);
});
server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.listen(port,'0.0.0.0');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
