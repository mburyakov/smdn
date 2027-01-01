import assert from 'node:assert/strict';
import {chmod, lstat, mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {startServer} from './server.js';
import {HttpFileStore, StorageError} from './storage.js';
import {Workspace} from './workspace.js';

async function fixture() {
    const directory = await mkdtemp(join(tmpdir(), 'smdn-files-'));
    const app = await startServer(directory, 0);
    const store = new HttpFileStore(new URL('/files/', app.url));
    return {directory, app, store, async close() { await app.close(); await rm(directory, {recursive: true, force: true}); }};
}

test('server serves a static browser bundle, generic listings and raw bytes without parsing Markdown', async () => {
    const f = await fixture();
    try {
        const source = '- [Дубликат](smdn: "name")\n- [Дубликат](smdn: "name")\r\n';
        const file = 'заметки 100% #1.md';
        await writeFile(join(f.directory, file), source);
        await writeFile(join(f.directory, 'plain.txt'), 'ordinary file');
        await mkdir(join(f.directory, 'nested'));
        await writeFile(join(f.directory, 'nested', 'a.md'), 'Nested source');
        const page = await fetch(f.app.url);
        const html = await page.text();
        assert.match(html, /src="\.\/app\.js"/);
        assert.doesNotMatch(html, /smdn-file|Дубликат/);
        const script = await fetch(f.app.url + '/app.js');
        assert.equal(script.status, 200);
        assert.match(await script.text(), /interpretCatalog/);
        const listing = await f.store.list('');
        assert.deepEqual(listing.entries.map(entry => entry.path).sort(), ['nested', 'plain.txt', file].sort());
        assert.ok(listing.id);
        const raw = await f.store.read(file);
        assert.equal(await raw.blob.text(), source);
        assert.match(raw.version, /^"[a-f0-9]{64}"$/);
        assert.equal(await (await f.store.read('plain.txt')).blob.text(), 'ordinary file');
        assert.equal((await f.store.list('nested')).entries[0]!.path, 'nested/a.md');
        assert.equal((await fetch(f.app.url + '/files/')).headers.get('content-type'), 'text/html; charset=utf-8');
        assert.equal((await fetch(f.app.url + '/_smdn/api/cards?file=' + encodeURIComponent(file))).status, 404);
        assert.equal((await fetch(f.app.url + '/_smdn/api/preview', {method: 'POST'})).status, 405);
        assert.equal((await fetch(f.app.url + '/_smdn/events')).status, 404);
        const head = await fetch(f.app.url + '/files/' + encodeURIComponent(file), {method: 'HEAD'});
        assert.equal(head.headers.get('etag'), raw.version);
        assert.equal((await head.arrayBuffer()).byteLength, 0);
        assert.match(page.headers.get('content-security-policy')!, /media-src 'self' blob:/);
        await mkdir(join(f.directory, 'media'));
        for (const [name, type] of [['voice.ogg', 'audio/ogg'], ['clip.mp4', 'video/mp4']]) {
            await writeFile(join(f.directory, 'media', name!), 'media bytes');
            const media = await f.store.read('media/' + name!, {within: 'media'});
            assert.equal(media.blob.type, type);
            assert.equal(await media.blob.text(), 'media bytes');
        }
    } finally { await f.close(); }
});

test('conditional writes preserve raw text and reject stale versions, concurrent creation and foreign origins', async () => {
    const f = await fixture();
    try {
        const path = 'new.md';
        const source = '- [A](smdn: "name")\r\n\r\n  Текст.\r\n';
        const created = await f.store.write(path, source, null);
        assert.equal(await readFile(join(f.directory, path), 'utf8'), source);
        assert.equal(await created.blob.text(), source);
        await assert.rejects(f.store.write(path, 'overwrite', null), (error: unknown) => error instanceof StorageError && error.status === 412);
        const results = await Promise.allSettled([
            f.store.write(path, 'First edit', created.version),
            f.store.write(path, 'Second edit', created.version),
        ]);
        assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
        assert.equal(results.filter(result => result.status === 'rejected' && result.reason.status === 412).length, 1);
        const current = await f.store.read(path);
        const endpoint = f.app.url + '/files/' + path;
        const headers = {'If-Match': current.version};
        assert.equal((await fetch(endpoint, {method: 'PUT', body: 'missing version'})).status, 428);
        assert.equal((await fetch(endpoint, {method: 'PUT', headers: {...headers, Origin: 'https://other.example'}, body: 'foreign'})).status, 403);
        assert.equal((await fetch(endpoint, {method: 'PUT', headers, body: 'x'.repeat(2 * 1024 * 1024 + 1)})).status, 413);
        assert.equal((await f.store.read(path)).version, current.version);
        // Storage accepts malformed catalogs; validation belongs to the browser.
        const invalid = '- [A](smdn: "name")\n- [A](smdn: "name")';
        await f.store.write(path, invalid, current.version);
        assert.equal(await (await f.store.read(path)).blob.text(), invalid);
    } finally { await f.close(); }
});

test('filesystem confinement handles encoded paths, symlinks, directory cycles, permissions and scoped media reads', async () => {
    const f = await fixture();
    const outside = await mkdtemp(join(tmpdir(), 'smdn-outside-'));
    try {
        await writeFile(join(outside, 'secret.png'), 'secret');
        await mkdir(join(f.directory, 'Card'));
        await mkdir(join(f.directory, 'Other'));
        await writeFile(join(f.directory, 'Card', 'photo.PNG'), 'image bytes');
        await writeFile(join(f.directory, 'Other', 'photo.png'), 'other image');
        await symlink(outside, join(f.directory, 'external'));
        await symlink('../Other/photo.png', join(f.directory, 'Card', 'escape.png'));
        await symlink('.', join(f.directory, 'loop'));
        await assert.rejects(f.store.ensureDirectory('external/subdir'), (error: unknown) => error instanceof StorageError && error.status === 403);
        await assert.rejects(f.store.ensureDirectory('loop'), (error: unknown) => error instanceof StorageError && error.status === 409);
        await assert.rejects(f.store.ensureDirectory('../folder'));
        assert.equal((await fetch(f.app.url + '/files/foreign', {method: 'MKCOL', headers: {Origin: 'https://other.example'}})).status, 403);
        assert.ok(!(await f.store.list('')).entries.some(entry => entry.name === 'external'));
        await assert.rejects(f.store.read('external/secret.png'), (error: unknown) => error instanceof StorageError && error.status === 403);
        await assert.rejects(f.store.read('Card/escape.png', {within: 'Card'}), (error: unknown) => error instanceof StorageError && error.status === 403);
        const photo = await f.store.read('Card/photo.PNG', {within: 'Card'});
        assert.equal(photo.blob.type, 'image/png');
        assert.equal(await photo.blob.text(), 'image bytes');
        for (const path of ['../secret.png', '/absolute.png', 'a\\b.md', 'Card/../Other/photo.png']) {
            await assert.rejects(f.store.read(path));
        }
        assert.equal((await fetch(f.app.url + '/files/Card/..%2fOther/photo.png')).status, 400);
        const file = join(f.directory, 'actual.md');
        await writeFile(file, 'original');
        await chmod(file, 0o640);
        await symlink('actual.md', join(f.directory, 'alias.md'));
        const before = await f.store.read('alias.md');
        await f.store.write('alias.md', 'saved', before.version);
        assert.ok((await lstat(join(f.directory, 'alias.md'))).isSymbolicLink());
        assert.equal(await readlink(join(f.directory, 'alias.md')), 'actual.md');
        assert.equal((await stat(file)).mode & 0o777, 0o640);
        assert.equal(await readFile(file, 'utf8'), 'saved');
        const workspace = new Workspace(f.store);
        const snapshot = await workspace.refresh('actual.md');
        assert.deepEqual(snapshot.files, ['actual.md', 'alias.md']);
    } finally { await f.close(); await rm(outside, {recursive: true, force: true}); }
});
