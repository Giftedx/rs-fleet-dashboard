import { describe, expect, test } from 'bun:test';
import { apiBoardRows, apiIronmanStatus, apiPlayerRow, BOARDS, boardRows, buildState, category, fetchPlayerBoardRows, fetchWithRetry, gameDialAddress, mapPool, mergePlayerBoardRows, playerRows, Roster, writeJsonAtomic, type Known, type RosterRow, type TopRow } from '../scripts/publish';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const span = (ticks: string, time: string) => `<span title="${ticks} ticks normalized to 400 ms per tick">${time}</span>`;
const PLAYER_PAGE = `<table><tr><td>Skill</td><td>Rank</td><td>Level</td><td>Time</td></tr>
<tr><td><a href="/hiscores?category=0&profile=main" class="c">Overall</a></td><td align="right">1,204</td><td align="right">1,310</td><td align="right">${span('33,011', '3h 40m 04s')}</td></tr>
<tr><td><a href="/hiscores?category=15&profile=main" class="c"><img src="/img/skill/mining.png">Mining</a></td><td align="right">13</td><td align="right">99</td><td align="right">${span('10,345', '1h 08m 58s')}</td></tr></table>`;
const BOARD_PAGE = `<table><tr><td align="right" valign="top"> <b>Rank</b><br> 1<br> 2<br> </td><td>&nbsp;</td>
<td valign="top"> <b>Name</b><br> <a href="/hiscores/player/alice?profile=main" class="c">Alice</a><br> <a href="/hiscores/player/bob%20b?profile=main" class="c">Bob B</a><br> </td><td>&nbsp;</td>
<td valign="top"> <b>Level</b><br> 99<br> 98<br> </td><td>&nbsp;</td>
<td align="right" valign="top"> <b>Time</b><br> ${span('3,964', '26m 25s')}<br> ${span('4,317', '28m 46s')}<br> </td></tr></table>`;

describe('hiscore pages', () => {
    test('a player page gives a row for each board that it lists', () => {
        expect(playerRows(PLAYER_PAGE)).toEqual([{ board: 'Overall', rank: 1204, level: 1310, time: '3h 40m 04s' }, { board: 'Mining', rank: 13, level: 99, time: '1h 08m 58s' }]);
        expect(playerRows('<p>No player</p>')).toEqual([]);
    });
    test('a board page gives its players in rank order with level, ticks and time', () => {
        expect(boardRows(BOARD_PAGE)).toEqual([{ rank: 1, name: 'alice', level: 99, ticks: 3964, time: '26m 25s' }, { rank: 2, name: 'bob b', level: 98, ticks: 4317, time: '28m 46s' }]);
        expect(boardRows('<p>down</p>')).toEqual([]);
    });
    test('the category of a board is its place in the skill list of the server', () => {
        expect([category('Overall'), category('Attack'), category('Mining'), category('Slayer'), category('Runecraft')]).toEqual([0, 1, 15, 19, 21]);
        expect(BOARDS).not.toContain('Stat19');
        expect(BOARDS).toHaveLength(22);
        expect(category('Quest Points')).toBe(100);
        expect(() => category('Stat19')).toThrow('Unknown');
        expect(playerRows('Quest Points 2 147 58s')).toEqual([{ board: 'Quest Points', rank: 2, level: 147, time: '58s' }]);
        expect(boardRows(BOARD_PAGE.replace('<b>Level</b>', '<b>Points</b>').replace('99<br>', '147<br>'))[0]!.level).toBe(147);
        expect(playerRows('Slayer 23 77 58s')).toEqual([{ board: 'Slayer', rank: 23, level: 77, time: '58s' }]);
    });
    test('gameDialAddress adapts the exact demo host without changing explicit custom servers', () => {
        expect(gameDialAddress('rs-sdk-demo.fly.dev')).toBe('rs-sdk.maxbittker.com');
        expect(gameDialAddress('wss://rs-sdk-demo.fly.dev/worldfeed')).toBe('wss://rs-sdk.maxbittker.com/worldfeed');
        expect(gameDialAddress('https://rs-sdk-demo.fly.dev/hiscores?category=0')).toBe('https://rs-sdk.maxbittker.com/hiscores?category=0');
        expect(gameDialAddress('wss://world.example:8443/worldfeed')).toBe('wss://world.example:8443/worldfeed');
        expect(gameDialAddress('https://rs-sdk-demo.fly.dev.other.example/hiscores')).toBe('https://rs-sdk-demo.fly.dev.other.example/hiscores');
    });
    test('JSON API parsers read /api/hiscores and /api/ironman responses cleanly', () => {
        expect(apiBoardRows({ rows: [{ rank: 1, username: 'Alice', level: 99, playtime: 1500 }] })).toEqual([{ rank: 1, name: 'Alice', level: 99, ticks: 1500, time: '10m 00s' }]);
        expect(apiPlayerRow('Slayer', { player: { rank: 3, username: 'Alice', level: 85, playtime: 9000 } })).toEqual({ board: 'Slayer', rank: 3, level: 85, time: '1h 0m 00s' });
        expect(apiPlayerRow('Slayer', { player: null })).toBeNull();
        expect(apiIronmanStatus({ ironman: true, reason: 'none', pvpXp: 0, shopAdvantageGp: 0 })).toEqual({ ironman: true, reason: 'none', pvpXp: 0, shopAdvantageGp: 0 });
        expect(apiIronmanStatus({ error: 'not found' })).toBeNull();
    });
});

