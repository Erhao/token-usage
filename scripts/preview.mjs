// Local-only visual preview. Never packaged into the extension.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
const root = resolve('.');
const types = { '.html': 'text/html', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png' };
createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (path === '/extension/preview.html') {
      const html = (await readFile('extension/popup.html', 'utf8')).replace('src="popup.mjs"', 'src="/test/preview-shim.mjs"');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return;
    }
    const file = resolve(root, '.' + path);
    if (!file.startsWith(root + sep)) { res.writeHead(403); res.end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': `${types[extname(file)] ?? 'application/octet-stream'}; charset=utf-8` }); res.end(data);
  } catch { res.writeHead(404); res.end(); }
}).listen(8196, '127.0.0.1', () => console.log('仅本机界面预览（示例数据）：http://127.0.0.1:8196/extension/preview.html'));
