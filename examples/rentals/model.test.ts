import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {buildCatalogue, parseRental, availabilityWindow, value} from './model.js';

const card = (id: string, fields = '', body = '') => parseRental(`- [${id}](smdn: "id") ${fields}\n\n${body.split('\n').map(line => '  ' + line).join('\n')}`, `listings/${id}.md`);

test('indexing a rental preserves properties, photos, history and relations without rendering HTML', () => {
    const source = '- [123](smdn: "id") [1400](smdn: "price") [Второе](smdn-ref:456 "duplicate")\n\n  ![Фото](images/room.webp)\n\n  - UPD [update](smdn: "type") [2026-11-01](smdn: "date") [1500](smdn: "price")\n';
    const full = parseRental(source, 'listings/123.md');
    const index = parseRental(source, 'listings/123.md', {render: false});
    assert.equal(index.html, ''); assert.equal(index.descriptionHtml, '');
    assert.deepEqual(index.properties, full.properties);
    assert.deepEqual(index.photos, full.photos);
    assert.deepEqual(index.updates, full.updates);
    assert.deepEqual(index.relations, full.relations);
    assert.ok(full.html);
});

test('rental identity is id, while name and custom properties remain ordinary repeatable properties', () => {
    const rental = card('123', '[Название](smdn: "name") [Другое](smdn: "name") [1400](smdn: "price") [море](smdn: "tag") [юг](smdn: "tag")');
    assert.equal(rental.id, '123');
    assert.deepEqual(rental.properties.name, ['Название', 'Другое']);
    assert.deepEqual(rental.properties.tag, ['море', 'юг']);
    assert.equal(rental.properties.price, 1400);
    assert.match(rental.html, /data-property="name"/);
    assert.throws(() => parseRental('- [wrong](smdn: "id")', 'listings/123.md'), /не совпадает/);
    assert.throws(() => card('123', '[другой](smdn: "id")'), /Повтор/);
    assert.throws(() => card('123', '[NaN](smdn: "price")'), /price/);
    assert.throws(() => card('123', '[неизвестный](smdn: "status")'), /status/);
    assert.throws(() => card('123', '', '- Вложенный пункт'), /обновлением/);
});

test('update subcards validate sparse properties without changing current values, grouping or the photo gallery', () => {
    const rental = card('123', '[1400](smdn: "price") [viewed](smdn: "status")', [
        '![Текущее фото](images/current.webp)', '',
        '- UPD [update](smdn: "type") [2026-11-01](smdn: "date") [1500](smdn: "price")', '',
        '  Цена была выше. ![Прежнее фото](images/old.webp)', '',
        '- UPD [update](smdn: "type") [2026-11-02](smdn: "date") [none](smdn: "status") [Старая связь](smdn-ref:456 "duplicate")',
    ].join('\n'));
    assert.equal(rental.properties.price, 1400);
    assert.equal(rental.updates.length, 2);
    assert.equal(rental.updates[0]!.properties.price, 1500);
    assert.equal(rental.photos.length, 1);
    assert.equal(rental.relations.length, 0);
    assert.match(rental.descriptionHtml, /Прежнее фото/);
    const catalogue = buildCatalogue([rental, card('456')]);
    assert.equal(catalogue.units.length, 2);
    assert.equal(catalogue.units[0]!.viewed, true);
    assert.deepEqual(catalogue.warnings, []);
    assert.throws(() => card('123', '', '- UPD [update](smdn: "type") [bad](smdn: "date")'), /date/);
    assert.throws(() => card('123', '', '- UPD [update](smdn: "type") [2026-11-01](smdn: "date") [-1](smdn: "price")'), /price/);
    assert.throws(() => parseRental('- [123](smdn: "id")\n\n- [456](smdn: "id")', 'listings/123.md'), /корневая/);
});

test('explicit REF uses an independent caption; confirmed duplicate cycles group once without merging source data', () => {
    const a = card('123', '[1400](smdn: "price") [ждём ответа](smdn: "comment") [Второе объявление](smdn-ref:agency-42 "duplicate")');
    const b = card('agency-42', '[1500](smdn: "price") [Исходное объявление](smdn-ref:123 "smdn:duplicate")');
    const c = card('789', '[Возможно та же квартира](smdn-ref:123 "possible-duplicate")');
    const catalogue = buildCatalogue([a, b, c]);
    assert.equal(catalogue.units.length, 2);
    const group = catalogue.units.find(unit => unit.all_listing_ids.includes('agency-42'))!;
    assert.deepEqual(group.all_listing_ids, ['123', 'agency-42']);
    assert.deepEqual(group.listings.map(listing => listing.price), [1400, 1500]);
    assert.deepEqual(group.comments, ['ждём ответа']);
    assert.deepEqual(catalogue.warnings, []);
    assert.equal(a.relations[0]!.target, 'agency-42');
    assert.equal(a.relations[0]!.label, 'Второе объявление');
    assert.match(a.html, /Второе объявление/);
    assert.equal(buildCatalogue([a]).units.length, 1);
    assert.match(buildCatalogue([a]).warnings[0]!, /agency-42/);
});

