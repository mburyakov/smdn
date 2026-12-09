import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, mkdir, writeFile, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startServer} from '../cards/server.js';
import {HttpFileStore, StaticFileStore, StorageError, type FileStore, type FileEntry} from '../cards/storage.js';
import {RentalWorkspace} from './workspace.js';
import {parseDocument} from './documents.js';

const source = '- [123](smdn: "id") [1400](smdn: "price") [zone1](smdn: "section")\n';
const index = '# Моя подборка\n\nТекст перед карточкой.\n\n- [Квартира](smdn-ref:listings/123.md#123 "use")\n\n  Моя заметка.\n';
class MemoryStore implements FileStore {
    files = new Map([['index.md', index], ['listings/123.md', source], ['listings/123/history/old.md', 'Not a catalogue card']]);
    reads: string[] = [];
    lists: string[] = [];
    async list(directory: string) {
        this.lists.push(directory);
        const prefix = directory ? directory+'/' : '', entries = new Map<string, FileEntry>();
        for (const path of this.files.keys()) {
            if (!path.startsWith(prefix)) continue;
            const rest=path.slice(prefix.length), name=rest.split('/')[0]!;
            entries.set(name,{name,path:prefix+name,kind:rest.includes('/')?'directory':'file'});
        }
        return {name:'Workspace',id:directory||'root',entries:[...entries.values()]};
    }
    async read(path: string) {
        this.reads.push(path);
        const content = this.files.get(path);
        if (content === undefined) throw new StorageError(404, 'missing');
        return {version: content, blob: new Blob([content])};
    }
    async write(path: string, content: string, version: string | null) {
        if (version !== this.files.get(path)) throw new StorageError(412, 'changed');
        this.files.set(path, content);
        return this.read(path);
    }
}

test('selected Markdown defines the view, source edits preserve the last valid card and stale writes fail', async () => {
    const store = new MemoryStore(), workspace = new RentalWorkspace(store);
    const initial = await workspace.refresh();
    assert.equal(initial.title,'Моя подборка');
    assert.equal(initial.units[0]!.listings[0]!.price, 1400);
    assert.match(initial.html,/Текст перед карточкой/);
    assert.match(initial.html,/Моя заметка/);
    assert.deepEqual(store.lists, ['', 'listings']);
    assert.ok(!store.reads.includes('listings/123/history/old.md'));
    const original = await workspace.read('listings/123.md');
    const updated = source.replace('1400', '1250');
    const saved = await workspace.save('listings/123.md', updated, original.version);
    assert.equal(saved.file,'index.md');
    assert.equal(saved.units[0]!.listings[0]!.price, 1250);
    assert.notEqual(saved.revision, initial.revision);
    await assert.rejects(workspace.save('listings/123.md', source, original.version), error => error instanceof StorageError && error.status === 412);
    store.files.set('listings/123.md', source.replace('123', 'wrong'));
    const invalid = await workspace.refresh();
    assert.equal(invalid.units[0]!.listings[0]!.price, 1250);
    assert.match(invalid.warnings[0]!, /последняя корректная/);
    store.files.delete('listings/123.md');
    const missing=await workspace.refresh();
    assert.equal(missing.units.length, 0);
    assert.match(missing.cards[0]!.use!.error!,/не найдена/);
});

test('authored order, repeated uses, ordinary links and archived cards are independent of catalogue filters', async () => {
    const store=new MemoryStore();
    store.files.set('listings/456.md','- [456](smdn: "id") [movingdoors](smdn: "section") [2099-01-01](smdn: "available-from") [1](smdn: "order")');
    store.files.set('selections/custom.md','# Произвольный документ\n\n- [Позже](smdn-ref:../listings/456.md#456 "use")\n\nОбычная [ссылка](../listings/123.md).\n\n- [Сейчас](smdn-ref:../listings/123.md#123 "use")\n\n- [Ещё раз](smdn-ref:../listings/456.md#456 "use")\n');
    const view=await new RentalWorkspace(store).refresh('selections/custom.md');
    assert.deepEqual(view.units.map(unit=>unit.id),['456','123','456']);
    assert.equal(view.cards.length,3);
    assert.match(view.html,/Обычная/);
    assert.ok(view.files.includes('selections/custom.md'));
});

test('historical subcards are selectable sparse cards and cannot replace current properties', async () => {
    const store=new MemoryStore();
    store.files.set('listings/123.md',source+'\n  - UPD [update](smdn: "type") [2026-11-01](smdn: "date") [1600](smdn: "price")\n\n    Прежняя цена.\n');
    const view=await new RentalWorkspace(store).refresh('listings/123.md');
    assert.equal(view.cards.length,2);
    assert.equal(view.cards[1]!.historical,true);
    assert.equal(view.cards[1]!.unit,undefined);
    assert.match(view.cards[1]!.html,/1600/);
    assert.equal(view.cards[0]!.unit!.listings[0]!.price,1400);
});

