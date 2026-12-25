import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { rewrite } from '../scripts/import-page';

const source = readFileSync(new URL('../site/shim.js', import.meta.url), 'utf8');
const siteHtml = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');

test('the camera resumes a selected account across space and underscore spellings', () => {
    const html = siteHtml;
    const code = html.slice(html.indexOf('function liveRosterIn('), html.indexOf('window.atlasRosterIn='));
    for (const [sel, name] of [['Demo Bot', 'Demo Bot'], ['Demo_Bot', 'demo bot'], ['Demo Bot', 'DEMO_BOT'], ['Demo Bot', 'demo\u00a0bot']]) {
        const window = {atlasFreeCamera:true, atlasFreeFor:sel};
        const page = {window, sel, SNAPSHOT:null, LIVE_ROSTER:null, mode:'2d', render(){}};
        const roster = runInNewContext(code + '\n;liveRosterIn', page);
        roster({players:[['Other']]});
        expect(window.atlasFreeCamera).toBe(true);
        roster({players:[[name]]});
        expect(window.atlasFreeCamera).toBe(false);
    }
});

test('the page escapes both attribute quotes and resolves custom task labels by filename', () => {
    const html = siteHtml;
    const escapeLine = html.split('\n').find(line => line.includes('E_MAP='))!;
    const label = html.slice(html.indexOf('function operationPhase('), html.indexOf('const mainRow='));
    const window = { FLEET_CONFIG: { taskLabels: { 'sample.ts': 'Sample job' } } };
    const page = runInNewContext(escapeLine + '\n' + label + '\n;({ E, operationPhase })', { window });
    expect(page.E("'\"<&>")).toBe('&#39;&quot;&lt;&amp;&gt;');
    expect(page.operationPhase({phaseShort:'path/sample.ts'})).toBe('Sample job');
    expect(page.operationPhase({phaseShort:'folder\\fleet-bank-inspect.ts'})).toBe('Bank inspection');
});

test('native deltas need a full snapshot, preserve packed quests and pause when hidden', () => {
    const html = siteHtml;
    const code = html.slice(html.indexOf('function oneRowPerName('), html.indexOf('</script><script src="map-shell'));
    const listeners: Function[] = [], frames: any[] = [];
    class Source {
        closed = false;
        onmessage!: (e: any) => void;
        constructor(public url: string) { streams.push(this); }
        close() { this.closed = true; }
        send(frame: unknown) { this.onmessage({data: JSON.stringify(frame)}); }
    }
    const streams: Source[] = [];
    const page: any = {
        STATIC:false, SNAPSHOT:null, LIVE_ROSTER:null, S:null, EventSource:Source, connected:false,
        window:{atlasLiveRoster:()=>false}, document:{hidden:false, addEventListener:(_:unknown, cb:Function)=>listeners.push(cb)},
        setInterval(){}, connectionState(){}, withLiveRoster:(s: unknown)=>s, render(){frames.push(page.S);},
    };
    runInNewContext(code, page);
    expect(streams[0].url).toBe('/events?delta=2');
    streams[0].send({patch:{},remove:[]});
    expect(streams[0].closed).toBe(true);
    expect(frames).toHaveLength(0);
    streams[1].send({bots:[{name:'Demo',questsDone:[1]}],questList:[{id:1,name:'First'}],vault:{holders:[{age:0}]},obsolete:true});
    streams[1].send({patch:{questList:[{id:1,name:'Renamed'}]},remove:['obsolete'],ages:[3]});
    expect(frames[1].bots[0].quests[0]).toMatchObject({name:'Renamed',state:'complete'});
    expect(frames[1].vault.holders[0].age).toBe(3);
    expect(frames[1].obsolete).toBeUndefined();
    streams[1].send({patch:{},remove:[],rows:[[0,{name:'Demo',hp:9}]]});
    expect(frames[2].bots[0].hp).toBe(9);
    page.document.hidden = true;
    listeners.forEach(fn => fn());
    expect(streams[1].closed).toBe(true);
    streams[1].send({bots:[]});
    expect(frames).toHaveLength(3);
    page.document.hidden = false;
    listeners.forEach(fn => fn());
    expect(streams).toHaveLength(3);
});
const minute = 60_000;
function browser(fetch: (url: string, init?: RequestInit) => Promise<Response>) {
    const clock = { now: 100 * minute };
    const page = {
        fetch, Response, AbortSignal, URLSearchParams,
        Date: class extends Date { static now() { return clock.now; } },
        document: { querySelector: () => null, addEventListener() {} },
        location: { hostname: 'example.github.io', search: '' },
    };
    return { clock, api: runInNewContext(source + '\n;globalThis', page) };
}

