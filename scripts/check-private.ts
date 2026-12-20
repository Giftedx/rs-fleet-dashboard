// Fails when a file that git tracks holds a name from your private list, or one of the data files that must stay
// off main. Put the names in .private-names (one for each line; git ignores that file) or pass a file with
// PRIVATE_NAMES_FILE. Data files, private infrastructure and credential markers are always checked.
// Usage: bun scripts/check-private.ts
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const DATA_FILES = /(^|\/)(public\.json|control\.json|map\.bin|bot\.env|\.private-names|private-names\.txt)$/i;
const PRIVATE_MARKER = /ggis\.xyz|rs-fleet-(?:command)|rs-world-(?:private)|file:\/\/\/|github_(?:pat_)|ghp_[a-z0-9]{20,}/i;
// The viewer's spawn tables come from the game: an npc there can share a name with an account.
export const GAME_DATA = /^site\/viewer\/static\/media\/npc-spawns-/;
const TEXT = /\.(tsx?|[cm]?jsx?|jsonl?|map|html?|css|md|txt|py|ya?ml|svg|toml|xml|env|sh)$|(?:^|\/)[^.]+$/i;

export function readNames(text: string): string[] {
    return text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
}
/** Keep private names and credential values out of CI diagnostics. */
export function findPrivate(files: { path: string; text: string | null }[], names: string[]): string[] {
    const hits: string[] = [];
    const escaped = names.filter(Boolean).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const privateName = escaped.length ? new RegExp(`(?<![A-Za-z0-9])(?:${escaped.join('|')})(?![A-Za-z0-9])`, 'i') : null;
    for (const file of files) {
        const inPath = privateName?.test(file.path) || PRIVATE_MARKER.test(file.path);
        if (inPath) { hits.push('Private marker or name in a file path'); continue; }
        if (DATA_FILES.test(file.path)) hits.push(`${file.path}: a data file`);
        if (file.text == null) continue;
        if (PRIVATE_MARKER.test(file.text)) hits.push(`${file.path}: private marker`);
        if (!GAME_DATA.test(file.path) && privateName?.test(file.text)) hits.push(`${file.path}: private name`);
    }
    return hits;
}

if (import.meta.main) {
    const root = resolve(import.meta.dir, '..');
    const listFile = process.env.PRIVATE_NAMES_FILE ?? join(root, '.private-names');
    const names = listFile === '-' ? readNames(readFileSync(0, 'utf8'))
        : process.env.PRIVATE_NAMES_FILE || existsSync(listFile) ? readNames(readFileSync(listFile, 'utf8')) : [];
    if (process.env.PRIVATE_NAMES_FILE && !names.length) throw Error('Missing private name list');
    const git = Bun.spawnSync(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, windowsHide: true });
    if (git.exitCode !== 0 || !git.stdout.length) throw Error('Cannot enumerate files for the privacy check');
    const tracked = git.stdout.toString().split('\0').filter(Boolean);
    const files = tracked.map(path => ({ path, text: TEXT.test(path) && existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null }));
    const hits = findPrivate(files, names);
    for (const hit of hits) console.error(hit);
    console.log(`${tracked.length} files checked against ${names.length} private names: ${hits.length ? `${hits.length} FOUND` : 'clean'}`);
    process.exit(hits.length ? 1 : 0);
}
