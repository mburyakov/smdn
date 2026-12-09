import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {importArchive} from './import.mjs';
import {parseRental, buildCatalogue, value} from './model.js';

test('migration preserves original files, comments, media and versions, and produces valid id-based cards', async () => {
    const root = await mkdtemp(join(tmpdir(), 'smdn-rentals-import-'));
    const archiveRoot = join(root, 'bazaraki-archive'), workFile = join(root, 'bazaraki.md'), output = join(root, 'converted');
    await mkdir(archiveRoot);
    const ids = ['123', 'bazaraki-123-20261114', 'website-agency-ab42'];
    for (const id of ids) {
        await mkdir(join(archiveRoot, id, 'images'), {recursive: true});
        await writeFile(join(archiveRoot, id, 'images/001.webp'), 'original image bytes');
        await writeFile(join(archiveRoot, id, 'record.md'), '# История\n\n- Оригинальный комментарий.\n');
        await writeFile(join(archiveRoot, id, 'metadata.json'), JSON.stringify({
            id, title: 'Квартира', price: 1300, url: 'https://example.org/' + id, archived_at: id === '123' ? '2026-10-01' : '2026-11-14',
            description: 'Описание\n- Список из источника\n- Ещё пункт', screening: {level: 'candidate', user_comments: ['Дословный комментарий.\n\nВторой абзац.']},
            features: {Bedrooms: '2'}, location_label: 'Пафос, район у моря',
        }));
    }
    await writeFile(join(archiveRoot, 'apartments.json'), JSON.stringify({apartments: [
        {id: '123', listing_ids: ['123'], status: {value: 'not_interested', reason: 'Прежняя квартира'}},
        {id: 'new', listing_ids: ['bazaraki-123-20261114', 'website-agency-ab42']},
    ]}));
    const working = '# Текущая рабочая выборка\n\n## Зона 1\n\n- [объявление](https://www.bazaraki.com/adv/123_title/) · [архив](bazaraki-archive/bazaraki-123-20261114/record.md) · Новая заметка.\n';
    await writeFile(workFile, working);
    try {
        const result = await importArchive({archiveRoot, workFile, output, copyArchive: true});
        assert.equal(result.listings, 2);
        assert.equal(result.originalListings, 3);
        assert.equal(await readFile(join(output, 'legacy/bazaraki.md'), 'utf8'), working);
        assert.equal(await readFile(join(output, 'legacy/bazaraki-archive/123/record.md'), 'utf8'), '# История\n\n- Оригинальный комментарий.\n');
        assert.equal(await readFile(join(archiveRoot, '123/record.md'), 'utf8'), '# История\n\n- Оригинальный комментарий.\n');
        const rentals = await Promise.all((await readdir(join(output, 'listings'))).filter(file => file.endsWith('.md')).map(async file => parseRental(await readFile(join(output, 'listings', file), 'utf8'), 'listings/' + file)));
        const catalogue = buildCatalogue(rentals);
        assert.deepEqual(catalogue.warnings, []);
        assert.equal(catalogue.units.length, 1);
        assert.equal(catalogue.units[0]!.active, true);
        const converted = rentals.find(rental => rental.id === '123')!;
        assert.equal(value(converted, 'address'), 'Пафос, район у моря');
        assert.equal(result.locations, 0);
        assert.match(converted.source, /Прежнее содержимое этого ID/);
        assert.match(converted.source, /Новая заметка/);
        assert.equal(await readFile(join(output, 'listings/123/images/001.webp'), 'utf8'), 'original image bytes');
        await assert.rejects(importArchive({archiveRoot, workFile, output}), /EEXIST/);
    } finally { await rm(root, {recursive: true, force: true}); }
});