test('public revalidation reuses only the last valid file and keeps its original age', async () => {
    const tags: (string | null)[] = [];
    const { clock, api } = browser(async (_, init) => {
        tags.push(new Headers(init?.headers).get('if-none-match'));
        const headers = { date: new Date(clock.now).toUTCString(), etag: 'W/"one"' };
        if (tags.length === 2) return new Response(null, { status: 304, headers });
        if (tags.length === 3) return Response.json({ now: 1, bots: [] }, { headers: { etag: '"older"' } });
        if (tags.length === 4) return Response.json({ now: clock.now, bots: [], revision: 2 });
        return Response.json({ now: clock.now, bots: [], revision: 1 }, { headers });
    });
    const read = async () => (await api.fetch('/api/state')).json();
    expect(await read()).toMatchObject({ revision: 1, hostedAge: 0 });
    clock.now += 11 * minute;
    expect(await read()).toMatchObject({ revision: 1, hostedAge: 11 * minute });
    expect(await read()).toHaveProperty('error');
    expect(await read()).toMatchObject({ revision: 2, hostedAge: 0 });
    await read();
    expect(tags).toEqual([null, 'W/"one"', 'W/"one"', 'W/"one"', null]);
});

test('imported owner-aware scripts wait for the shim before initializing, in document order', async () => {
    let finishLogin!: () => void;
    const ready = new Promise<void>(resolve => { finishLogin = resolve; });
    const order: string[] = [];
    const viewer = new EventTarget();
    const frame = Object.assign(new EventTarget(), { contentDocument: { readyState: 'complete', URL: 'https://page.test/viewer/' }, contentWindow: viewer });
    const page = { FleetShim: { ready }, order, window: new EventTarget(), $: () => frame };
    const shell = `order.push('shell');
  window.addEventListener('keydown',e=>{
    order.push(e.type);
  },true);
  window.atlasClient={};`;
    runInNewContext(rewrite('client-shell.js', shell), page);
    runInNewContext(rewrite('operations.js', "order.push('operations')"), page);
    expect(order).toEqual([]);
    finishLogin();
    await ready;
    expect(order).toEqual(['shell', 'operations']);
    viewer.dispatchEvent(new Event('keydown'));
    expect(order).toEqual(['shell', 'operations', 'keydown']);
});

// The bridge stops the keys that it answers itself: F5, the wall, the next account. Behind the page it comes too late.
test('in the viewer frame a key reaches the bridge before the page, at each stage of the load', async () => {
    const shell = "  window.addEventListener('keydown',e=>{\n    order.push('page');\n  },true);\n  window.atlasClient={};";
    const visit = async (readyState: string, URL: string, bridgeStands: boolean) => {
        const order: string[] = [], ready = Promise.resolve(), viewer = new EventTarget(), contentDocument = { readyState, URL };
        const frame = Object.assign(new EventTarget(), { contentDocument, contentWindow: viewer });
        const bridge = () => viewer.addEventListener('keydown', () => { order.push('bridge'); }, true);
        if (bridgeStands) bridge();
        runInNewContext(rewrite('client-shell.js', shell), { FleetShim: { ready }, order, window: new EventTarget(), $: () => frame });
        await ready;
        if (!bridgeStands) {
            bridge();
            Object.assign(contentDocument, { readyState: 'complete', URL: 'https://page.test/viewer/' });
            frame.dispatchEvent(new Event('load'));
        }
        viewer.dispatchEvent(new Event('keydown'));
        return order;
    };
    expect(await visit('complete', 'about:blank', false)).toEqual(['bridge', 'page']);
    expect(await visit('loading', 'https://page.test/viewer/', false)).toEqual(['bridge', 'page']);
    expect(await visit('complete', 'https://page.test/viewer/', true)).toEqual(['bridge', 'page']);
});

