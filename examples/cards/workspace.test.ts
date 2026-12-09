import assert from 'node:assert/strict';
import test from 'node:test';
import {Workspace, SaveConflict} from './workspace.js';
import {StorageError, type FileStore, type FileResource} from './storage.js';

// A storage backend with no HTTP or filesystem: the same browser model must
// work with Drive-style opaque versions and directory identities.
class MemoryStore implements FileStore {
    files = new Map<string, {source: string; version: string}>();
    writes = 0;
    sequence = 0;
    offline = false;
    put(path: string, source: string) { this.files.set(path, {source, version: `opaque-${++this.sequence}`}); }
    async list(directory: string) {
        if (this.offline) throw new Error('offline');
        const prefix = directory ? directory + '/' : '';
        const entries = new Map<string, {name: string; path: string; kind: 'file' | 'directory'}>();
        for (const path of this.files.keys()) {
            if (!path.startsWith(prefix)) continue;
            const rest = path.slice(prefix.length);
            const name = rest.split('/')[0]!;
            entries.set(name, {name, path: prefix + name, kind: rest.includes('/') ? 'directory' : 'file'});
        }
        return {name: 'Workspace', id: directory || 'root', entries: [...entries.values()]};
    }
    async read(path: string): Promise<FileResource> {
        if (this.offline) throw new Error('offline');
        const file = this.files.get(path);
        if (!file) throw new StorageError(404, 'not found');
        return {blob: new Blob([file.source], {type: 'text/plain'}), version: file.version};
    }
    async write(path: string, source: string, version: string | null) {
        if (version !== (this.files.get(path)?.version ?? null)) throw new StorageError(412, 'changed');
        this.writes++;
        this.put(path, source);
        return this.read(path);
    }
}
const card = (name: string, text = '') => `- [${name}](smdn: "name")${text ? '\n\n  ' + text : ''}`;

test('browser model keeps the raw source and last valid view independently through invalid edits, deletion and recovery', async () => {
    const store = new MemoryStore();
    const original = card('Первая', 'Текст.').replaceAll('\n', '\r\n');
    store.put('cards.md', original);
    const workspace = new Workspace(store);
    const initial = await workspace.refresh();
    assert.equal(initial.file, 'cards.md');
    assert.equal(initial.source, original);
    assert.equal(initial.revision, initial.sourceRevision);
    const draft = workspace.preview('cards.md', original + '\r\n' + card('Вторая'));
    assert.equal(draft.cards.length, 2);
    assert.equal(store.writes, 0);
    assert.equal(workspace.snapshot('cards.md').documentHtml, initial.documentHtml);
    assert.throws(() => workspace.preview('cards.md', original + '\n' + card('Первая')), /повторное имя/);
    const invalid = await workspace.save('cards.md', original + '\n' + card('Первая'), initial.sourceRevision);
    assert.match(invalid.error!, /повторное имя/);
    assert.equal(invalid.revision, initial.revision);
    assert.equal(invalid.documentHtml, initial.documentHtml);
    assert.notEqual(invalid.sourceRevision, initial.sourceRevision);
    store.files.delete('cards.md');
    const removed = await workspace.refresh('cards.md');
    assert.equal(removed.source, null);
    assert.equal(removed.sourceRevision, null);
    assert.equal(removed.documentHtml, initial.documentHtml);
    store.put('cards.md', original + '\n' + card('Вторая'));
    const recovered = await workspace.refresh('cards.md');
    assert.equal(recovered.error, undefined);
    assert.equal(recovered.cards.length, 2);
    store.offline = true;
    await assert.rejects(workspace.refresh('cards.md'), /offline/);
    assert.deepEqual(workspace.snapshot('cards.md'), recovered);
});

test('sibling edits and invalid targets refresh use inspectors; drafts replace the current disk index without writes', async () => {
    const store = new MemoryStore();
    const source = '- [Жилетка](smdn-ref: "use")';
    store.put('notes/move.md', source);
    store.put('notes/clothes.md', card('Жилетка', 'Бережная стирка.'));
    store.put('clothes.md', card('Жилетка'));
    store.put('notes/sub/clothes.md', card('Жилетка'));
    const workspace = new Workspace(store);
    const initial = await workspace.refresh('notes/move.md');
    assert.match(initial.cards[0]!.inspector!.html, /Бережная стирка/);
    assert.equal(initial.cards[0]!.inspector!.url, '/notes/clothes.md#' + encodeURI('Жилетка'));
    store.put('notes/clothes.md', card('Жилетка', 'Другой текст.'));
    const updated = await workspace.refresh('notes/move.md');
    assert.equal(updated.sourceRevision, initial.sourceRevision);
    assert.equal(updated.documentHtml, initial.documentHtml);
    assert.match(updated.cards[0]!.inspector!.html, /Другой текст/);
    store.put('notes/duplicate.md', card('Жилетка'));
    assert.match((await workspace.refresh('notes/move.md')).cards[0]!.use!.error!, /Неоднозначная/);
    store.files.delete('notes/duplicate.md');
    store.put('notes/clothes.md', card('Жилетка') + '\n' + card('Жилетка'));
    const missing = await workspace.refresh('notes/move.md');
    assert.match(missing.cards[0]!.use!.error!, /не найдена/);
    assert.equal(missing.cards[0]!.inspector, undefined);
    assert.match(workspace.snapshot('notes/clothes.md').error!, /повторное имя/);
    store.put('notes/clothes.md', card('Жилетка'));
    await workspace.refresh('notes/move.md');
    const draft = workspace.preview('notes/move.md', card('Жилетка') + '\n' + source);
    assert.match(draft.cards[1]!.use!.error!, /Неоднозначная/);
    assert.equal(store.writes, 0);
    assert.equal(workspace.snapshot('notes/move.md').source, source);
});

