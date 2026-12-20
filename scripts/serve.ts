// Local preview of the site: serves site/ with public.json, control.json and map.bin from a data folder.
// Usage: bun scripts/serve.ts [--data <folder>]   -> http://127.0.0.1:3200
// Your publisher writes that folder. Default: site/ itself. `bun run demo` fills demo/ with made-up bots first.
import { existsSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const root = resolve(import.meta.dir, '..');
const site = join(root, 'site');
const dataArg = process.argv.indexOf('--data');
const data = dataArg >= 0 ? resolve(process.argv[dataArg + 1]!) : site;
const PORT = Number(process.env.PORT ?? 3200);
const TYPES: Record<string, string> = { '.html': 'text/html;charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.bin': 'application/octet-stream', '.txt': 'text/plain' };
const DATA_FILES = new Set(['/public.json', '/control.json', '/map.bin']);

Bun.serve({
    hostname: '127.0.0.1', port: PORT,
    fetch(req) {
        const url = new URL(req.url);
        let path: string;
        try { path = decodeURIComponent(url.pathname); } catch { return new Response('bad path', { status: 400 }); }
        if (path.endsWith('/')) path += 'index.html';
        if (path.includes('..') || path.includes('\0') || path.includes('\\')) return new Response('bad path', { status: 400 });
        const base = DATA_FILES.has(path) ? data : site;
        const file = resolve(base, '.' + path);
        if (file !== base && !file.startsWith(base + sep)) return new Response('bad path', { status: 400 });
        if (!existsSync(file)) return new Response('not found', { status: 404 });
        if (statSync(file).isDirectory()) return Response.redirect(url.origin + url.pathname + '/' + url.search, 301);
        const ext = file.slice(file.lastIndexOf('.'));
        return new Response(Bun.file(file), {
            headers: {
                'content-type': TYPES[ext] ?? 'application/octet-stream',
                'cache-control': 'no-store',
                'cross-origin-opener-policy': 'same-origin',
                'cross-origin-embedder-policy': 'credentialless',
                'cross-origin-resource-policy': 'same-origin',
            },
        });
    },
});
console.log(`serving ${site} with data from ${data} at http://127.0.0.1:${PORT}`);