test('the browser shim returns JSON for a valid player name inherited from Object.prototype', async () => {
    const { api } = browser(async (url: string) => /\/api\/(ironman|hiscores)/.test(url) ? new Response('', { status: 404 }) : Response.json({ bots: [], now: 1, lookups: {} }));
    const response = await api.fetch('/api/player?name=constructor');
    expect(response.ok).toBe(true);
    expect(await response.json()).toMatchObject({ name: 'constructor', rows: null });
});

test('installed player lookup normalizes producer/feed dates once and cannot renew legacy presence through heartbeat clocks', async () => {
    for (const offset of [60_000, -60_000]) {
        let reads = 0;
        const { clock, api } = browser(async (url: string) => {
            if (/\/api\/(ironman|hiscores)/.test(url)) return new Response('', { status: 404 });
            reads++;
            return Response.json(snapshot, { headers: { date: new Date(serverNow).toUTCString() } });
        });
        const viewerNow = clock.now, serverNow = viewerNow + offset;
        const facts = { at: 123, rows: [{ board: 'Overall', rank: 23, level: 72 }], worn: [{ slot: 'Weapon', name: 'Bronze sword' }], wornAt: 234 };
        const snapshot = { now: serverNow, hosted: { at: serverNow }, bots: [], world: { connected: true, tickAt: serverNow - 5000 }, roster: [['Bob', 10, 20, 0, 33]], lookups: {
            unknown: { ...facts, name: 'Unknown', online: null, presenceObservedAt: null },
            dated: { ...facts, name: 'Dated', online: true, presenceObservedAt: serverNow - 10_000 },
            legacy: { ...facts, name: 'Legacy', online: true },
        } };
        const stream = new api.EventSource('/unused'), frames: any[] = [];
        stream.onmessage = (event: any) => frames.push(JSON.parse(event.data));
        await stream.tick();
        const lookup = async (name: string) => (await api.fetch('/api/player?name=' + name)).json();
        expect(await lookup('Unknown')).toEqual({ ...facts, name: 'Unknown', online: null, presenceObservedAt: null });
        expect(await lookup('Dated')).toEqual({ ...facts, name: 'Dated', online: true, presenceObservedAt: viewerNow - 10_000 });
        expect(await lookup('Legacy')).toEqual({ ...facts, name: 'Legacy', online: true, presenceObservedAt: viewerNow - 5000 });
        expect(await lookup('Bob')).toMatchObject({ online: true, x: 10, z: 20, presenceObservedAt: viewerNow - 5000 });
        expect(snapshot.lookups.dated.presenceObservedAt).toBe(serverNow - 10_000);
        expect(snapshot.lookups.legacy).not.toHaveProperty('presenceObservedAt');
        clock.now += 40_000; stream.heartbeat();
        expect(frames.at(-1)).toMatchObject({ now: clock.now + offset, hostedAge: 40_000, clockOffset: offset });
        expect((await lookup('Unknown')).presenceObservedAt).toBeNull();
        expect((await lookup('Dated')).presenceObservedAt).toBe(viewerNow - 10_000);
        expect((await lookup('Legacy')).presenceObservedAt).toBeNull();
        expect((await lookup('Bob')).presenceObservedAt).toBeNull();
        expect(reads).toBe(1);
    }
});

test('a failed snapshot poll stays disconnected until a valid snapshot arrives', async () => {
    const { clock, api } = browser(async () => {
        if (reply === 'offline') return new Response('', { status: 503 });
        if (reply === 'malformed') return Response.json({ error: 'bad snapshot' });
        return Response.json({ now: clock.now, bots: [], hosted: { at: clock.now } });
    });
    let reply = 'valid';
    const stream = new api.EventSource('/unused');
    const frames: any[] = [];
    let errors = 0;
    stream.onmessage = (e: any) => frames.push(JSON.parse(e.data));
    stream.onerror = () => errors++;
    await stream.tick();
    clock.now += 10 * minute;
    reply = 'offline';
    await stream.tick();
    stream.heartbeat();
    expect(frames).toHaveLength(1);
    reply = 'malformed';
    await stream.tick();
    expect(errors).toBe(2);
    expect(frames).toHaveLength(1);
    reply = 'valid';
    await stream.tick();
    expect(frames).toHaveLength(2);
    expect(frames[1].hostedAge).toBe(0);
});

