import assert from 'node:assert/strict';
import test from 'node:test';
import {DriveClient, DriveFileStore, driveFolderId, driveFolderLocation, type DriveFile} from './drive.js';
import {StorageError} from './storage.js';
import {CardFeed} from './feed.js';
import {Workspace, SaveConflict} from './workspace.js';

const FOLDER = 'application/vnd.google-apps.folder';
const card = (name: string, text = '') => `- [${name}](smdn: "name")${text ? '\n\n  ' + text : ''}`;
interface StoredFile extends DriveFile {content: string; etag?: string}

/** Small REST double: IDs, duplicate names, pagination and conditional uploads are
 * independent of the adapter's logical paths and Workspace's Markdown model. */
class DriveServer {
    files = new Map<string, StoredFile>();
    calls: {url: URL; method: string; headers: Headers}[] = [];
    pageSize = 100;
    allowAnonymous = false;
    requiredKeys = new Map<string, string>();
    beforeUpdate?: (file: StoredFile) => void;
    afterCreate?: (file: StoredFile) => void;
    fail?: {status: number; reason: string};
    private sequence = 0;

    constructor() { this.add('workspace', 'Личные файлы', '', '', FOLDER); }
    add(id: string, name: string, parent: string, content = '', mimeType = 'text/markdown') {
        const file: StoredFile = {id, name, mimeType, parents: [parent], version: '1', etag: '"' + id + '-1"',
            capabilities: {canEdit: true, canAddChildren: true}, content};
        this.files.set(id, file);
        return file;
    }
    edit(id: string, content: string) {
        const file = this.files.get(id)!;
        file.content = content;
        file.version = String(Number(file.version) + 1);
        file.etag = '"' + id + '-' + file.version + '"';
    }
    private metadata(file: StoredFile) {
        const {content: _content, etag: _etag, ...metadata} = file;
        return metadata;
    }
    fetch: typeof fetch = async (input, init = {}) => {
        const url = new URL(String(input));
        const method = init.method ?? 'GET';
        const headers = new Headers(init.headers);
        this.calls.push({url, method, headers});
        if (!headers.has('Authorization') && this.allowAnonymous) {
            assert.equal(url.searchParams.get('key'), 'public-key');
            assert.equal(init.credentials, 'omit');
            assert.ok(!url.pathname.includes('/v2/'), 'Anonymous reading uses v3');
        } else assert.equal(headers.get('Authorization'), 'Bearer test-token');
        if (this.fail) return Response.json({error: {message: 'Drive failure', errors: [{reason: this.fail.reason}]}}, {status: this.fail.status});
        const id = decodeURIComponent(url.pathname.split('/files/')[1] ?? '');
        const keyFor = id || url.searchParams.get('q')?.match(/^'([^']*)' in parents/)?.[1];
        const requiredKey = keyFor && this.requiredKeys.get(keyFor);
        if (requiredKey && !headers.get('X-Goog-Drive-Resource-Keys')?.split(',').includes(keyFor + '/' + requiredKey)) {
            return Response.json({error: {message: 'Resource key required'}}, {status: 404});
        }
        if (method === 'POST') {
            if (headers.get('Content-Type') === 'application/json') {
                const folder = JSON.parse(String(init.body)) as DriveFile;
                assert.equal(folder.mimeType, FOLDER);
                const created = this.add('created-' + ++this.sequence, folder.name, folder.parents![0]!, '', FOLDER);
                return Response.json({id: created.id});
            }
            const boundary = headers.get('Content-Type')!.split('boundary=')[1]!;
            const parts = (init.body instanceof Blob ? await init.body.text() : String(init.body)).split('--' + boundary);
            const metadata = JSON.parse(parts[1]!.split('\r\n\r\n')[1]!.trim()) as DriveFile;
            const content = parts[2]!.slice(parts[2]!.indexOf('\r\n\r\n') + 4, -2);
            const created = this.add('created-' + ++this.sequence, metadata.name, metadata.parents![0]!, content, metadata.mimeType);
            this.afterCreate?.(created);
            return Response.json({id: created.id});
        }
        if (!id) {
            const query = url.searchParams.get('q')!;
            const parent = query.match(/^'((?:\\.|[^'])*)' in parents/)?.[1]?.replace(/\\(.)/g, '$1');
            let files = [...this.files.values()].filter(file => !file.trashed && (!parent || file.parents?.includes(parent)));
            if (query.startsWith('mimeType=')) files = files.filter(file => file.mimeType === FOLDER);
            const offset = Number(url.searchParams.get('pageToken') ?? 0);
            return Response.json({files: files.slice(offset, offset + this.pageSize).map(file => this.metadata(file)),
                ...(offset + this.pageSize < files.length ? {nextPageToken: String(offset + this.pageSize)} : {})});
        }
        const file = this.files.get(id);
        if (!file) return new Response('Not found', {status: 404});
        if (method === 'PUT') {
            assert.ok(url.pathname.startsWith('/upload/drive/v2/files/'));
            this.beforeUpdate?.(file);
            if (headers.get('If-Match') !== file.etag) return new Response('Changed', {status: 412});
            this.edit(id, String(init.body));
            return Response.json(this.metadata(file));
        }
        if (url.searchParams.get('alt') === 'media') return new Response(file.content, {headers: {'Content-Type': file.mimeType}});
        const metadata = this.metadata(file);
        // Actual anonymous files.get omits parents; files.list above returns them.
        if (!headers.has('Authorization')) delete metadata.parents;
        // Drive v3 supplies no file ETag. v2 supplies it in JSON; neither
        // endpoint exposes an ETag response header in this browser fixture.
        return Response.json(url.pathname.startsWith('/drive/v2/') ? {
            id: file.id, title: file.name, mimeType: file.mimeType, version: file.version,
            parents: file.parents?.map(id => ({id})), labels: {trashed: file.trashed},
            capabilities: file.capabilities, etag: file.etag, resourceKey: file.resourceKey,
        } : metadata);
    };
    client(unauthorized = () => {}) { return new DriveClient(() => 'test-token', this.fetch, unauthorized); }
    open() { return DriveFileStore.open(this.client(), 'workspace'); }
}
const status = (code: number) => (error: unknown) => error instanceof StorageError && error.status === code;

