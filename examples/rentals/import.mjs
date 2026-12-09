import {mkdir, readdir, readFile, writeFile, cp, constants} from 'node:fs/promises';
import {resolve, relative, dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readCatalogue} from './migration/catalogue_data.mjs';
import {isListingId, sourceLabel} from './migration/listing_sources.mjs';
import {commentsFromWorkingIndex} from './migration/working_comments.mjs';
import {catalogueSection} from './migration/interest_zones.mjs';
import {selectLocations, locationCoordinates, hasApartmentPoint} from './migration/locations.mjs';
import {collectPhotos, filesIn, urlPath} from './migration/photos.mjs';
import {listingHistory, sourceState} from './migration/history.mjs';
import {standaloneDocuments, additionalNotes, preserveGlobalNotes, preserveRemainingImages} from './migration/standalone.mjs';
import {preserveStructuredBackups} from './migration/complete.mjs';

const text = value => String(value ?? '');
const escape = value => text(value).replace(/[\\`*_[\]<>]/g, '\\$&').replace(/\r?\n/g, ' ');
const annotation = (key, value) => value === undefined || value === null || value === '' ? '' : `[${escape(value)}](smdn: "${key}")`;
const link = (label, url, key) => url ? `[${escape(label)}](<${text(url).replaceAll('>', '%3E').replaceAll('<', '%3C').replaceAll('\n', '')}> "smdn:${key}")` : '';
const ref = (id, type) => `[${escape(id)}](smdn-ref:${encodeURIComponent(id)} "${type}")`;
const canonical = id => text(id).replace(/^bazaraki-(\d+)-\d{8}$/, '$1');
const optional = async (file, fallback) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return fallback; throw error; } };

/** Convert into a standalone workspace. Original archive files remain untouched. */
export async function importArchive({archiveRoot, workFile, output, copyArchive = false}) {
    archiveRoot = resolve(archiveRoot); workFile = resolve(workFile); output = resolve(output);
    if (!relative(archiveRoot, output).startsWith('..') || archiveRoot === output) throw new Error('Папка назначения должна быть вне исходного архива');
    const [working, registry, catalogue, locations, zones, editorial] = await Promise.all([
        readFile(workFile, 'utf8'), optional(resolve(archiveRoot, 'apartments.json'), {apartments: []}),
        readCatalogue(archiveRoot, workFile), optional(resolve(archiveRoot, 'complex_locations.json'), {}), optional(resolve(archiveRoot, 'interest-zones/zones.geojson'), null),
        optional(resolve(archiveRoot, 'catalogue/editorial-notes.json'), {}),
    ]);
    const originals = new Map();
    for (const entry of await readdir(archiveRoot, {withFileTypes: true})) {
        if (!entry.isDirectory() || !isListingId(entry.name)) continue;
        originals.set(entry.name, JSON.parse(await readFile(resolve(archiveRoot, entry.name, 'metadata.json'), 'utf8')));
    }
    const selected = new Map();
    for (const [id, metadata] of originals) {
        const key = canonical(id);
        const score = data => text(data.last_observed_at || data.last_seen_in_search_at || data.archived_at || '');
        const previous = selected.get(key);
        if (!previous || score(metadata) > score(previous.metadata)) selected.set(key, {original: id, metadata});
    }
    const byListing = new Map(registry.apartments.flatMap(apartment => apartment.listing_ids.map(id => [text(id), apartment])));
    const apartmentRecords = new Map();
    for (const apartment of registry.apartments) for (const id of new Set(apartment.listing_ids.map(canonical))) {
        const records = apartmentRecords.get(id) ?? [];
        records.push(apartment); apartmentRecords.set(id, records);
    }
    const normalized = new Map(catalogue.units.flatMap(unit => unit.listings.map(listing => [listing.id, {unit, listing}])));
    const statusOwners = new Map(registry.apartments.map(apartment => {
        const members = [...selected].filter(([, entry]) => apartment.listing_ids.includes(entry.original)).map(([id]) => id).sort((a, b) => a.localeCompare(b, 'en', {numeric: true}));
        const unit = catalogue.units.find(unit => apartment.listing_ids.includes(unit.primary_listing_id));
        const primary = unit ? canonical(unit.primary_listing_id) : undefined;
        return [apartment.id, primary && members.includes(primary) ? primary : members[0]];
    }));
    const exclusions = new Map(catalogue.statistics.categories.flatMap(category => category.apartments.map(id => [text(id), category.key])));
    const comments = commentsFromWorkingIndex(working);
    await mkdir(dirname(output), {recursive: true});
    await mkdir(output); // Refuse to overwrite an existing workspace or user edits.
    for (const folder of ['listings', 'locations']) await mkdir(resolve(output, folder));
    if (zones) await writeFile(resolve(output, 'zones.geojson'), JSON.stringify(zones, null, 2));
    if (copyArchive) {
        await mkdir(resolve(output, 'legacy'));
        await writeFile(resolve(output, 'legacy/bazaraki.md'), working);
        await cp(archiveRoot, resolve(output, 'legacy/bazaraki-archive'), {recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true});
    }
    const photos = await collectPhotos({archiveRoot, output, originals, canonical});
    const documents = standaloneDocuments({archiveRoot, workFile, output, photos, canonical});
    let updateCount = 0;
    const locationPlan = selectLocations([...selected].map(([id, entry]) => ({id, metadata: entry.metadata, apartmentId: byListing.get(entry.original)?.id})));
    for (const place of locationPlan.locations) {
        const name = place.name;
        const previousNames = [name, ...place.aliases];
        const coords = locationCoordinates(place, locations);
        const header = [annotation('name', name), annotation('type', 'location'), annotation('latitude', coords?.latitude), annotation('longitude', coords?.longitude), ...[...place.aliases].map(alias => annotation('alias', alias))].filter(Boolean);
        const info = previousNames.map(name => editorial.complexes?.[name]).find(Boolean);
        if (info?.description) header.push(annotation('description', info.description));
        if (info?.construction) header.push(annotation('construction', info.construction));
        const lines = ['- ' + header.join('\n  '), '', ...[info?.description, info?.construction].filter(Boolean).flatMap(value => text(value).split('\n').map(line => '  > ' + line)), ''];
        const slug = name.toLocaleLowerCase('en').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        try {
            await readFile(resolve(archiveRoot, 'complexes', slug, 'README.md'));
            lines.push(`  [Исследование комплекса](../legacy/bazaraki-archive/complexes/${slug}/README.md).`, '');
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
        await writeFile(resolve(output, 'locations', name + '.md'), await documents.card(lines.join('\n') + '\n', 'locations/' + name + '.md'));
    }
    for (const [id, {original, metadata: d}] of selected) {
        const existing = normalized.get(original), apartment = byListing.get(original);
        const unit = existing?.unit, listing = existing?.listing;
        const state = apartment && statusOwners.get(apartment.id) === id ? apartment : undefined;
        const related = apartment?.listing_ids.map(canonical).filter(other => other !== id && selected.has(other) && byListing.get(selected.get(other).original)?.id === apartment.id) ?? [];
        const locationName = locationPlan.byListing.get(id);
        const coordinate = locationName ? hasApartmentPoint(d) ? d.verified_coordinates : undefined
            : listing?.coordinates || d.verified_coordinates || d.coordinates;
        const section = listing ? unit.section : zones ? catalogueSection(d, zones, locations).section : d.interest_zone_review?.section || 'unknown';
        const fields = {
            ...Object.fromEntries(Object.entries(sourceState(d, true)).filter(([key]) => !['photos', 'source-text', 'source-closed', 'title', 'price', 'description'].includes(key))),
            id, type: 'listing', title: listing?.title || d.complex || d.title || id, price: d.price, currency: d.currency || 'EUR',
            bedrooms: listing?.bedrooms || d.features?.Bedrooms || d.property?.bedrooms, floor: d.features?.Floor, area: d.features?.['Property area'], bathrooms: d.features?.Bathrooms,
            section, screening: d.screening?.level || 'candidate', 'screening-reason': d.screening?.reason,
            'source-closed': d.source_is_closed === true ? 'true' : undefined, 'source-label': sourceLabel(d), 'source-id': d.source_reference || d.original_ad_id || id,
            seller: d.seller, address: d.geolocation_review?.final_location || d.address || d.location_label || d.complex, latitude: coordinate?.latitude, longitude: coordinate?.longitude,
            status: state?.status?.value === 'in_conversation' ? 'awaiting_reply' : state?.status?.value,
            'status-summary': state?.status?.summary, 'status-reason': state?.status?.reason, 'status-updated': state?.status?.updated_at,
            viewed: state?.status?.viewed === true || state?.viewing_review?.viewed === true ? 'true' : undefined,
            'available-from': d.availability?.available_from_date, 'available-text': d.availability?.available_from_text, 'price-kind': d.pricing?.kind,
            'viewing-seller': state?.viewing_negotiation?.seller, 'viewing-user': state?.viewing_negotiation?.user, 'viewing-conclusion': state?.viewing_negotiation?.conclusion,
            'viewing-date': state?.viewing_negotiation?.date, 'viewing-upcoming': state?.viewing_negotiation?.upcoming ? 'true' : undefined,
            summary: listing?.summary, description: d.description, exclusion: exclusions.get(text(apartment?.id)), primary: unit?.primary_listing_id === original ? 'true' : undefined,
            order: unit ? catalogue.units.indexOf(unit) : undefined,
        };
        const header = Object.entries(fields).map(([key, value]) => annotation(key, value)).filter(Boolean);
        header.push(link('Объявление', d.url, 'source'));
        if (unit?.map_image) header.push(link('Карта', '../legacy/' + unit.map_image.replace(/^\/files\//, ''), 'map'));
        const commentList = [...new Set([...(d.screening?.user_comments || []), ...(comments.get(original) || []), ...(apartment?.user_comments || [])])];
        for (const comment of commentList) header.push(annotation('comment', comment));
        for (const tag of d.screening?.antitags || []) header.push(annotation('antitag', tag));
        for (const duplicate of new Set(related)) header.push(ref(duplicate, 'duplicate'));
        if (locationName) header.push(ref(locationName, 'location'));
        for (const chat of unit?.chat_links || []) header.push(link(chat.contact, chat.url, 'chat-' + chat.channel));
        for (const publication of d.external_publications || []) {
            if (publication.same_apartment_confirmed !== true && publication.association_certainty !== 'confirmed_by_matching_photos') continue;
            const label = [publication.source_name || publication.source_platform || 'Другой источник', publication.source_reference, publication.price == null ? '' : `${publication.price} ${publication.currency || 'EUR'}`, publication.status_text].filter(Boolean).join(' · ');
            header.push(link(label, publication.url, 'publication'));
        }
        const lines = ['- ' + header.filter(Boolean).join('\n  '), '', '  ## Исследование и история', '',
            ...text(d.description).split('\n').map(line => '  > ' + line), ''];
        // Keep a readable record in the card; the complete original bytes and all
        // relative resources are also available under legacy/bazaraki-archive.
        try {
            const record = await readFile(resolve(archiveRoot, original, 'record.md'), 'utf8');
            const rebased = record.replace(/!?\[([^\]]*)\]\(([^\s)]+)([^)]*)\)/g, (whole, label, url, suffix) => {
                if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(url)) return whole;
                const target = new URL(url, 'https://archive.invalid/' + original + '/record.md');
                return `[${label}](../legacy/bazaraki-archive${target.pathname}${target.search}${target.hash}${suffix})`;
            }).replace(/!\[/g, '[');
            lines.push(...rebased.split('\n').map(line => '  > ' + line), '');
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (state?.communication_review?.chats?.length) {
            lines.push('  ## Переписка: оригиналы и перевод', '');
            for (const chat of state.communication_review.chats) {
                lines.push('  ### ' + escape(chat.contact), '');
                for (const message of chat.messages || []) lines.push('  **' + escape(message.header) + ' · ' + (message.from_me ? 'Мы' : 'Собеседник') + '**', '', ...text(message.text).split('\n').map(line => '  > ' + line), '', '  [Перевести на русский](https://translate.google.com/?sl=auto&tl=ru&op=translate&text=' + encodeURIComponent(message.text || '') + ')', '');
            }
        }
        const versions = [...originals.keys()].filter(other => canonical(other) === id && other !== original);
        for (const previous of versions) lines.push(`  Прежнее содержимое этого ID: [${previous}](../legacy/bazaraki-archive/${previous}/record.md).`, '');
        const images = await readdir(resolve(archiveRoot, original, 'images')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
        const approved = unit ? new Set(unit.photos.map(photo => photo.key)) : null;
        for (const image of images.filter(name => /\.(webp|jpe?g|png|gif|avif|svg)$/i.test(name)).sort((a, b) => a.localeCompare(b, 'en', {numeric: true}))) {
            if (approved && !approved.has(original + '/' + image)) continue;
            const photo = photos.byPath.get(original + '/images/' + image);
            if (!photo) continue;
            const target = relative('listings/' + id, photo.path);
            lines.push(`  ![${escape(photo.path.split('/').at(-1))}](<${urlPath(target)}>)`, '');
        }
        const history = await listingHistory({archiveRoot, versions: [...versions, original].map(id => ({id, metadata: originals.get(id)})), photos});
        let content = lines.join('\n') + '\n' + history.text;
        content += additionalNotes(content, [...versions, original].map(id => originals.get(id)).concat(apartmentRecords.get(id) ?? [], history.records.map(({date, data}) => ({['Сохранённая запись ' + date]: data}))));
        const sourceFiles = (await Promise.all([...versions, original].map(version => filesIn(resolve(archiveRoot, version))))).flat();
        const readableFiles = sourceFiles.filter(file => /\.(?:md|txt)$/i.test(file)).map(file => relative(archiveRoot, file));
        let complete = await documents.card(content, 'listings/' + id + '.md', readableFiles);
        const attachments = new Set();
        for (const file of sourceFiles.filter(file => /\.(?:png|jpe?g|webp|gif|avif|svg|pdf|mp4|webm|mov|docx?|xlsx?)$/i.test(file))) {
            const path = relative(archiveRoot, file);
            if (photos.byPath.has(path)) continue;
            const target = await documents.attachment(path, 'listings/' + id);
            if (target) attachments.add(target);
        }
        if (attachments.size) complete += '\n  ## Материалы исследования\n\n' + [...attachments].map(path => `  [${escape(path.split('/').at(-1))}](<${urlPath(relative('listings', path))}>).\n`).join('\n');
        updateCount += (complete.match(/^  - UPD /gm) ?? []).length;
        await writeFile(resolve(output, 'listings', id + '.md'), complete);
    }
    const selection = ['# Рабочая подборка', '', 'Критерии и заметки исходного рабочего документа приведены ниже.', ''];
    let section;
    for (const unit of catalogue.units) {
        if (section !== unit.section) { section = unit.section; selection.push('## ' + section, ''); }
        selection.push('- ' + ref(canonical(unit.primary_listing_id), 'use'), '', ...unit.comments.map(comment => '  ' + text(comment).split('\n').join('\n  ')), '');
    }
    selection.push('', '## Исходные критерии и заметки', '', working);
    await writeFile(resolve(output, 'index.md'), (await documents.card(selection.join('\n'), 'index.md')).replaceAll(/^  /gm, ''));
    const preservation = {archiveRoot, output, documents, listingIds: new Set(selected.keys()), locationNames: locationPlan.locations.map(place => place.name), canonical, files: await filesIn(archiveRoot)};
    await preserveGlobalNotes(preservation);
    const completeness = await preserveStructuredBackups(preservation);
    await preserveRemainingImages(preservation);
    updateCount = 0;
    for (const file of (await filesIn(resolve(output, 'listings'))).filter(file => file.endsWith('.md'))) updateCount += ((await readFile(file, 'utf8')).match(/^  - UPD /gm) ?? []).length;
    const result = {listings: selected.size, locations: locationPlan.locations.length, originalListings: originals.size, updates: updateCount, photos: photos.byHash.size, output};
    await writeFile(resolve(output, 'import-report.json'), JSON.stringify({...result, completeness, importedAt: new Date().toISOString(), warnings: catalogue.warnings, missingAttachments: [...documents.missing]}, null, 2));
    return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const [archiveRoot, workFile, output] = process.argv.slice(2);
    if (!archiveRoot || !workFile || !output) throw new Error('Использование: npm run import -- <архив> <bazaraki.md> <новая папка>');
    console.log(JSON.stringify(await importArchive({archiveRoot, workFile, output}), null, 2));
}