test('a live duplicate keeps a group available; user rejection persists and viewing offers do not set a confirmed appointment', () => {
    const a = card('123', '[inactive](smdn: "screening") [Второе](smdn-ref:456 "duplicate")');
    const b = card('456', '[candidate](smdn: "screening") [Завтра в 12](smdn: "viewing-seller")');
    const initial = buildCatalogue([a, b]).units[0]!;
    assert.equal(initial.active, true);
    assert.equal(initial.status, null);
    assert.equal(initial.viewing_negotiation!.seller, 'Завтра в 12');
    const rejected = card('123', '[not_interested](smdn: "status") [true](smdn: "viewed") [Шум](smdn: "status-reason") [Второе](smdn-ref:456 "duplicate")');
    const group = buildCatalogue([rejected, b]).units[0]!;
    assert.equal(group.active, false);
    assert.equal(group.viewed, true);
    assert.equal(group.filter_status, 'not_interested');
    assert.equal(group.listings.length, 2);
});

test('location properties and photo paths remain independent of listing captions', () => {
    const location = parseRental('- [Дом](smdn: "name") [Дом](smdn: "complex") [zone2](smdn: "section")', 'locations/Дом.md');
    const listing = card('123', '[Место](smdn-ref:Дом "location")', '![Кухня](images/001.webp)');
    const result = buildCatalogue([location, listing]);
    assert.equal(result.units[0]!.title, 'Дом');
    assert.equal(result.units[0]!.section, 'zone2');
    assert.equal(result.units[0]!.photos[0]!.url, '/listings/123/images/001.webp');
    assert.match(listing.html, /data-media-root="listings\/123"/);
    assert.throws(() => card('123', '', '![Фото](../outside.jpg)'), /Фото/);
    assert.match(buildCatalogue([card('123', '[Другое](smdn-ref:456 "location")'), card('456')]).warnings[0]!, /локацией/);
    assert.throws(() => parseRental('- [Дом](smdn: "id")', 'locations/Дом.md'), /name/);
    assert.throws(() => parseRental('- [Иначе](smdn: "name")', 'locations/Дом.md'), /не совпадает/);
    assert.equal(buildCatalogue([location, card('Дом')]).warnings.length, 0);
});

test('calendar windows accept a data-supplied time zone; providers do not change runtime visibility', () => {
    assert.deepEqual(availabilityWindow(new Date('2026-12-31T12:00:00Z'), 'Asia/Nicosia', 2), {today: '2026-12-31', through: '2027-02-28'});
    assert.deepEqual(availabilityWindow(new Date('2026-12-31T23:30:00Z'), 'Asia/Tokyo', 1), {today: '2027-01-01', through: '2027-02-01'});
    const rentals = [card('a', '[movingdoors](smdn: "section") [2027-03-01](smdn: "available-from")'), card('b', '[movingdoors](smdn: "section") [2027-01-03](smdn: "available-from")')];
    assert.deepEqual(buildCatalogue(rentals, new Date('2026-12-31T12:00:00Z')).units.map(unit => unit.id), ['a', 'b']);
});

test('a listing inherits the location point and can refine it explicitly, with a warning for distant points', () => {
    const location = parseRental('- [Дом](smdn: "name") [34.78](smdn: "latitude") [32.4](smdn: "longitude")', 'locations/Дом.md');
    const listing = card('123', '[Дом](smdn-ref: "location")');
    const inherited = buildCatalogue([location, listing]);
    assert.deepEqual(inherited.units[0]!.coordinates, {latitude: 34.78, longitude: 32.4});
    assert.deepEqual(inherited.warnings, []);
    const refinement = card('123', '[Дом](smdn-ref: "location") [34.7801](smdn: "latitude") [32.4001](smdn: "longitude")');
    const nearby = buildCatalogue([location, refinement]);
    assert.deepEqual(nearby.units[0]!.coordinates, {latitude: 34.7801, longitude: 32.4001});
    assert.deepEqual(nearby.warnings, []);
    const far = card('123', '[Дом](smdn-ref: "location") [35](smdn: "latitude") [33](smdn: "longitude")');
    assert.match(buildCatalogue([location, far]).warnings[0]!, /геометка квартиры удалена/);
    assert.throws(() => card('123', '[34.78](smdn: "latitude")'), /и latitude, и longitude/);
});

test('exclusions never overwrite the authored section or appearance', () => {
    const rentals = [card('a', '[zone1](smdn: "section") [geography](smdn: "exclusion")'), card('b', '[zone1](smdn: "section") [2](smdn: "order")'), card('c', '[zone1](smdn: "section") [1](smdn: "order")')];
    const catalogue = buildCatalogue(rentals);
    assert.equal(catalogue.units.find(unit => unit.id === 'a')!.section, 'zone1');
    assert.deepEqual(catalogue.units.map(unit => unit.id), ['c', 'b', 'a']);
});

test('additional confirmed publications keep source URLs without duplicating an existing listing', () => {
    const rental = card('123', '[Bazaraki](https://example.org/ad/123 "smdn:source") [Telegram](https://t.me/example/42 "smdn:publication") [Та же публикация](https://example.org/ad/123 "smdn:publication")');
    assert.deepEqual(buildCatalogue([rental]).units[0]!.publications.map(publication => publication.url), ['https://example.org/ad/123', 'https://t.me/example/42']);
});

test('the published fixture uses the same schema and preserves its source Markdown', async () => {
    const source = await readFile(new URL('./workspaces/sample/listings/123/index.md', import.meta.url), 'utf8');
    const rental = parseRental(source, 'listings/123/index.md');
    assert.equal(value(rental, 'title'), 'Квартира у моря');
    assert.equal(rental.source, source);
});