test('a locally expired token triggers reauthorization before any request is sent', async () => {
    let prompts = 0, requests = 0;
    const client = new DriveClient(() => { throw new StorageError(401, 'Session expired'); },
        async () => { requests++; return Response.json({}); }, () => { prompts++; });
    await assert.rejects(client.metadata('photo'), status(401));
    assert.equal(prompts, 1);
    assert.equal(requests, 0);
    const failure = new DriveClient(() => { throw new Error('Other failure'); }, fetch, () => { prompts++; });
    await assert.rejects(failure.metadata('photo'), /Other failure/);
    assert.equal(prompts, 1);
});

test('a rejected request identifies its token so a delayed 401 cannot revoke a newer session', async () => {
    let token = 'expired', rejected: string | undefined;
    const client = new DriveClient(() => token, async () => {
        token = 'renewed';
        return Response.json({error: {message: 'Expired'}}, {status: 401});
    }, value => { rejected = value; });
    await assert.rejects(client.metadata('photo'), status(401));
    assert.equal(rejected, 'expired');
    assert.equal(token, 'renewed');
});

test('Drive preserves the global receiver required by browser fetch, including explicitly supplied fetch', async context => {
    context.mock.method(globalThis, 'fetch', async function (this: typeof globalThis, _input: string | URL | Request, init?: RequestInit) {
        assert.equal(this, globalThis, 'Native fetch requires the Window/Worker receiver');
        assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-token');
        return Response.json({files: [{id: 'folder', name: 'Папка', mimeType: FOLDER}]});
    });
    for (const client of [new DriveClient(() => 'test-token'), new DriveClient(() => 'test-token', fetch)]) {
        assert.equal((await client.folders())[0]!.name, 'Папка');
    }
});

