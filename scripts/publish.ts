// A publisher that needs no access to your bots. It reads two public sources of an rs-sdk server, the world feed
// (who is online, and where) and the hiscore pages (levels, ranks, times), and writes public.json for the page.
// It knows nothing of inventories, worn items, quests or XP: a publisher that reads your bots can add those
// (docs/data-format.md).
// Usage: bun scripts/publish.ts --names Alice,Bob [--server rs-sdk-demo.fly.dev] [--out demo] [--every 60] [--once]
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BOARDS, SKILLS } from './make-demo';

export { BOARDS };
const TRAINED_SKILLS = SKILLS.filter(skill => !skill.startsWith('Stat'));
/** Quest Points has a distinct hiscore type outside the skill array (engine web/utils.ts). */
export function category(board: string) {
    if (board === 'Overall') return 0;
    if (board === 'Quest Points') return 100;
    if (!BOARDS.includes(board)) throw Error('Unknown hiscore board');
    return SKILLS.indexOf(board) + 1;
}
/** Transport-only dial address mapping: keeps configured server identity intact while routing demo traffic cleanly. */
export function gameDialAddress(address: string): string {
    if (address === 'rs-sdk-demo.fly.dev') return 'rs-sdk.maxbittker.com';
    return address.replace(/^(https:|wss:)\/\/rs-sdk-demo\.fly\.dev(?=[/?#]|$)/, '$1//rs-sdk.maxbittker.com');
}
const number = (text: string) => Number(text.replace(/,/g, ''));

export type RankRow = { board: string; rank: number; level: number; time: string };
const BOARD_PATTERNS: readonly [string, RegExp][] = BOARDS.map(board => [board, new RegExp(`${board} ([0-9,]+) ([0-9,]+) ((?:\\d+h )?(?:\\d+m )?\\d+s)`)]);
/** The rows of a hiscore player page: "<Board> <rank> <level> <time>" once the tags are gone. */
export function playerRows(html: string): RankRow[] {
    const text = html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const rows: RankRow[] = [];
    for (const [board, re] of BOARD_PATTERNS) {
        const m = text.match(re);
        if (m) rows.push({ board, rank: number(m[1]!), level: number(m[2]!), time: m[3]! });
    }
    return rows;
}
export type TopRow = { rank: number; name: string; level: number; ticks: number; time: string };
export function formatTicks(ticks: number): string {
    const s = Math.max(0, Math.round(ticks * 0.4));
    if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${String(s % 60).padStart(2, '0')}s`;
    if (s >= 60) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
    return `${s}s`;
}
/** Parses /api/hiscores JSON rows into TopRow entries. */
export function apiBoardRows(data: unknown): TopRow[] {
    const rows = (data as { rows?: unknown } | null)?.rows;
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((r: any, i) => {
        if (!r || typeof r.username !== 'string' || !Number.isFinite(r.level)) return [];
        const ticks = Number.isFinite(r.playtime) ? r.playtime : 0;
        return [{ rank: Number.isFinite(r.rank) ? r.rank : i + 1, name: r.username, level: r.level, ticks, time: formatTicks(ticks) }];
    });
}
/** Parses one /api/hiscores?player=... JSON response into a RankRow when the player is listed. */
export function apiPlayerRow(board: string, data: unknown): RankRow | null {
    const p = (data as { player?: any } | null)?.player;
    if (!p || !Number.isFinite(p.rank) || !Number.isFinite(p.level)) return null;
    return { board, rank: p.rank, level: p.level, time: formatTicks(Number.isFinite(p.playtime) ? p.playtime : 0) };
}
export type IronmanStatus = { ironman: boolean; reason: string; pvpXp?: number; shopAdvantageGp?: number };
/** Parses /api/ironman/<player> JSON into a minimal status summary. */
export function apiIronmanStatus(data: unknown): IronmanStatus | null {
    const d = data as any;
    if (!d || typeof d.ironman !== 'boolean') return null;
    return {
        ironman: d.ironman,
        reason: typeof d.reason === 'string' ? d.reason : 'none',
        ...(Number.isFinite(d.pvpXp) ? { pvpXp: d.pvpXp } : {}),
        ...(Number.isFinite(d.shopAdvantageGp) ? { shopAdvantageGp: d.shopAdvantageGp } : {}),
    };
}
/** The rows of a hiscore board page. The page is four columns (Rank, Name, Level, Time) with one line for each player. */
export function boardRows(html: string): TopRow[] {
    const column = (title: string) => { const i = html.indexOf(`<b>${title}</b>`); return i < 0 ? '' : html.slice(i, html.indexOf('</td>', i)); };
    const ranks = [...column('Rank').matchAll(/([\d,]+)\s*<br>/g)].map(m => number(m[1]!));
    const names = [...column('Name').matchAll(/href="\/hiscores\/player\/([^?"]+)/g)].map(m => decodeURIComponent(m[1]!));
    const levels = [...(column('Level') || column('Points')).matchAll(/([\d,]+)\s*<br>/g)].map(m => number(m[1]!));
    const times = [...column('Time').matchAll(/title="([\d,]+) ticks[^>]*>([^<]*)</g)].map(m => ({ ticks: number(m[1]!), time: m[2]!.trim() }));
    return names.map((name, i) => ({ rank: ranks[i] ?? i + 1, name, level: levels[i] ?? 0, ticks: times[i]?.ticks ?? 0, time: times[i]?.time ?? '' }));
}

// The world feed sends the roster as a full frame, then as changes: lv lists the slots that left, j the rows that
// joined or changed, m the players that moved. A row is [slot, name, x, z, level, combat].
export type RosterRow = [slot: number, name: string, x: number, z: number, level: number, combat: number];
export class Roster {
    rows = new Map<number, RosterRow>();
    apply(m: any) {
        if (m?.t !== 'roster') return;
        if (Array.isArray(m.p)) { this.rows.clear(); for (const r of m.p) if (Array.isArray(r)) this.rows.set(r[0], [...r] as RosterRow); return; }
        for (const slot of Array.isArray(m.lv) ? m.lv : []) this.rows.delete(slot);
        for (const r of Array.isArray(m.j) ? m.j : []) if (Array.isArray(r)) this.rows.set(r[0], [...r] as RosterRow);
        for (const r of Array.isArray(m.m) ? m.m : []) {
            const row = Array.isArray(r) ? this.rows.get(r[0]) : undefined;
            if (row) { row[2] = r[1]; row[3] = r[2]; row[4] = r[3]; if (r.length > 4) row[5] = r[4]; }
        }
    }
}

export type Known = { rows: RankRow[]; at: number; seen?: { x: number; z: number; level: number; combat: number; at: number }; first: number; ironman?: { ironman: boolean; reason: string; pvpXp?: number; shopAdvantageGp?: number } };
export type World = { players: number; tick: number; tickAt: number; tickMs: number; connected: boolean; rev: number };
/** public.json from what the two sources gave. `tops` is the first rows of each board page. */
export function buildState(now: number, server: string, names: string[], roster: RosterRow[], known: Map<string, Known>, tops: Map<string, TopRow[]>, world: World, ironmanTops: Map<string, TopRow[]> = new Map()) {
    const online = new Map(roster.map(r => [r[1].toLowerCase(), r]));
    const ours = new Set(names.map(n => n.toLowerCase()));
    const bots = names.map(name => {
        const k = known.get(name.toLowerCase()), row = online.get(name.toLowerCase()), seen = k?.seen;
        const levelByBoard = new Map<string, number>();
        if (k?.rows) for (let i = 0; i < k.rows.length; i++) levelByBoard.set(k.rows[i]!.board, k.rows[i]!.level);
        const level = (board: string) => levelByBoard.get(board) ?? 1;
        const hitpoints = Math.max(10, level('Hitpoints'));
        return {
            name, server, side: 'fleet', practice: false, reserved: false, at: row ? now : seen?.at ?? 0, started: k?.first ?? now, fresh: !!row, inWorld: !!row,
            operation: row ? 'observed' : 'offline', pos: seen ? { x: seen.x, z: seen.z, level: seen.level } : null,
            live: row ? { name: row[1], x: row[2], z: row[3], level: row[4], combat: row[5], seen: now } : null,
            hp: { now: hitpoints, max: hitpoints }, combat: row?.[5] ?? seen?.combat ?? 3,
            skills: TRAINED_SKILLS.map(skill => ({ name: skill, level: skill === 'Hitpoints' ? hitpoints : level(skill), currentLevel: skill === 'Hitpoints' ? hitpoints : level(skill), xp: 0 })),
            quests: [], questsAt: null, equipment: [], equipmentObserved: false, inventory: [],
            ...(k?.ironman ? { ironman: k.ironman } : {}),
            ranks: (k?.rows ?? []).map(r => ({ ...r, delta: 0, since: null, hist: [r.rank] })), ranksAt: k?.at ?? null,
            role: 'bot', goal: '', currentGoal: '', goalSkill: null, goalLevel: null, goalNow: null, goalXp: null,
            xpPerTick: 0, xpPerHour: 0, xpLeft: 0, eta: '', rateSkill: null, spark: [], uptime: row ? now - (k?.first ?? now) : 0,
            action: row ? 'in the world' : 'idle', death: null, seenInFeed: !!row, lastSeen: seen?.at ?? null, outcome: null, training: false,
        };
    });
    const bestByBoard = new Map<string, (typeof bots)[number]['ranks'][number] & { name: string }>();
    for (let i = 0; i < bots.length; i++) {
        const b = bots[i]!;
        for (let j = 0; j < b.ranks.length; j++) {
            const r = b.ranks[j]!;
            const cur = bestByBoard.get(r.board);
            if (!cur || r.rank < cur.rank) bestByBoard.set(r.board, { ...r, name: b.name });
        }
    }
    const boards = BOARDS.map(board => {
        const first = tops.get(board)?.[0];
        const best = bestByBoard.get(board) ?? null;
        const top = first ? { name: first.name, level: first.level, time: first.time, ticks: first.ticks, live: true, at: now } : null;
        const unit = board === 'Quest Points' ? 'QP' : 'lvl';
        const gap = top && best ? { kind: 'level', ahead: best.rank === 1, text: best.rank === 1 ? 'rank 1' : best.level < top.level ? `-${top.level - best.level} ${unit}` : `rank ${best.rank}`, close: Math.min(1, best.level / Math.max(1, top.level)) } : null;
        return { board, kind: 'skill', top, best, gap };
    });
    const rivals = BOARDS.filter(board => tops.has(board)).map(board => ({
        board, at: now, ours: bestByBoard.get(board) ?? null,
        rows: tops.get(board)!.slice(0, 10).map(r => { const on = online.get(r.name.toLowerCase()); return { rank: r.rank, name: r.name, level: r.level, ticks: r.ticks, fleet: ours.has(r.name.toLowerCase()), online: !!on, x: on?.[2] ?? null, z: on?.[3] ?? null }; }),
    }));
    const ironmanRivals = BOARDS.filter(board => ironmanTops.has(board)).map(board => {
        const list = ironmanTops.get(board)!.slice(0, 10);
        let bestIm: TopRow | undefined;
        const rows = list.map(r => {
            const lower = r.name.toLowerCase();
            const fleet = ours.has(lower);
            if (!bestIm && fleet) bestIm = r;
            const on = online.get(lower);
            return { rank: r.rank, name: r.name, level: r.level, ticks: r.ticks, fleet, online: !!on, x: on?.[2] ?? null, z: on?.[3] ?? null };
        });
        return {
            board, at: now, ours: bestIm ? { rank: bestIm.rank, name: bestIm.name, level: bestIm.level, ticks: bestIm.ticks } : null,
            rows,
        };
    });
    return {
        now, snapshotAt: new Date(now).toISOString(), pageVersion: 1, hosted: { at: now, kind: 'public' },
        world: { ...world, players: roster.length }, worldPlayers: roster.length,
        map: { x0: 2368, z0: 2880, w: 640, h: 416, scale: 2, ready: false },
        roster: roster.map(r => [r[1], r[2], r[3], r[4], r[5]]), bots, boards, rivals, ironmanRivals,
        liveTops: tops.size, liveTopsAt: now, lookups: {}, contention: [], farms: [], icons: {}, results: [], events: [], alerts: [],
        economy: { farmers: [], goldPerTick: 0, itemExamine: {}, itemValues: {}, pricesAt: null, supplies: [], trend: [] },
        coordination: { agents: [], available: false, counts: { running: 0, pending: 0, succeeded: 0, failed: 0 }, fresh: false, paused: false, tasks: [] },
        fleetSides: { at: now, sides: [{ side: 'fleet', at: now, late: false, accounts: bots.map(b => ({ name: b.name, at: b.at, total: b.skills.reduce((a, s) => a + s.level, 0) })) }] },
    };
}

export async function mapPool<T, R>(items: readonly T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
    if (!items.length) return [];
    const results = new Array<R>(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(Math.max(1, Math.trunc(concurrency) || 1), items.length) }, async () => {
        while (next < items.length) {
            const idx = next++;
            results[idx] = await fn(items[idx]!, idx);
        }
    });
    await Promise.all(workers);
    return results;
}

export function mergePlayerBoardRows(prev: readonly RankRow[], next: readonly RankRow[], failedBoards: readonly string[]): RankRow[] {
    if (!failedBoards.length) return [...next];
    const failed = new Set(failedBoards);
    const byBoard = new Map<string, RankRow>();
    for (const row of prev) if (failed.has(row.board)) byBoard.set(row.board, row);
    for (const row of next) byBoard.set(row.board, row);
    return [...byBoard.values()];
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
export async function fetchWithRetry(url: string, init: RequestInit = {}, fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = fetch, sleep: (ms: number) => Promise<void> = ms => Bun.sleep(ms)): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
        const res = await fetchImpl(url, init);
        if (attempt > 0 || !RETRYABLE_STATUS.has(res.status)) return res;
        const retryAfter = Number(res.headers.get('retry-after'));
        const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(3_000, retryAfter * 1000) : 250;
        await sleep(delayMs);
    }
}

export function writeJsonAtomic(filePath: string, data: unknown): void {
    const tmp = `${filePath}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(data));
        renameSync(tmp, filePath);
    } catch (error) {
        try { rmSync(tmp, { force: true }); } catch { /* ignore cleanup error */ }
        throw error;
    }
}

export async function fetchPlayerBoardRows(
    boards: readonly string[],
    fetchBoard: (board: string) => Promise<RankRow | null>,
    concurrency = 6,
): Promise<{ rows: RankRow[]; succeeded: number; failedBoards: string[] }> {
    const outcomes = await mapPool(boards, concurrency, async board => {
        try {
            return { ok: true as const, board, row: await fetchBoard(board) };
        } catch {
            return { ok: false as const, board, row: null };
        }
    });
    const rows: RankRow[] = [];
    const failedBoards: string[] = [];
    let succeeded = 0;
    for (const o of outcomes) {
        if (o.ok) {
            succeeded++;
            if (o.row) rows.push(o.row);
        } else {
            failedBoards.push(o.board);
        }
    }
    return { rows, succeeded, failedBoards };
}

if (import.meta.main) {
    const arg = (name: string, fallback = '') => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] ?? '' : fallback; };
    const names = arg('names').split(',').map(n => n.trim()).filter(n => /^[A-Za-z0-9_ -]{1,12}$/.test(n));
    if (!names.length) { console.error('usage: bun scripts/publish.ts --names Alice,Bob [--server host] [--out folder] [--every seconds] [--once]'); process.exit(2); }
    const server = arg('server', 'rs-sdk-demo.fly.dev'), out = resolve(arg('out', join(import.meta.dir, '..', 'demo')));
    const every = Math.max(15, Number(arg('every', '60')) || 60) * 1000, once = process.argv.includes('--once'), ironman = process.argv.includes('--ironman'), HISCORE_MS = 10 * 60_000;
    const imQuery = ironman ? '&ironman=1' : '';
    const roster = new Roster(), known = new Map<string, Known>(), tops = new Map<string, TopRow[]>(), ironmanTops = new Map<string, TopRow[]>();
    const world: World = { players: 0, tick: 0, tickAt: 0, tickMs: 400, connected: false, rev: 0 };
    let firstFrame!: () => void; const hasRoster = new Promise<void>(done => { firstFrame = done; });
    const page = async (path: string) => { const r = await fetchWithRetry(gameDialAddress(`https://${server}${path}`), { signal: AbortSignal.timeout(15_000) }); if (!r.ok) throw Error(`${path} returned HTTP ${r.status}`); return r.text(); };

    let activeWs: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempt = 0;
    function connect() {
        reconnectTimer = null;
        const ws = new WebSocket(gameDialAddress(`wss://${server}/worldfeed`));
        activeWs = ws;
        ws.onopen = () => { reconnectAttempt = 0; world.connected = true; ws.send(JSON.stringify({ t: 'roster', on: true })); };
        ws.onmessage = e => {
            let m: any;
            try { m = JSON.parse(String(e.data)); } catch { return; }
            if (m.t === 'hello') { world.tick = m.tick ?? world.tick; world.tickMs = m.tickMs ?? world.tickMs; world.rev = m.rev ?? world.rev; world.tickAt = Date.now(); }
            if (m.t !== 'roster') return;
            roster.apply(m);
            if (m.k) { world.tick = m.k; world.tickAt = Date.now(); }
            firstFrame();
        };
        ws.onclose = () => {
            ws.onopen = null; ws.onmessage = null; ws.onclose = null; ws.onerror = null;
            if (activeWs === ws) activeWs = null;
            world.connected = false;
            if (!once && !reconnectTimer) {
                const delay = Math.min(30_000, 5_000 * 2 ** Math.min(reconnectAttempt++, 3));
                reconnectTimer = setTimeout(connect, delay);
            }
        };
        ws.onerror = () => ws.close();
        return ws;
    }
    let topsAt = 0;
    const jsonGet = async (path: string) => { const r = await fetchWithRetry(gameDialAddress(`https://${server}${path}`), { signal: AbortSignal.timeout(15_000) }); if (!r.ok) throw Error(`${path} returned HTTP ${r.status}`); return r.json(); };
    async function readHiscores(now: number) {
        for (const name of names) {
            const key = name.toLowerCase(), k = known.get(key) ?? { rows: [], at: 0, first: now };
            known.set(key, k);
            if (now - k.at < HISCORE_MS) continue;
            try {
                const im = apiIronmanStatus(await jsonGet(`/api/ironman/${encodeURIComponent(key)}?profile=main`));
                if (im) k.ironman = im;
            } catch { /* optional ironman badge */ }
            const { rows, succeeded, failedBoards } = await fetchPlayerBoardRows(BOARDS, async board =>
                apiPlayerRow(board, await jsonGet(`/api/hiscores?category=${category(board)}&profile=main${imQuery}&limit=1&player=${encodeURIComponent(key)}`)),
            );
            if (succeeded > 0) {
                k.rows = mergePlayerBoardRows(k.rows, rows, failedBoards);
                if (!failedBoards.length) k.at = now;
            } else {
                try { k.rows = playerRows(await page(`/hiscores/player/${encodeURIComponent(key)}?profile=main${imQuery}`)); k.at = now; } catch (error) { console.error(`hiscores of ${name}: ${(error as Error).message}`); }
            }
        }
        if (tops.size && now - topsAt < HISCORE_MS) return;
        let allBoardsOk = true;
        await mapPool(BOARDS, 6, async board => {
            let loaded = false;
            try {
                const apiRows = apiBoardRows(await jsonGet(`/api/hiscores?category=${category(board)}&profile=main${imQuery}&limit=10`)).slice(0, 10);
                if (apiRows.length) {
                    tops.set(board, apiRows);
                    loaded = true;
                }
            } catch { /* fall back to HTML board page */ }
            if (!loaded) {
                try {
                    const htmlRows = boardRows(await page(`/hiscores?category=${category(board)}&profile=main${imQuery}`)).slice(0, 10);
                    if (htmlRows.length || !tops.has(board)) tops.set(board, htmlRows);
                    loaded = true;
                } catch (error) {
                    console.error(`board ${board}: ${(error as Error).message}`);
                }
            }
            if (!loaded) allBoardsOk = false;
            if (ironman) {
                const same = tops.get(board);
                if (same?.length) ironmanTops.set(board, same);
            } else {
                try {
                    const imRows = apiBoardRows(await jsonGet(`/api/hiscores?category=${category(board)}&profile=main&ironman=1&limit=10`)).slice(0, 10);
                    if (imRows.length) ironmanTops.set(board, imRows);
                } catch { /* optional */ }
            }
        });
        if (allBoardsOk) topsAt = now;
    }
    async function cycle() {
        const now = Date.now();
        await readHiscores(now);
        const rows = [...roster.rows.values()];
        for (const r of rows) { const k = known.get(r[1].toLowerCase()); if (k) k.seen = { x: r[2], z: r[3], level: r[4], combat: r[5], at: now }; }
        const state = buildState(now, server, names, rows, known, tops, world, ironmanTops);
        mkdirSync(out, { recursive: true });
        // The page must never read half a file: write beside it, then rename.
        writeJsonAtomic(join(out, 'public.json'), state);
        console.log(`${new Date(now).toISOString()} ${state.bots.filter(b => b.inWorld).length}/${names.length} bots online, ${rows.length} players in the world, ${tops.size} boards -> ${join(out, 'public.json')}`);
    }
    const ws = connect();
    await Promise.race([hasRoster, Bun.sleep(10_000)]);
    await cycle();
    if (once) { ws.close(); process.exit(0); }
    let cycling = false;
    setInterval(() => {
        if (cycling) return;
        cycling = true;
        cycle().catch(error => console.error(error)).finally(() => { cycling = false; Bun.gc(true); });
    }, every);
}
