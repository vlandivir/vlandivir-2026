// Isolated localhost fixture; never uses production credentials or data.
const http = require('node:http');
const fs = require('node:fs');
if (!process.argv[2]) throw new Error('Pass a small synthetic test MP3 path');
const bytes = fs.readFileSync(process.argv[2]);
let redirects = 0, authorized = 0;
const server = http.createServer((req, res) => {
  if (req.url === '/stats') return res.end(JSON.stringify({ redirects, authorized, size: bytes.length }));
  if (req.url === '/redirect-target') { redirects++; res.end('must not follow'); return; }
  if (req.headers.authorization !== 'Bearer download-session') { res.writeHead(401); res.end('unauthorized'); return; }
  authorized++;
  const id = req.url.split('/').at(-1);
  if (id === 'redirect') { res.writeHead(302, { Location: 'http://127.0.0.1:5193/redirect-target' }); res.end(); return; }
  if (id === 'unauthorized') { res.writeHead(401); res.end('unauthorized'); return; }
  if (id === 'missing') { res.writeHead(404); res.end('not found'); return; }
  const data = id === 'short' ? bytes.subarray(0, 100) : bytes;
  res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': data.length });
  if (id === 'slow') {
    let offset = 0;
    const timer = setInterval(() => { res.write(data.subarray(offset, offset + 128)); offset += 128; if (offset >= data.length) { clearInterval(timer); res.end(); } }, 30);
    req.on('close', () => clearInterval(timer));
  } else res.end(data);
});
server.listen(5193, '127.0.0.1', () => console.log('Isolated audio download fixture ready; MP3 bytes:', bytes.length));