test('Drive lists nested ordinary files with opaque directory IDs, paginates, and escapes query literals', async () => {
    const api = new DriveServer();
    api.pageSize = 2;
    api.add('folder', 'Одежда', 'workspace', '', FOLDER);
    api.add('cards', 'cards.md', 'workspace', card('Шарф'));
    api.add('nested', 'clothes.md', 'folder', card('Шапка'));
    api.add('shortcut', 'shortcut', 'workspace', '', 'application/vnd.google-apps.shortcut');
    api.add('native', 'Google doc', 'workspace', '', 'application/vnd.google-apps.document');
    api.add('slash', 'not/a/path.md', 'workspace');
    api.add('dot', '..', 'workspace');
    const store = await api.open();
    assert.deepEqual((await store.list('')).entries.map(entry => entry.path), ['Одежда', 'cards.md']);
    assert.equal((await store.list('Одежда')).id, 'folder');
    assert.equal(await (await store.read('Одежда/clothes.md')).blob.text(), card('Шапка'));
    assert.ok(api.calls.some(call => call.url.searchParams.has('pageToken')));
    await api.client().children("folder'\\id");
    assert.equal(api.calls.at(-1)!.url.searchParams.get('q'), "'folder\\'\\\\id' in parents and trashed=false");
    await api.client().folders('root', true);
    assert.equal(api.calls.at(-1)!.url.searchParams.get('q'), `mimeType='${FOLDER}' and sharedWithMe and trashed=false`);
});

