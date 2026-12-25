// Copies the page out of the folder of a local dashboard server into site/ and makes it servable from a sub-path
// (GitHub Pages serves a project at /<name>/): absolute asset paths become relative, and config.js and shim.js,
// which replaces the local server's routes, load before anything else.
// Usage: bun scripts/import-page.ts <folder with the page files>
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

export const PAGE_FILES = ['index.html', 'xp-tracker.js', 'client-shell.js', 'client-shell.css', 'client-viewer.css', 'map-shell.js', 'map-shell.css', 'operations.js', 'operations.css', 'race.js', 'race.css', 'items.json', 'RUNELITE-LICENSE.txt'];
export const ASSET_DIR = 'client-assets';
// Dead PNG duplicates (worldmap.png, items.png) stay out of site/: the page loads worldmap.webp and items.webp.
// Keep the site's theme for older exports. A dashboard with its own copy owns the shared styling.
export const OPTIONAL_FILES: string[] = ['runelite-chrome.css'];
export const OPTIONAL_DIRS = ['map-squares'];

const VIEWER_CONTROLS = `
  };
  window.addEventListener('keydown',gameKeys,true);
  const gameFrame=$('#rsw');
  function releaseCamera(){
    if(mode!=='3d'||window.atlasFreeCamera)return;
    tourSet(false);
    window.atlasFreeCamera=true;
    window.atlasFollowOther=null;
    window.atlasDestination=null;
    window.atlasOpponentClear?.();
    focusSay('Free camera',1400);
    render();
  }
  function bindViewerControls(){
    // The bridge of the viewer must get each key first, so the page waits until the viewer document has loaded.
    const view=gameFrame.contentDocument;
    if(view?.readyState!=='complete'||view.URL==='about:blank')return;
    gameFrame.contentWindow.addEventListener('keydown',gameKeys,true);
    gameFrame.contentWindow.addEventListener('atlasCameraReleased',releaseCamera);
  }
  gameFrame.addEventListener('load',bindViewerControls);
  bindViewerControls();
  window.atlasClient=`;

export function connectViewerControls(shell: string): string {
    const start = "  window.addEventListener('keydown',e=>{";
    const end = /  \},true\);\r?\n  window\.atlasClient=/g;
    if (shell.split(start).length !== 2 || [...shell.matchAll(end)].length !== 1) {
        throw Error('The imported client keyboard handler changed');
    }
    return shell.replace(start, '  const gameKeys=e=>{').replace(end, VIEWER_CONTROLS.slice(1));
}

