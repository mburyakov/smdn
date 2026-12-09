import {relative, resolve} from 'node:path';
import {filesIn, jsonFile, sourceImages, urlPath} from './photos.mjs';

const text = value => String(value ?? '');
const normalized = value => text(value).replace(/\r\n?/g, '\n').split('\n').map(line => line.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
const escape = value => text(value).replace(/[\\`*_[\]<>]/g, '\\$&').replace(/\r?\n/g, ' ');
export const property = (key, value) => `[${escape(value)}](smdn: "${key}")`;
const dateOf = data => data?.observed_at || data?.captured_at || data?.last_observed_at || data?.archived_at || data?.first_observed_at;
const dateIn = path => /\d{4}-\d{2}-\d{2}/.exec(path)?.[0];
const validDate = date => typeof date === 'string' && Number.isFinite(Date.parse(date));
const money = value => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'object') value = value.price_without_currency ?? value.price;
    let number;
    if (typeof value === 'number') number = value;
    else {
        const raw = text(value).trim();
        let digits = raw.replace(/[^\d.,-]/g, '');
        if (!/^[\d.]+$/.test(raw)) {
            const decimal = /[.,](\d{1,2})$/.exec(digits);
            digits = decimal ? digits.slice(0, decimal.index).replace(/[.,]/g, '') + '.' + decimal[1] : digits.replace(/[.,]/g, '');
        }
        number = digits ? Number(digits) : NaN;
    }
    return Number.isFinite(number) && number >= 0 ? number : undefined;
};
const equal = (a, b) => a !== undefined && b !== undefined && typeof a !== 'object' && typeof b !== 'object' ? String(a) === String(b) : JSON.stringify(a) === JSON.stringify(b);
const featureKey = label => ({'Property area': 'area', Bedrooms: 'bedrooms', Bathrooms: 'bathrooms', Floor: 'floor', Pets: 'pets', Parking: 'parking', Furnishing: 'furnishing', Included: 'included', 'Air conditioning': 'air-conditioning', 'Construction year': 'construction-year', 'Energy Efficiency': 'energy-efficiency', Type: 'property-type'})[label]
    ?? label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

export function sourceState(data, metadata = false) {
    const d = data?.data ?? data;
    if (!d || d.error || (d.http_status && d.http_status >= 400)) return {};
    const state = {};
    const set = (key, value) => { if (value !== undefined && value !== null) state[key] = typeof value === 'string' ? normalized(value) : value; };
    set('price', money(d.priceFrom ?? d.latest_advertised_price ?? d.price));
    if (state.price !== undefined) set('currency', d.currency === '€' ? 'EUR' : d.currency || 'EUR');
    set('title', d.current_source_title ?? d.name ?? d.title);
    set('description', d.description);
    set('source-closed', d.is_closed ?? d.source_is_closed);
    set('seller', typeof d.user?.name === 'string' ? d.user.name : d.seller);
    const features = d.current_source_features ?? d.features;
    const fields = Array.isArray(features) ? Object.fromEntries(features.map(field => [field.name, field.value])) : features;
    for (const [label, key] of Object.entries({Bedrooms: 'bedrooms', Bathrooms: 'bathrooms', Floor: 'floor', 'Property area': 'area'})) set(key, fields?.[label]);
    if (d.beds !== undefined) set('bedrooms', d.beds);
    if (d.baths !== undefined) set('bathrooms', d.baths);
    if (d.floor !== undefined) set('floor', d.floor);
    if (d.size !== undefined) set('area', `${d.size} m²`);
    set('available-from', d.availability_date ?? d.availability?.available_from_date);
    set('address', d.location?.name ?? d.location_label);
    const point = d.location?.coordinates ?? d.coordinates;
    set('latitude', point?.latitude ?? point?.lat);
    set('longitude', point?.longitude ?? point?.lng);
    // Technical source fields are retained with the same spelling at every
    // observation, without becoming an application's current state.
    const featureNames = {Pets: 'pets', Parking: 'parking', Furnishing: 'furnishing', Included: 'included', 'Air conditioning': 'air-conditioning', 'Construction year': 'construction-year', 'Energy Efficiency': 'energy-efficiency', Type: 'property-type'};
    for (const [label, key] of Object.entries(featureNames)) set(key, fields?.[label]);
    for (const [label, value] of Object.entries(fields ?? {})) {
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
        const key = featureKey(label);
        if (key) set(key, value);
    }
    function structured(value, key) {
        if (value === undefined || value === null) return;
        if (Array.isArray(value)) { value.forEach((value, i) => structured(value, key + '.' + (i + 1))); return; }
        if (typeof value === 'object') { for (const [name, child] of Object.entries(value)) structured(child, key + '.' + name.replaceAll('_', '-')); return; }
        set(key, value);
    }
    for (const key of ['rental_conditions', 'rental_terms_user_report', 'pricing', 'availability', 'property']) structured(d[key], key.replaceAll('_', '-'));
    set('developer', d.developer);
    if (metadata) {
        const handled = new Set(['archive_version', 'id', 'price', 'latest_advertised_price', 'currency', 'title', 'current_source_title', 'description', 'source_is_closed', 'seller', 'features', 'current_source_features', 'coordinates', 'image_urls', 'image_count', 'rental_conditions', 'rental_terms_user_report', 'pricing', 'availability', 'property', 'developer', 'last_observed_at', 'archived_at', 'first_observed_at', 'last_seen_in_search_at', 'last_search_observed_at', 'last_researched_at']);
        // Measurements, flags and short categorical values are properties too,
        // including research/contract fields not understood by the application.
        function details(value, path) {
            if (value === undefined || value === null) return;
            if (Array.isArray(value)) { value.forEach((value, i) => details(value, path + '.' + (i + 1))); return; }
            if (typeof value === 'object') { for (const [key, child] of Object.entries(value)) details(child, path + '.' + key.replace(/[^\p{L}\p{N}.-]+/gu, '-')); return; }
            if (/(?:^|\.)(?:observed|checked|archived|reviewed|updated)-?at$/.test(path)) return;
            if (typeof value !== 'string' || value.length <= 80 && !/^https?:/.test(value)) set('details.' + path, value);
        }
        for (const [key, value] of Object.entries(d)) if (!handled.has(key)) details(value, key.replaceAll('_', '-'));
    }
    const photos = sourceImages(d);
    if (photos) { state.photos = photos; set('photo-count', photos.length); }
    // A visible page capture is evidence, but is not a clean description. Keep
    // its differences separately instead of changing the description property.
    if (!metadata && d.text && !d.description) set('source-text', d.text);
    return state;
}

/** A line diff retains the full removed and added text, including deletions. */
export function descriptionDiff(before, after) {
    const a = normalized(before).split('\n'), b = normalized(after).split('\n');
    const rows = Array.from({length: a.length + 1}, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
    const lines = []; let i = 0, j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
        else if (j < b.length && (i === a.length || rows[i][j + 1] >= rows[i + 1][j])) { lines.push('+ ' + b[j++]); }
        else lines.push('- ' + a[i++]);
    }
    // A fence longer than any run in source text cannot be closed by that text.
    const fence = '`'.repeat(Math.max(3, ...lines.map(line => Math.max(0, ...(line.match(/`+/g) ?? []).map(run => run.length)) + 1)));
    return [fence + 'diff', ...lines, fence];
}

export async function listingHistory({archiveRoot, versions, photos}) {
    const entries = [], aliases = new Map(), events = [], records = [];
    const alias = url => { if (!aliases.has(url)) aliases.set(url, url); return aliases.get(url); };
    const union = (a, b) => { const x = alias(a), y = alias(b); if (x !== y) for (const [url, value] of aliases) if (value === y) aliases.set(url, x); };
    for (const {id, metadata} of versions) {
        const directory = resolve(archiveRoot, id);
        const storedFiles = await filesIn(resolve(directory, 'snapshots'));
        const histories = [resolve(directory, 'history.json'), ...storedFiles.filter(file => /(?:^|\/)[^/]*history[^/]*\.json$/.test(file))];
        const historyEvents = [], seenEvents = new Set();
        for (const file of histories) {
            const history = await jsonFile(file, {});
            const values = Array.isArray(history) ? history : Object.values(history).flatMap(value => Array.isArray(value) ? value : []);
            for (const event of values) {
                const signature = JSON.stringify(event);
                if (!seenEvents.has(signature)) { seenEvents.add(signature); historyEvents.push(event); }
            }
        }
        const sourceDates = new Map();
        for (const event of historyEvents) {
            if (!event || typeof event !== 'object') continue;
            const date = event.observed_at ?? event.date ?? event.at;
            if (!validDate(date)) continue;
            if (typeof event.source === 'string' && event.source.startsWith('snapshots/')) sourceDates.set(event.source, date);
            events.push({date, event, version: id});
        }
        const snapshotFiles = storedFiles.filter(file => /(?:^|\/)(?:source(?:-api|-page)?|api-property|reappeared-source|[^/]*metadata[^/]*)\.json$/.test(file));
        const metadataStates = [];
        for (const file of snapshotFiles) {
            const data = await jsonFile(file);
            if (!data) continue;
            const isMetadata = /metadata[^/]*\.json$/.test(file);
            const date = dateOf(data) ?? sourceDates.get(relative(directory, file)) ?? dateIn(relative(directory, file));
            if (!validDate(date)) continue;
            if (isMetadata) records.push({date, data});
            const d = data.data ?? data;
            if (d.gallery?.full) for (const variant of Object.values(d.gallery)) if (Array.isArray(variant) && variant.length === d.gallery.full.length) variant.forEach((url, i) => { if (typeof url === 'string') union(d.gallery.full[i], url); });
            if (Array.isArray(d.images)) for (const image of d.images) if (image?.orig && image?.url) union(image.orig, image.url);
            const entry = {date, state: sourceState(data, isMetadata), source: relative(archiveRoot, file), version: id};
            const features = d.current_source_features ?? d.features;
            if (features && d.is_closed !== true) entry.featureKeys = Array.isArray(features) ? features.map(field => featureKey(field.name)) : Object.keys(features).map(featureKey);
            if (isMetadata) metadataStates.push(entry); else if (Object.keys(entry.state).length) entries.push(entry);
        }
        metadataStates.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
        // The earliest stored metadata is a baseline. Later metadata often keeps
        // old archive fields; replaying every backup would invent reversions.
        const first = metadataStates[0] ?? {date: dateOf(metadata), state: sourceState(metadata, true), version: id, source: id + '/metadata.json'};
        if (validDate(first.date)) entries.push({...first, baseline: true});
        for (const {date, event} of events.filter(event => event.version === id)) {
            const state = {};
            if (event.price !== undefined || event.advertised_price !== undefined) state.price = money(event.advertised_price ?? event.price);
            if (event.event === 'price_changed') state.price = money(event.new_price ?? event.price);
            if (typeof event.is_closed === 'boolean') state['source-closed'] = event.is_closed;
            if (event.event === 'description_changed' && event.new_description != null) state.description = normalized(event.new_description);
            if (event.event === 'photographs_changed' && event.new_urls) state.photos = event.new_urls;
            if (event.status?.value) {
                state.status = event.status.value === 'in_conversation' ? 'awaiting_reply' : event.status.value;
                if (event.status.summary) state['status-summary'] = event.status.summary;
                if (event.status.reason) state['status-reason'] = event.status.reason;
                if (event.status.updated_at) state['status-updated'] = event.status.updated_at;
            }
            if (Object.keys(state).length) {
                const old = {};
                if (event.event === 'price_changed') old.price = money(event.old_price ?? event.previous_price);
                if (event.event === 'description_changed' && event.previous_description != null) old.description = normalized(event.previous_description);
                if (event.old_urls) old.photos = event.old_urls;
                entries.push({date, state, before: old, version: id, source: id + '/history.json'});
            }
        }
        // A few source states survive only in a before/after metadata backup.
        // Fill those gaps without replaying the repeated stale archive fields.
        for (const candidate of metadataStates) {
            const missing = Object.fromEntries(Object.entries(candidate.state).filter(([key, value]) => !entries.some(entry => entry.version === id && equal(entry.state[key], value))));
            if (Object.keys(missing).length) entries.push({...candidate, state: missing, featureKeys: undefined});
        }
    }
    const photoKey = url => {
        const key = alias(url);
        for (const [variant, value] of aliases) if (value === key) {
            const photo = photos.byUrl.get(variant)?.[0]?.photo;
            if (photo) return photo.hash;
        }
        return photos.byUrl.get(url)?.[0]?.photo.hash ?? key;
    };
    const photoLink = (url, source) => {
        const key = photoKey(url);
        const photo = photos.byHash.get(key);
        if (photo) return `[${escape(photo.path.split('/').at(-1))}](<${urlPath(photo.path.replace(/^listings\//, ''))}>) ([источник](<${url.replaceAll('>', '%3E')}>))`;
        return `[${escape(new URL(url).pathname.split('/').at(-1) || 'Фото')}](<${url.replaceAll('>', '%3E')}>) (сохранённый оригинал не найден; ссылка источника)`;
    };
    entries.sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || Number(!a.baseline) - Number(!b.baseline) || a.source.localeCompare(b.source));
    const updates = [], state = {};
    let version, featureKeys;
    for (const entry of entries) {
        const changes = {}, body = [];
        if (version && entry.version !== version) body.push('Источник повторно использовал этот ID: изменилось содержимое объявления. Прежняя история сохранена ниже.', '');
        if (entry.featureKeys) {
            for (const key of featureKeys ?? []) if (!entry.featureKeys.includes(key) && state[key] !== undefined) {
                (changes.unset ??= []).push(key);
                body.push(`Убрали свойство ${key}: ${escape(state[key])}.`, '');
                delete state[key];
            }
            featureKeys = entry.featureKeys;
        }
        for (const [key, next] of Object.entries(entry.state)) {
            if (next === undefined) continue;
            const before = state[key] ?? entry.before?.[key];
            if (key === 'photos') {
                const oldKeys = new Set((before ?? []).map(photoKey)), newKeys = new Set(next.map(photoKey));
                const removed = (before ?? []).filter(url => !newKeys.has(photoKey(url))), added = next.filter(url => !oldKeys.has(photoKey(url)));
                if (!removed.length && !added.length) continue;
                if (removed.length) body.push('Убрали фото: ' + removed.map(url => photoLink(url, entry.source)).join(', ') + '.', '');
                if (added.length) body.push((before ? 'Добавили фото: ' : 'Сохранённые фото: ') + added.map(url => photoLink(url, entry.source)).join(', ') + '.', '');
                state.photos = next;
                continue;
            }
            if (equal(before, next)) continue;
            if (key === 'description' || key === 'source-text') {
                if (key === 'description') changes.description = next;
                body.push(key === 'description' ? 'Изменилось описание:' : 'Изменился текст страницы источника:', '', ...descriptionDiff(before ?? '', next), '');
            } else {
                changes[key] = typeof next === 'boolean' ? String(next) : next;
                if (before !== undefined) body.push(`${key === 'price' ? 'Цена' : key}: ${escape(before)} → ${escape(next)}.`, '');
            }
            state[key] = next;
        }
        if (Object.keys(changes).length || body.length) updates.push({date: entry.date, changes, body, source: entry.source});
        version = entry.version;
    }
    // Narrative events also belong in the card, rather than only in history.json.
    const seen = new Set();
    for (const {date, event} of events) {
        const narrative = [...new Set(['summary', 'conclusion', 'evidence', 'note', 'notes', 'comment_verbatim', 'user_message'].flatMap(key => Array.isArray(event[key]) ? event[key] : typeof event[key] === 'string' ? [event[key]] : []))];
        function visit(value, key) {
            if (Array.isArray(value)) { value.forEach(value => visit(value, key)); return; }
            if (value && typeof value === 'object') { for (const [name, child] of Object.entries(value)) visit(child, name); return; }
            if (typeof value === 'string' && !/^https?:|^(?:\.\.\/|snapshots\/)/.test(value)
                && (value.length > 120 || /summary|evidence|comment|note|reason|verbatim|description|conclusion|message|text/i.test(key))) narrative.push(value);
        }
        visit(event, '');
        const body = narrative.filter(line => { const key = date.slice(0, 10) + normalized(line); if (seen.has(key)) return false; seen.add(key); return true; });
        if (body.length) updates.push({date, changes: {}, body: body.flatMap(line => [...text(line).split('\n').map(line => '> ' + line), ''])});
    }
    updates.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const lines = ['  ## История изменений', ''];
    for (const update of updates) {
        const fields = [property('type', 'update'), property('date', update.date), ...Object.entries(update.changes).flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map(value => property(key, value)))];
        lines.push('  - UPD ' + fields.join(' '), '', ...update.body.map(line => '    ' + line), '');
    }
    return {text: lines.join('\n'), updates: updates.length, records};
}
