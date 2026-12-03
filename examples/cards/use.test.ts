import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parseCardDocument, readDocument} from './cards.js';
import {cardUrl} from './address.js';
import {startServer} from './server.js';
import {HttpFileStore} from './storage.js';
import {Workspace} from './workspace.js';

test('use displays distinct occurrences with the original inspector and leaves the authored Markdown intact', () => {
    const source = `- [Жилетка](smdn: "name")

  Можно стирать с **трикотажными рубашками**.

- Упаковать [Жилетку](smdn-ref:Жилетка "smdn:use") в коробку.

  Местная заметка.

- [Жилетка](smdn-ref: "use")
`;
    const parsed = parseCardDocument(source, 'clothes.md');
    assert.deepEqual(parsed.names, ['Жилетка']);
    const result = readDocument(source, 'clothes.md');
    const [original, first, second] = result.cards;
    assert.equal(result.cards.length, 3);
    assert.ok(!original!.use);
    assert.equal(first!.use!.target, 'Жилетка');
    assert.equal(second!.use!.target, 'Жилетка');
    assert.equal(new Set(result.cards.map(card => card.id)).size, 3);
    for (const use of [first!, second!]) {
        assert.equal(use.inspector!.html, original!.html);
        assert.equal(use.inspector!.text, original!.text);
        assert.equal(use.url, original!.url);
        assert.ok(result.html.includes(`data-card-id="${use.id}"`));
        assert.doesNotMatch(use.html, /Можно стирать/);
    }
    assert.match(first!.html, /Упаковать.*Жилетку.*в коробку/);
    assert.match(first!.html, /Местная заметка/);
    assert.match(first!.inspector!.html, /<strong>трикотажными рубашками<\/strong>/);
    assert.equal(result.html.match(/Можно стирать/g)!.length, 1);
    assert.equal(first!.line, 5);
});

test('use is an item property in its initial paragraph; other references and late use links remain ordinary links', () => {
    const result = readDocument(`- [Цель](smdn: "name")
- [Цель](smdn-ref: "связано-с")
- Просто пункт.

  [Цель](smdn-ref: "use")

## [Цель](smdn-ref: "use")

- Дочерний пункт без use.
`);
    assert.deepEqual(result.cards.map(card => card.name), ['Цель']);
    assert.throws(() => readDocument('- [A](smdn-ref: "use") [B](smdn-ref: "use")'), /Повтор/);
    const missing = readDocument('- [Нет цели](smdn-ref: "use")');
    assert.equal(missing.cards.length, 1);
    assert.match(missing.cards[0]!.use!.error!, /не найдена/);
    assert.equal(missing.cards[0]!.inspector, undefined);
    assert.match(missing.html, /data-card-id="card-use-1"/);
});

test('sibling use inspectors include the original body and links, refresh on body edits and resolve in editor previews', {timeout: 8000}, async () => {
    const root = await mkdtemp(join(tmpdir(), 'smdn-use-'));
    const source = '# Переезд\n\n- [Жилетка](smdn-ref: "use")\n- [Жилетка](smdn-ref: "use")\n';
    const target = `- [Жилетка](smdn: "name")

  Можно стирать с трикотажными рубашками.

  [Стирка](smdn-ref: "поясняет")

- [Стирка](smdn: "name")

  [Жилетка](smdn-ref: "связано-с")
`;
    await writeFile(join(root, 'move.md'), source);
    await writeFile(join(root, 'clothes.md'), target);
    const app = await startServer(root, 0);
    const workspace = new Workspace(new HttpFileStore(new URL('/files/', app.url)));
    const get = () => workspace.refresh('move.md');
    try {
        const initial = await get();
        assert.equal(initial.error, undefined);
        assert.equal(initial.cards.length, 2);
        assert.equal(new Set(initial.cards.map(card => card.id)).size, 2);
        assert.doesNotMatch(initial.documentHtml, /Можно стирать/);
        for (const card of initial.cards) {
            assert.equal(card.inspector!.name, 'Жилетка');
            assert.match(card.inspector!.html, /Можно стирать/);
            assert.equal(card.url, cardUrl('clothes.md', 'Жилетка'));
            assert.equal(card.inspector!.relations[0]!.targetUrl, cardUrl('clothes.md', 'Стирка'));
            assert.equal(card.inspector!.incoming[0]!.target, 'Стирка');
            assert.equal(card.inspector!.incoming[0]!.targetUrl, cardUrl('clothes.md', 'Стирка'));
        }
        await writeFile(join(root, 'clothes.md'), target.replace('Можно стирать', 'Стирать бережно'));
        const updated = await get();
        assert.equal(updated.sourceRevision, initial.sourceRevision);
        assert.equal(updated.documentHtml, initial.documentHtml);
        assert.match(updated.cards[0]!.inspector!.html, /Стирать бережно/);

        const draft = workspace.preview('move.md', '- [Стирка](smdn-ref: "use")');
        assert.equal(draft.cards[0]!.inspector!.name, 'Стирка');
        assert.ok(draft.cards[0]!.inspector!.relations[0]!.targetUrl!.startsWith('/clothes.md#'));
        assert.equal(await readFile(join(root, 'move.md'), 'utf8'), source);

        await rm(join(root, 'clothes.md'));
        const missing = await get();
        assert.equal(missing.cards.length, 2);
        assert.equal(missing.cards[0]!.inspector, undefined);
        assert.match(missing.cards[0]!.use!.error!, /не найдена/);
        await writeFile(join(root, 'clothes.md'), target);
        assert.match((await get()).cards[0]!.inspector!.html, /Можно стирать/);
    } finally {
        await app.close();
        await rm(root, {recursive: true, force: true});
    }
});
