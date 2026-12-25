import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkItemSheet, importPage, PAGE_FILES, rewrite, settingsServer, stampVersions, stampViewer, withPolicy } from '../scripts/import-page';

const work = mkdtempSync(join(tmpdir(), 'import-page-test-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('import rewrite', () => {
    test('absolute page paths become relative and the settings and the shim load first', () => {
        const out = rewrite('index.html', '<head><link href="/client-shell.css"><script src="/xp-tracker.js"></script></head><script>fetch(\'/items.png\')</script>');
        expect(out).toContain('<head><base href="./"><script src="config.js"></script><script src="shim.js"></script>');
        expect(out).toContain('href="client-shell.css"');
        expect(out).toContain('src="xp-tracker.js"');
        expect(out).toContain('<link rel="stylesheet" href="runelite-chrome.css"></head>');
        expect(out).toContain("fetch('items.png')");
        expect(rewrite('client-shell.css', "url('/client-assets/a.png')")).toBe("url('client-assets/a.png')");
    });
    test('a comment that names shim.js, config.js or runelite-chrome.css does not stop their tags', () => {
        const out = rewrite('index.html', '<head></head><script>// A hosted heartbeat (shim.js, every 4 s) reads config.js; runelite-chrome.css styles it.\nlet a=1;</script>');
        expect(out).toContain('<head><base href="./"><script src="config.js"></script><script src="shim.js"></script>');
        expect(out).toContain('<link rel="stylesheet" href="runelite-chrome.css"></head>');
        const again = rewrite('index.html', out);
        expect(again.match(/<script src="shim\.js/g)).toHaveLength(1);
        expect(again.match(/<script src="config\.js/g)).toHaveLength(1);
        expect(again.match(/href="runelite-chrome\.css/g)).toHaveLength(1);
    });
    test('a sprite sheet stamped with a query also becomes relative', () => {
        const out = rewrite('index.html', "<head></head><style>.ico{background-image:url('/items.png?v=f91ca1')}</style>");
        expect(out).toContain("url('items.webp?v=f91ca1')");
        expect(out).not.toContain("items.png");
    });
    test('a changed item sheet stops the import until its WebP is rebuilt, and rebuild unblocks re-import immediately', () => {
        const from = join(work, 'sheet-from'), to = join(work, 'sheet-to');
        mkdirSync(from, { recursive: true });
        mkdirSync(to, { recursive: true });
        writeFileSync(join(from, 'items.png'), 'a');
        writeFileSync(join(to, 'items.webp'), 'webp');
        expect(() => checkItemSheet(from, to)).toThrow('items.png changed');
        const hashA = createHash('sha256').update('a').digest('hex');
        writeFileSync(join(to, 'index.html'), `url('items.webp?v=${hashA}')`);
        expect(() => checkItemSheet(from, to)).not.toThrow();
        writeFileSync(join(from, 'items.png'), 'b');
        expect(() => checkItemSheet(from, to)).toThrow('items.png changed');

        // Rebuilt WebP with embedded items-png-sha256 metadata unblocks re-import even while to/index.html still holds old hash.
        const hashB = createHash('sha256').update('b').digest('hex');
        writeFileSync(join(to, 'items.webp'), `RIFF\0\0\0\0WEBPXMP items-png-sha256:${hashB}`);
        expect(() => checkItemSheet(from, to)).not.toThrow();
        writeFileSync(join(from, 'items.png'), 'c');
        expect(() => checkItemSheet(from, to)).toThrow('items.png changed');
    });
    test('importPage omits dead PNG duplicates and removes stale client-assets', () => {
        const from = join(work, 'imp-from'), to = join(work, 'imp-to');
        mkdirSync(join(from, 'client-assets'), { recursive: true });
        mkdirSync(join(to, 'client-assets'), { recursive: true });
        writeFileSync(join(from, 'items.png'), 'a');
        writeFileSync(join(from, 'worldmap.png'), 'map');
        writeFileSync(join(from, 'client-assets', 'skill-attack.png'), 'atk');
        const hashA = createHash('sha256').update('a').digest('hex');
        writeFileSync(join(to, 'items.webp'), `webp items-png-sha256:${hashA}`);
        writeFileSync(join(to, 'items.png'), 'dead');
        writeFileSync(join(to, 'worldmap.png'), 'dead');
        writeFileSync(join(to, 'client-assets', 'skill-sailing.png'), 'post2004');
        writeFileSync(join(to, 'client-assets', 'redstone2.png'), 'hosted');
        writeFileSync(join(to, 'client-assets', 'invback.png'), 'inventory');
        const generated = ['RuneScape-Plain-11.ttf', 'mapfunction.png', 'minimap-frame.png', 'prayeroff.png', 'prayeron.png',
            'redstone1.png', 'redstone3.png', 'scrollbar.png', 'staticons.png', 'staticons2.png'];
        for (const name of generated) writeFileSync(join(to, 'client-assets', name), name);
        mkdirSync(join(from, 'map-squares'));
        writeFileSync(join(from, 'map-squares', '51_154.png'), 'map');
        writeFileSync(join(from, 'map-squares', 'index.json'), '["51_153"]');
        for (const f of PAGE_FILES) {
            if (f === 'index.html') writeFileSync(join(from, f), `<head></head><style>.ico{background-image:url('/items.png?v=${hashA}')}</style>`);
            else if (f === 'client-shell.js') writeFileSync(join(from, f), "  window.addEventListener('keydown',e=>{\n  },true);\n  window.atlasClient={};");
            else writeFileSync(join(from, f), f);
        }
        importPage(from, to);
        expect(existsSync(join(to, 'items.png'))).toBe(false);
        expect(existsSync(join(to, 'worldmap.png'))).toBe(false);
        expect(existsSync(join(to, 'client-assets', 'skill-sailing.png'))).toBe(false);
        expect(readFileSync(join(to, 'client-assets', 'redstone2.png'), 'utf8')).toBe('hosted');
        expect(readFileSync(join(to, 'client-assets', 'invback.png'), 'utf8')).toBe('inventory');
        for (const name of generated) expect(readFileSync(join(to, 'client-assets', name), 'utf8')).toBe(name);
        writeFileSync(join(from, 'client-assets', 'prayeron.png'), 'replacement');
        importPage(from, to);
        expect(readFileSync(join(to, 'client-assets', 'prayeron.png'), 'utf8')).toBe('replacement');
        expect(JSON.parse(readFileSync(join(to, 'map-squares', 'index.json'), 'utf8'))).toEqual(['51_154']);
        expect(rewrite('map-shell.js', "const root='/map-squares/';")).toContain("'map-squares/'");
        expect(existsSync(join(to, 'client-assets', 'skill-attack.png'))).toBe(true);
    });
    test('importPage preserves existing client-assets when source asset dir is missing', () => {
        const from = join(work, 'imp-miss-from'), to = join(work, 'imp-miss-to');
        mkdirSync(from, { recursive: true });
        mkdirSync(join(to, 'client-assets'), { recursive: true });
        writeFileSync(join(to, 'client-assets', 'keep.png'), 'keep');
        for (const f of PAGE_FILES) {
            writeFileSync(join(from, f), f === 'client-shell.js' ? "  window.addEventListener('keydown',e=>{\n  },true);\n  window.atlasClient={};" : f);
        }
        expect(() => importPage(from, to)).toThrow('missing');
        expect(readFileSync(join(to, 'client-assets', 'keep.png'), 'utf8')).toBe('keep');
    });
    test('script, style, and worldmap links carry a content hash that changes with the file', () => {
        const dir = join(work, 'stamp');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'shim.js'), 'a\n');
        writeFileSync(join(dir, 'client-shell.css'), 'b');
        writeFileSync(join(dir, 'worldmap.webp'), Buffer.from([1, 2, 3, 4]));
        const html = "<script src=\"shim.js\"></script><link href=\"client-shell.css\"><script src=\"missing.js\"></script><script>art.src='worldmap.webp'</script>";
        const one = stampVersions(html, dir);
        expect(one).toMatch(/src="shim\.js\?v=[0-9a-f]{10}"/);
        expect(one).toMatch(/href="client-shell\.css\?v=[0-9a-f]{10}"/);
        expect(one).toMatch(/art\.src='worldmap\.webp\?v=[0-9a-f]{10}'/);
        expect(one).toContain('src="missing.js"');
        writeFileSync(join(dir, 'shim.js'), 'a\r\n');
        expect(stampVersions(html, dir)).toBe(one);
        writeFileSync(join(dir, 'shim.js'), 'changed');
        writeFileSync(join(dir, 'worldmap.webp'), Buffer.from([5, 6, 7, 8]));
        const two = stampVersions(one, dir);
        expect(two).not.toBe(one);
        expect(two.match(/shim\.js\?v=[0-9a-f]{10}/g)).toHaveLength(1);
        expect(two.match(/worldmap\.webp\?v=[0-9a-f]{10}/g)).toHaveLength(1);
    });
    test('viewer links carry content hashes and the build id in the shim follows the viewer files', () => {
        const dir = join(work, 'viewer');
        mkdirSync(join(dir, 'viewer', 'static', 'js'), { recursive: true });
        writeFileSync(join(dir, 'viewer', 'bridge.js'), 'bridge');
        writeFileSync(join(dir, 'viewer', 'client-viewer.css'), 'style');
        writeFileSync(join(dir, 'viewer', 'static', 'js', 'main.a8aba595.js'), 'bundle');
        writeFileSync(join(dir, 'viewer', 'index.html'), '<script src="bridge.js"></script><link rel="stylesheet" href="client-viewer.css"><script defer="defer" src="static/js/main.a8aba595.js?v=0000000000"></script><link href="static/css/missing.css" rel="stylesheet">');
        writeFileSync(join(dir, 'shim.js'), "url: 'viewer/?build=7de7544680'");
        const build = () => readFileSync(join(dir, 'shim.js'), 'utf8').match(/viewer\/\?build=([0-9a-f]{10})'/)![1];
        stampViewer(dir);
        const html = readFileSync(join(dir, 'viewer', 'index.html'), 'utf8'), first = build();
        expect(html).toMatch(/src="bridge\.js\?v=[0-9a-f]{10}"/);
        expect(html).toMatch(/href="client-viewer\.css\?v=[0-9a-f]{10}"/);
        expect(html).toMatch(/src="static\/js\/main\.a8aba595\.js\?v=[0-9a-f]{10}"/);
        expect(html).not.toContain('0000000000');
        expect(html).toContain('href="static/css/missing.css"');
        expect(first).not.toBe('7de7544680');
        stampViewer(dir);
        expect(readFileSync(join(dir, 'viewer', 'index.html'), 'utf8')).toBe(html);
        expect(build()).toBe(first);
        writeFileSync(join(dir, 'viewer', 'static', 'js', 'main.a8aba595.js'), 'bundle with a patch');
        stampViewer(dir);
        expect(build()).not.toBe(first);
        writeFileSync(join(dir, 'shim.js'), 'no id');
        expect(() => stampViewer(dir)).toThrow('shim.js has no viewer build id');
    });
});

test('the name list in site/api opens the 3D view, and a list that is not valid keeps it closed', () => {
    const site = join(import.meta.dir, '..', 'site'), check = readFileSync(join(site, 'viewer', 'bridge.js'), 'utf8').match(/if \((!Array\.isArray\(list\).*)\)\r?\n\s*throw Error\("invalid name filter"\)/)?.[1];
    const refused = new Function('list', `return ${check}`);
    expect(refused(JSON.parse(readFileSync(join(site, 'api', 'hidden-names'), 'utf8')))).toBe(false);
    expect(refused(['Some Name', 'h:0123abcd'])).toBe(false);
    for (const list of [null, {}, 'Some Name', [1], ['a name that is too long'], ['h:12']]) expect(refused(list)).toBe(true);
});

describe('the content policy', () => {
    const policyOf = (html: string) => html.match(/^<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1] ?? '';
    const part = (policy: string, name: string) => policy.split('; ').find(p => p.startsWith(name + ' '))?.split(' ').slice(1) ?? [];
    test('the page in site/ runs its own scripts only, and sends data only to GitHub and to the game server', () => {
        const site = join(import.meta.dir, '..', 'site'), html = readFileSync(join(site, 'index.html'), 'utf8').replaceAll('\r\n', '\n'), policy = policyOf(html);
        const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`);
        expect(inline).toHaveLength(1);
        expect(part(policy, 'script-src')).toEqual(["'self'", ...inline]);
        expect(part(policy, 'connect-src')).toEqual(["'self'", 'https://api.github.com', 'https://rs-sdk.maxbittker.com', 'https://' + settingsServer(site)]);
        expect(part(policy, 'object-src')).toEqual(["'none'"]);
        // An address of another host in the head would be blocked, and it would tell that host who looks at the page.
        expect(html.slice(0, html.indexOf('<body')).match(/(?:src|href)="https?:/g)).toBeNull();
    });
    test('a second pass replaces the policy, and a server of your own takes the place of the demo server', () => {
        const page = '<!doctype html><html lang="en"><head></head><script>let a=1;\r\n</script>', one = withPolicy(page);
        expect(withPolicy(one)).toBe(one);
        expect(policyOf(one)).toContain(createHash('sha256').update('let a=1;\n').digest('base64'));
        expect(part(policyOf(withPolicy(one, 'game.example.org:8443')), 'connect-src')).toEqual(["'self'", 'https://api.github.com', 'https://game.example.org:8443']);
        expect(() => withPolicy(page, 'x"><script>')).toThrow('host name');
        expect(() => withPolicy('<body></body>')).toThrow('<head>');
        const dir = join(work, 'settings');
        mkdirSync(dir, { recursive: true });
        expect(settingsServer(dir)).toBe('rs-sdk-demo.fly.dev');
        writeFileSync(join(dir, 'config.js'), "window.FLEET_CONFIG = { repo: '', server: 'game.example.org' };");
        expect(settingsServer(dir)).toBe('game.example.org');
    });
});

test('the page loads the WebP world map', () => {
    const html = rewrite('index.html', "<head></head><script>art.src='/worldmap.png';</script>");
    expect(html).toContain("art.src='worldmap.webp'");
    expect(html).not.toContain('worldmap.png');
});