test('overlapping reads share one bounded snapshot request', async () => {
    let answer!: (response: Response) => void;
    let requested!: () => void;
    const pending = new Promise<Response>(resolve => { answer = resolve; });
    const started = new Promise<void>(resolve => { requested = resolve; });
    const signals: (AbortSignal | null | undefined)[] = [];
    const { api } = browser(async (_url, init) => {
        signals.push(init?.signal);
        requested();
        return pending;
    });
    const stream = new api.EventSource('/unused');
    const first = stream.tick();
    await started;
    const second = api.fetch('/api/state');
    await new Promise(resolve => setTimeout(resolve, 0));
    answer(Response.json({ now: 1, bots: [] }));
    await Promise.all([first, second]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
});

test('an older snapshot cannot replace the last good view or lookup data', async () => {
    const { clock, api } = browser(async () => Response.json({
        now: snapshotAt,
        hosted: { at: snapshotAt },
        bots: [],
        revision,
        lookups: { player: { name: 'Player', revision } },
    }));
    let snapshotAt = clock.now, revision = 'current';
    const stream = new api.EventSource('/unused');
    const frames: string[] = [];
    let errors = 0;
    stream.onmessage = (e: any) => frames.push(JSON.parse(e.data).revision);
    stream.onerror = () => errors++;
    await stream.tick();

    clock.now += 10 * minute;
    snapshotAt -= minute;
    revision = 'older';
    await stream.tick();
    stream.heartbeat();
    expect(errors).toBe(1);
    expect(frames).toEqual(['current']);
    expect(await (await api.fetch('/api/player?name=Player')).json()).toMatchObject({ revision: 'current' });

    snapshotAt = clock.now;
    revision = 'newer';
    await stream.tick();
    expect(frames).toEqual(['current', 'newer']);
});

test('legacy snapshots keep aging from the original now timestamp', async () => {
    const { clock, api } = browser(async () => Response.json({ now: clock.now, bots: [] }));
    const stream = new api.EventSource('/unused');
    let age = -1;
    stream.onmessage = (e: any) => { age = JSON.parse(e.data).hostedAge; };
    await stream.tick();
    clock.now += minute;
    stream.heartbeat();
    clock.now += minute;
    stream.heartbeat();
    expect(age).toBe(2 * minute);
});

test('a public collector warning survives clock framing and clears in the actual status consumer on recovery', async () => {
    const warning = 'Fleet data could not be refreshed; showing the last snapshot.';
    let failed = true;
    const { clock, api } = browser(async () => Response.json({
        now: clock.now - minute, hosted: { at: clock.now }, bots: [],
        ...(failed ? { stateError: warning } : {}),
    }));
    const html = siteHtml;
    const start = html.indexOf('function connectionState(){'), consumer = html.slice(start, html.indexOf("\n$('#", start));
    expect(consumer).toContain('function connectionState(){');
    const raw = { textContent: '', className: '', title: '' }, visible = { ...raw };
    let frozen = false;
    const page = {
        S: null as any, connected: true, lastReceived: clock.now, mode: '2d', VIEWER: {},
        Date: class extends Date { static now() { return clock.now; } },
        performance: { now: () => 20_000 }, $: () => raw,
        document: { body: { classList: { toggle: (_key: string, value: boolean) => { frozen = value; } } }, querySelector: () => visible },
        window: { atlasOperator: () => false, atlasLiveRoster: () => false },
    };
    const stream = new api.EventSource('/unused');
    stream.onmessage = (event: any) => {
        page.S = JSON.parse(event.data); page.lastReceived = clock.now;
        runInNewContext(consumer + ';connectionState();', page);
    };
    await stream.tick();
    expect(page.S.now).toBe(clock.now);
    expect(page.S.stateError).toBe(warning);
    expect([raw.textContent, visible.textContent, frozen]).toEqual(['STATE ERROR', 'STATE ERROR', true]);
    clock.now += 4000; stream.heartbeat();
    expect(page.S.stateError).toBe(warning);
    expect([raw.textContent, frozen]).toEqual(['STATE ERROR', true]);
    failed = false; clock.now += 10 * minute;
    await stream.tick();
    expect(page.S).not.toHaveProperty('stateError');
    expect([raw.textContent, visible.textContent, frozen]).toEqual(['● LIVE', '● LIVE', false]);
});

test('cold cache prefetch stores missing files in Cache API once and exposes in-flight promises immediately via ready', async () => {
    const storeMap = new Map<string, Response>([['/fleet/viewer/caches/rs-sdk-289/main_file_cache.idx0', new Response('cached')]]);
    const putKeys: string[] = [];
    const fetched: string[] = [];
    let finishDat!: (r: Response) => void;
    const datPending = new Promise<Response>(resolve => { finishDat = resolve; });

    const page = {
        Response, AbortSignal, URLSearchParams, URL,
        document: { baseURI: 'https://example.com/fleet/', querySelector: () => null, addEventListener() {} },
        location: { hostname: 'example.com', pathname: '/fleet/', search: '' },
        caches: {
            async open(name: string) {
                expect(name).toBe('rs-sdk-289');
                return {
                    async match(key: string) { return storeMap.get(key); },
                    async put(key: string, resp: Response) { putKeys.push(key); storeMap.set(key, resp); },
                };
            },
        },
        fetch: async (input: string | URL, init?: RequestInit) => {
            const url = String(input);
            fetched.push(url);
            if (url.endsWith('caches.json')) {
                expect(init?.cache).toBe('no-cache');
                return Response.json([
                    { name: 'test', environment: 'test', revision: 300 },
                    { name: 'older', environment: 'live', revision: 289, timestamp: '2025-01-01' },
                    { name: 'rs-sdk-289', environment: 'live', revision: 289, timestamp: '2025-01-02', size: 8 },
                ]);
            }
            if (url.endsWith('main_file_cache.dat')) return datPending;
            if (url.endsWith('main_file_cache.idx2')) return new Response('partial', { status: 206, headers: { 'content-range': 'bytes 0-6/10' } });
            return new Response('ok-' + url.split('/').pop(), { status: 200 });
        },
    };
    const ctx = runInNewContext(source + '\n;globalThis', page) as any;
    expect(ctx.__atlasCachePrefetch).toBeTruthy();
    expect(ctx.__atlasCachePrefetch.files).toBeInstanceOf(ctx.Map);
    await ctx.__atlasCachePrefetch.ready;
    const datUrl = '/fleet/viewer/caches/rs-sdk-289/main_file_cache.dat';
    const idx0Url = '/fleet/viewer/caches/rs-sdk-289/main_file_cache.idx0';
    const idx2Url = '/fleet/viewer/caches/rs-sdk-289/main_file_cache.idx2';
    expect(ctx.__atlasCachePrefetch.files.has(idx0Url)).toBe(false);
    expect(ctx.__atlasCachePrefetch.files.has(datUrl)).toBe(true);

    // Resolve .dat and await all in-flight promises. The page can count its bytes: 8 unpacked ones, 4 on the line.
    const progress = ctx.__atlasCachePrefetch.progress;
    expect(progress).toEqual({ loaded: 0, total: 0 });
    let feed!: ReadableStreamDefaultController;
    finishDat(new Response(new ReadableStream({ start(c) { feed = c; } }), { status: 200, headers: { 'content-length': '4' } }));
    feed.enqueue(new Uint8Array(6));
    for (let i = 0; i < 50 && !progress.loaded; i++) await Bun.sleep(1);
    expect(progress).toEqual({ loaded: 3, total: 4 });
    feed.enqueue(new Uint8Array(2)); feed.close();
    const results = await Promise.all([...ctx.__atlasCachePrefetch.files.values()]);
    for (let i = 0; i < 50 && progress.loaded < 4; i++) await Bun.sleep(1);
    expect(progress).toEqual({ loaded: 4, total: 4 });
    expect(results).toContain(true);
    expect(await ctx.__atlasCachePrefetch.files.get(datUrl)).toBe(true);
    expect(ctx.__atlasCachePrefetch.files.has(idx2Url)).toBe(false);
    expect(putKeys).toContain(datUrl);
    expect(putKeys).not.toContain(idx0Url);
    expect(putKeys).not.toContain(idx2Url);
    expect(fetched.filter(u => u.endsWith('main_file_cache.dat'))).toHaveLength(1);
});

test('installed shim answers /api/gear-catalog and /api/death-recap cleanly without network 404', async () => {
    const networkCalls: string[] = [];
    const { api } = browser(async url => {
        networkCalls.push(url);
        return new Response('unexpected', { status: 404 });
    });
    const gear = await api.fetch('/api/gear-catalog');
    expect(gear.status).toBe(200);
    expect(await gear.json()).toEqual([]);
    const recap = await api.fetch('/api/death-recap?name=Bob');
    expect(recap.status).toBe(501);
    expect(await recap.json()).toMatchObject({ error: expect.any(String) });
    expect(networkCalls).toEqual([]);
});

test('a public poll that keeps getting the same file backs off up to the publish period', async () => {
    let reads = 0;
    const { clock, api } = browser(async () => { reads++; return Response.json({ now: 1, bots: [], hosted: { at: 1 } }); });
    const stream = new api.EventSource('/unused');
    stream.onmessage = () => {};
    await stream.tick();
    expect(reads).toBe(1);
    const times = [clock.now];
    for (let i = 0; i < 120; i++) {
        clock.now += 30_000;
        const before = reads;
        await stream.tick();
        if (reads > before) times.push(clock.now);
    }
    const gaps = times.slice(1).map((t, i) => t - times[i]!);
    expect(gaps.slice(0, 8)).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000, 600_000]);
});