test('the same documents work through the local HTTP filesystem and the published static manifest', async () => {
    const root = await mkdtemp(join(tmpdir(), 'smdn-rentals-'));
    await mkdir(join(root, 'listings'));
    await writeFile(join(root, 'index.md'), index);
    await writeFile(join(root, 'listings/123.md'), source);
    const app = await startServer(root, 0, {assets: fileURLToPath(new URL('./dist/', import.meta.url))});
    try {
        const page = await fetch(app.url);
        assert.match(await page.text(), /Документ и квартиры/);
        const workspace = new RentalWorkspace(new HttpFileStore(new URL('/files/', app.url)));
        assert.equal((await workspace.refresh()).units.length, 1);
        const original = await workspace.read('listings/123.md');
        const updated = source.replace('1400', '1300');
        await workspace.save('listings/123.md', updated, original.version);
        assert.equal(await readFile(join(root, 'listings/123.md'), 'utf8'), updated);
    } finally { await app.close(); await rm(root, {recursive: true, force: true}); }
    const dist = fileURLToPath(new URL('./dist/', import.meta.url));
    const server = await startServer(dist, 0);
    try {
        const staticStore = await StaticFileStore.open(new URL('/files/workspace/', server.url));
        const workspace = new RentalWorkspace(staticStore);
        const home = await workspace.refresh();
        assert.match(home.html,/collections\/zone1\.md/);
        const selection=await workspace.refresh('collections/archive.md');
        assert.equal(selection.units.length, 2);
        assert.equal(selection.warnings.length, 0);
        const snapshot = await staticStore.read('listings/123/index.md');
        await assert.rejects(workspace.save('listings/123/index.md', await snapshot.blob.text(), snapshot.version), /только для чтения/);
        const manifest = JSON.parse(await readFile(join(dist, 'workspace/manifest.json'), 'utf8'));
        assert.ok(Object.keys(manifest.files).every(path => !path.includes('legacy/') && !path.includes('local/')));
    } finally { await server.close(); }
});

test('use inspectors expose the original relations and generic named cards can be used across documents', async()=>{
    const store=new MemoryStore();
    store.files.set('listings/123.md',source+'  [Другой источник](smdn-ref:456 "duplicate")\n');
    store.files.set('listings/456.md','- [456](smdn: "id")\n');
    store.files.set('guide.md','- [Критерий](smdn: "name")\n\n  Текст критерия.\n');
    store.files.set('index.md',index+'\n- [Подсказка](smdn-ref:guide.md#Критерий "use")\n');
    const view=await new RentalWorkspace(store).refresh();
    assert.equal(view.cards[0]!.relations[0]!.type,'duplicate');
    assert.equal(view.cards[0]!.relations[0]!.targetUrl,'/listings/456.md#456');
    assert.equal(view.cards[1]!.use!.error,undefined);
    assert.match(view.cards[1]!.targetHtml!,/Текст критерия/);
});

test('unopened files retain source and card indexes; explicit uses render their target on demand', async () => {
    const store = new MemoryStore(), workspace = new RentalWorkspace(store);
    const notes = '- [Текст](smdn: "name")\n\n  Текст карточки.\n\n' + 'Заметка.\n'.repeat(150_000);
    store.files.set('notes.md', notes);
    const home = await workspace.refresh();
    assert.ok(home.files.includes('notes.md'));
    assert.ok(store.reads.includes('notes.md'));
    assert.deepEqual(home.warnings, []);
    assert.equal(home.units[0]!.listings[0]!.html, '');
    assert.equal((await workspace.read('notes.md')).source, notes);

    store.files.set('index.md', index + '\n- [Из заметок](smdn-ref:notes.md#Текст "use")\n');
    const referenced = await workspace.refresh();
    assert.deepEqual(referenced.warnings, []);
    assert.match(referenced.cards[1]!.targetHtml!, /Текст карточки/);
    store.files.set('notes.md', '- [Текст](smdn: "name")\n\n  Исправленная заметка.\n');
    const fixed = await workspace.refresh();
    assert.deepEqual(fixed.warnings, []);
    assert.match(fixed.cards[1]!.targetHtml!, /Исправленная заметка/);
});

test('a document index contains identities and links without producing HTML or card source copies', () => {
    const source = '- [Guide](smdn: "name")\n\n  Связь [квартира](smdn-ref:listings/123.md#123 "related").\n';
    const index = parseDocument(source, 'guide.md', undefined, {render: false});
    assert.equal(index.html, '');
    assert.equal(index.cards[0]!.html, '');
    assert.equal(index.cards[0]!.text, '');
    assert.equal(index.cards[0]!.identity, 'Guide');
    assert.equal(index.cards[0]!.relations[0]!.target, '123');
    assert.equal(index.source, source);
});

test('a use preview renders only its named card and preserves reference definitions', () => {
    const source = '# Неоткрытый документ\n\n- [Нужная](smdn: "name")\n\n  Текст [ссылка][site].\n\n  - UPD [update](smdn: "type") [2026-11-01](smdn: "date") [Нужная](smdn: "name")\n\n    Прежнее содержимое.\n\n- [Другая](smdn: "name")\n\n  Лишний HTML. [Квартира](smdn-ref:listings/123.md#123 "related")\n\n[site]: https://example.org/\n';
    const preview = parseDocument(source, 'guide.md', undefined, {card: 'Нужная'});
    assert.equal(preview.html, '');
    assert.match(preview.cards[0]!.html, /https:\/\/example.org\//);
    const other = preview.cards.find(card => card.identity === 'Другая')!;
    assert.equal(other.html, '');
    assert.equal(other.text, '');
    assert.equal(other.relations[0]!.target, '123');
    assert.equal(preview.cards.find(card => card.historical)!.html, '');
});

test('backlinks include named cards from unopened document indexes', async () => {
    const store = new MemoryStore();
    store.files.set('guide.md', '- [Критерий](smdn: "name") [Квартира](smdn-ref:listings/123.md#123 "context")\n\n  Текст инструкции.\n');
    const view = await new RentalWorkspace(store).refresh('listings/123.md');
    assert.ok(view.cards[0]!.incoming?.some(link => link.type === 'context' && link.file === 'guide.md' && link.target === 'Критерий'));
});