/** The page names one game server. config.js (FLEET_CONFIG.server) replaces it in the feed address; shim.js sets the Hiscores link. */
export const DEFAULT_SERVER = 'rs-sdk-demo.fly.dev';
const SERVER_EXPR = `(window.FLEET_CONFIG&&window.FLEET_CONFIG.server||'${DEFAULT_SERVER}')`;
export function configureServer(html: string): string {
    // An older import set the link in an onclick, which a middle click does not run.
    html = html.replace(/ onclick="this\.href='https:\/\/'\+[^"]*\+'\/hiscores'"/g, '');
    return html.replaceAll(`'wss://${DEFAULT_SERVER}/worldfeed'`, `'wss://'+${SERVER_EXPR}+'/worldfeed'`);
}
/** Absolute paths the page uses for its own files become relative; the shim loads first. */
export function rewrite(name: string, text: string): string {
    if (name === 'index.html') {
        // Every file of the page that the HTML names by an absolute path, in attributes and in script strings.
        text = text.replace(/(href|src)="\/(map-shell|client-shell|operations|client-viewer|xp-tracker|race)\./g, '$1="$2.');
        text = text.replaceAll(`href="/${ASSET_DIR}/`, `href="${ASSET_DIR}/`);
        // The page stamps its sprite sheet with a query, so the match stops at the file name and keeps what follows.
        text = text.replace(/'\/(items\.png|items\.json)(?=['?])/g, "'$1");
        // site/worldmap.webp is the same art as worldmap.png at 0.6 MB instead of 4.3 MB.
        text = text.replaceAll("'/worldmap.png'", "'worldmap.webp'");
        // site/items.webp has the same pixels as items.png at 0.7 MB instead of 1.2 MB. The query stays the PNG's hash.
        text = text.replace(/url\('items\.png(?=[?'])/g, "url('items.webp");
        // The tests look for each tag, not the file name: the page's own comments can name these files.
        if (!/<script src="shim\.js/.test(text)) text = text.replace(/<head>/, '<head><script src="shim.js"></script>');
        if (!/<script src="config\.js/.test(text)) text = text.replace('<script src="shim.js', '<script src="config.js"></script><script src="shim.js');
        text = configureServer(text);
        if (!text.includes('<base ')) text = text.replace(/<head>/, '<head><base href="./">');
        if (!/<link rel="stylesheet" href="runelite-chrome\.css/.test(text)) text = text.replace('</head>', '<link rel="stylesheet" href="runelite-chrome.css"></head>');
    }
    if (name.endsWith('.css') || name.endsWith('.js')) text = text.replaceAll("'/map-squares/'", "'map-squares/'").replaceAll(`'/${ASSET_DIR}/`, `'${ASSET_DIR}/`).replaceAll(`"/${ASSET_DIR}/`, `"${ASSET_DIR}/`).replaceAll(`(/${ASSET_DIR}/`, `(${ASSET_DIR}/`);
    // Both scripts build different parts of the toolbar from the owner's verified sign-in state.
    if (name === 'client-shell.js') text = connectViewerControls(text);
    if (name === 'client-shell.js' || name === 'operations.js') text = 'FleetShim.ready.then(() => {\n' + text + '\n});\n';
    return text;
}
// GitHub Pages caches every file for ten minutes. A content hash on each script, style, and worldmap image makes a deploy
// take effect on the next load; the links point at the files as they are in `to` (shim.js included).
export function stampVersions(html: string, dir: string): string {
    html = html.replace(/((?:src|href)=")([a-z-]+\.(?:js|css))(?:\?v=[0-9a-f]+)?(")/g, (whole, pre, file, post) => {
        const path = join(dir, file);
        if (!existsSync(path)) return whole;
        return `${pre}${file}?v=${createHash('sha256').update(readFileSync(path, 'utf8').replaceAll('\r\n', '\n')).digest('hex').slice(0, 10)}${post}`;
    });
    const mapPath = join(dir, 'worldmap.webp');
    if (existsSync(mapPath)) {
        const mapHash = createHash('sha256').update(readFileSync(mapPath)).digest('hex').slice(0, 10);
        html = html.replace(/(['"])worldmap\.webp(?:\?v=[0-9a-f]+)?\1/g, `$1worldmap.webp?v=${mapHash}$1`);
    }
    return html;
}
/** The game server that site/config.js names. */
export function settingsServer(site: string): string {
    const path = join(site, 'config.js'), page: { FLEET_CONFIG?: { server?: string } } = {};
    if (existsSync(path)) new Function('window', readFileSync(path, 'utf8'))(page);
    return page.FLEET_CONFIG?.server || DEFAULT_SERVER;
}
// The page shows names and chat lines of other players, and a signed-in tab holds the owner's token. So only the page's
// own files and its one inline script may run, and data goes only to GitHub and to the game server of config.js. A
// browser hashes a script with LF line ends. The viewer frame is a document of its own: this policy does not cover it.
export function withPolicy(html: string, server = DEFAULT_SERVER): string {
    if (!/^[A-Za-z0-9.-]+(:\d+)?$/.test(server)) throw Error('config.js: server must be a host name, with a port if it needs one');
    html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
    const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${createHash('sha256').update(m[1]!.replace(/\r\n?/g, '\n')).digest('base64')}'`);
    // shim.js reads the demo server at its second address.
    const hosts = ['https://api.github.com', ...(server === DEFAULT_SERVER ? ['https://rs-sdk.maxbittker.com'] : []), `https://${server}`];
    const policy = [
        "default-src 'self'", ["script-src 'self'", ...hashes].join(' '), "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:",
        `connect-src 'self' ${hosts.join(' ')}`, "frame-src 'self'", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'self'", "form-action 'self'",
    ].join('; ');
    if (!html.includes('<head>')) throw Error('index.html has no <head> for the content policy');
    return html.replace('<head>', () => `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`);
}
// The viewer build in site/viewer/ has no versions on its links. Each script and style link in the
// viewer's index.html gets a content hash. The build id in shim.js becomes the hash of that index.html, so the
// address of the viewer frame changes when a viewer file changes.
export function stampViewer(to: string) {
    const viewer = join(to, 'viewer'), index = join(viewer, 'index.html'), shim = join(to, 'shim.js');
    if (!existsSync(index) || !existsSync(shim)) return;
    const hash = (text: string) => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex').slice(0, 10);
    const prevHtml = readFileSync(index, 'utf8');
    const html = prevHtml.replace(/((?:src|href)=")([\w./-]+\.(?:js|css))(?:\?v=[0-9a-f]+)?(")/g, (whole, pre, file, post) => {
        const path = join(viewer, file);
        return existsSync(path) ? `${pre}${file}?v=${hash(readFileSync(path, 'utf8'))}${post}` : whole;
    });
    if (html !== prevHtml) writeFileSync(index, html);
    const text = readFileSync(shim, 'utf8');
    if (!/viewer\/\?build=[0-9a-f]+/.test(text)) throw Error('shim.js has no viewer build id');
    const nextShim = text.replace(/viewer\/\?build=[0-9a-f]+/, `viewer/?build=${hash(html)}`);
    if (nextShim !== text) writeFileSync(shim, nextShim);
}
/** site/items.webp is made from the source items.png (no items.png copy is kept in site/). */
export function checkItemSheet(from: string, to: string) {
    const source = join(from, 'items.png');
    if (!existsSync(source)) return;
    const sourceHash = createHash('sha256').update(readFileSync(source)).digest('hex');
    const webp = join(to, 'items.webp');
    if (existsSync(webp)) {
        const embedded = readFileSync(webp, 'latin1').match(/items-png-sha256:([0-9a-f]{64})/i)?.[1]?.toLowerCase();
        if (embedded) {
            if (embedded !== sourceHash) {
                throw Error(`items.png changed: run python scripts/make-items-webp.py ${source}, then import again`);
            }
            return;
        }
        const indexPath = join(to, 'index.html');
        const stamped = existsSync(indexPath) ? readFileSync(indexPath, 'utf8').match(/items\.webp\?v=([0-9a-f]+)/i)?.[1]?.toLowerCase() : null;
        if (!stamped || stamped !== sourceHash) {
            throw Error(`items.png changed: run python scripts/make-items-webp.py ${source}, then import again`);
        }
        return;
    }
    const pngCopy = join(to, 'items.png');
    if (existsSync(pngCopy)) {
        if (!readFileSync(pngCopy).equals(readFileSync(source))) {
            throw Error(`items.png changed: run python scripts/make-items-webp.py ${source}, then import again`);
        }
        return;
    }
    throw Error(`missing items.webp: run python scripts/make-items-webp.py ${source}, then import again`);
}
export function indexMapSquares(site: string) {
    const dir = join(site, 'map-squares');
    if (!existsSync(dir)) return;
    const keys = readdirSync(dir).filter(name => /^\d{1,3}_\d{1,3}\.png$/.test(name)).sort().map(name => name.slice(0, -4));
    writeFileSync(join(dir, 'index.json'), JSON.stringify(keys) + '\n');
}
export function importPage(from: string, to: string) {
    mkdirSync(to, { recursive: true });
    checkItemSheet(from, to);
    for (const name of PAGE_FILES) {
        const source = join(from, name);
        if (!existsSync(source)) throw Error(`missing ${source}`);
    }
    const assetSource = join(from, ASSET_DIR);
    if (!existsSync(assetSource)) throw Error(`missing ${assetSource}`);
    for (const name of PAGE_FILES) {
        const source = join(from, name);
        if (/\.(png)$/.test(name)) cpSync(source, join(to, name));
        else writeFileSync(join(to, name), rewrite(name, readFileSync(source, 'utf8')));
    }
    for (const dead of ['items.png', 'worldmap.png']) rmSync(join(to, dead), { force: true });
    for (const name of OPTIONAL_FILES) if (existsSync(join(from, name))) cpSync(join(from, name), join(to, name));
    for (const name of OPTIONAL_DIRS) if (existsSync(join(from, name))) cpSync(join(from, name), join(to, name), { recursive: true });
    indexMapSquares(to);
    // A clean bot checkout omits these generated client assets. Keep the hosted copies until replacements arrive.
    const hosted = new Map<string, Buffer>();
    for (const name of [
        'invback.png', 'redstone1.png', 'redstone2.png', 'redstone3.png', 'mapfunction.png', 'minimap-frame.png',
        'prayeroff.png', 'prayeron.png', 'scrollbar.png', 'staticons.png', 'staticons2.png', 'RuneScape-Plain-11.ttf'
    ]) {
        const target = join(to, ASSET_DIR, name);
        if (!existsSync(join(assetSource, name)) && existsSync(target)) hosted.set(name, readFileSync(target));
    }
    rmSync(join(to, ASSET_DIR), { recursive: true, force: true });
    cpSync(assetSource, join(to, ASSET_DIR), { recursive: true });
    for (const [name, bytes] of hosted) writeFileSync(join(to, ASSET_DIR, name), bytes);
    stampViewer(to);
    // The version of the map picture stands in the inline script, so the hash of the policy comes last.
    writeFileSync(join(to, 'index.html'), withPolicy(stampVersions(readFileSync(join(to, 'index.html'), 'utf8'), to), settingsServer(to)));
}
if (import.meta.main) {
    const from = resolve(process.argv[2] ?? '');
    if (!process.argv[2]) { console.log('usage: bun scripts/import-page.ts <folder with the page files>'); process.exit(2); }
    importPage(from, resolve(import.meta.dir, '..', 'site'));
    console.log(`imported ${PAGE_FILES.length} files and ${ASSET_DIR}/ from ${from}`);
}
