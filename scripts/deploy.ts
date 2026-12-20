// Puts the page and a public.json on one branch, for GitHub Pages to serve. The branch holds one commit: each run
// replaces it, so the branch keeps no history of your data.
// Usage: bun scripts/deploy.ts --data <folder with public.json> [--remote origin] [--branch site] [--dry-run]
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

/** The files that a publisher may write for the public page. control.json is private and never goes here. */
export const PUBLIC_DATA = ['public.json', 'map.bin'];

/** Copies site/ and the public data files into `out`. Returns the names of the data files that it copied. */
export function buildSite(site: string, data: string, out: string): string[] {
    if (!existsSync(join(data, 'public.json'))) throw Error(`${join(data, 'public.json')} is not there. Run a publisher first.`);
    cpSync(site, out, { recursive: true });
    for (const name of ['public.json', 'control.json', 'map.bin']) rmSync(join(out, name), { force: true });
    const copied = PUBLIC_DATA.filter(name => existsSync(join(data, name)));
    for (const name of copied) cpSync(join(data, name), join(out, name));
    // GitHub Pages must serve each file as it is.
    writeFileSync(join(out, '.nojekyll'), '');
    return copied;
}

function git(cwd: string, ...args: string[]): string {
    const run = Bun.spawnSync(['git', ...args], { cwd, windowsHide: true });
    if (run.exitCode !== 0) throw Error(`git ${args[0]} failed: ${run.stderr.toString().trim()}`);
    return run.stdout.toString().trim();
}
function initBareRepo(dir: string, branch: string): void {
    mkdirSync(join(dir, 'objects', 'info'), { recursive: true });
    mkdirSync(join(dir, 'objects', 'pack'), { recursive: true });
    mkdirSync(join(dir, 'refs', 'heads'), { recursive: true });
    writeFileSync(join(dir, 'HEAD'), `ref: refs/heads/${branch}\n`);
    writeFileSync(join(dir, 'config'), '[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = true\n');
}
function writeObject(repo: string, written: Set<string>, type: 'blob' | 'tree' | 'commit', body: Buffer): string {
    const raw = Buffer.concat([Buffer.from(`${type} ${body.length}\0`, 'utf8'), body]);
    const sha = createHash('sha1').update(raw).digest('hex');
    if (!written.has(sha)) {
        const dir = join(repo, 'objects', sha.slice(0, 2));
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, sha.slice(2)), deflateSync(raw, { level: 1 }));
        written.add(sha);
    }
    return sha;
}
function writeTree(repo: string, written: Set<string>, dir: string, isRoot = false): string | null {
    const entries: { sortKey: Buffer; mode: string; name: string; sha: string }[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (isRoot && entry.name === '.git') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            const sub = writeTree(repo, written, full);
            if (sub !== null) {
                entries.push({
                    sortKey: Buffer.from(entry.name + '/', 'utf8'),
                    mode: '40000',
                    name: entry.name,
                    sha: sub,
                });
            }
        } else if (entry.isFile()) {
            const exec = process.platform !== 'win32' && (lstatSync(full).mode & 0o111) !== 0;
            entries.push({
                sortKey: Buffer.from(entry.name, 'utf8'),
                mode: exec ? '100755' : '100644',
                name: entry.name,
                sha: writeObject(repo, written, 'blob', readFileSync(full)),
            });
        }
    }
    if (!isRoot && entries.length === 0) return null;
    entries.sort((a, b) => Buffer.compare(a.sortKey, b.sortKey));
    const parts: Buffer[] = [];
    for (const e of entries) {
        parts.push(Buffer.from(`${e.mode} ${e.name}\0`, 'utf8'), Buffer.from(e.sha, 'hex'));
    }
    return writeObject(repo, written, 'tree', Buffer.concat(parts));
}
function shortSha(commit: string, written: Set<string>): string {
    for (let len = 7; len < commit.length; len++) {
        const prefix = commit.slice(0, len);
        let unique = true;
        for (const sha of written) {
            if (sha !== commit && sha.startsWith(prefix)) { unique = false; break; }
        }
        if (unique) return prefix;
    }
    return commit;
}
/** Makes `out` one commit and replaces `branch` on `url` with it. */
export function pushSite(out: string, url: string, branch: string): string {
    const repo = mkdtempSync(join(tmpdir(), 'fleet-push-'));
    try {
        initBareRepo(repo, branch);
        const written = new Set<string>();
        const tree = writeTree(repo, written, out, true)!;
        const now = Math.floor(Date.now() / 1000);
        const identity = `fleet-dashboard <fleet-dashboard@users.noreply.github.com> ${now} +0000`;
        const commit = writeObject(repo, written, 'commit', Buffer.from(`tree ${tree}\nauthor ${identity}\ncommitter ${identity}\n\nPublish the page\n`, 'utf8'));
        const refFile = join(repo, 'refs', 'heads', ...branch.split('/'));
        mkdirSync(dirname(refFile), { recursive: true });
        writeFileSync(refFile, commit + '\n');
        git(repo, '-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', '-c', 'core.fsync=none', 'push', '-q', '--force', '--no-thin', '--no-recurse-submodules', url, `refs/heads/${branch}:refs/heads/${branch}`);
        return shortSha(commit, written);
    } finally {
        rmSync(repo, { recursive: true, force: true });
    }
}

if (import.meta.main) {
    const arg = (name: string, fallback = '') => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] ?? '' : fallback; };
    const root = resolve(import.meta.dir, '..'), data = arg('data');
    if (!data) { console.error('usage: bun scripts/deploy.ts --data <folder with public.json> [--remote origin] [--branch site] [--dry-run]'); process.exit(2); }
    const out = mkdtempSync(join(tmpdir(), 'fleet-site-'));
    try {
        const copied = buildSite(join(root, 'site'), resolve(data), out);
        if (process.argv.includes('--dry-run')) { console.log(`built ${out} with ${copied.join(', ')}; nothing is pushed`); process.exit(0); }
        const branch = arg('branch', 'site'), url = git(root, 'remote', 'get-url', arg('remote', 'origin'));
        console.log(`commit ${pushSite(out, url, branch)} is now branch ${branch} with ${copied.join(', ')}`);
    } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
    } finally {
        if (!process.argv.includes('--dry-run')) rmSync(out, { recursive: true, force: true });
    }
}