test('standalone migration puts sparse annotated history and document text in cards, retaining each photo once under its source name', async () => {
    const root = await mkdtemp(join(tmpdir(), 'smdn-rentals-history-'));
    const archiveRoot = join(root, 'archive'), workFile = join(root, 'working.md'), output = join(root, 'converted');
    const oldPhoto = 'https://cdn.example.org/original-kitchen.webp', currentPhoto = 'https://cdn.example.org/original-bedroom.webp';
    try {
        for (const id of ['123', '456']) {
            await mkdir(join(archiveRoot, id, 'images'), {recursive: true});
            await writeFile(join(archiveRoot, id, 'images/001.webp'), 'identical bedroom image');
            await writeFile(join(archiveRoot, id, 'metadata.json'), JSON.stringify({id, title: 'Квартира', price: 1400, description: 'Новое описание', archived_at: '2026-11-03', image_urls: [currentPhoto]}));
        }
        await mkdir(join(archiveRoot, '123/snapshots/2026-11-01/images'), {recursive: true});
        await writeFile(join(archiveRoot, '123/snapshots/2026-11-01/images/001.webp'), 'old kitchen image');
        await writeFile(join(archiveRoot, '123/snapshots/2026-11-01/metadata.json'), JSON.stringify({id: '123', title: 'Квартира', price: 1500, description: 'Старое описание\nДепозит один месяц', archived_at: '2026-11-01', image_urls: [oldPhoto]}));
        for (const day of ['02', '03']) {
            await mkdir(join(archiveRoot, `123/snapshots/2026-11-${day}`), {recursive: true});
            await writeFile(join(archiveRoot, `123/snapshots/2026-11-${day}/source.json`), JSON.stringify({observed_at: `2026-11-${day}T12:00:00Z`, price: {price_without_currency: '1400'}, description: 'Новое описание', gallery: {full: [currentPhoto], preview: ['https://cdn.example.org/preview-bedroom.webp']}}));
        }
        await writeFile(join(archiveRoot, '123/record.md'), '# Заметки\n\n[Договор](contract.txt) · [Видео](tour.mp4)\n');
        await writeFile(join(archiveRoot, '123/contract.txt'), 'Уникальное условие договора: возврат депозита в течение 14 дней.');
        await writeFile(join(archiveRoot, '123/tour.mp4'), 'unique video bytes');
        await writeFile(workFile, '# Критерии\n\nСолнечная сторона предпочтительна.\n');
        await importArchive({archiveRoot, workFile, output});
        assert.ok(!(await readdir(output)).includes('legacy'));
        const source = await readFile(join(output, 'listings/123.md'), 'utf8');
        const rental = parseRental(source, 'listings/123.md');
        assert.equal(rental.properties.price, 1400);
        assert.equal(rental.updates.length, 2);
        assert.deepEqual(rental.updates.map(update => update.properties.price), [1500, 1400]);
        assert.equal(rental.updates[1]!.properties.title, undefined);
        assert.match(source, /- Старое описание/);
        assert.match(source, /\+ Новое описание/);
        assert.match(source, /Убрали фото:.*original-kitchen\.webp/);
        assert.match(source, /Уникальное условие договора/);
        assert.match(source, /attachments\/tour\.mp4/);
        assert.doesNotMatch(source, /\]\([^\n]*legacy\//);
        assert.match(rental.html, /UPD/);
        assert.equal(rental.photos.length, 1);
        assert.equal(rental.photos[0]!.filename, 'original-bedroom.webp');
        assert.deepEqual((await readdir(join(output, 'listings/123/images'))).sort(), ['original-bedroom.webp', 'original-kitchen.webp']);
        assert.equal(await readFile(join(output, 'listings/123/attachments/tour.mp4'), 'utf8'), 'unique video bytes');
        const duplicate = parseRental(await readFile(join(output, 'listings/456.md'), 'utf8'), 'listings/456.md');
        assert.equal(duplicate.photos[0]!.key, rental.photos[0]!.key);
        assert.equal(duplicate.photos[0]!.within, 'listings/123');
        assert.match(await readFile(join(output, 'index.md'), 'utf8'), /Солнечная сторона предпочтительна/);
    } finally { await rm(root, {recursive: true, force: true}); }
});

test('migration stores a shared point on the named location and preserves only an explicit apartment refinement', async () => {
    const root = await mkdtemp(join(tmpdir(), 'smdn-rentals-geo-'));
    const archiveRoot = join(root, 'archive'), workFile = join(root, 'working.md'), output = join(root, 'converted');
    try {
        for (const id of ['1', '2']) {
            await mkdir(join(archiveRoot, id), {recursive: true});
            await writeFile(join(archiveRoot, id, 'metadata.json'), JSON.stringify({id, title: 'Квартира', complex: 'Royal Seacrest', price: 1400,
                url: `https://www.bazaraki.com/adv/${id}_flat/`, screening: {level: 'candidate'},
                verified_coordinates: {latitude: id === '1' ? 34.78 : 34.7801, longitude: 32.4, precision: id === '1' ? 'complex' : 'entrance'}}));
        }
        await writeFile(workFile, '# Текущая рабочая выборка\n\n## Зона 1\n\n- [1](https://www.bazaraki.com/adv/1_flat/)\n- [2](https://www.bazaraki.com/adv/2_flat/)\n');
        const result = await importArchive({archiveRoot, workFile, output});
        assert.equal(result.locations, 1);
        const place = parseRental(await readFile(join(output, 'locations/Royal Seacrest.md'), 'utf8'), 'locations/Royal Seacrest.md');
        const first = parseRental(await readFile(join(output, 'listings/1.md'), 'utf8'), 'listings/1.md');
        const second = parseRental(await readFile(join(output, 'listings/2.md'), 'utf8'), 'listings/2.md');
        assert.equal(place.properties.id, undefined);
        assert.equal(place.properties.latitude, 34.78);
        assert.equal(first.properties.latitude, undefined);
        assert.equal(second.properties.latitude, 34.7801);
        assert.deepEqual(buildCatalogue([place, first, second]).warnings, []);
    } finally { await rm(root, {recursive: true, force: true}); }
});

test('migration preserves deleted notes, unlinked research and removed properties and keeps old selection notes with their apartment', async () => {
    const root = await mkdtemp(join(tmpdir(), 'smdn-rentals-completeness-'));
    const archiveRoot = join(root, 'archive'), workFile = join(root, 'working.md'), output = join(root, 'converted');
    try {
        for (const id of ['1234567', '1234568']) {
            await mkdir(join(archiveRoot, id), {recursive: true});
            await writeFile(join(archiveRoot, id, 'metadata.json'), JSON.stringify({id, title: 'Квартира', price: 1000, archived_at: '2026-11-02', features: {Bedrooms: '2'}}));
            await writeFile(join(archiveRoot, id, 'record.md'), '# Текущая запись\n');
        }
        await mkdir(join(archiveRoot, '1234567/snapshots/2026-11-01'), {recursive: true});
        await writeFile(join(archiveRoot, '1234567/snapshots/2026-11-01/metadata.json'), JSON.stringify({price: 1100, archived_at: '2026-11-01', features: {Bedrooms: '2', Parking: 'Covered'}}));
        await writeFile(join(archiveRoot, '1234567/snapshots/2026-11-01/before-record.md'), '# Ранее\n\nПользователь заметил трещину у балкона.\n');
        await mkdir(join(archiveRoot, '1234567/snapshots/2026-11-02'), {recursive: true});
        await writeFile(join(archiveRoot, '1234567/snapshots/2026-11-02/source.json'), JSON.stringify({observed_at: '2026-11-02T12:00:00Z', price: 1000, features: [{name: 'Bedrooms', value: '2'}]}));
        await mkdir(join(archiveRoot, '1234567/research'), {recursive: true});
        await writeFile(join(archiveRoot, '1234567/research/findings.md'), '# Исследование\n\nНа лестнице обнаружен дополнительный выход.\n');
        await writeFile(join(archiveRoot, '1234567/research/entrance.jpg'), 'unlinked research image bytes');
        await mkdir(join(archiveRoot, 'working-snapshots'), {recursive: true});
        await writeFile(join(archiveRoot, 'working-snapshots/2026-11-01.md'), '- 1234567: старая заметка о шумном насосе.\n- 1234568: старая заметка о зелёном дворе.\n');
        await mkdir(join(archiveRoot, 'maintenance-snapshots/2026-10-30/1234567'), {recursive: true});
        await writeFile(join(archiveRoot, 'maintenance-snapshots/2026-10-30/1234567/metadata.json'), JSON.stringify({id: '1234567', price: 1050, archived_at: '2026-10-30', description: 'Ранее в аренду входил интернет.'}));
        await writeFile(join(archiveRoot, 'maintenance-snapshots/2026-10-30/apartments.json'), JSON.stringify({apartments: [{
            id: '1234567', listing_ids: ['1234567'], rental_conditions: {deposit_months: 3},
            communication_review: {chats: [{contact: 'Агент', messages: [{header: '30.10.2026 12:00', from_me: false, text: 'Прежнее сообщение агента, которого больше нет в последней версии реестра.'}]}]},
        }]}));
        await mkdir(join(archiveRoot, 'communications/offers'), {recursive: true});
        await writeFile(join(archiveRoot, 'communications/offers/old-whatsapp.jpg'), 'shared original image');
        await writeFile(workFile, '# Текущие критерии\n');
        await importArchive({archiveRoot, workFile, output});
        const a = await readFile(join(output, 'listings/1234567.md'), 'utf8');
        const b = await readFile(join(output, 'listings/1234568.md'), 'utf8');
        const rental = parseRental(a, 'listings/1234567.md');
        assert.ok(rental.updates.some(update => (update.properties.unset as string[] | undefined)?.includes('parking')));
        assert.match(a, /Пользователь заметил трещину у балкона/);
        assert.match(a, /На лестнице обнаружен дополнительный выход/);
        assert.match(a, /старая заметка о шумном насосе/);
        assert.doesNotMatch(a, /старая заметка о зелёном дворе/);
        assert.match(b, /старая заметка о зелёном дворе/);
        assert.equal(await readFile(join(output, 'listings/1234567/images/entrance.jpg'), 'utf8'), 'unlinked research image bytes');
        assert.equal(rental.properties.price, 1000);
        assert.ok(rental.updates.some(update => update.properties.price === 1050));
        assert.ok(rental.updates.some(update => (update.properties['rental-conditions.deposit-months'] as string[] | undefined)?.includes('3')));
        assert.match(a, /Прежнее сообщение агента, которого больше нет/);
        assert.match(a, /Ранее в аренду входил интернет/);
        assert.equal(await readFile(join(output, 'index/images/old-whatsapp.jpg'), 'utf8'), 'shared original image');
    } finally { await rm(root, {recursive: true, force: true}); }
});
