import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { makeDemo } from '../scripts/make-demo';
import { buildState } from '../scripts/publish';

const doc = readFileSync(new URL('../docs/data-format.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const site = new URL('../site/', import.meta.url);
const page = readdirSync(site).filter(name => name === 'index.html' || name.endsWith('.js')).map(name => readFileSync(new URL(name, site), 'utf8')).join('\n');
/** The keys in the first column of the table under a heading. */
const documented = (heading: string) => {
    const section = doc.split(/^## /m).find(part => part.startsWith(heading + '\n')) ?? '';
    return [...section.matchAll(/^\| (`[^|]+`) \|/gm)].flatMap(row => [...row[1]!.matchAll(/`(\w+)`/g)].map(key => key[1]!));
};
/** The page reads `something.key`. */
const unread = (keys: string[]) => [...new Set(keys)].filter(key => !new RegExp(`[\\w\\])]\\??\\.${key}\\b`).test(page));
const botKeys = (bots: object[]) => [...new Set(bots.flatMap(bot => Object.keys(bot)))];

test('the page reads each key that the data format names', () => {
    for (const heading of ['Top level', 'A bot', 'The race']) {
        const keys = documented(heading);
        expect(keys.length).toBeGreaterThan(3);
        expect(unread(keys)).toEqual([]);
    }
    // The keys inside an object, such as `{ at, kind }`.
    const shapes = [...doc.matchAll(/`\{ ([\w, ]+) \}`/g)].map(shape => shape[1]!.split(', '));
    expect(shapes.length).toBeGreaterThan(20);
    expect(unread(shapes.flat())).toEqual([]);
});

test('the demo sends each key that the data format names, and no other', () => {
    const demo = makeDemo(1_800_000_000_000);
    expect(Object.keys(demo).sort()).toEqual(documented('Top level').sort());
    expect(botKeys(demo.bots).sort()).toEqual(documented('A bot').sort());
    expect(Object.keys(demo.race).sort()).toEqual(documented('The race').sort());
});

test('the ready publisher sends no key that the data format does not name', () => {
    const known = new Map([['demominer', { rows: [], at: 1, first: 1, ironman: { ironman: true, reason: '' } }]]);
    const state = buildState(2, 'demo', ['DemoMiner'], [], known, new Map(), { players: 0, tick: 0, tickAt: 1, tickMs: 400, connected: true, rev: 289 });
    expect(Object.keys(state).filter(key => !documented('Top level').includes(key))).toEqual([]);
    expect(botKeys(state.bots).filter(key => !documented('A bot').includes(key))).toEqual([]);
});