test('heartbeat skips background JSON serialization when document.hidden is true, resumes on visibilitychange, and close removes listeners and snapshot refs', async () => {
    const listeners = new Map<string, Set<() => void>>();
    const doc = {
        hidden: false,
        querySelector: () => null,
        addEventListener(type: string, fn: () => void) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type)!.add(fn);
        },
        removeEventListener(type: string, fn: () => void) {
            listeners.get(type)?.delete(fn);
        },
    };
    const clock = { now: 100 * minute };
    let reads = 0;
    const page = {
        fetch: async () => {
            reads++;
            return Response.json({ now: clock.now, hosted: { at: clock.now }, bots: [] });
        },
        Response, AbortSignal, URLSearchParams, setInterval, clearInterval,
        Date: class extends Date { static now() { return clock.now; } },
        document: doc,
        location: { hostname: 'example.github.io', search: '' },
    };
    const api = runInNewContext(source + '\n;globalThis', page) as any;
    const stream = new api.EventSource('/events');
    let delivered = 0;
    stream.onmessage = () => { delivered++; };
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(reads).toBe(1);
    expect(delivered).toBe(1);
    expect(listeners.get('visibilitychange')?.size).toBe(1);

    doc.hidden = true;
    clock.now += 4_000;
    stream.heartbeat();
    stream.heartbeat(true);
    await stream.tick();
    expect(reads).toBe(1);
    expect(delivered).toBe(1);

    doc.hidden = false;
    clock.now += 10 * minute;
    for (const fn of listeners.get('visibilitychange') ?? []) fn();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(reads).toBe(2);
    expect(delivered).toBeGreaterThanOrEqual(2);

    stream.close();
    expect(listeners.get('visibilitychange')?.size).toBe(0);
    expect(stream.last).toBeNull();
    expect(stream.onmessage).toBeNull();
    expect(stream.onerror).toBeNull();
});

