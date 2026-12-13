import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {zipSync, strToU8} from 'fflate';
import {StorageError, HttpFileStore, type FileStore, type FileResource, type Directory} from '../cards/storage.js';
import {startServer} from '../cards/server.js';
import {archiveName, manifestName, contentVersion, decodeArchive, encodeArchive} from './archive-format.js';
import {buildArchive} from './pack.js';
import {ArchiveFileStore} from './archive-store.js';
import {RentalWorkspace} from './workspace.js';
import {DriveClient, DriveFileStore} from '../cards/drive.js';
import type {LoadProgress} from './progress.js';

const index = '# Подборка\n\n- [Квартира](smdn-ref:listings/123.md#123 "use")\n';
const card = (price = 100) => `- [123](smdn: "id") [${price}](smdn: "price")\n`;
async function zip(files: Record<string, string>) {
    const bytes = Object.fromEntries(Object.entries(files).map(([path, text]) => [path, new TextEncoder().encode(text)]));
    const versions = Object.fromEntries(await Promise.all(Object.entries(bytes).map(async ([path, data]) => [path, await contentVersion(data)])));
    return new Blob([new Uint8Array(encodeArchive(bytes, versions))], {type: 'application/zip'});
}
class MemoryStore implements FileStore {
    files = new Map<string, Blob>(); versions = new Map<string, number>(); reads: string[] = []; lists: string[] = []; writes: string[] = [];
    readOnly = false; rejectZip = false;
    put(path: string, value: string | Blob) {this.files.set(path, typeof value === 'string' ? new Blob([value]) : value); this.versions.set(path, (this.versions.get(path) ?? 0) + 1);}
    async list(path: string): Promise<Directory> {
        this.lists.push(path); const prefix = path ? path + '/' : '', entries = new Map<string, Directory['entries'][number]>();
        for (const p of this.files.keys()) if (p.startsWith(prefix)) {const rest = p.slice(prefix.length), name = rest.split('/')[0]!; entries.set(name, {name, path: prefix + name, kind: rest.includes('/') ? 'directory' : 'file'});}
        return {name: 'Fixture', id: path || 'root', entries: [...entries.values()]};
    }
    async read(path: string): Promise<FileResource> {this.reads.push(path); if (!this.files.has(path)) throw new StorageError(404, 'missing'); return {blob: this.files.get(path)!, version: String(this.versions.get(path))};}
    async write(path: string, content: string, version: string | null) {return this.writeBlob(path, new Blob([content]), version);}
    async writeBlob(path: string, content: Blob, version: string | null) {
        if (this.readOnly) throw new StorageError(405, 'readonly');
        if (path === archiveName && this.rejectZip) throw new StorageError(412, 'ZIP conflict');
        if ((this.versions.has(path) ? String(this.versions.get(path)) : null) !== version) throw new StorageError(412, 'conflict');
        this.writes.push(path); this.put(path, content); return this.read(path);
    }
}
async function fixture() {const source = new MemoryStore(); source.put('index.md', index); source.put('listings/123.md', card()); source.put(archiveName, await zip({'index.md': index, 'listings/123.md': card(), 'zones.geojson': '{}'})); return source;}

test('ZIP loading reads one snapshot, keeps per-file versions, refreshes changed snapshots and leaves photos lazy', async () => {
    const source = await fixture(), store = new ArchiveFileStore(source), workspace = new RentalWorkspace(store);
    source.put('listings/123/images/фото.webp', new Blob([new Uint8Array([0, 255, 31])]));
    const view = await workspace.refresh();
    assert.equal(view.units[0]!.listings[0]!.price, 100);
    assert.deepEqual(source.reads, [archiveName]); assert.deepEqual(source.lists, ['']);
    const old = await store.read('index.md');
    source.put(archiveName, await zip({'index.md': index, 'listings/123.md': card(120), 'zones.geojson': '{}'}));
    const next = await workspace.refresh(); assert.equal(next.units[0]!.listings[0]!.price, 120);
    assert.equal((await store.read('index.md')).version, old.version);
    assert.equal(await (await store.read('zones.geojson')).blob.text(), '{}');
    assert(!source.reads.includes('zones.geojson'));
    assert.deepEqual(new Uint8Array(await (await store.read('listings/123/images/фото.webp', {within: 'listings/123'})).blob.arrayBuffer()), new Uint8Array([0, 255, 31]));
    await assert.rejects(store.read('index.md', {within: 'listings/123'}), {status: 403});
    assert.deepEqual(source.reads.filter(p => p !== archiveName), ['listings/123/images/фото.webp']);
});