test('arbitrary properties survive editor previews and saves and refresh sibling use inspectors', async () => {
    const store = new MemoryStore();
    const source = '- [6863412](smdn: "name") [1300](smdn: "price") [ждём ответа][status]\n\n[status]: smdn: "status"\n';
    const selection = '- [6863412](smdn-ref: "use")\n\n  Моя заметка.\n';
    store.put('archive.md', source);
    store.put('selection.md', selection);
    const workspace = new Workspace(store);
    const initial = await workspace.refresh('selection.md');
    assert.equal(initial.cards[0]!.use!.error, undefined);
    assert.match(initial.cards[0]!.inspector!.html, /data-property="price">1300<\/span>/);
    const updated = source.replace('1300', '1250');
    const draft = workspace.preview('archive.md', updated);
    assert.match(draft.cards[0]!.html, /data-property="price">1250<\/span>/);
    assert.equal(store.writes, 0);
    const saved = await workspace.save('archive.md', updated, workspace.snapshot('archive.md').sourceRevision);
    assert.equal(saved.error, undefined);
    assert.equal(store.files.get('archive.md')!.source, updated);
    const refreshed = workspace.snapshot('selection.md');
    assert.equal(refreshed.source, selection);
    assert.match(refreshed.cards[0]!.inspector!.html, /data-property="price">1250<\/span>/);
    assert.match(refreshed.cards[0]!.inspector!.html, /data-property="status">ждём ответа<\/span>/);
    assert.match(refreshed.documentHtml, /Моя заметка/);
});

test('two browser models cannot overwrite stale files and a new Markdown file can be created with a null version', async () => {
    const store = new MemoryStore();
    store.put('cards.md', card('Первая'));
    const first = new Workspace(store);
    const second = new Workspace(store);
    const a = await first.refresh();
    const b = await second.refresh();
    const saved = await first.save('cards.md', card('Изменена'), a.sourceRevision);
    await assert.rejects(second.save('cards.md', card('Потерянная правка'), b.sourceRevision), (error: unknown) => {
        assert.ok(error instanceof SaveConflict);
        assert.equal(error.snapshot.sourceRevision, saved.sourceRevision);
        assert.equal(error.snapshot.cards[0]!.name, 'Изменена');
        return true;
    });
    assert.equal(store.writes, 1);
    const missing = await second.refresh('new.md');
    assert.equal(missing.sourceRevision, null);
    const created = await second.save('new.md', card('Новая'), null);
    assert.equal(created.cards[0]!.name, 'Новая');
    assert.ok(created.files.includes('new.md'));
    assert.equal((await second.refresh('cards.md')).cards[0]!.name, 'Изменена');
});

test('explicit use and relations across directories refresh after target edits, renames and deletion', async () => {
    const store = new MemoryStore();
    store.put('notes/move.md', '- [Открыть сумку](smdn-ref:../items/bags.md#Сумка "smdn:use")');
    store.put('items/bags.md', card('Сумка', 'Первое описание.'));
    const workspace = new Workspace(store);
    const initial = await workspace.refresh('notes/move.md');
    assert.match(initial.cards[0]!.inspector!.html, /Первое описание/);
    store.put('items/bags.md', card('Сумка', 'Обновлённое описание.'));
    const updated = await workspace.refresh('notes/move.md');
    assert.equal(updated.sourceRevision, initial.sourceRevision);
    assert.match(updated.cards[0]!.inspector!.html, /Обновлённое описание/);
    store.put('items/bags.md', card('Другая сумка'));
    assert.match((await workspace.refresh('notes/move.md')).cards[0]!.use!.error!, /не найдена/);
    store.put('items/bags.md', card('Сумка'));
    assert.ok((await workspace.refresh('notes/move.md')).cards[0]!.inspector);
    store.files.delete('items/bags.md');
    assert.equal((await workspace.refresh('notes/move.md')).cards[0]!.inspector, undefined);
});
