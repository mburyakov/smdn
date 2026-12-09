import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {migrateSchema} from './migrate-schema.js';
import {buildCatalogue, parseRental, value} from './model.js';

test('schema migration preserves source facts, primary decisions, all history and media while removing embedded updates from current cards', async () => {
    const base = await mkdtemp(join(tmpdir(), 'rentals-migration-')), root = join(base, 'workspace');
    const original = '- [one](smdn: "id") [Квартира](smdn: "title") [EUR](smdn: "currency") [1700](smdn: "price") [2](smdn: "bedrooms") [awaiting_reply](smdn: "status") [true](smdn: "primary") [Объявление](https://example.org/a "smdn:source") [Example](smdn: "source-label") [2026-10-20T08:30:00Z](smdn: "source-created-at") [Комментарий пользователя](smdn: "comment") [Второе](smdn-ref:two "duplicate")\n\n  ![Фото](images/room.svg)\n\n  - UPD [update](smdn: "type") [2026-11-01](smdn: "date") [9999](smdn: "price")\n\n    Только историческая заметка.\n';
    const second = '- [two](smdn: "id") [Второе](smdn: "title") [EUR](smdn: "currency") [1800](smdn: "price") [2](smdn: "bedrooms") [Объявление](https://example.org/b "smdn:source") [Example](smdn: "source-label")\n';
    try {
        await mkdir(join(root, 'listings/one/images'), {recursive: true});
        await writeFile(join(root, 'listings/one/images/room.svg'), '<svg/>');
        await writeFile(join(root, 'listings/one.md'), original);
        await writeFile(join(root, 'listings/two.md'), second.trimEnd() + ' [Дом](smdn-ref: "location")\n');
        await mkdir(join(root, 'locations'));
        await writeFile(join(root, 'locations/Дом.md'), '- [Дом](smdn: "name") [location](smdn: "type")\n');
        await writeFile(join(root, 'index.md'), '# Архив\n\n[smdn-collections]: smdn:generated\n');
        const result = await migrateSchema(root, join(base, 'backup'));
        assert.equal(result.result.apartments, 1);
        const current = await readFile(join(root, 'listings/one/index.md'), 'utf8'),
            history = await readFile(join(root, 'listings/one/history.md'), 'utf8');
        assert.doesNotMatch(current, /Только историческая заметка|9999|\bUPD\b/);
        assert.match(current, /Комментарий пользователя/);
        assert.ok(history.endsWith(original));
        assert.equal(await readFile(join(root, 'listings/one/images/room.svg'), 'utf8'), '<svg/>');
        const one = parseRental(current, 'listings/one/index.md'),
            two = parseRental(await readFile(join(root, 'listings/two/index.md'), 'utf8'), 'listings/two/index.md'),
            source = parseRental(await readFile(join(root, 'sources/example/index.md'), 'utf8'), 'sources/example/index.md');
        assert.equal(value(two, 'duplicate'), 'one');
        assert.equal(value(one, 'published-at'), '2026-10-20T08:30:00Z');
        const building = parseRental(await readFile(join(root, 'buildings/Дом/index.md'), 'utf8'), 'buildings/Дом/index.md');
        assert.equal(value(one, 'building'), 'Дом');
        assert.equal(value(two, 'building'), '');
        const cat = buildCatalogue([one, two, source, building]);
        assert.deepEqual(cat.warnings, []);
        assert.equal(cat.units[0]!.status!.value, 'awaiting_reply');
        assert.deepEqual(cat.units[0]!.listings.map(l => l.price), [1700, 1800]);
    } finally {
        await rm(base, {recursive: true, force: true});
    }
});