test('Drive supplies sibling use cards and private card photos without public URLs', async () => {
    const api = new DriveServer();
    api.add('move', 'move.md', 'workspace', '- [Шарф](smdn-ref: "use")');
    api.add('clothes', 'clothes.md', 'workspace', card('Шарф', 'Тёплый. ![Фото](front.svg)'));
    api.add('photos', 'Шарф', 'workspace', '', FOLDER);
    api.add('photo', 'front.svg', 'photos', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml');
    const store = await api.open();
    const snapshot = await new Workspace(store).refresh('move.md');
    assert.match(snapshot.cards[0]!.inspector!.html, /Тёплый/);
    assert.match(snapshot.cards[0]!.inspector!.html, /data-media-path="/);
    const image = await store.read('Шарф/front.svg', {within: 'Шарф'});
    assert.equal(image.blob.type, 'image/svg+xml');
    await assert.rejects(store.read('clothes.md', {within: 'Шарф'}), status(403));
    await assert.rejects(store.read('Шарф/../clothes.md', {within: 'Шарф'}));
    await assert.rejects(store.read('/clothes.md'));
    const version = JSON.parse((await store.read('clothes.md')).version) as {id: string};
    assert.equal(version.id, 'clothes');
});

test('Drive caches unchanged downloads and observes remote edits, deletion and recovery on refresh', async () => {
    const api = new DriveServer();
    api.add('cards', 'cards.md', 'workspace', card('Первая'));
    const workspace = new Workspace(await api.open());
    const first = await workspace.refresh();
    const downloads = () => api.calls.filter(call => call.url.searchParams.get('alt') === 'media').length;
    await workspace.refresh();
    assert.equal(downloads(), 1);
    api.edit('cards', card('Вторая'));
    const changed = await workspace.refresh();
    assert.equal(changed.cards[0]!.name, 'Вторая');
    assert.notEqual(changed.sourceRevision, first.sourceRevision);
    assert.equal(downloads(), 2);
    api.files.get('cards')!.trashed = true;
    assert.equal((await workspace.refresh('cards.md')).source, null);
    api.files.get('cards')!.trashed = false;
    assert.equal((await workspace.refresh('cards.md')).cards[0]!.name, 'Вторая');
});

test('duplicate Drive names are rejected and shortcuts and Google documents cannot be read as files', async () => {
    const api = new DriveServer();
    api.add('a', 'cards.md', 'workspace');
    api.add('b', 'cards.md', 'workspace');
    const store = await api.open();
    await assert.rejects(store.list(''), status(409));
    await assert.rejects(store.read('cards.md'), status(409));
    api.files.delete('b');
    api.add('shortcut', 'shortcut', 'workspace', '', 'application/vnd.google-apps.shortcut');
    api.add('native', 'document', 'workspace', '', 'application/vnd.google-apps.document');
    await store.list('');
    await assert.rejects(store.read('shortcut'), status(415));
    await assert.rejects(store.read('document'), status(415));
    await assert.rejects(DriveFileStore.open(api.client(), 'a'), status(400));
});

test('an uncached download verifies that the resolved file has not moved out of its folder', async () => {
    const api = new DriveServer();
    api.add('cards', 'cards.md', 'workspace', card('Старая'));
    const store = await api.open();
    await store.list('');
    api.files.get('cards')!.parents = ['elsewhere'];
    await assert.rejects(store.read('cards.md'), status(404));
    assert.equal(api.calls.filter(call => call.url.searchParams.get('alt') === 'media').length, 0);
});

test('Drive saves without ETag headers using the v2 JSON ETag, detects stale versions and refuses replacement IDs', async () => {
    const api = new DriveServer();
    api.add('cards', 'cards.md', 'workspace', card('Старая'));
    const store = await api.open();
    const original = await store.read('cards.md');
    assert.equal(JSON.parse(original.version).etag, '"cards-1"');
    const saved = await store.write('cards.md', card('Новая'), original.version);
    assert.equal(await saved.blob.text(), card('Новая'));
    const upload = api.calls.find(call => call.method === 'PUT')!;
    assert.equal(upload.headers.get('If-Match'), '"cards-1"');
    assert.equal(upload.url.pathname, '/upload/drive/v2/files/cards');
    await assert.rejects(store.write('cards.md', 'Lost edit', original.version), status(412));
    api.files.delete('cards');
    api.add('replacement', 'cards.md', 'workspace');
    await assert.rejects(store.write('cards.md', 'Lost edit', saved.version), status(412));
    await assert.rejects(store.write('cards.md', 'Lost edit', 'not-a-version'), status(412));
    assert.equal(api.calls.filter(call => call.method === 'PUT').length, 1);
});

test('a concurrent edit between metadata check and PUT becomes a Workspace SaveConflict', async () => {
    const api = new DriveServer();
    api.add('cards', 'cards.md', 'workspace', card('Старая'));
    const workspace = new Workspace(await api.open());
    const original = await workspace.refresh();
    api.beforeUpdate = () => api.edit('cards', card('Правка извне'));
    await assert.rejects(workspace.save('cards.md', card('Черновик'), original.sourceRevision), (error: unknown) => {
        assert.ok(error instanceof SaveConflict);
        assert.equal(error.snapshot.cards[0]!.name, 'Правка извне');
        return true;
    });
    assert.equal(api.files.get('cards')!.content, card('Правка извне'));
});

test('text-only feed submissions update the Drive document without creating a folder', async () => {
    const api = new DriveServer();
    api.add('cards', 'cards.md', 'workspace', '');
    const feed = new CardFeed(await api.open(), 'cards.md');
    await feed.load();
    feed.text = 'Без фото';
    await feed.send();
    assert.equal(api.files.get('cards')!.content, card('Без фото') + '\n');
    assert.ok(!api.calls.some(call => call.method === 'POST'));
});

test('the feed reloads a concurrent Drive edit past the cache and reuses the folder and photo on retry', async () => {
    const api = new DriveServer();
    api.add('nested', 'notes', 'workspace', '', FOLDER);
    api.add('cards', 'list.md', 'nested', card('Первая'));
    const store = await api.open();
    const feed = new CardFeed(store, 'notes/list.md');
    await feed.load();
    feed.text = 'Шарф\n\nСиний';
    feed.attach([new File(['photo'], 'scarf.png', {type: 'image/png'})]);
    const filename = 'scarf.png';
    api.beforeUpdate = () => api.edit('cards', card('Правка извне'));
    await assert.rejects(feed.send(), /Лента обновлена/);
    assert.equal(feed.cards[0]!.name, 'Правка извне');
    assert.equal(feed.text, 'Шарф\n\nСиний');
    assert.equal(feed.photos[0]!.filename, filename);
    api.beforeUpdate = undefined;
    await feed.send();
    assert.equal(api.calls.filter(call => call.method === 'POST').length, 2);
    assert.deepEqual(feed.cards.map(c => c.name), ['Правка извне', 'Шарф']);
    const uploaded = await store.read('notes/Шарф/' + filename, {within: 'notes/Шарф'});
    assert.equal(await uploaded.blob.text(), 'photo');
    assert.equal(uploaded.blob.type, 'image/png');
    await assert.rejects(store.ensureDirectory('notes/list.md'), status(409));
    api.add('duplicate', 'Шарф', 'nested', '', FOLDER);
    await assert.rejects(store.ensureDirectory('notes/Шарф'), status(409));
});

test('a missing ETag never falls back to overwriting; read-only folders reject writes', async () => {
    const api = new DriveServer();
    delete api.add('cards', 'cards.md', 'workspace').etag;
    let store = await api.open();
    await assert.rejects(store.write('cards.md', 'Draft', (await store.read('cards.md')).version), status(409));
    assert.equal(api.calls.filter(call => call.method === 'PUT').length, 0);
    api.files.get('workspace')!.capabilities = {canEdit: false, canAddChildren: false};
    store = await api.open();
    assert.equal(store.readOnly, true);
    await assert.rejects(store.ensureDirectory('new'), status(403));
    await assert.rejects(store.write('new.md', 'Draft', null), status(403));
});

test('Drive creation preserves UTF-8 Markdown and never overwrites an existing name', async () => {
    const api = new DriveServer();
    const store = await api.open();
    const source = card('Новая', 'Многострочный\n  текст.');
    assert.equal(await (await store.write('new.md', source, null)).blob.text(), source);
    await assert.rejects(store.write('new.md', 'Lost edit', null), status(412));
    assert.equal(api.calls.filter(call => call.method === 'POST').length, 1);
    api.afterCreate = file => { api.add('other-creator', file.name, 'workspace', 'Other edit'); };
    await assert.rejects(store.write('race.md', source, null), status(409));
    assert.equal(api.files.get('other-creator')!.content, 'Other edit');
});

test('Drive invalidates authorization on 401 and distinguishes quota errors from permission errors', async () => {
    const api = new DriveServer();
    let unauthorized = 0;
    const client = api.client(() => unauthorized++);
    api.fail = {status: 401, reason: 'authError'};
    await assert.rejects(client.children('workspace'), status(401));
    assert.equal(unauthorized, 1);
    api.fail = {status: 403, reason: 'userRateLimitExceeded'};
    await assert.rejects(client.children('workspace'), status(429));
    api.fail = {status: 403, reason: 'insufficientFilePermissions'};
    await assert.rejects(client.children('workspace'), status(403));
});

test('folder input accepts Drive folder URLs and IDs, rejecting other hosts and file URLs', () => {
    assert.equal(driveFolderId(' folder-id_123 '), 'folder-id_123');
    assert.equal(driveFolderId('https://drive.google.com/drive/u/0/folders/folder-id_123?usp=sharing'), 'folder-id_123');
    for (const value of ['https://other.example/folders/id', 'https://drive.google.com/file/d/id/view', 'http://drive.google.com/drive/folders/id', 'a/b']) {
        assert.throws(() => driveFolderId(value), /ссылку на папку/);
    }
});

test('public Drive opens nested Markdown and card images with API key only and remains read-only despite editable capabilities', async () => {
    const api = new DriveServer();
    api.allowAnonymous = true;
    api.add('move', 'move.md', 'workspace', '- [Шарф](smdn-ref: "use")');
    api.add('things', 'things.md', 'workspace', card('Шарф', 'Тёплый. ![Фото](photo.svg)'));
    api.add('photos', 'Шарф', 'workspace', '', FOLDER);
    api.add('photo', 'photo.svg', 'photos', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml');
    api.add('nested', 'nested', 'workspace', '', FOLDER);
    api.add('note', 'note.md', 'nested', card('Заметка'));
    const store = await DriveFileStore.open(new DriveClient({apiKey: 'public-key'}, api.fetch), 'workspace');
    assert.equal(store.anonymous, true);
    assert.equal(store.readOnly, true);
    const workspace = new Workspace(store);
    const snapshot = await workspace.refresh('move.md');
    assert.deepEqual(snapshot.files, ['move.md', 'nested/note.md', 'things.md']);
    assert.match(snapshot.cards[0]!.inspector!.html, /Тёплый/);
    assert.equal((await store.read('Шарф/photo.svg', {within: 'Шарф'})).blob.type, 'image/svg+xml');
    await assert.rejects(store.read('things.md', {within: 'Шарф'}), status(403));
    const requests = api.calls.length;
    await assert.rejects(store.write('things.md', 'Lost edit', null), status(403));
    assert.equal(api.calls.length, requests);
    api.edit('things', card('Шарф', 'Внешняя правка.'));
    assert.match((await workspace.refresh('move.md')).cards[0]!.inspector!.html, /Внешняя правка/);
    assert.ok(api.calls.every(call => call.method === 'GET' && !call.headers.has('Authorization')));
});

test('public Drive requests omit cookies and Authorization, reject every write method, and do not mutate caller URLs', async () => {
    const api = new DriveServer();
    api.allowAnonymous = true;
    const client = new DriveClient({apiKey: 'public-key'}, api.fetch);
    const url = client.url('files/workspace');
    await client.request(url, {headers: {Authorization: 'Bearer must-not-be-sent'}, credentials: 'include'});
    assert.equal(url.searchParams.has('key'), false);
    const before = api.calls.length;
    for (const method of ['PUT', 'POST', 'PATCH', 'DELETE', 'put']) await assert.rejects(client.request(url, {method}), status(405));
    assert.equal(api.calls.length, before);
    assert.throws(() => new DriveClient({apiKey: ''}), /GOOGLE_API_KEY/);
});

test('anonymous reads with hidden parents verify fresh membership and reject files or ancestor folders moved outside the root', async () => {
    const api = new DriveServer();
    api.allowAnonymous = true;
    api.add('cards', 'cards.md', 'workspace', card('Первая'));
    api.add('nested', 'nested', 'workspace', '', FOLDER);
    api.add('inner', 'cards.md', 'nested', card('Вложенная'));
    const client = new DriveClient({apiKey: 'public-key'}, api.fetch);
    assert.equal((await client.metadata('cards')).file.parents, undefined);
    const store = await DriveFileStore.open(client, 'workspace');
    await store.list('');
    await store.list('nested');
    api.files.get('cards')!.parents = ['elsewhere'];
    await assert.rejects(store.read('cards.md'), status(404));
    api.files.get('nested')!.parents = ['elsewhere'];
    await assert.rejects(store.read('nested/cards.md'), status(404));
    assert.equal(api.calls.filter(call => call.url.searchParams.get('alt') === 'media').length, 0);
});

test('public Drive resource keys survive metadata, pagination and downloads for the referenced resource', async () => {
    const api = new DriveServer();
    api.allowAnonymous = true;
    api.pageSize = 1;
    api.files.get('workspace')!.resourceKey = 'root-key';
    api.requiredKeys.set('workspace', 'root-key');
    api.add('cards', 'cards.md', 'workspace', card('Первая')).resourceKey = 'file-key';
    api.requiredKeys.set('cards', 'file-key');
    api.add('second', 'second.md', 'workspace', card('Вторая'));
    const client = new DriveClient({apiKey: 'public-key'}, api.fetch);
    await assert.rejects(DriveFileStore.open(client, 'workspace'), status(404));
    client.setResourceKey('workspace', 'root-key');
    const store = await DriveFileStore.open(client, 'workspace');
    const snapshot = await new Workspace(store).refresh('cards.md');
    assert.equal(snapshot.cards[0]!.name, 'Первая');
    assert.ok(api.calls.some(call => call.url.searchParams.has('pageToken') && call.headers.get('X-Goog-Drive-Resource-Keys') === 'workspace/root-key'));
    assert.ok(api.calls.some(call => call.url.searchParams.get('alt') === 'media' && call.headers.get('X-Goog-Drive-Resource-Keys') === 'cards/file-key'));
    assert.throws(() => client.setResourceKey('workspace', 'bad\r\nheader'));
    assert.deepEqual(driveFolderLocation('https://drive.google.com/drive/folders/folder-id?resourcekey=folder-key'), {id: 'folder-id', resourceKey: 'folder-key'});
    assert.throws(() => driveFolderLocation('https://drive.google.com/drive/folders/folder-id?resourcekey=bad%0Akey'));
});

test('anonymous access errors never expire an OAuth session and quotas stay distinguishable', async () => {
    const api = new DriveServer();
    api.allowAnonymous = true;
    let unauthorized = 0;
    const client = new DriveClient({apiKey: 'public-key'}, api.fetch, () => unauthorized++);
    api.fail = {status: 401, reason: 'authError'};
    await assert.rejects(client.metadata('workspace'), error => {
        assert.ok(error instanceof StorageError);
        assert.equal(error.status, 401);
        assert.doesNotMatch(error.message, /Сессия Google истекла/);
        return true;
    });
    assert.equal(unauthorized, 0);
    api.fail = {status: 403, reason: 'dailyLimitExceeded'};
    await assert.rejects(client.metadata('workspace'), status(429));
});