test('title bar fleet-bar uses CSS margin-left so desktop docks it to the right edge without fighting inline styles', () => {
    const styleTags: { id: string; textContent: string }[] = [];
    const created: Record<string, any> = {};
    const makeEl = (tag: string) => {
        const el: any = {
            tag, id: '', textContent: '', title: '', hidden: false,
            style: { cssText: '', color: '' },
            setAttribute() {},
            remove() {},
            querySelector(sel: string) {
                if (sel === 'button') return el._button ??= makeEl('button');
                if (sel === 'span') return el._span ??= makeEl('span');
                if (sel === '#fleet-signin') return el._innerHTML?.includes('fleet-signin') ? (el._button ??= makeEl('button')) : null;
                return null;
            },
            get innerHTML() { return el._innerHTML ?? ''; },
            set innerHTML(v: string) { el._innerHTML = v; },
        };
        return el;
    };
    const title = {
        inserted: [] as any[],
        querySelector: (sel: string) => sel === '#client-sidebar' ? { id: 'client-sidebar' } : null,
        insertBefore(node: any) { this.inserted.push(node); created[node.id] = node; },
    };
    const callbacks: Record<string, (() => void)[]> = {};
    const page = {
        fetch: async () => Response.json({ now: 1, bots: [] }),
        Response, AbortSignal, URLSearchParams, setTimeout, setInterval, clearInterval,
        location: { hostname: 'example.com', pathname: '/fleet/', search: '' },
        document: {
            body: { appendChild() {} },
            documentElement: { classList: { toggle() {} } },
            head: { appendChild(el: any) { styleTags.push(el); created[el.id] = el; } },
            getElementById: (id: string) => created[id] ?? null,
            querySelector: (sel: string) => sel === '.client-title' ? title : null,
            querySelectorAll: () => [],
            createElement: (tag: string) => makeEl(tag),
            addEventListener: (type: string, fn: () => void) => { (callbacks[type] ??= []).push(fn); },
        },
    };
    runInNewContext(source, page);
    for (const fn of callbacks.DOMContentLoaded ?? []) fn();
    expect(created['fleet-bar']).toBeTruthy();
    expect(created['fleet-bar'].style.cssText).not.toContain('margin-left');
    expect(created['fleet-style'].textContent).toContain('.client-title .title-diag[hidden]+#fleet-bar{margin-left:auto}');
});