test('ZIP edits preserve readable sources, reject stale writes and roll back a source when the ZIP write conflicts', async () => {
    const source = await fixture(), store = new ArchiveFileStore(source); await store.list('');
    const old = await store.read('listings/123.md');
    await store.write('listings/123.md', card(130), old.version);
    assert.equal(await source.files.get('listings/123.md')!.text(), card(130));
    const decoded = await decodeArchive(new Uint8Array(await source.files.get(archiveName)!.arrayBuffer()));
    assert.equal(new TextDecoder().decode(decoded.files['listings/123.md']), card(130));
    await assert.rejects(store.write('listings/123.md', card(140), old.version), {status: 412});
    const current = await store.read('listings/123.md'); source.rejectZip = true;
    await assert.rejects(store.write('listings/123.md', card(150), current.version), {status: 412});
    assert.equal(await source.files.get('listings/123.md')!.text(), card(130));
    source.rejectZip = false; source.put('listings/123.md', card(160));
    await assert.rejects(store.write('listings/123.md', card(170), current.version), {status: 412});
    assert.equal(await source.files.get('listings/123.md')!.text(), card(160));
    source.readOnly = true; assert.equal(store.readOnly, true);
    await assert.rejects(store.write('index.md', '# New', old.version), {status: 405});
});

test('an individually opened chat skips the ZIP until saving, then updates both copies with version checks', async () => {
    const path = 'communications/example/messages.md';
    const text = '# Chat\n\n+ [A:](smdn: "id")\n\n- A:\n\n    Hello\n';
    const source = await fixture();
    source.put(path, text);
    source.put(archiveName, await zip({'index.md': index, 'listings/123.md': card(), [path]: text}));
    const store = new ArchiveFileStore(source), workspace = new RentalWorkspace(store, undefined, store.individualFiles);
    const view = await workspace.refresh(path);
    assert.deepEqual(source.reads, [path]);
    assert.equal(view.kind, 'messages');
    assert(view.files.includes('listings/123.md'));
    assert.match(view.html, /Hello/);
    const next = text.replace('Hello', 'Updated');
    const saved = await workspace.save(path, next, view.sourceRevision);
    assert.equal(saved.source, next);
    assert.deepEqual(source.writes, [path, archiveName]);
    const decoded = await decodeArchive(new Uint8Array(await source.files.get(archiveName)!.arrayBuffer()));
    assert.equal(new TextDecoder().decode(decoded.files[path]), next);
    assert(!source.reads.includes('listings/123.md'));
    await assert.rejects(workspace.save(path, text, view.sourceRevision), {status: 412});
    const direct = await store.individualFiles.read(path);
    const directSaved = await store.individualFiles.write(path, text, direct.version);
    assert.equal(directSaved.version, (await source.read(path)).version);
    await assert.rejects(store.individualFiles.write(path, next, direct.version), {status: 412});
    source.put(path, text.replace('Hello', 'Changed externally'));
    const external = await workspace.refresh();
    assert.match(external.html, /Changed externally/);
    await assert.rejects(workspace.save(path, next, external.sourceRevision), {status: 412});
    assert.deepEqual(source.writes, [path, archiveName, path, archiveName]);
});

test('individual chat browsing is independent of a corrupt ZIP and respects ZIP write support', async () => {
    const path = 'communications/example/messages.md', source = await fixture();
    source.put(path, '# Chat\n\n+ [A:](smdn: "id")\n\n- A:\n\n    Hello\n');
    source.put(archiveName, new Blob(['corrupt']));
    const store = new ArchiveFileStore(source), workspace = new RentalWorkspace(store, undefined, store.individualFiles);
    assert.equal((await workspace.refresh(path)).kind, 'messages');
    assert.deepEqual(source.reads, [path]);
    const noBinaryWrites: FileStore = {list: source.list.bind(source), read: source.read.bind(source), write: source.write.bind(source)};
    const readOnly = new ArchiveFileStore(noBinaryWrites);
    await new RentalWorkspace(readOnly, undefined, readOnly.individualFiles).refresh(path);
    assert.equal(readOnly.readOnly, true);
});

test('bad ZIPs do not fall back to hundreds of files; folders without a ZIP retain the existing file mode', async () => {
    const source = await fixture(), store = new ArchiveFileStore(source); await store.list('');
    source.put(archiveName, new Blob(['corrupt'])); await assert.rejects(store.list(''));
    assert.equal(await (await store.read('listings/123.md')).blob.text(), card());
    const bad = zipSync({'index.md': strToU8(index), [manifestName]: strToU8(JSON.stringify({format: 1, files: {'index.md': 'wrong'}}))});
    await assert.rejects(decodeArchive(bad), /сумма/);
    await assert.rejects(decodeArchive(zipSync({'../escape.md': strToU8('bad')})), /путь/);
    source.files.delete(archiveName); const view = await new RentalWorkspace(store).refresh(); assert.equal(view.units[0]!.id, '123');
});

