import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {openFileStore, StaticFileStore, StorageError} from './storage.js';
import {Workspace} from './workspace.js';

// A plain static host: no directory listing, ETag, PUT or card API.
async function staticHost(files: Map<string, string>) {
    const requests: string[] = [];
    const server = createServer((request, response) => {
        const path = decodeURIComponent(new URL(request.url!, 'http://localhost').pathname.slice(1));
        requests.push(`${request.method} ${path}`);
        const content = files.get(path);
        if (request.method !== 'GET' || content === undefined) { response.writeHead(404).end(); return; }
        response.writeHead(200, {'Content-Type': path.endsWith('.svg') ? 'image/svg+xml' : path.endsWith('.json') ? 'application/json' : 'text/plain'}).end(content);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        url: new URL(`http://127.0.0.1:${(server.address() as {port: number}).port}/`), requests,
        async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
    };
}

test('published workspace resolves cards, use and private media paths using only static GET requests', async () => {
    const card = '- [Сумка](smdn: "name")\n\n  ![Фото](<photo %23 %252F.svg>)';
    const manifest = {name: 'Пример', files: {
        'cards.md': 'move-version', 'bags.md': 'bag-version',
        'nested/заметки 100% #1.md': 'nested-version', 'Сумка/photo # %2F.svg': 'photo-version',
    }};
    const host = await staticHost(new Map([
        ['storage.json', JSON.stringify({type: 'static', base: './workspace/'})],
        ['workspace/manifest.json', JSON.stringify(manifest)],
        ['workspace/cards.md', '- [Сумка](smdn-ref: "use")'],
        ['workspace/bags.md', card],
        ['workspace/nested/заметки 100% #1.md', '- [Заметка](smdn: "name")'],
        ['workspace/Сумка/photo # %2F.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ]));
    try {
        const store = await openFileStore(new URL('storage.json', host.url));
        assert.equal(store.readOnly, true);
        const workspace = new Workspace(store);
        const snapshot = await workspace.refresh();
        assert.equal(snapshot.file, 'cards.md');
        assert.equal(snapshot.error, undefined);
        assert.equal(snapshot.cards[0]!.inspector!.name, 'Сумка');
        assert.match(snapshot.cards[0]!.inspector!.html, /data-media-path="Сумка\/photo # %2F.svg"/);
        assert.equal((await store.read('bags.md')).version, 'bag-version');
        const photo = await store.read('Сумка/photo # %2F.svg', {within: 'Сумка'});
        assert.equal(photo.blob.type, 'image/svg+xml');
        assert.equal(photo.version, 'photo-version');
        assert.match(await photo.blob.text(), /<svg/);
        await assert.rejects(store.read('bags.md', {within: 'Сумка'}), (error: unknown) => error instanceof StorageError && error.status === 403);
        await assert.rejects(store.read('../secret.md'));
        await assert.rejects(store.read('missing.md'), (error: unknown) => error instanceof StorageError && error.status === 404);
        await assert.rejects(workspace.save('cards.md', 'changed', snapshot.sourceRevision), (error: unknown) => error instanceof StorageError && error.status === 405);
        assert.ok(host.requests.every(request => request.startsWith('GET ')));
        assert.ok(!host.requests.some(request => request.endsWith('/')));
        assert.deepEqual(snapshot.files, ['bags.md', 'cards.md', 'nested/заметки 100% #1.md']);
    } finally { await host.close(); }
});

test('static manifests reject paths escaping the workspace before loading any content', async () => {
    const host = await staticHost(new Map([['manifest.json', JSON.stringify({name: 'Bad', files: {'../secret.md': 'v1'}})]]));
    try {
        await assert.rejects(StaticFileStore.open(host.url), /путь внутри проекта/);
        assert.deepEqual(host.requests, ['GET manifest.json']);
    } finally { await host.close(); }
});

test('Pages build selects static storage and publishes the sample without local notes', async () => {
    const config = JSON.parse(await readFile(new URL('./dist/storage.json', import.meta.url), 'utf8'));
    const local = JSON.parse(await readFile(new URL('./dist/local-storage.json', import.meta.url), 'utf8'));
    const manifest = JSON.parse(await readFile(new URL('./dist/workspace/manifest.json', import.meta.url), 'utf8'));
    assert.deepEqual(config, {type: 'static', base: './workspace/'});
    assert.deepEqual(local, {type: 'http', base: './files/'});
    assert.deepEqual(Object.keys(manifest.files), ['cards.md']);
    assert.equal(await readFile(new URL('./dist/workspace/cards.md', import.meta.url), 'utf8'),
        await readFile(new URL('./workspaces/notes/sample/cards.md', import.meta.url), 'utf8'));
    assert.match(await readFile(new URL('./dist/_headers', import.meta.url), 'utf8'), /Content-Security-Policy:/);
    assert.match(await readFile(new URL('./dist/_headers', import.meta.url), 'utf8'), /media-src 'self' blob:/);
});