test('fetchLivePlayerLookup returns formatted time, bounds concurrency to 6, and survives a single failing board request', async () => {
    let active = 0, maxActive = 0;
    const { api } = browser(async url => {
        if (url.includes('/api/ironman/')) return Response.json({ ironman: true, reason: 'none' });
        if (url.includes('/api/hiscores')) {
            active++;
            if (active > maxActive) maxActive = active;
            try {
                await new Promise(resolve => setTimeout(resolve, 1));
                if (url.includes('category=1&')) throw Error('simulated transient 500');
                if (url.includes('category=0&')) return Response.json({ player: { rank: 2, level: 1200, playtime: 9150 } });
                return Response.json({});
            } finally {
                active--;
            }
        }
        return Response.json({ now: 1, bots: [] });
    });
    const r = await api.fetch('/api/player?name=DemoIron');
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.ironman).toEqual({ ironman: true, reason: 'none' });
    expect(j.rows).toEqual([{ board: 'Overall', rank: 2, level: 1200, ticks: 9150, time: '1h 1m 00s' }]);
    expect(maxActive).toBeLessThanOrEqual(6);
    expect(maxActive).toBeGreaterThan(1);
});

test('a hiscore answer with markup in its numbers becomes 0', async () => {
    const bad = '<img src=x onerror=alert(1)>';
    const { api } = browser(async url => {
        if (url.includes('/api/ironman/')) return Response.json({ ironman: false });
        if (url.includes('category=0&')) return Response.json({ player: { rank: 1, level: bad, playtime: bad } });
        if (url.includes('/api/hiscores')) return Response.json({});
        return Response.json({ now: 1, bots: [] });
    });
    const j = await (await api.fetch('/api/player?name=DemoRival')).json();
    expect(j.rows).toMatchObject([{ board: 'Overall', rank: 1, level: 0, ticks: 0 }]);
    expect(JSON.stringify(j)).not.toContain('<img');
});

