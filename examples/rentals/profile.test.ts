import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildCatalogue, parseRental, value} from './model.js';
import {price, cardProperties, importantNotes} from './profile.js';
import {buildArchive} from './pack.js';
import {decodeArchive} from './archive-format.js';
import {RentalWorkspace} from './workspace.js';
import {type FileEntry, type FileStore, StorageError} from '../cards/storage.js';

const sourceCard = parseRental('# Example\n\n[Сайт](https://example.org)\n', 'sources/example/index.md', {render: false});
const text = (summary = '', body = '', comments = '') => `# Квартира\n\n[Example](../../sources/example/index.md "smdn:source"). [active](smdn: "status").\n\n${summary}\n\n### [Объявление](https://example.org/1 "smdn:url")\n\n[EUR 1800 per month](smdn: "price"). [2](smdn: "bedrooms").\n\n${body}\n\n### Comments\n\n${comments}\n`;
const card = (id: string, summary = '', body = '', comments = '') => parseRental(text(summary, body, comments), `listings/${id}/index.md`, {render: false});
test('only explicit verdicts and current actions appear above the chat, not research or call histories', () => {
    const rental = card('one', '[viewed](smdn: "object-status") — Совпадает с другой публикацией по кухне и дивану.\n\n[Удушающий запах, как в Danaos2. Газовая плита.](smdn: "verdict")\n\n[Просмотр предложен на 14.12 в 14:00, утром перезвонить.](smdn: "next-action")', '[Рекламное обещание](smdn: "verdict")', '[Позвонил владельцу, вчера он был готов показать, затем не смог.](smdn: "user-comment").\n\n[Фасад совпадает с другим объявлением](smdn: "comment").');
    assert.deepEqual(importantNotes(cardProperties(rental)), [
        {text: 'Удушающий запах, как в Danaos2. Газовая плита.'},
        {text: 'Просмотр предложен на 14.12 в 14:00, утром перезвонить.'},
    ]);
    assert.match(rental.commentsSource!, /Позвонил владельцу/);
    assert.equal(rental.hasWorkNotes, true);
});
test('current summary, source content and comments have independent scopes; identity follows layout', () => {
    const r = card('one', '[awaiting_reply](smdn: "object-status")', 'Адрес: [Пафос](smdn: "address"). ![Фото](images/a.webp)', 'В старом сообщении цена [EUR 900](smdn: "price"). [closed](smdn: "status").');
    assert.equal(r.id, 'one');
    assert.equal(value(r, 'status'), 'active');
    assert.equal(value(r, 'price'), 'EUR 1800 per month');
    assert.equal(r.photos[0]!.key, 'listings/one/images/a.webp');
    assert.equal(r.html, '');
    assert.throws(() => card('one', '[zone1](smdn: "section")'), /section/);
    assert.throws(() => card('one', '[EUR 1000](smdn: "price")'), /текст источника/);
    assert.throws(() => card('one', '', '[closed](smdn: "status")'), /summary/);
});
test('direct duplicates retain a closed primary and shared decisions, while publication prices stay separate', () => {
    const a = card('one', '[manual_rejected](smdn: "object-status"). [Просмотр состоялся](smdn: "object-viewed"). [дом](geo:5,5 "smdn:object-location"). [building](smdn: "object-location-precision").');
    a.properties.status = 'closed';
    const b = card('two', '[Основная](../one/index.md "smdn:duplicate")', '[Метка](geo:1,1 "smdn:location")');
    b.properties.price = 'EUR 1700 per month';
    const result = buildCatalogue([a, b, sourceCard]);
    const unit = result.units[0]!;
    assert.deepEqual(result.warnings, []);
    assert.equal(result.units.length, 1);
    assert.equal(unit.primary_listing_id, 'one');
    assert.equal(unit.status!.value, 'manual_rejected');
    assert.equal(unit.viewed, true);
    assert.equal(unit.active, true);
    assert.deepEqual(unit.coordinates, {latitude: 5, longitude: 5});
    assert.equal(unit.publications.find(p => 'id' in p && p.id === 'two')!.price, 1700);
    assert.throws(() => card('two', '[Основа](../one/index.md "smdn:duplicate") [viewed](smdn: "object-status")'), /основной/);
    const c = card('three', '[Цепочка](../two/index.md "smdn:duplicate")');
    assert.match(buildCatalogue([a, b, c, sourceCard]).warnings.join(), /цепочек/);
});
test('short-term classification belongs to the apartment and does not close an active duplicate', () => {
    const primary = parseRental(text('[Краткосрочное](smdn: "object-status")').replace('[active](smdn: "status")', '[closed](smdn: "status")'), 'listings/one/index.md', {render: false});
    const duplicate = card('two', '[Основная](../one/index.md "smdn:duplicate")');
    const catalogue = buildCatalogue([primary, duplicate, sourceCard]);
    assert.deepEqual(catalogue.warnings, []);
    const unit = catalogue.units[0]!;
    assert.equal(unit.primary_listing_id, 'one');
    assert.equal(unit.status!.value, 'short_term');
    assert.equal(unit.filter_status, 'short_term');
    assert.equal(unit.active, true);
    assert.equal(unit.source_inactive, false);
    assert.equal(unit.map_label, 'Краткосрочное');
    assert.notEqual(unit.map_color, buildCatalogue([card('other'), sourceCard]).units[0]!.map_color);
    assert.equal(value(duplicate, 'status'), 'active');
});
test('the apartment keeps its authored name when a linked building is named by its street address', () => {
    const listing = parseRental(text('[Дом](../../buildings/nilea/index.md "smdn:building")', 'Reference: [CY23085](smdn: "reference-number").').replace('# Квартира', '# NILEA COURT VI'), 'listings/nilea-vi/index.md', {render: false});
    const building = parseRental('# 2 AGIOU AMBROSIOU, PAPHOS, 8049\n', 'buildings/nilea/index.md', {render: false});
    const catalogue = buildCatalogue([listing, building, sourceCard]);
    assert.deepEqual(catalogue.warnings, []);
    assert.equal(catalogue.units[0]!.title, 'NILEA COURT VI');
    assert.equal(catalogue.units[0]!.listings[0]!.display_id, 'CY23085');
    assert.equal(catalogue.units[0]!.complex, '2 AGIOU AMBROSIOU, PAPHOS, 8049');
});
test('changing zone geometry changes membership without changing marker appearance; fake pins never select a zone', () => {
    const a = card('one', '[awaiting_reply](smdn: "object-status") [дом](geo:5,5 "smdn:object-location") [building](smdn: "object-location-precision")');
    const zones = {
        features: [{
            properties: {id: 'custom'},
            geometry: {type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]]}
        }]
    };
    const before = buildCatalogue([a, sourceCard], new Date(), {zones}).units[0]!;
    const after = buildCatalogue([a, sourceCard], new Date(), {zones: {features: []}}).units[0]!;
    assert.deepEqual(before.zone_ids, ['custom']);
    assert.deepEqual(after.zone_ids, []);
    assert.equal(before.map_color, after.map_color);
    assert.equal(before.map_label, after.map_label);
    const b = card('two', '[В море](geo:5,5 "smdn:object-fake-location") [rejected](smdn: "location-status")', '[Источник](geo:1,1 "smdn:location")');
    const fake = buildCatalogue([b, sourceCard], new Date(), {zones}).units[0]!;
    assert.equal(fake.location_certainty, 'fake');
    assert.deepEqual(fake.zone_ids, []);
    assert.equal(fake.coordinates, null);
    b.properties['location-status'] = 'unverified';
    const unverified = buildCatalogue([b, sourceCard]).units[0]!;
    assert.equal(unverified.location_certainty, 'unverified');
    assert.deepEqual(unverified.map_coordinates, {latitude: 1, longitude: 1});
});
test('a known district reference cannot turn into a precise apartment or confirmed zone membership', () => {
    const primary = card('one', '[район](geo:5,5 "smdn:object-location") [area](smdn: "object-location-precision") [rejected](smdn: "location-status")', '[Исходная точка](geo:20,20 "smdn:location")');
    const duplicate = card('two', '[Основная](../one/index.md "smdn:duplicate")', '[Другая исходная точка](geo:30,30 "smdn:location")');
    const zones = {features: [{properties: {id: 'inside'}, geometry: {type: 'Polygon', coordinates: [[[0,0],[10,0],[10,10],[0,10],[0,0]]]}}]};
    const result = buildCatalogue([primary, duplicate, sourceCard], new Date(), {zones});
    assert.deepEqual(result.warnings, []);
    const unit = result.units[0]!;
    assert.deepEqual(unit.map_coordinates, {latitude: 5, longitude: 5});
    assert.equal(unit.location_precision, 'area');
    assert.deepEqual(unit.zone_ids, []);
    assert.deepEqual(unit.possible_zone_ids, ['inside']);
    assert.match(unit.map_note, /район/);
    assert.notEqual(unit.map_dash, '');
});
test('price parsing keeps currency, period and minimum-price qualification', () => {
    assert.deepEqual(price('from €1,800 per month'), {amount: 1800, currency: 'EUR', period: 'month', from: true});
    assert.equal(price('$1800'), null);
    assert.equal(price('EUR 1800 USD'), null);
    assert.equal(price('GBP 300 per week')!.period, 'week');
    assert.equal(price('JPY 120000 per month')!.currency, 'JPY');
});

