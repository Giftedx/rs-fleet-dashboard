// Runs before the page's own scripts. It stands in for the local dashboard server: the page's fetches of /api/* and
// its EventSource('/events') are answered from public.json next to the page (GitHub Pages) or, once the owner has
// signed in with a GitHub token, from control.json on the repository's data branch; a command becomes a file under
// commands/ on main, which the publisher applies. The pure parts hang on globalThis.FleetShim so bun can test
// them; the install step runs only in a browser.
// A first visit downloads the viewer's cache files (about 10 MB). The viewer asks for them only after its frame has
// loaded and its main script has run. This starts the download with the page, stores each fetched file into Cache API,
// and shares the in-flight promises via globalThis.__atlasCachePrefetch so earlyCacheScript and CacheFiles.ts never
// issue a duplicate download on cold load. `progress` counts the world file, most of these bytes, for the page to show.
(function () {
    if (typeof document === 'undefined' || !document.baseURI || typeof caches === 'undefined' || typeof fetch !== 'function') return;
    const files = (globalThis.__atlasCachePrefetch && globalThis.__atlasCachePrefetch.files) || new Map(), progress = { loaded: 0, total: 0 };
    // Content-Length counts the packed bytes on the line, and the body gives the unpacked ones: `size` in all.
    async function count(copy, size) {
        const total = Number(copy.headers.get('Content-Length')) || size, reader = copy.body.getReader();
        progress.total = total;
        for (let got = 0; ;) {
            const { done, value } = await reader.read();
            if (done) break;
            got += value.length;
            progress.loaded = Math.min(total, Math.round(total * got / size));
        }
        progress.loaded = total;
    }
    const CACHE_FILES = ['main_file_cache.dat', 'main_file_cache.idx0', 'main_file_cache.idx1', 'main_file_cache.idx2', 'main_file_cache.idx3', 'main_file_cache.idx4'];
    const ready = (async () => {
        const base = new URL('viewer/caches/', document.baseURI);
        const res = await fetch(new URL('caches.json', base), { cache: 'no-cache' });
        if (!res || !res.ok) return;
        const list = await res.json();
        // Match the viewer's latest cache order, including when a deployment keeps prior revisions.
        if (!Array.isArray(list) || !list.length) return;
        list.sort((a, b) => Number(b.game === 'oldschool') - Number(a.game === 'oldschool')
            || Number(b.environment === 'live') - Number(a.environment === 'live')
            || b.revision - a.revision || Date.parse(b.timestamp) - Date.parse(a.timestamp));
        const name = list[0]?.name;
        if (typeof name !== 'string' || !/^[\w-][\w.-]*$/.test(name)) return;
        const dir = new URL(name + '/', base).pathname, store = await caches.open(name);
        const checks = await Promise.all(CACHE_FILES.map(async file => {
            const url = dir + file;
            return [url, files.has(url) || !!(await store.match(url))];
        }));
        for (const [url, present] of checks) {
            if (present || files.has(url)) continue;
            const p = fetch(url).then(async r => {
                if (!r || !r.ok || r.status !== 200 || (r.headers && r.headers.get && r.headers.get('Content-Range'))) {
                    files.delete(url);
                    return false;
                }
                if (url.endsWith('.dat') && list[0].size > 0) count(r.clone(), list[0].size).catch(() => { progress.total = 0; });
                await store.put(url, r);
                return true;
            }).catch(() => {
                files.delete(url);
                return false;
            });
            files.set(url, p);
        }
    })().catch(() => {});
    globalThis.__atlasCachePrefetch = { ready, files, progress };
})();
(function (global) {
    // config.js (loaded before this file) names the GitHub repository that holds the data and takes the commands.
    // On <owner>.github.io/<repo>/ the address gives it. With no repository the page is public view only.
    function pagesRepo(loc) {
        const owner = /^([a-z0-9-]+)\.github\.io$/i.exec(loc && loc.hostname || ''), repo = String(loc && loc.pathname || '').split('/')[1];
        // A user site (<owner>.github.io with no project folder) has a file name there, or nothing.
        return owner && repo && !repo.includes('.') ? owner[1] + '/' + repo : '';
    }
    // The core gameDialAddress policy changes transport only, keeping configured server identities intact.
    function gameDialAddress(address) {
        if (address === 'rs-sdk-demo.fly.dev') return 'rs-sdk.maxbittker.com';
        return address.replace(/^(https:|wss:)\/\/rs-sdk-demo\.fly\.dev(?=[/?#]|$)/, '$1//rs-sdk.maxbittker.com');
    }
    const SETTINGS = global.FLEET_CONFIG || {};
    const CONFIG = { repo: SETTINGS.repo || pagesRepo(global.location), publicPollMs: 30000, publicEveryMs: 600000, controlPollMs: 30000, publicFreshMs: 25 * 60000, controlFreshMs: 3 * 60000, heartbeatMs: 4000, tokenKey: 'fleet-command.token', api: 'https://api.github.com' };
    const CONTROL_PATH = '/repos/' + CONFIG.repo + '/contents/control.json?ref=data';
    let clockOffset = 0; // viewer clock against the Pages server's Date header, for publicDue
    const MAIN_MARK = '⟦MAIN⟧';
    const PUBLIC_REFUSAL = 'Public view is read only. Sign in as the owner to send commands.';

    function route(url, method) {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
        if (path === '/api/state') return { kind: 'state' };
        if (path === '/api/map') return { kind: 'file', file: 'map.bin' };
        // The 3D viewer is hosted next to the page (viewer/, a build of the rs-world fork); it streams
        // the public world feed itself and reads api/hidden-names and api/our-names as files beside the page.
        if (path === '/api/viewer-health') return { kind: 'json', body: { available: true, url: 'viewer/?build=97f108c3de' + '&live=' + encodeURIComponent(gameDialAddress('wss://' + (SETTINGS.server || 'rs-sdk-demo.fly.dev') + '/worldfeed')), reason: null } };
        if (path === '/api/reveal') return { kind: 'reveal' };
        if (path === '/api/our-names' || path === '/api/hidden-names') return { kind: 'json', body: [] };
        if (path === '/api/gear-catalog') return { kind: 'json', body: [] };
        if (path === '/api/death-recap') return { kind: 'json', status: 501, body: { error: 'Death recap reads tick records on the PC.' } };
        if (path === '/api/control') return { kind: (method || 'GET').toUpperCase() === 'POST' ? 'command' : 'control' };
        if (path === '/api/player') return { kind: 'player', name: new URLSearchParams(String(url).split('?')[1] || '').get('name') || '' };
        return null;
    }
    // A player lookup on the hosted page: uses embedded snapshot lookups when present, and falls back to the game
    // server's CORS-enabled JSON endpoints (/api/ironman/<player> and /api/hiscores?category=0&player=<player>).
    const HISCORE_CATEGORIES = [
        [0, 'Overall'], [1, 'Attack'], [2, 'Defence'], [3, 'Strength'], [4, 'Hitpoints'], [5, 'Ranged'],
        [6, 'Prayer'], [7, 'Magic'], [8, 'Cooking'], [9, 'Woodcutting'], [10, 'Fletching'], [11, 'Fishing'],
        [12, 'Firemaking'], [13, 'Crafting'], [14, 'Smithing'], [15, 'Mining'], [16, 'Herblore'], [17, 'Agility'],
        [18, 'Thieving'], [19, 'Slayer'], [21, 'Runecraft'], [100, 'Quest Points'],
    ];
    function formatTicks(ticks) {
        const s = Math.max(0, Math.round((Number(ticks) || 0) * 0.4));
        if (s >= 3600) return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's';
        if (s >= 60) return Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's';
        return s + 's';
    }
    const LOOKUP_TTL_MS = 60_000;
    const MAX_LOOKUP_CACHE = 100;
    const liveLookupCache = new Map();
    const inflightLookups = new Map();
    function reqOpts() {
        return typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(4000) } : {};
    }
    function setLookupCache(key, entry) {
        if (liveLookupCache.has(key)) liveLookupCache.delete(key);
        liveLookupCache.set(key, entry);
        if (liveLookupCache.size > MAX_LOOKUP_CACHE) {
            liveLookupCache.delete(liveLookupCache.keys().next().value);
        }
    }
    async function fetchLivePlayerLookup(base, name) {
        if (!/^[A-Za-z0-9_ -]{1,12}$/.test(name)) return base;
        if (Array.isArray(base.rows) && base.rows.length) return base;
        const key = name.toLowerCase();
        const cached = liveLookupCache.get(key);
        if (cached && Date.now() - cached.at < LOOKUP_TTL_MS) {
            return { ...base, at: cached.at, rows: cached.rows, ironman: cached.ironman, note: cached.note };
        }
        let work = inflightLookups.get(key);
        if (!work) {
            work = (async () => {
                const host = gameDialAddress('https://' + (SETTINGS.server || 'rs-sdk-demo.fly.dev'));
                const q = encodeURIComponent(key);
                let ironman = base.ironman ?? null;
                try {
                    const r = await fetch0(host + '/api/ironman/' + q + '?profile=main', reqOpts());
                    if (r.ok) {
                        const d = await r.json();
                        if (d && typeof d.ironman === 'boolean') ironman = d;
                    }
                } catch { /* offline or blocked: fall back to snapshot */ }
                const useIm = ironman && ironman.ironman === true ? '&ironman=1' : '';
                try {
                    const results = new Array(HISCORE_CATEGORIES.length);
                    let next = 0, failed = 0;
                    const workers = Array.from({ length: Math.min(6, HISCORE_CATEGORIES.length) }, async () => {
                        while (next < HISCORE_CATEGORIES.length) {
                            const idx = next++;
                            const [cat, board] = HISCORE_CATEGORIES[idx];
                            try {
                                const r = await fetch0(host + '/api/hiscores?category=' + cat + '&profile=main' + useIm + '&limit=1&player=' + q, reqOpts());
                                if (!r.ok) { failed++; continue; }
                                const d = await r.json();
                                // The service says "player": null for a name that the board does not hold.
                                if (!d || d.player === undefined) { failed++; continue; }
                                const p = d.player;
                                results[idx] = p && Number.isFinite(p.rank) ? { board, rank: p.rank, level: Number(p.level) || 0, ticks: Number(p.playtime) || 0, time: formatTicks(Number(p.playtime) || 0) } : null;
                            } catch { failed++; }
                        }
                    });
                    await Promise.all(workers);
                    const rows = results.filter(Boolean);
                    // An empty list says that each board answered and none has the name.
                    if (rows.length || ironman || !failed) {
                        const known = rows.length || !failed, entry = { at: Date.now(), rows: known ? rows : null, ironman, note: known ? (useIm ? 'Live Iron Man hiscores.' : 'Live all-players hiscores.') : base.note };
                        if (rows.length) setLookupCache(key, entry);
                        return entry;
                    }
                } catch { /* fall back to snapshot */ }
                return ironman ? { ironman } : null;
            })().finally(() => { inflightLookups.delete(key); });
            inflightLookups.set(key, work);
        }
        const live = await work;
        if (!live) return base;
        return live.rows || live.at ? { ...base, at: live.at, rows: live.rows, ironman: live.ironman, note: live.note } : { ...base, ironman: live.ironman };
    }
    function playerLookup(state, name) {
        if (!/^[A-Za-z0-9_ -]{1,12}$/.test(name)) return { error: 'a player name is 1-12 letters, digits, spaces, - or _' };
        const key = name.toLowerCase(), lookups = state?.lookups;
        const kept = lookups && Object.hasOwn(lookups, key) ? lookups[key] : null;
        const now = Date.now(), dated = at => Number.isFinite(at) && at > 0 && at - clockOffset > 0 && at - clockOffset <= now ? at - clockOffset : null;
        // Producer dates are in the server clock. An explicit unknown stays unknown; old dates keep their age.
        let presenceObservedAt = null;
        if (kept && Object.hasOwn(kept, 'presenceObservedAt')) presenceObservedAt = dated(kept.presenceObservedAt);
        else {
            // This is the raw cached file, not the heartbeat frame whose now advances between downloads.
            const collectorAt = dated(state?.now), rawAt = Object.hasOwn(state?.world || {}, 'tickAt') ? state.world.tickAt : Object.hasOwn(state?.hosted || {}, 'at') ? state.hosted.at : Object.hasOwn(state || {}, 'hostedAge') ? null : state?.now, feedAt = dated(rawAt);
            const fresh = at => at !== null && now - at < 30_000;
            if (state?.world?.connected === true && !state.stateError && fresh(collectorAt) && fresh(feedAt)) presenceObservedAt = feedAt;
        }
        if (kept) return { ...kept, presenceObservedAt };
        const seen = (state && Array.isArray(state.roster) ? state.roster : []).find(r => String(r[0]).toLowerCase() === key);
        let wild;
        if (seen) {
            const x = seen[1], z = seen[2], cb = seen[4];
            const south = x >= 2944 && x <= 3391 ? (z >= 3520 && z < 4000 ? 3520 : z >= 9920 && z < 10400 ? 9920 : 0) : 0;
            const level = south ? Math.floor((z - south) / 8) + 1 : 0;
            if (level > 0) wild = {
                wild: level,
                minCombat: Number.isFinite(cb) && cb >= 3 ? Math.max(3, cb - level) : null,
                maxCombat: Number.isFinite(cb) && cb >= 3 ? Math.min(126, cb + level) : null,
            };
        }
        const hasLookups = !!(lookups && Object.keys(lookups).length);
        return { name, at: null, rows: null, online: !!seen, x: seen ? seen[1] : null, z: seen ? seen[2] : null, plane: seen ? seen[3] : null, combat: seen ? seen[4] : null, lastSeen: null, presenceObservedAt, ...(wild ? { wild } : {}),
            note: hasLookups
                ? 'Hiscores show here only for the top 10 on each board and players near our accounts.'
                : 'Live hiscores unavailable (offline or server unreachable).' };
    }
    // The page's command envelope plus the time and origin the PC checks.
    function envelope(body, now) {
        const cmd = JSON.parse(body);
        if (!cmd || typeof cmd !== 'object' || typeof cmd.id !== 'string' || typeof cmd.action !== 'string') throw Error('command needs an id and an action');
        return Object.assign({}, cmd, { at: now == null ? Date.now() : now, by: 'control-page' });
    }
    // What the page gets back at once; the PC's receipt arrives later in the command ledger.
    function acknowledgement(cmd) { return { id: cmd.id, action: cmd.action, taskId: cmd.task && cmd.task.id, at: cmd.at, status: 'sent-to-pc' }; }
    // Commands this page sent and the PC has not answered yet show as waiting in the command list.
    const sent = [];
    const MAX_SENT_HISTORY = 100;
    function recordSent(ack) {
        sent.push(ack);
        const cutoff = Date.now() - 30 * 60000;
        let drop = 0;
        while (drop < sent.length && sent[drop].at <= cutoff) drop++;
        if (sent.length - drop > MAX_SENT_HISTORY) drop = sent.length - MAX_SENT_HISTORY;
        if (drop > 0) sent.splice(0, drop);
    }
    function controlMeta(control) {
        const meta = control && control.control; if (!meta || typeof meta !== 'object') return null;
        const requests = Array.isArray(meta.requests) ? meta.requests : [];
        if (!sent.length) return Object.assign({}, meta, { nonce: 'github', requests });
        const now = Date.now();
        const known = new Set(requests.map(r => r.id));
        const waiting = sent.filter(c => !known.has(c.id) && now - c.at < 30 * 60000).map(c => ({ id: c.id, action: c.action, at: c.at, taskId: c.taskId || null, status: 'waiting for the PC' }));
        return Object.assign({}, meta, { nonce: 'github', requests: waiting.concat(requests) });
    }
    // The token must belong to the owner of the repository, whoever holds it.
    function acceptLogin(user, repo) {
        const owner = String(repo).split('/')[0];
        if (!user || typeof user.login !== 'string') return { ok: false, reason: 'the token names no user' };
        if (user.login.toLowerCase() !== owner.toLowerCase()) return { ok: false, reason: 'this token belongs to ' + user.login + ', not the owner' };
        return { ok: true, login: user.login };
    }
    function toBase64(text) {
        const bytes = new TextEncoder().encode(text);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x2000) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x2000));
        }
        return btoa(binary);
    }
    function commandRequest(repo, cmd) {
        return { path: '/repos/' + repo + '/contents/commands/' + cmd.id + '.json', body: { message: 'fleet command: ' + cmd.action + (cmd.account ? ' ' + cmd.account : ''), branch: 'main', content: toBase64(JSON.stringify(cmd)) } };
    }
    function snapshotAt(state) {
        return Number.isFinite(state?.hosted?.at) ? state.hosted.at : Number.isFinite(state?.now) ? state.now : null;
    }
    // How old the loaded file is, and whether the PC has missed its publishing: past the age at which current() stops
    // counting the file as live, the page says so. A stopped publisher leaves the last file up.
    function dataAge(state, now, control) {
        const at = snapshotAt(state);
        if (at == null) return null;
        const ms = Math.max(0, now - at), limit = control ? CONFIG.controlFreshMs : CONFIG.publicFreshMs;
        return { at, ms, stale: ms >= limit, text: ageText(ms) };
    }
    function ageText(ms) {
        const m = Math.floor(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
        return d ? d + 'd ' + (h % 24) + 'h' : h ? h + 'h ' + (m % 60) + 'm' : m + 'm';
    }
    // The public file loses nothing the page needs; the main account's row is gone and its name is masked already.
    global.FleetShim = { CONFIG, pagesRepo, MAIN_MARK, PUBLIC_REFUSAL, route, envelope, acknowledgement, controlMeta, acceptLogin, commandRequest, toBase64, playerLookup, formatTicks, publicDue, offsetFrom, dataAge, ageText, sent };
    if (!global.document || !global.fetch) return;

    // ---------- browser install ----------
    const fetch0 = global.fetch.bind(global);
    const json = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { 'content-type': 'application/json' } });
    const store = { get() { try { return localStorage.getItem(CONFIG.tokenKey) || ''; } catch { return ''; } }, set(v) { try { v ? localStorage.setItem(CONFIG.tokenKey, v) : localStorage.removeItem(CONFIG.tokenKey); return true; } catch { return false; } } };
    // On localhost, ?control previews the control view without a token: control.json is read next to the page and
    // commands are acknowledged but not sent (FleetShim.previewCommands keeps them).
    const PREVIEW = ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('control');
    let token = store.get(), login = null, latest = null, pending = null, lastError = '', snapshotError = '', authError = '', age = null;
    const readSignal = () => AbortSignal.timeout(10000);
    global.FleetShim.previewCommands = [];
    const signedIn = () => !!login;
    global.FleetShim.signedIn = () => login;
    global.FleetShim.signOut = () => { store.set(''); location.reload(); };
    async function api(path, init = {}, credential = token) {
        const { accept = 'application/vnd.github+json', ...options } = init;
        const headers = { authorization: 'Bearer ' + credential, accept, 'x-github-api-version': '2022-11-28' };
        const signal = options.method === 'PUT' ? undefined : readSignal();
        const response = await fetch0(CONFIG.api + path, { ...options, signal, headers });
        if (!response.ok) {
            const error = new Error('GitHub returned HTTP ' + response.status + ' for ' + path);
            error.status = response.status;
            throw error;
        }
        return response;
    }
    // A file younger than its refresh period is current: its clock moves on so the page reads it as live. Every file
    // carries its age in hostedAge, measured on the PC's clock (the Pages Date header gives the offset).
    function snapshotFrame(state, measured) {
        return { ...state, hostedAge: measured.ms, clockOffset, now: measured.stale ? state.now : measured.at + measured.ms };
    }
    // api.github.com does not expose its Date header to the page, so the signed-in view reads the offset from Pages.
    let clockSynced = false;
    async function syncClock() {
        if (clockSynced) return;
        clockSynced = true;
        try { const r = await fetch0('shim.js', { method: 'HEAD', cache: 'no-store', signal: readSignal() }); clockOffset = offsetFrom(r.headers.get('date'), Date.now()); } catch { /* keep the viewer clock */ }
    }
    let publicETag = null;
    async function readState() {
        await ready;
        let response;
        let publicOffset = null;
        if (signedIn() && !PREVIEW) {
            await syncClock();
            response = await api(CONTROL_PATH, { accept: 'application/vnd.github.raw+json' });
        } else {
            const file = PREVIEW ? 'control.json' : 'public.json';
            const tag = !PREVIEW && latest && publicETag;
            response = await fetch0(file + '?t=' + Date.now(), {
                cache: 'no-store', signal: readSignal(),
                ...(tag ? { headers: { 'If-None-Match': tag } } : {}),
            });
            // A 304 confirms the previous file. Its publication time and clock offset still apply.
            if (response.status === 304 && tag) return latest;
            if (!response.ok) throw Error(file + ' returned HTTP ' + response.status);
            publicOffset = offsetFrom(response.headers.get('date'), Date.now());
        }
        const state = await response.json();
        if (!Array.isArray(state?.bots) || !Number.isFinite(state.now)) throw Error('Invalid fleet snapshot');
        if (latest && snapshotAt(state) < snapshotAt(latest)) throw Error('Received an older fleet snapshot');
        if (publicOffset !== null) clockOffset = publicOffset;
        publicETag = !PREVIEW && !signedIn() ? response.headers.get('etag') : null;
        latest = state;
        return state;
    }
    function loadState() {
        return pending ??= readState().finally(() => { pending = null; });
    }
    global.fetch = async function (input, init) {
        const url = typeof input === 'string' ? input : input && input.url;
        const r = route(url, init && init.method);
        if (!r) return fetch0(input, init);
        try {
            if (r.kind === 'json') return json(r.body, r.status);
            if (r.kind === 'file') return fetch0(r.file);
            if (r.kind === 'state') {
                const state = await loadState();
                lastError = '';
                snapshotError = '';
                age = dataAge(state, Date.now() + clockOffset, signedIn());
                badge();
                return json(snapshotFrame(state, age));
            }
            if (r.kind === 'player') {
                const base = playerLookup(latest || await loadState(), r.name);
                return json(base.error ? base : await fetchLivePlayerLookup(base, r.name));
            }
            await ready;
            if (r.kind === 'reveal') return new Response(signedIn() && latest && latest.revealName ? latest.revealName : MAIN_MARK, { headers: { 'content-type': 'text/plain' } });
            if (!signedIn()) return json({ error: PUBLIC_REFUSAL }, 403);
            if (r.kind === 'control') { const meta = controlMeta(latest || await loadState()); return meta ? json(meta) : json({ error: 'control.json carries no command metadata yet' }, 503); }
            const cmd = envelope(init && init.body || '{}');
            const req = commandRequest(CONFIG.repo, cmd);
            if (PREVIEW) { global.FleetShim.previewCommands.push(cmd); recordSent(acknowledgement(cmd)); return json(Object.assign(acknowledgement(cmd), { status: 'preview-only' })); }
            await api(req.path, { method: 'PUT', body: JSON.stringify(req.body) });
            recordSent(acknowledgement(cmd));
            return json(acknowledgement(cmd));
        } catch (e) {
            const error = String(e && e.message || e);
            if (r.kind === 'state') snapshotError = error;
            else lastError = error;
            badge();
            return json({ error }, 502);
        }
    };
    // The PC writes public.json at most every publicEveryMs: until the next one is due, a public poll keeps the file
    // it has (425 KB, 68 KB compressed) instead of downloading it again every 30 s.
    // hosted.at is the PC's clock; a viewer clock minutes off would wait that much longer, so the wait uses the
    // offset the last response's Date header gave.
    function offsetFrom(dateHeader, now) { const t = Date.parse(dateHeader || ''); return Number.isFinite(t) ? t - now : 0; }
    function publicDue(last, now) { return !last || !last.hosted || !Number.isFinite(last.hosted.at) || now + clockOffset - last.hosted.at >= CONFIG.publicEveryMs; }
    // The page opens EventSource('/events') for a state every 2 s; here a poll of the published file stands in.
    global.EventSource = class {
        constructor(url) {
            this.onmessage = null; this.onerror = null; this.readyState = 1; this.last = null; this._onVis = null;
            if (route(url) || url === '/events') {
                this.tick();
                this.timer = setInterval(() => this.tick(), signedIn() ? CONFIG.controlPollMs : CONFIG.publicPollMs);
                this.beat = setInterval(() => this.heartbeat(), CONFIG.heartbeatMs);
                if (global.document && typeof global.document.addEventListener === 'function') {
                    this._onVis = () => {
                        if (this.readyState === 2 || global.document.hidden) return;
                        this.heartbeat();
                        this.tick();
                    };
                    global.document.addEventListener('visibilitychange', this._onVis);
                }
            }
        }
        async tick() {
            if (this.readyState === 2 || global.document?.hidden || this.polling || !signedIn() && !publicDue(this.last, Date.now())) return;
            if (!signedIn() && this.waitUntil && Date.now() < this.waitUntil) return;
            this.polling = true;
            try {
                const state = await loadState();
                if (this.readyState === 2) return;
                // A stopped publisher leaves the same file up, which publicDue then counts as due on every poll: each
                // read that brings back the same file doubles the wait before the next, up to publicEveryMs.
                const same = !signedIn() && Number.isFinite(state?.hosted?.at) && state.hosted.at === this.last?.hosted?.at;
                this.repeats = same ? (this.repeats || 0) + 1 : 0;
                this.waitUntil = same ? Date.now() + Math.min(CONFIG.publicEveryMs, CONFIG.publicPollMs * 2 ** this.repeats) : 0;
                this.last = state;
                this.failed = false;
                lastError = '';
                snapshotError = '';
                this.heartbeat(true);
            } catch (error) {
                if (this.readyState === 2) return;
                this.failed = true;
                snapshotError = String(error.message || error);
                badge();
                this.onerror?.(error);
            } finally { this.polling = false; }
        }
        heartbeat(published = false) {
            if (!this.last) return;
            // Skip periodic ~425 KB JSON.stringify/parse churn while the tab is hidden in the background.
            if (global.document?.hidden) return;
            const measured = dataAge(this.last, Date.now() + clockOffset, signedIn());
            const changed = !age || age.stale !== measured.stale || age.text !== measured.text;
            age = measured;
            if (published || changed) badge();
            if (!this.failed && (published || !age.stale)) {
                const frame = snapshotFrame(this.last, measured);
                if (this.onstate) this.onstate(frame);
                else this.onmessage?.({ data: JSON.stringify(frame) });
            }
        }
        close() {
            clearInterval(this.timer);
            clearInterval(this.beat);
            if (this._onVis && global.document && typeof global.document.removeEventListener === 'function') {
                global.document.removeEventListener('visibilitychange', this._onVis);
            }
            this._onVis = null;
            this.readyState = 2; this.last = null; this.onstate = null; this.onmessage = null; this.onerror = null;
        }
    };
    // Sign-in lives in the page's own title bar (client-shell.js builds it after this script runs). The token goes to
    // GitHub only, over the API, never to the page's own origin.
    function badge() {
        const title = document.querySelector('.client-title');
        if (!title) { if (document.body) setTimeout(badge, 200); return; }
        let box = document.getElementById('fleet-bar');
        if (!document.getElementById('fleet-style')) { const st = document.createElement('style'); st.id = 'fleet-style'; st.textContent = '#fleet-bar{white-space:nowrap;margin-left:6px}@media(min-width:1200px){.client-title .focus+#fleet-bar,.client-title .title-diag[hidden]+#fleet-bar{margin-left:auto}.client-title #fleet-bar+#client-sidebar{margin-left:0}}@media(max-width:740px){#fleet-bar>span{display:none}}#fleet-signin-box::backdrop{background:#0009}' +
            '#fleet-stale{position:fixed;left:0;right:0;top:28px;height:22px;box-sizing:border-box;z-index:75;padding:0 10px;background:#5a1410;border-bottom:1px solid #000;color:#ffd7a0;font:12px/21px Arial,sans-serif;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
            '.fleet-stale #world-panel,.fleet-stale .game-hud,.fleet-stale .client-plugin,.fleet-stale .client-rail{top:50px!important}'; document.head.appendChild(st); }
        if (!box) { box = document.createElement('span'); box.id = 'fleet-bar'; box.style.cssText = 'display:inline-flex;align-items:center;gap:6px;font:11px Arial,sans-serif;color:#bbb'; const anchor = title.querySelector('#client-sidebar'); title.insertBefore(box, anchor || null); }
        const state = (PREVIEW ? 'Control preview · commands are not sent' : signedIn() ? 'Control · ' + login : 'Public view · read only') + (age && age.stale ? ' · data ' + age.text + ' old' : '');
        const buttonId = signedIn() ? 'fleet-signout' : 'fleet-signin';
        if (!box.querySelector('#' + buttonId)) {
            box.innerHTML = '<span></span><button id="' + buttonId + '"></button>';
            const button = box.querySelector('button');
            button.textContent = signedIn() ? 'Sign out' : 'Sign in';
            button.title = signedIn() ? 'Sign out' : 'Sign in as owner';
            button.style.cssText = 'font:11px Arial,sans-serif;background:#2a2114;color:#f0e0b8;border:1px solid #6b5631;border-radius:3px;padding:1px 7px;cursor:pointer';
            button.onclick = signedIn() ? global.FleetShim.signOut : askToken;
            button.hidden = !CONFIG.repo && !signedIn();
        }
        const label = box.querySelector('span'), problem = authError || snapshotError || lastError;
        const tip = problem || 'Showing saved data.';
        if (label.title !== tip) label.title = tip;
        const color = problem ? '#e0a060' : '';
        if (label.style.color !== color) label.style.color = color;
        const text = problem ? state + ' · ' + problem.slice(0, 60) : state;
        if (label.textContent !== text) label.textContent = text;
        staleBar();
    }
    // Keep refresh failures visible while the last good snapshot is still on screen.
    function staleBar() {
        let bar = document.getElementById('fleet-stale');
        const visible = !!(age?.stale || snapshotError || authError);
        document.documentElement.classList.toggle('fleet-stale', visible);
        if (!visible) { if (bar) bar.remove(); return; }
        if (!bar) {
            bar = document.createElement('div'); bar.id = 'fleet-stale'; bar.setAttribute('role', 'status');
            document.body.appendChild(bar);
        }
        const next = (signedIn() ? CONFIG.controlPollMs : CONFIG.publicPollMs) / 1000, when = age?.stale ? new Date(age.at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '';
        const message = authError || (snapshotError ? (age ? 'Refresh failed. Next try within ' + next + ' s. The data are ' + age.text + ' old.' :
            'Fleet data did not load. Next try within ' + next + ' s.') :
            'Fleet snapshot is ' + age.text + ' old. The world feed updates separately.');
        if (bar.textContent !== message) bar.textContent = message;
        const tip = [message, snapshotError, when].filter(Boolean).join(' ');
        if (bar.title !== tip) bar.title = tip;
    }
    function escapeHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
    async function checkControlRead(candidate) {
        try {
            const response = await api(CONTROL_PATH, { accept: 'application/vnd.github.object+json', cache: 'no-store' }, candidate);
            if ((await response.json()).type === 'file') return;
        } catch (error) {
            if (error.status !== 403 && error.status !== 404) throw error;
        }
        throw Error('Could not read the private fleet snapshot. Check the selected repository and Contents permission.');
    }
    function askToken() {
        if (document.getElementById('fleet-signin-box')) return;
        const box = document.createElement('dialog');
        box.id = 'fleet-signin-box';
        box.setAttribute('aria-labelledby', 'fleet-signin-title');
        // The look of a RuneLite side panel: a dark flat card, an orange title, a flat field and the panel's buttons.
        box.style.cssText = 'box-sizing:border-box;width:min(340px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;padding:0;background:#282828;border:1px solid #3c3c3c;border-radius:4px;box-shadow:0 12px 40px #000a;color:#c6c6c6;font:12px Arial,sans-serif;text-align:left';
        box.innerHTML = '<form style="display:grid;gap:10px;padding:0 12px 12px"><div style="display:flex;align-items:center;gap:8px;margin:0 -12px;padding:8px 12px;background:#1e1e1e;border-bottom:1px solid #3c3c3c"><img src="client-assets/runelite.png" alt="" width="16" height="16"><b id="fleet-signin-title" style="color:#ff981f;font:bold 13px Arial,sans-serif">Owner sign-in</b></div>' +
            '<label for="fleet-token">GitHub token for <b style="color:#fff;font-weight:normal">' + escapeHtml(CONFIG.repo) + '</b></label>' +
            '<input id="fleet-token" type="password" autocomplete="off" required autofocus placeholder="Access token" style="min-width:0;font:12px Arial,sans-serif;padding:7px 8px;background:#1b1b1b;color:#fff;border:1px solid #111;border-radius:3px">' +
            '<div style="display:flex;gap:8px;align-items:center"><a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener" style="color:#ff981f;margin-right:auto">Create a token</a><button id="fleet-cancel" type="button">Cancel</button><button id="fleet-go" type="submit">Login</button></div><div id="fleet-signin-error" role="alert" style="color:#ff6a5a"></div><details style="color:#a0a0a0"><summary style="cursor:pointer">Which token?</summary><p style="margin:6px 0 0">A fine-grained token for this repository only, with Contents set to read and write. It stays in this browser. The PC accepts a command only when GitHub says the repository owner committed it.</p></details></form>';
        for (const b of box.querySelectorAll('button')) b.style.cssText = 'font:12px Arial,sans-serif;padding:6px 16px;border-radius:3px;cursor:pointer;' + (b.id === 'fleet-go' ? 'background:#dc8a00;border:1px solid #111;color:#111;font-weight:bold' : 'background:#353535;border:1px solid #555;color:#ccc');
        box.addEventListener('close', () => { box.remove(); document.getElementById('fleet-signin')?.focus(); }, { once: true });
        box.querySelector('#fleet-cancel').onclick = () => box.close();
        const submit = box.querySelector('#fleet-go'), input = box.querySelector('#fleet-token'), notice = box.querySelector('#fleet-signin-error');
        box.querySelector('form').onsubmit = async event => {
            event.preventDefault();
            if (submit.disabled) return;
            const candidate = input.value.trim();
            if (!candidate) { notice.textContent = 'Enter a token.'; return; }
            notice.textContent = '';
            submit.disabled = true;
            input.readOnly = true;
            try {
                const verdict = acceptLogin(await (await api('/user', { cache: 'no-store' }, candidate)).json(), CONFIG.repo);
                if (!verdict.ok) throw Error(verdict.reason);
                if (!box.open) return;
                await checkControlRead(candidate);
                if (!box.open) return;
                if (!store.set(candidate)) throw Error('This browser could not save the token.');
                location.reload();
            } catch (error) {
                if (!box.open) return;
                notice.textContent = String(error.message || error);
                submit.disabled = false;
                input.readOnly = false;
                input.focus();
            }
        };
        document.body.appendChild(box);
        box.showModal();
    }
    async function start() {
        if (PREVIEW) { login = 'preview'; badge(); return; }
        if (token) {
            try {
                const verdict = acceptLogin(await (await api('/user')).json(), CONFIG.repo);
                if (verdict.ok) login = verdict.login;
                else { authError = 'Saved sign-in refused: ' + verdict.reason; store.set(''); }
            } catch (error) {
                if (error.status === 401) { authError = 'Saved sign-in expired. Sign in again.'; store.set(''); }
                else authError = 'Could not check owner sign-in. Reload to retry.';
            }
        }
        badge();
    }
    // The page's inline script runs after this one and opens the EventSource; the token check must finish first,
    // so the first state load waits on it.
    const ready = global.FleetShim.ready = start();
    // The page names the default game server in its Hiscores link. config.js can name a different one.
    function serverLinks() {
        if (!SETTINGS.server) return;
        for (const link of document.querySelectorAll('a[href$="/hiscores"]')) link.href = 'https://' + SETTINGS.server + '/hiscores';
    }
    document.addEventListener('DOMContentLoaded', serverLinks);
    document.addEventListener('DOMContentLoaded', badge);
})(globalThis);