test('fetchLivePlayerLookup uses per-request abort signals, deduplicates in-flight lookups, and caches hiscores without stale presence', async () => {
    const signals = new Set<AbortSignal>();
    let ironmanCalls = 0, hiscoreCalls = 0;
    const { clock, api } = browser(async (url, init) => {
        if (url.includes('/api/ironman/')) {
            ironmanCalls++;
            if (init?.signal) signals.add(init.signal);
            await new Promise(resolve => setTimeout(resolve, 1));
            return Response.json({ ironman: true, reason: 'none' });
        }
        if (url.includes('/api/hiscores')) {
            hiscoreCalls++;
            if (init?.signal) signals.add(init.signal);
            if (url.includes('category=0&')) return Response.json({ player: { rank: 2, level: 1200, playtime: 9150 } });
            return Response.json({});
        }
        return Response.json({ now: clock.now, hosted: { at: clock.now }, bots: [] });
    });
    const [r1, r2] = await Promise.all([api.fetch('/api/player?name=DemoIron'), api.fetch('/api/player?name=demoiron')]);
    const [j1, j2] = await Promise.all([r1.json(), r2.json()]);
    expect(ironmanCalls).toBe(1);
    expect(hiscoreCalls).toBe(22);
    expect(signals.size).toBe(23);
    expect(j1.rows).toEqual([{ board: 'Overall', rank: 2, level: 1200, ticks: 9150, time: '1h 1m 00s' }]);
    expect(j2.rows).toEqual(j1.rows);

    clock.now += 15_000;
    await api.fetch('/api/player?name=DemoIron');
    expect(ironmanCalls).toBe(1);
    expect(hiscoreCalls).toBe(22);

    clock.now += 61_000;
    await api.fetch('/api/player?name=DemoIron');
    expect(ironmanCalls).toBe(2);
    expect(hiscoreCalls).toBe(44);
});

test('a name that no board has gives an empty list, and a board that does not answer gives no list', async () => {
    let answer = (_: string) => Response.json({ player: null });
    const { clock, api } = browser(async url => url.includes('/api/ironman/') ? new Response('', { status: 404 }) : url.includes('/api/hiscores') ? answer(url) : Response.json({ now: clock.now, bots: [], roster: [] }));
    const look = async (name: string) => (await api.fetch('/api/player?name=' + name)).json();
    expect((await look('Nosuchname9')).rows).toEqual([]);
    // One board that fails could hold the name.
    answer = url => url.includes('category=3&') ? new Response('', { status: 503 }) : Response.json({ player: null });
    expect(await look('Nosuchname8')).toMatchObject({ rows: null, note: 'Live hiscores unavailable (offline or server unreachable).' });
    answer = () => { throw Error('offline'); };
    expect(await look('Nosuchname7')).toMatchObject({ rows: null, note: 'Live hiscores unavailable (offline or server unreachable).' });
    answer = url => url.includes('category=3&') ? new Response('', { status: 503 }) : Response.json({ player: { rank: 5, level: 9, playtime: 1 } });
    expect((await look('Known')).rows.length).toBeGreaterThan(0);
});

test('a data file that does not come says when the page tries again', async () => {
    const nodes: Record<string, any> = {}, element = () => ({ style: {}, setAttribute() {}, remove() {}, querySelector: () => ({ style: {} }), appendChild() {} });
    let fail = true;
    const page = {
        Response, AbortSignal, URLSearchParams, setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
        fetch: async () => { if (fail) throw Error('offline'); return Response.json({ now: Date.now(), hosted: { at: Date.now() - 12 * minute, kind: 'public' }, bots: [] }); },
        location: { hostname: 'giftedx.github.io', pathname: '/rs-fleet-dashboard/', search: '' },
        document: {
            hidden: false, addEventListener() {}, removeEventListener() {}, head: element(), body: { appendChild(el: any) { nodes[el.id] = el; } }, documentElement: { classList: { toggle() {} } },
            querySelector: () => ({ querySelector: () => null, insertBefore(el: any) { nodes[el.id] = el; } }), createElement: element, getElementById: (id: string) => nodes[id] ?? null,
        },
    };
    const api = runInNewContext(source + '\n;globalThis', page), stream = new api.EventSource('/events');
    // The stream asks for the file by itself first.
    const poll = async () => { while (stream.polling) await Bun.sleep(1); await stream.tick(); };
    try {
        await poll();
        expect(nodes['fleet-stale'].textContent).toBe('Fleet data did not load. Next try within 30 s.');
        fail = false;
        await poll();
        fail = true;
        await poll();
        expect(nodes['fleet-stale'].textContent).toBe('Refresh failed. Next try within 30 s. The data are 12m old.');
    } finally { stream.close(); }
});

test('toBase64 handles large payloads without stack overflow', () => {
    const api = runInNewContext(source + '\n;globalThis', { URLSearchParams, TextEncoder, btoa });
    const big = 'A'.repeat(200_000);
    const encoded = api.FleetShim.toBase64(big);
    expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe(big);
});