test('appearance uses the earliest publication across closed duplicates, never observation or availability dates', () => {
    const primary = card('one', '[2026-01-01](smdn: "checked-at")', '[2026-12-01T10:00:00+02:00](smdn: "published-at") [2025-01-01](smdn: "available-from")');
    const duplicate = card('two', '[Основная](../one/index.md "smdn:duplicate")', '[2026-11-30T23:45:00-05:00](smdn: "published-at")');
    duplicate.properties.status = 'closed';
    const result = buildCatalogue([primary, duplicate, sourceCard], new Date(), {criteria: {timeZone: 'Asia/Nicosia'}});
    assert.deepEqual(result.warnings, []);
    assert.equal(result.units[0]!.published_at, '2026-11-30T23:45:00-05:00');
    assert.equal(result.units[0]!.time_zone, 'Asia/Nicosia');
    assert.equal(result.units[0]!.primary_listing_id, 'one');
    assert.equal(result.units[0]!.listings.length, 1);
    const dated = card('three', '', '[2026-07-17](smdn: "published-at")');
    assert.equal(buildCatalogue([dated, sourceCard]).units[0]!.published_at, '2026-07-17');
    assert.equal(buildCatalogue([card('unknown', '[2026-01-01](smdn: "checked-at")'), sourceCard]).units[0]!.published_at, undefined);
    assert.throws(() => card('one', '[2026-01-01](smdn: "published-at")'), /текст источника/);
    assert.throws(() => card('one', '', '[yesterday](smdn: "published-at")'), /ISO 8601/);
    assert.throws(() => card('one', '', '[2026-01-01](smdn: "published-at") [2026-02-01](smdn: "published-at")'), /Повторное/);
});

