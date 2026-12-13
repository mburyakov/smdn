import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {renderMessagesFile, correspondenceReferences, conversationSummary} from './conversations.js';
import {parseMessages, formatMessages} from '../cards/messages.js';
import {parseDocument} from './documents.js';
import {RentalWorkspace} from './workspace.js';
import {StorageError, type FileEntry, type FileStore} from '../cards/storage.js';

const file = 'communications/whatsapp-example/messages.md';
const sample = () => readFile(new URL('./workspaces/sample/' + file, import.meta.url), 'utf8');

test('a MESSAGES file renders saved translations as streams and escapes plain message text', async () => {
    const source = await sample(), conversation = parseMessages(source);
    conversation.messages[0]!.streams[0]!.body = '<script>alert(1)</script> [x](smdn: "bad name")';
    const html = renderMessagesFile(formatMessages(conversation), file);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script|translate\.google/);
    assert.match(html, /Пришлите, пожалуйста, план квартиры/);
    assert.equal((html.match(/class="message-entry/g) || []).length, 2);
    assert.equal((html.match(/class="message-stream"/g) || []).length, 4);
    assert.match(html, /data-media-path="communications\/whatsapp-example\/images\/avatar.svg"/);
    assert.deepEqual(conversationSummary(conversation, file), {file, label: conversation.title, messages: 2, translated: 2});
});

test('only explicit local MESSAGES correspondence links are embedded, without loading legacy JSON', () => {
    const source = '[Чат](../../communications/whatsapp-example/messages.md "smdn:correspondence") ' +
        '[Повтор](../../communications/whatsapp-example/messages.md "smdn:correspondence") ' +
        '[JSON](../../communications/old/chat.json "smdn:correspondence") ' +
        '[WhatsApp](https://wa.me/15550000123 "smdn:correspondence")';
    assert.equal(correspondenceReferences(source, 'listings/one/index.md').length, 1);
    assert.throws(() => correspondenceReferences('[x](../../../outside/messages.md "smdn:correspondence")', 'listings/one/index.md'), /пределами/);
});

class MemoryStore implements FileStore {
    files = new Map<string, string>();
    reads: string[] = [];
    async list(directory: string) {
        const prefix = directory ? directory + '/' : '', entries = new Map<string, FileEntry>();
        for (const path of this.files.keys()) {
            if (!path.startsWith(prefix)) continue;
            const rest = path.slice(prefix.length), name = rest.split('/')[0]!;
            entries.set(name, {name, path: prefix + name, kind: rest.includes('/') ? 'directory' : 'file'});
        }
        return {name: 'Workspace', id: directory || 'root', entries: [...entries.values()]};
    }
    async read(path: string) {
        this.reads.push(path);
        const text = this.files.get(path);
        if (text === undefined) throw new StorageError(404, 'missing');
        return {version: text, blob: new Blob([text])};
    }
    async write(path: string, text: string) {this.files.set(path, text); return this.read(path);}
}

test('apartment links expose lazy conversation summaries; opening a chat does not create rental cards', async () => {
    const source = await sample(), store = new MemoryStore();
    store.files.set('index.md', '# Главная');
    store.files.set('sources/example/index.md', '# Example');
    store.files.set('listings/one/index.md', '# Квартира\n\n[Без решения](smdn: "object-status"). [Объявление актуально](smdn: "status") на [Example](../../sources/example/index.md "smdn:source").\n\n### [Объявление](https://example.org/1 "smdn:url")\n\n[EUR 1400 per month](smdn: "price")\n\n### Comments\n\n[WhatsApp](../../communications/whatsapp-example/messages.md "smdn:correspondence").\n');
    store.files.set('collections/all.md', '# Подборка\n\n- [Квартира](../listings/one/index.md "smdn:use")');
    store.files.set(file, source);
    store.files.set('communications/whatsapp-example/images/avatar.svg', '<svg/>');
    const workspace = new RentalWorkspace(store), selection = await workspace.refresh('collections/all.md');
    assert.deepEqual(selection.warnings, []);
    assert.equal(selection.units.length, 1);
    assert.equal(selection.units[0]!.message_files?.[0]!.messages, 2);
    assert.equal(selection.units[0]!.message_files?.[0]!.translated, 2);
    assert.doesNotMatch(selection.html, /Could you send/);
    assert.equal(store.reads.includes('communications/whatsapp-example/images/avatar.svg'), false);
    const view = await workspace.refresh(file);
    assert.equal(view.kind, 'messages');
    assert.deepEqual(view.cards, []);
    assert.deepEqual(view.units, []);
    assert.match(view.html, /Пришлите, пожалуйста/);
    const index = parseDocument(source, file, undefined, {render: false});
    assert.equal(index.html, '');
    assert.equal(index.conversation?.messages.length, 2);
});