test('maintenance packs text and configuration deterministically, excludes media, and round-trips HTTP ZIP edits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rentals-zip-'));
    try {
        await mkdir(join(root, 'listings/123/images'), {recursive: true}); await mkdir(join(root, 'legacy'));
        for (const [path, text] of Object.entries({'index.md': index, 'listings/123.md': card(), 'zones.geojson': '{}', '.secret': 'private', 'legacy/old.md': 'old', 'listings/123/images/a.jpg': 'photo'})) await writeFile(join(root, path), text);
        const packed = await buildArchive(root); assert.equal(packed.files, 3); assert.equal((await buildArchive(root)).changed, false);
        const server = await startServer(root, 0, {archiveUploadLimit: 256 * 1024 * 1024});
        try {
            const store = new ArchiveFileStore(new HttpFileStore(new URL('/files/', server.url))); await store.list('');
            const old = await store.read('listings/123.md'); await store.write('listings/123.md', card(175), old.version);
            assert.equal(await readFile(join(root, 'listings/123.md'), 'utf8'), card(175));
            const refreshed = await new RentalWorkspace(new ArchiveFileStore(new HttpFileStore(new URL('/files/', server.url)))).refresh();
            assert.equal(refreshed.units[0]!.listings[0]!.price, 175);
        } finally {await server.close();}
    } finally {await rm(root, {recursive: true, force: true});}
});

test('the Drive adapter loads a ZIP without listing card folders and uploads binary ZIP bytes with If-Match', async () => {
    let bytes = await zip({'index.md': index, 'listings/123.md': card()}), generation = 1;
    const calls: {path: string; method: string; query: string | null}[] = [];
    const folder = {id: 'root', name: 'Private', mimeType: 'application/vnd.google-apps.folder', capabilities: {canEdit: true}};
    const meta = () => ({id: 'snapshot', name: archiveName, mimeType: 'application/zip', parents: ['root'], version: String(generation), size: String(bytes.size)});
    const fetcher: typeof fetch = async (input, init = {}) => {
        const url = new URL(String(input)), method = init.method ?? 'GET';
        assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer test-token');
        calls.push({path: url.pathname, method, query: url.searchParams.get('q')});
        if (method === 'PUT') {
            assert.equal(new Headers(init.headers).get('If-Match'), '"zip-' + generation + '"');
            assert.equal(new Headers(init.headers).get('Content-Type'), 'application/zip');
            assert(init.body instanceof Blob); bytes = init.body; generation++; return Response.json({});
        }
        if (url.searchParams.get('q')) return Response.json({files: [meta(), {id: 'cards', name: 'listings', mimeType: folder.mimeType, parents: ['root']}]});
        if (url.searchParams.get('alt') === 'media') {assert(url.pathname.endsWith('/snapshot')); return new Response(bytes);}
        if (url.pathname.endsWith('/root')) return Response.json({...folder, title: folder.name, version: '1', etag: '"root"'});
        assert(url.pathname.endsWith('/snapshot'));
        return Response.json({...meta(), title: archiveName, parents: [{id: 'root'}], etag: '"zip-' + generation + '"'});
    };
    const drive = await DriveFileStore.open(new DriveClient(() => 'test-token', fetcher), 'root');
    const progress: LoadProgress[] = [];
    const workspace = new RentalWorkspace(new ArchiveFileStore(drive, p => progress.push(p)));
    assert.equal((await workspace.refresh()).units[0]!.listings[0]!.price, 100);
    assert.equal(calls.filter(c => c.query).length, 1);
    assert(progress.some(p => p.phase === 'download' && p.completed === 0 && p.total === bytes.size));
    assert(calls.filter(c => c.query).every(c => c.query?.startsWith("'root' in parents")));
    const current = await drive.read(archiveName), next = await zip({'index.md': index, 'listings/123.md': card(190)});
    await drive.writeBlob(archiveName, next, current.version);
    assert.deepEqual(new Uint8Array(await bytes.arrayBuffer()), new Uint8Array(await next.arrayBuffer()));
    assert.equal((await workspace.refresh()).units[0]!.listings[0]!.price, 190);
});

test('ZIP loading reports verification and document progress, then prepares the selected view', async () => {
    const source = await fixture(), updates: LoadProgress[] = [];
    const report = (progress: LoadProgress) => updates.push(progress);
    const workspace = new RentalWorkspace(new ArchiveFileStore(source, report), report);
    const view = await workspace.refresh();
    assert.equal(view.units[0]!.id, '123');
    assert(updates.some(p => p.phase === 'listing'));
    assert(updates.some(p => p.phase === 'unpack'));
    assert(updates.some(p => p.phase === 'verify' && p.completed === 3 && p.total === 3));
    assert(updates.some(p => p.phase === 'documents' && p.completed === 0 && p.total === 2));
    assert(updates.some(p => p.phase === 'documents' && p.completed === 2 && p.total === 2));
    assert.equal(updates.at(-1)!.phase, 'render');
});

test('editing lazy history leaves the initial archive unchanged', async () => {
    const source = await fixture(), store = new ArchiveFileStore(source);
    source.put('listings/123/history.md', '# История\n');
    await store.list('');
    const before = await source.files.get(archiveName)!.arrayBuffer();
    const history = await store.read('listings/123/history.md');
    await store.write('listings/123/history.md', '# История\n\nУточнение.', history.version);
    assert.deepEqual(source.writes, ['listings/123/history.md']);
    assert.deepEqual(await source.files.get(archiveName)!.arrayBuffer(), before);
});