test('source labels show source IDs without persisting the path prefix as listing data', () => {
    const listing = card('website-example-42');
    const unit = buildCatalogue([listing, sourceCard]).units[0]!;
    assert.equal(unit.listings[0]!.display_id, '42');
    assert.equal(value(listing, 'source-id'), '');
    assert.equal(unit.publications[0]!.url, 'https://example.org/1');
});

class MemoryStore implements FileStore {
    files = new Map<string, string>();
    reads: string[] = [];

    async list(directory: string) {
        const prefix = directory ? directory + '/' : '';
        const entries = new Map<string, FileEntry>();
        for (const path of this.files.keys()) {
            if (!path.startsWith(prefix)) continue;
            const rest = path.slice(prefix.length), name = rest.split('/')[0]!;
            entries.set(name, {name, path: prefix + name, kind: rest.includes('/') ? 'directory' : 'file'});
        }
        return {id: directory || 'root', name: 'Test', entries: [...entries.values()]};
    }

    async read(path: string) {
        this.reads.push(path);
        if (!this.files.has(path)) throw new StorageError(404, 'missing');
        return {version: this.files.get(path)!, blob: new Blob([this.files.get(path)!])};
    }

    async write(path: string, content: string) {
        this.files.set(path, content);
        return this.read(path);
    }
}