describe('world feed roster', () => {
    test('a change frame removes, adds and moves the players of the full frame', () => {
        const roster = new Roster();
        roster.apply({ t: 'roster', p: [[1, 'Alice', 10, 20, 0, 3], [2, 'Bob', 11, 21, 0, 40]] });
        roster.apply({ t: 'roster', d: 1, lv: [2], j: [[3, 'Cara', 5, 6, 1, 9]], m: [[1, 12, 22, 0], [9, 0, 0, 0]] });
        expect([...roster.rows.values()]).toEqual([[1, 'Alice', 12, 22, 0, 3], [3, 'Cara', 5, 6, 1, 9]]);
        roster.apply({ t: 'roster', d: 1, m: [[1, 13, 23, 0, 4]] });
        expect(roster.rows.get(1)).toEqual([1, 'Alice', 13, 23, 0, 4]);
        roster.apply({ t: 'hello' });
        expect(roster.rows.size).toBe(2);
    });
});

describe('the published state', () => {
    const now = 1_800_000_000_000;
    const roster: RosterRow[] = [[1, 'Alice', 3222, 3218, 0, 50], [2, 'Rival', 3100, 3400, 0, 126]];
    const known = new Map<string, Known>([
        ['alice', { rows: [{ board: 'Overall', rank: 40, level: 900, time: '5h 1m 2s' }, { board: 'Mining', rank: 2, level: 98, time: '1h 0m 0s' }, { board: 'Hitpoints', rank: 70, level: 60, time: '2h 0m 0s' }], at: now, first: now - 60_000 }],
        ['bob', { rows: [{ board: 'Slayer', rank: 22, level: 61, time: '1h 0m 0s' }], at: now, first: now }],
    ]);
    const tops = new Map<string, TopRow[]>([['Mining', [{ rank: 1, name: 'rival', level: 99, ticks: 3964, time: '26m 25s' }, { rank: 2, name: 'alice', level: 98, ticks: 4317, time: '28m 46s' }]]]);
    const state = buildState(now, 'example.test', ['Alice', 'Bob'], roster, known, tops, { players: 0, tick: 7, tickAt: now, tickMs: 600, connected: true, rev: 289 });

    test('a bot in the roster plays at its tile; a bot that is not there is offline', () => {
        const [alice, bob] = state.bots;
        expect([alice!.inWorld, alice!.operation, alice!.live]).toEqual([true, 'observed', { name: 'Alice', x: 3222, z: 3218, level: 0, combat: 50, seen: now }]);
        expect([bob!.inWorld, bob!.operation, bob!.live, bob!.pos]).toEqual([false, 'offline', null, null]);
        expect(alice!.skills.find(s => s.name === 'Mining')!.level).toBe(98);
        expect(alice!.skills.find(s => s.name === 'Slayer')?.level).toBe(1);
        expect(bob!.skills.find(s => s.name === 'Slayer')?.level).toBe(61);
        expect(alice!.skills.some(s => s.name === 'Stat19')).toBe(false);
        expect(bob!.skills.some(s => s.name === 'Stat19')).toBe(false);
        expect(alice!.hp).toEqual({ now: 60, max: 60 });
        expect(bob!.skills.find(s => s.name === 'Hitpoints')!.level).toBe(10);
    });
    test('a board names rank 1, the best bot and the gap; the rivals mark the fleet and the players online', () => {
        const mining = state.boards.find(b => b.board === 'Mining')!;
        expect(mining.top!.name).toBe('rival');
        expect([mining.best!.name, mining.best!.rank, mining.gap!.text]).toEqual(['Alice', 2, '-1 lvl']);
        expect<unknown>(state.boards.find(b => b.board === 'Attack')).toEqual({ board: 'Attack', kind: 'skill', top: null, best: null, gap: null });
        expect(state.rivals).toHaveLength(1);
        expect(state.rivals[0]!.rows.map(r => [r.name, r.fleet, r.online, r.x])).toEqual([['rival', false, true, 3100], ['alice', true, true, 3222]]);
    });
    test('the file passes the checks of the shim and lists each player in the world', () => {
        expect(state.now).toBe(now);
        expect(state.hosted).toEqual({ at: now, kind: 'public' });
        expect(state.roster).toEqual([['Alice', 3222, 3218, 0, 50], ['Rival', 3100, 3400, 0, 126]]);
        expect(state.world.players).toBe(2);
        expect(state.boards.map(b => b.board)).toEqual(BOARDS);
    });
    test('buildState emits ironman status on bot rows and populates ironmanRivals boards', () => {
        const imKnown = new Map<string, Known>([
            ['alice', { rows: [], at: now, first: now, ironman: { ironman: true, reason: 'none' } }],
            ['bob', { rows: [], at: now, first: now, ironman: { ironman: false, reason: 'ground_pickup' } }],
        ]);
        const imTops = new Map<string, TopRow[]>([
            ['Overall', [
                { rank: 1, name: 'rival', level: 1882, ticks: 348274, time: '38h 41m 49s' },
                { rank: 2, name: 'alice', level: 1172, ticks: 31684, time: '3h 31m 13s' },
            ]],
        ]);
        const imState = buildState(now, 'example.test', ['Alice', 'Bob'], roster, imKnown, tops, { players: 2, tick: 7, tickAt: now, tickMs: 400, connected: true, rev: 289 }, imTops);
        expect(imState.bots[0]!.ironman).toEqual({ ironman: true, reason: 'none' });
        expect(imState.bots[1]!.ironman).toEqual({ ironman: false, reason: 'ground_pickup' });
        expect(imState.ironmanRivals).toHaveLength(1);
        expect(imState.ironmanRivals[0]!.ours).toEqual({ rank: 2, name: 'alice', level: 1172, ticks: 31684 });
        expect(imState.ironmanRivals[0]!.rows.map(r => [r.name, r.fleet, r.online])).toEqual([['rival', false, true], ['alice', true, true]]);
    });
    test('fetchPlayerBoardRows isolates per-board failures without discarding valid rows', async () => {
        const res = await fetchPlayerBoardRows(['Overall', 'Attack', 'Mining'], async board => {
            if (board === 'Attack') throw Error('HTTP 500');
            if (board === 'Mining') return null;
            return { board, rank: 4, level: 1500, time: '10h 00m 00s' };
        }, 2);
        expect(res.succeeded).toBe(2);
        expect(res.failedBoards).toEqual(['Attack']);
        expect(res.rows).toEqual([{ board: 'Overall', rank: 4, level: 1500, time: '10h 00m 00s' }]);
        const merged = mergePlayerBoardRows(
            [
                { board: 'Overall', rank: 5, level: 1490, time: '9h 50m 00s' },
                { board: 'Attack', rank: 10, level: 80, time: '4h 00m 00s' },
                { board: 'Mining', rank: 3, level: 99, time: '2h 00m 00s' },
            ],
            res.rows,
            res.failedBoards,
        );
        expect(merged).toEqual([
            { board: 'Attack', rank: 10, level: 80, time: '4h 00m 00s' },
            { board: 'Overall', rank: 4, level: 1500, time: '10h 00m 00s' },
        ]);
        const allFailed = await fetchPlayerBoardRows(['Overall', 'Attack'], async () => { throw Error('offline'); }, 2);
        expect(allFailed).toEqual({ rows: [], succeeded: 0, failedBoards: ['Overall', 'Attack'] });
    });
    test('fetchWithRetry retries once on transient 429/5xx respecting Retry-After cap, and writeJsonAtomic writes cleanly', async () => {
        let calls = 0;
        const delays: number[] = [];
        const res = await fetchWithRetry('https://example.test/api', {}, async () => {
            calls++;
            if (calls === 1) return new Response('busy', { status: 429, headers: { 'retry-after': '12' } });
            return Response.json({ ok: true });
        }, async ms => { delays.push(ms); });
        expect(calls).toBe(2);
        expect(delays).toEqual([3_000]);
        expect(await res.json()).toEqual({ ok: true });

        const dir = mkdtempSync(join(tmpdir(), 'pub-atomic-'));
        try {
            const target = join(dir, 'public.json');
            writeJsonAtomic(target, { ok: 1 });
            expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ ok: 1 });
            expect(existsSync(target + '.tmp')).toBe(false);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
    test('mapPool preserves order, enforces concurrency cap, and handles empty input', async () => {
        expect(await mapPool([], 4, async () => 1)).toEqual([]);
        let active = 0, maxActive = 0;
        const out = await mapPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
            active++;
            if (active > maxActive) maxActive = active;
            await Bun.sleep(n === 1 ? 15 : 2);
            active--;
            return n * 10;
        });
        expect(out).toEqual([10, 20, 30, 40, 50, 60, 70]);
        expect(maxActive).toBeLessThanOrEqual(3);
        expect(maxActive).toBeGreaterThan(1);
    });
});