test('the document renders authored Markdown while the inspector retains every scoped annotation', async () => {
    const source = text('[awaiting_reply](smdn: "object-status"): Важная заметка пользователя.', 'Полный текст объявления. [Кирилл](smdn: "seller") [Uncovered](smdn: "parking")', 'Комментарий. [Дерево](smdn: "floor-material") [closed](smdn: "status")');
    const rental = parseRental(source, 'listings/one/index.md', {render:false});
    const rows = cardProperties(rental);
    assert.equal(rows.find(row=>row.name==='object-status')!.note, 'Важная заметка пользователя.');
    assert.ok(rows.some(row=>row.name==='parking'&&row.value==='Uncovered'&&row.scope==='source'));
    assert.ok(rows.some(row=>row.name==='floor-material'&&row.value==='Дерево'&&row.scope==='comments'));
    assert.deepEqual(rows.filter(row=>row.name==='status').map(row=>[row.value,row.scope]), [['active','summary'],['closed','comments']]);
    assert.equal(value(rental,'status'),'active');
    const store = new MemoryStore();
    store.files.set('index.md','# Главная');
    store.files.set('sources/example/index.md',sourceCard.source);
    store.files.set('listings/one/index.md',source);
    store.files.set('collections/all.md','# Выдача\n\n- [Квартира](../listings/one/index.md "smdn:use")');
    const view = await new RentalWorkspace(store).refresh('collections/all.md');
    assert.deepEqual(view.warnings,[]);
    assert.match(view.cards[0]!.targetHtml!,/Полный текст объявления/);
    assert.match(view.cards[0]!.targetHtml!,/Важная заметка пользователя/);
    assert.doesNotMatch(view.cards[0]!.targetHtml!,/<details|<summary/);
    assert.deepEqual(view.cards[0]!.properties,rows);
});

test('history is fetched only by explicit navigation and is absent from the initial ZIP', async () => {
    const store = new MemoryStore();
    store.files.set('index.md', '# Главная');
    store.files.set('sources/example/index.md', sourceCard.source);
    store.files.set('listings/one/index.md', text());
    store.files.set('listings/one/history.md', '# История\n\nПрежняя цена');
    store.files.set('collections/all.md', '# Выдача\n\n- [Квартира](../listings/one/index.md "smdn:use")');
    const ws = new RentalWorkspace(store);
    const view = await ws.refresh('collections/all.md');
    assert.deepEqual(view.warnings, []);
    assert.equal(view.units.length, 1);
    assert.match(view.units[0]!.body_html!, /История/);
    assert.ok(!store.reads.includes('listings/one/history.md'));
    assert.ok(!view.files.includes('listings/one/history.md'));
    await ws.refresh('listings/one/history.md');
    assert.ok(store.reads.includes('listings/one/history.md'));
    const root = await mkdtemp(join(tmpdir(), 'rentals-schema-'));
    try {
        for (const [file, s] of store.files) {
            await mkdir(join(root, file, '..'), {recursive: true});
            await writeFile(join(root, file), s);
        }
        await buildArchive(root);
        const {readFile} = await import('node:fs/promises');
        const zip = await decodeArchive(await readFile(join(root, 'workspace.zip')));
        assert.ok(!zip.files['listings/one/history.md']);
        assert.ok(zip.files['listings/one/index.md']);
    } finally {
        await rm(root, {recursive: true, force: true});
    }
});

test('a researched floor in Comments affects criteria without adding a source floor', () => {
    const r = card('one', '', 'Заявлен [3rd](smdn: \"reported-floor\").', 'Уточнили этаж: [Ground floor](smdn: "floor").');
    assert.equal(value(r, 'floor'), 'Ground floor');
    assert.equal(r.floorScope, 'object');
    assert.doesNotMatch(r.listingSource!, /smdn: \"floor\"/);
    assert.deepEqual(buildCatalogue([r, sourceCard], new Date(), {criteria: {excludeFloor: ['Ground floor']}}).units[0]!.automatic_reasons, ['ground_floor']);
    assert.throws(() => card('one', '[Ground floor](smdn: "floor")', '', '[1st](smdn: "floor")'), /Повторное/);
});
