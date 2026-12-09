import {access, cp, mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, relative, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import {assertValid, interpretAnnotations, plainText} from 'smdn/ann';
import {interpretCatalog} from 'smdn/cat';
import {itemContent} from '../cards/content.js';
import {buildCatalogue, parseRental, type Rental, value, values} from './legacy-model.js';
import {rentalMedia} from './media.js';
import {parseReference} from 'smdn/ref';
import {resolvePath} from '../cards/paths.js';
import {buildCollections, collectionMarker} from './collections.js';

const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
const ann = (text: string, key: string, url = 'smdn:') => `[${text.replace(/[\\[\]]/g, '\\$&')}](${url === 'smdn:' ? url : '<' + url + '>'} "${url === 'smdn:' ? '' : 'smdn:'}${key}")`;
const ref = (from: string, to: string) => relative(dirname(from), to).split('/').map(encodeURIComponent).join('/');
const valPoint = (r: Rental, lat: string, lon: string) => value(r, lat) && value(r, lon) ? `geo:${value(r, lat)},${value(r, lon)}` : '';
const meaningful = (s: string) => s && !['true', 'false', 'null', 'undefined', 'none', 'unknown'].includes(s) && !/^\d+$/.test(s) && !/^\d{4}-\d\d-\d\d(?:T[^ ]*)?$/.test(s) && !/^[-_a-z0-9]+$/i.test(s) && !/^\S+\.(?:json|txt|md|webp|png|jpg)$/.test(s);

function currentBody(r: Rental) {
    const md = parseMarkdown(r.source, {positions: true}), a = assertValid(interpretAnnotations(md));
    const properties = Object.fromEntries(a.annotations.map(a => [a.name, {multiple: true}]));
    const catalog = assertValid(interpretCatalog(md, {profile: {properties}}));
    const node = catalog.roots[0];
    if (node?.type !== 'item') throw new Error('Нет корневой карточки');
    const own = itemContent(r.source, node, false), end = own.indexOf('\n\n');
    if (end < 0) return '';
    const chunks = own.slice(end + 2).split(/(?=^#{1,6} )/m).filter(chunk => !/^#{1,6} (?:Дополнительные сведения из исходных записей|Переписки и перевод|История изменений|Дополнительная история)/.test(chunk));
    const seen = new Set<string>();
    return chunks.join('\n').split(/\n[ \t]*\n/).filter(paragraph => {
        const key = paragraph.replace(/^[ \t]*>[ \t]?/gm, '').replace(/\s+/g, ' ').trim();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    }).join('\n\n').trim();
}

export function describeQuery(query: string) {
    const labels: Record<string, string> = {
        active: 'Актуальные',
        source: 'Источник',
        zone: 'Зона',
        status: 'Статус',
        viewed: 'Были просмотры',
        viewings: 'Предстоит просмотр',
        'unknown-location': 'Место требует проверки',
        criteria: 'Применить критерии',
        'automatic-rejected': 'Не проходят критерии',
        region: 'Регион из критериев',
        sort: 'Порядок',
        'available-within-months': 'Доступность в пределах месяцев'
    };
    return query.split('; ').map(part => {
        const key = /query-([a-z-]+)"/.exec(part)?.[1];
        return (key && labels[key] ? labels[key] + ': ' : '') + part;
    }).join('. ');
}

export function reconcileCurrent(r: Rental, current: string, group: Rental[]) {
    current = current.replaceAll('\"object-floor\"', '\"floor\"');
    const sourceStart = current.indexOf('\n### '), commentsStart = current.indexOf('\n### Comments');
    let summary = current.slice(0, sourceStart), raw = current.slice(sourceStart, commentsStart),
        comments = current.slice(commentsStart);
    const isPrimary = summary.includes('"object-status"');
    // Missing source fields stay missing. A researched floor belongs to the
    // object even when the evidence is a phrase in the source description.
    if (!value(r, 'floor')) raw = raw.replace(/\[([^\[\]]*ground[ -]floor[^\[\]]*)\]\(smdn: "floor"\)/gi, '$1');
    if (isPrimary) {
        const buildings = [...new Set(group.flatMap(c => c.relations.filter(rel => rel.type === 'location').map(rel => rel.target)))];
        if (buildings.length === 1 && !summary.includes('\"building\"')) summary += '\n\nЗдание: ' + ann(buildings[0]!, 'building', ref(`listings/${r.id}/index.md`, `buildings/${buildings[0]}/index.md`)) + '.';
        const floorEvidence = group.find(c => value(c, 'exclusion') === 'ground_floor' && (/(?:по указанию пользователя|пользователь.*подтверд)/i.test(value(c, 'screening-reason')) || !value(c, 'floor') && /ground[ -]floor/i.test(value(c, 'description'))));
        if (floorEvidence && !summary.includes('"floor"')) summary += '\n\nУстановленный этаж: ' + ann('Ground floor', 'floor') + '. ' + value(floorEvidence, 'screening-reason');
        const rawBeds = value(r, 'details.current-search-attrs.attrs-number-of-bedrooms');
        if (/^[0-6]$/.test(rawBeds) && rawBeds !== value(r, 'bedrooms') && value(r, 'bedrooms') && !summary.includes('"object-bedrooms"')) summary += '\n\nПринятое число отдельных спален: ' + ann(value(r, 'bedrooms'), 'object-bedrooms') + '. Число из источника сохранено в объявлении.';
        for (const c of group) for (const [key, v] of Object.entries(c.properties)) if (/^details\.screening\.user-comments\./.test(key)) for (const note of Array.isArray(v) ? v : [v]) if (note && !comments.includes(String(note))) comments += '\n\n' + String(note);
    }
    if (isPrimary && (summary.includes('\"floor\"') || comments.includes('\"floor\"'))) raw = raw.replace(/\[([^\[\]]*)\]\(smdn: \"floor\"\)/g, '$1');
    if (value(r, 'map-latitude') && /в море/.test(value(r, 'map-note')) && !/археологич|жилого дома там нет|заведомо (?:невер|ошиб)/i.test(value(r, 'map-note')) && !summary.includes('Прежняя морская позиция')) summary += '\n\nИсходная метка оставлена неподтверждённой: повторение пина у разных квартир само по себе не доказывает ошибку. Прежняя морская позиция сохранена в истории.';
    return summary.trimEnd() + '\n' + raw + comments.trimEnd() + '\n';
}

export async function migrateSchema(root: string, backup: string, options: { progress?: (id: string) => void } = {}) {
    root = resolve(root);
    backup = resolve(backup);
    if (backup === root || backup.startsWith(root + '/')) throw new Error('Резервная копия должна быть вне workspace');
    await mkdir(backup, {recursive: true});
    const original = resolve(backup, 'before');
    if (await access(original).then(() => true, () => false)) throw new Error('Каталог резервной копии уже существует');
    await cp(root, original, {recursive: true});
    const cards: Rental[] = [];
    for (const dir of ['listings', 'locations']) for (const name of (await readdir(resolve(root, dir)).catch(() => [])).filter(n => n.endsWith('.md')).sort()) cards.push(parseRental(await readFile(resolve(root, dir, name), 'utf8'), dir + '/' + name, {render: false}));
    if (!cards.length) throw new Error('Нет карточек старого формата');
    const catalogue = buildCatalogue(cards, new Date(), {includeHidden: true, preserveOrder: true});
    if (catalogue.warnings.length) throw new Error(catalogue.warnings.join('\n'));
    const byId = new Map(cards.filter(c => c.type === 'listing').map(c => [c.id, c]));
    for (const group of catalogue.units) group.primary_listing_id = group.all_listing_ids.map(id => byId.get(id)!).find(r => value(r, 'primary') === 'true')?.id ?? group.primary_listing_id;
    const groupById = new Map(catalogue.units.flatMap(u => u.all_listing_ids.map(id => [id, u] as const)));
    const targets = new Map(cards.map(r => [r.file, `${r.type === 'listing' ? 'listings' : 'buildings'}/${r.id}/index.md`]));
    const sources = new Map<string, { name: string; url: string }>(), sourceKeys = new Map<string, string>();
    const sourceKey = (url: string, name: string) => {
        let host: string;
        try {
            host = new URL(url).hostname.replace(/^(?:www\.|m\.)/, '');
        } catch {
            host = slug(name) || 'other';
        }
        const key = slug(host.replace(/\.(?:com|eu|net|org|cy)$/, ''));
        if (!sources.has(key)) sources.set(key, {
            name: name.split(' / ')[0] || host,
            url: /^https?:/.test(url) ? new URL(url).origin : url
        });
        return key;
    };
    for (const r of cards.filter(c => c.type === 'listing')) sourceKeys.set(r.id, sourceKey(r.links.find(l => l.property === 'source')?.url ?? '', value(r, 'source-label', 'Источник')));
    const attachments = new Set<string>();
    const rewrite = (text: string, r: Rental, destination: string) => {
        const document = parseMarkdown(text, {positions: true});
        const replacements: { start: number; end: number; text: string }[] = [];
        const walk = (nodes: readonly any[]) => {
            for (const n of nodes) {
                if ((n.type === 'link' || n.type === 'image') && n.position) {
                    let url = n.url, keep = true;
                    const label = plainText(n.inline ?? []);
                    try {
                        if (/^smdn:$/.test(url)) {
                            replacements.push({
                                start: n.position.start.offset,
                                end: n.position.end.offset,
                                text: label
                            });
                            continue;
                        }
                        if (/^smdn-ref:/i.test(url)) {
                            const a = /^smdn-ref:$/.test(url) ? undefined : parseReference(url);
                            const id = a?.path[0] ?? label;
                            const isBuilding = (n.title ?? '').replace(/^smdn:/, '') === 'location';
                            const old = a?.file ? resolvePath(r.file, decodeURIComponent(a.file)) : `${isBuilding ? 'locations' : 'listings'}/${id}.md`;
                            if (!targets.has(old)) {
                                replacements.push({
                                    start: n.position.start.offset,
                                    end: n.position.end.offset,
                                    text: label
                                });
                                continue;
                            }
                            url = ref(destination, targets.get(old)!);
                        } else if (n.type === 'image') url = ref(destination, rentalMedia(r.file, r.id, url).path.replace(/^locations\//, 'buildings/'));
                        else if (!/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) {
                            const old = resolvePath(r.file, decodeURIComponent(url));
                            let target = targets.get(old) ?? old.replace(/^locations\//, 'buildings/');
                            if (old.startsWith('index/')) {
                                target = dirname(destination) + '/attachments/' + old.slice('index/'.length).replaceAll('/', '-');
                                attachments.add(old + '\0' + target);
                            }
                            url = ref(destination, target);
                        }
                    } catch {
                        keep = false;
                    }
                    replacements.push({
                        start: n.position.start.offset,
                        end: n.position.end.offset,
                        text: keep ? `${n.type === 'image' ? '!' : ''}[${label.replace(/[\[\]]/g, '\\$&')}](<${url}>)` : label
                    });
                    continue;
                }
                if (n.inline) walk(n.inline);
                if (n.children) walk(n.children);
            }
        };
        walk(document.blocks);
        for (const x of replacements.sort((a, b) => b.start - a.start)) text = text.slice(0, x.start) + x.text + text.slice(x.end);
        return text;
    };
    const confident = (r: Rental) => /^(?:listing_confident|visually_confirmed|user_confirmed|named_complex_confirmed)$/.test(value(r, 'details.geolocation-review.certainty-level'));
    const rejected = (r: Rental) => /археологич|жилого дома там нет|заведомо (?:невер|ошиб)/i.test(value(r, 'map-note')) && !!value(r, 'map-latitude');
    const factualFields = ['seller', 'bedrooms', 'bathrooms', 'floor', 'area', 'address', 'property-type', 'pets', 'parking', 'furnishing', 'included', 'air-conditioning', 'construction-year', 'energy-efficiency', 'postal-code', 'online-viewing', 'reference-number'];
    const labels: Record<string, string> = {
        seller: 'Автор',
        bedrooms: 'Bedrooms',
        bathrooms: 'Bathrooms',
        floor: 'Floor',
        area: 'Area',
        address: 'Location',
        'property-type': 'Property type',
        pets: 'Pets',
        parking: 'Parking',
        furnishing: 'Furnishing',
        included: 'Included',
        'air-conditioning': 'Air conditioning',
        'construction-year': 'Construction year',
        'energy-efficiency': 'Energy efficiency',
        'postal-code': 'Postal code',
        'online-viewing': 'Online viewing',
        'reference-number': 'Reference'
    };
    const reportNotes = new Map<string, string[]>();
    for (const name of await readdir(resolve(root, 'updates')).catch(() => [])) {
        if (!name.endsWith('.md')) continue;
        const report = await readFile(resolve(root, 'updates', name), 'utf8');
        for (const block of report.split(/(?=^#{2,3} )/m)) {
            const ids = [...block.matchAll(/listings\/([^/)]+)\.md/g)].map(m => decodeURIComponent(m[1]!));
            for (const id of new Set(ids)) {
                const primary = groupById.get(id)?.primary_listing_id;
                if (!primary) continue;
                const notes = reportNotes.get(primary) ?? [];
                notes.push(name.slice(0, 10) + ' — ' + block.replace(/^#{1,6} /gm, '').trim());
                reportNotes.set(primary, notes);
            }
        }
    }
    const writes = new Map<string, string>();
    const history = (r: Rental) => `# История · ${r.id}\n\nСостояние до перехода на новую схему. Прежние значения и обновления сохранены полностью.\n\n${r.source}`;
    for (const r of cards) {
        const file = targets.get(r.file)!;
        if (r.type === 'location') {
            const location = valPoint(r, 'latitude', 'longitude');
            const summary = [location ? `Метка ${ann('на карте', 'location', location)}. ${ann('Метка подтверждена', 'location-status')}. Точность: ${ann('комплекс', 'location-precision')}.` : '', value(r, 'address'), value(r, 'description'), value(r, 'construction')].filter(Boolean).join('\n\n');
            const notes = rewrite(currentBody(r), r, file).replace(/^#{1,6} /gm, '#### ');
            writes.set(file, `# ${r.id}\n\n${summary}\n\n### Comments\n\n${notes}\n`);
            writes.set(file.replace(/index\.md$/, 'history.md'), history(r));
            continue;
        }
        const group = groupById.get(r.id)!, primary = byId.get(group.primary_listing_id)!,
            isPrimary = r.id === primary.id;
        const oldState = group.status?.value ?? 'none',
            state = oldState === 'not_interested' ? 'manual_rejected' : oldState === 'rented' ? 'unavailable' : oldState;
        const stateLabels: Record<string, string> = {
            none: 'Без решения',
            awaiting_reply: 'Ждём ответа',
            needs_reply: 'Нужно ответить',
            viewing_scheduled: 'Просмотр согласован',
            viewed: 'Просмотр состоялся',
            manual_rejected: 'Неинтересно вручную',
            unavailable: 'Квартира недоступна'
        };
        const sourceUrl = r.links.find(l => l.property === 'source')?.url ?? 'https://example.invalid/';
        const closed = value(r, 'source-closed') === 'true' || value(r, 'screening') === 'inactive';
        const checked = [value(r, 'source-observed-at'), value(r, 'source-check-date'), value(r, 'availability.checked-at'), value(r, 'details.last-source-check.at'), value(r, 'details.last-bazaraki-check')].find(s => /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(s) && Number.isFinite(Date.parse(s)));
        const published = [value(r, 'published-at'), value(r, 'source-created-at'), value(r, 'details.listing-created-at'), value(r, 'details.published')].find(s => /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(s) && Number.isFinite(Date.parse(s)));
        const summary: string[] = [];
        if (isPrimary) summary.push(ann(stateLabels[state] ?? state, 'object-status') + (group.status?.summary || group.status?.reason ? ': ' + (group.status.summary || group.status.reason) : '.'));
        else summary.push('Та же квартира: ' + ann(value(primary, 'title', primary.id), 'duplicate', ref(file, targets.get(primary.file)!)) + '.');
        summary.push(ann(closed ? 'Объявление закрыто' : 'Объявление актуально', 'status') + ' на ' + ann(value(r, 'source-label'), 'source', ref(file, 'sources/' + sourceKeys.get(r.id) + '/index.md')) + (checked ? ', проверено ' + ann(checked, 'checked-at') + '.' : '. Дата последней проверки источника не установлена.'));
        if (isPrimary) {
            const locationRel = primary.relations.find(rel => rel.type === 'location' && value(primary, 'location') === rel.target);
            if (locationRel) summary.push('Здание: ' + ann(locationRel.target, 'building', ref(file, `buildings/${locationRel.target}/index.md`)) + '.');
            const sharedPoint = group.all_listing_ids.map(id => byId.get(id)!).find(c => confident(c) && valPoint(c, 'latitude', 'longitude'));
            if (sharedPoint) {
                const refined = valPoint(sharedPoint, 'latitude', 'longitude');
                const precision = value(sharedPoint, 'details.verified-coordinates.precision') || value(sharedPoint, 'details.interest-zone-review.coordinates.precision') || (locationRel ? 'complex' : 'building');
                summary.push('Принятая привязка: ' + ann('на карте', 'object-location', refined) + '. Точность: ' + ann(['entrance', 'building', 'complex', 'street', 'area'].includes(precision) ? precision : 'building', 'object-location-precision') + '.');
            }
            const fake = group.all_listing_ids.map(id => byId.get(id)!).find(rejected);
            if (fake) summary.push('Фиктивная позиция: ' + ann('в море', 'object-fake-location', valPoint(fake, 'map-latitude', 'map-longitude')) + '. Основание ошибки — в комментариях.');
            if (group.viewed) summary.push(ann('Просмотр состоялся', 'object-viewed') + '.');
            const scheduled = group.all_listing_ids.map(id => byId.get(id)!).find(c => value(c, 'viewing-upcoming') === 'true' && value(c, 'viewing-date'));
            if (scheduled && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value(scheduled, 'viewing-date'))) summary.push('Согласовано время: ' + ann(value(scheduled, 'viewing-date'), 'object-viewing-at') + '.');
            if (value(primary, 'summary')) summary.push(value(primary, 'summary'));
        }
        const rawPoint = valPoint(r, 'source-latitude', 'source-longitude') || valPoint(r, 'details.current-source-location.coordinates.lat', 'details.current-source-location.coordinates.lng') || (!confident(r) || /source_published_street_address/.test(value(r, 'details.geolocation-review.coordinate-reliability')) ? valPoint(r, 'latitude', 'longitude') : '');
        const rawAccepted = confident(r) && rawPoint === valPoint(r, 'latitude', 'longitude');
        const locStatus = rejected(r) ? 'Метка ошибочна' : rawAccepted ? 'Метка подтверждена' : value(r, 'details.current-source-location.coordinates.is-approximate') === 'true' ? 'Метка приблизительная' : 'Метка не проверена';
        summary.push(ann(locStatus, 'location-status') + '.');
        if (value(r, 'map-latitude') && !rejected(r) && /в море/.test(value(r, 'map-note'))) summary.push('Исходная метка оставлена неподтверждённой: повторение пина у разных квартир само по себе не доказывает ошибку. Прежняя морская позиция сохранена в истории.');
        for (const rel of r.relations.filter(rel => rel.type === 'possible-duplicate')) if (byId.has(rel.target)) summary.push('Возможное совпадение: ' + ann(rel.label, 'possible-duplicate', ref(file, targets.get(byId.get(rel.target)!.file)!)) + '.');
        const nativeId = value(r, 'source-id') || r.id.replace(/^website-[^-]+-/, '');
        const sourceCaption = value(r, 'source-label') + (nativeId && !nativeId.startsWith('publication-') ? ' · ' + nativeId : '');
        const raw = ['### ' + ann(sourceCaption, 'url', sourceUrl), 'Price: **' + ann(`${value(r, 'price-kind') === 'from' ? 'from ' : ''}${value(r, 'currency', 'EUR')} ${value(r, 'price')} per month`, 'price') + '**.', ...factualFields.flatMap(k => (k === 'address' ? [value(r, 'details.current-source-location.name') || value(r, 'details.location-label') || value(r, k)] : k === 'bedrooms' && /^[0-6]$/.test(value(r, 'details.current-search-attrs.attrs-number-of-bedrooms')) ? [value(r, 'details.current-search-attrs.attrs-number-of-bedrooms')] : values(r, k)).filter(Boolean).map(v => `${labels[k]}: ${ann(v, k)}.`)), value(r, 'available-from') && /^\d{4}-\d\d-\d\d$/.test(value(r, 'available-from')) ? 'Available from ' + ann(value(r, 'available-from'), 'available-from') + '.' : '', value(r, 'available-text'), ...['minimum-rental', 'maximum-rental'].flatMap(k => values(r, k).map(v => ann(v, k))), ...['standard-monthly', 'utilities', 'communal'].flatMap(k => values(r, 'pricing.' + k).map(v => `${k.replaceAll('-', ' ')}: ${ann(value(r, 'currency', 'EUR') + ' ' + v, k)}.`)), ...values(r, 'description'), rawPoint ? ann('Метка объявления', 'location', rawPoint) : ''];
        if (published) raw.splice(1, 0, 'Published: ' + ann(published, 'published-at') + '.');
        for (const photo of r.photos) raw.push(`![Фото](<${ref(file, photo.key.replace(/^locations\//, 'buildings/'))}>)`);
        const notes: string[] = [];
        if (isPrimary) notes.push(...reportNotes.get(r.id) ?? []);
        notes.push(...values(r, 'pricing.note'));
        if (isPrimary) for (const id of group.all_listing_ids) {
            const c = byId.get(id)!;
            notes.push(...values(c, 'comment'), ...values(c, 'note'), ...values(c, 'antitag'), ...['status-summary', 'status-reason', 'viewing-seller', 'viewing-user', 'viewing-conclusion', 'map-note', 'screening-reason'].map(k => value(c, k)));
        }
        else notes.push(...values(r, 'note'), value(r, 'map-note'));
        const researchPrefixes = /^(?:details\.(?:geolocation-review|interest-zone-review|criteria-evidence|viewing|outreach|contract|contact|user)|rental-terms|rental-conditions)/;
        for (const [key, v] of Object.entries(r.properties)) if (researchPrefixes.test(key) && !/(?:coordinates|certainty-level|\.section$|possible-zones|definition$|pending-location|image-count|\.id$|\.type$|from-me$)/.test(key)) for (const text of Array.isArray(v) ? v : [v]) if (meaningful(String(text))) notes.push(String(text));
        let body = rewrite(currentBody(r), r, file).replace(/^#{1,6} /gm, '#### ');
        const dedup = [...new Set(notes.filter(Boolean))].filter(n => !body.includes(n)).map(n => rewrite(n, r, file));
        const extras = r.links.filter(l => l.property === 'publication' || l.property.startsWith('chat-') || l.property === 'map').map(l => `[${l.label}](<${l.url}>)`);
        const comments = [...dedup, body, ...extras.map(x => rewrite(x, r, file))].filter(Boolean).join('\n\n');
        writes.set(file, `# ${value(r, 'title', r.id)}\n\n${summary.join('\n\n')}\n\n${raw.filter(Boolean).join('\n\n')}\n\n### Comments\n\n${comments}\n`);
        writes.set(file.replace(/index\.md$/, 'history.md'), history(r));
        options.progress?.(r.id);
    }
    // Existing links can hold a confirmed publication that has no independent document yet.
    const knownUrls = new Set(cards.flatMap(r => r.links.filter(l => l.property === 'source').map(l => l.url)));
    let additional = 0;
    for (const r of cards.filter(r => r.type === 'listing')) for (const link of r.links.filter(l => l.property === 'publication')) {
        if (knownUrls.has(link.url)) continue;
        knownUrls.add(link.url);
        const key = sourceKey(link.url, link.label.split(' · ')[0]!),
            id = 'publication-' + key + '-' + slug(new URL(link.url).pathname).slice(0, 100),
            file = `listings/${id}/index.md`;
        const main = groupById.get(r.id)!, primary = byId.get(main.primary_listing_id)!;
        const related = Object.entries(r.properties).filter(([k]) => k.startsWith('details.external-publications.')).map(([k, v]) => [k.replace(/^details\.external-publications\.\d+\./, ''), Array.isArray(v) ? String(v[0]) : String(v)]);
        const allExternal = new Map<string, Record<string, string>>();
        for (const [k, v] of Object.entries(r.properties)) {
            const m = /^details\.external-publications\.(\d+)\.(.+)$/.exec(k);
            if (m) {
                const x = allExternal.get(m[1]!) ?? {};
                x[m[2]!] = Array.isArray(v) ? String(v[0]) : String(v);
                allExternal.set(m[1]!, x);
            }
        }
        const ext = [...allExternal.values()].find(x => x['source-reference'] && link.url.includes(x['source-reference']) || x.url === link.url) ?? {};
        const rawPrice = ext.price && ext.currency ? `Price: ${ann(ext.currency + ' ' + ext.price + ' per month', 'price')}.` : '';
        writes.set(file, `# ${link.label}\n\nТа же квартира: ${ann(value(primary, 'title', primary.id), 'duplicate', ref(file, targets.get(primary.file)!))}.\n\n${ann('Актуальность не установлена', 'status')}. Источник: ${ann(sources.get(key)!.name, 'source', ref(file, 'sources/' + key + '/index.md'))}.\n\n${ann('Метка не проверена', 'location-status')}.\n\n### ${ann(sources.get(key)!.name, 'url', link.url)}\n\n${link.label}\n\n${rawPrice}\n\n### Comments\n\nСовпадение квартиры сохранено из прежней карточки ${r.id}. ${ext['status-text'] ?? ''}\n`);
        writes.set(file.replace(/index\.md$/, 'history.md'), '# История\n\nПубликация ранее хранилась ссылкой в карточке ' + r.id + '.\n');
        additional++;
    }
    for (const [key, s] of sources) {
        let provider = '';
        if (key === 'movingdoors') provider = (await readFile(resolve(root, 'providers/movingdoors.md'), 'utf8').catch(() => '')).replace(/^(#{1,5}) /gm, '#$1 ');
        writes.set('sources/' + key + '/index.md', `# ${s.name}\n\n[Сайт источника](<${s.url}>)\n\n### Сбор объявлений\n\nСохранять текст, характеристики, условия, фотографии и исходную метку каждой публикации. Проверку актуальности и результаты исследования записывать отдельно от текста источника.\n\n${provider}`.trimEnd() + '\n');
    }
    for (const r of cards.filter(c => c.type === 'listing')) {
        const file = targets.get(r.file)!, group = groupById.get(r.id)!;
        writes.set(file, reconcileCurrent(r, writes.get(file)!, group.all_listing_ids.map(id => byId.get(id)!)));
    }
    for (const key of sources.keys()) writes.set('sources/' + key + '/history.md', '# История источника\n\nКарточка создана при переходе на новую схему. Прежние материалы сохранены в резервном архиве.\n');
    for (const [file, source] of writes) {
        await mkdir(dirname(resolve(root, file)), {recursive: true});
        await writeFile(resolve(root, file), source);
    }
    for (const r of cards.filter(c => c.type === 'location')) {
        const old = resolve(root, 'locations', r.id), dest = resolve(root, 'buildings', r.id);
        if (await access(old).then(() => true, () => false)) await cp(old, dest, {recursive: true});
    }
    for (const item of attachments) {
        const [from, to] = item.split('\0');
        if (await access(resolve(root, from!)).then(() => true, () => false)) {
            await mkdir(dirname(resolve(root, to!)), {recursive: true});
            await cp(resolve(root, from!), resolve(root, to!));
        }
    }
    const json = await readFile(resolve(root, 'collections.json'), 'utf8').then(JSON.parse).catch(() => ({}));
    const oldRules = await readFile(resolve(root, 'rules.md'), 'utf8').catch(() => '');
    await writeFile(resolve(root, 'rules.md'), oldRules + '\n\n## Параметры запросов\n\n' + (json.mapCollection?.maximumPrice !== undefined && json.mapCollection?.priceCurrency ? 'Бюджет: ' + ann(json.mapCollection.priceCurrency + ' ' + json.mapCollection.maximumPrice + ' per month', 'maximum-price') + '.\n\n' : '') + (json.mapCollection?.floorPattern ? 'Исключить этаж: ' + ann('Ground floor', 'exclude-floor') + '.\n\n' : '') + 'Часовой пояс: ' + ann(json.timeZone ?? 'UTC', 'time-zone') + '.\n\nПоиск региона по адресу: ' + ann(json.mapCollection?.areaPattern ?? '.*', 'area-pattern') + '.\n');
    const zoneIds = new Set((await readFile(resolve(root, 'zones.geojson'), 'utf8').then(JSON.parse).catch(() => ({features: []}))).features.map((f: any) => f.properties.id));
    const definitions = new Map<string, { title: string; query: string }>();
    for (const s of json.sections ?? []) {
        if (s.id === 'flagged') continue;
        const geo = zoneIds.has(s.id);
        const q = geo ? ann(s.id, 'query-zone') : sources.has(s.id) ? ann(sources.get(s.id)!.name, 'query-source', '../sources/' + s.id + '/index.md') : s.id === 'unknown' ? ann('да', 'query-unknown-location') : ann('да', 'query-region');
        definitions.set(`collections/${s.id}.md`, {
            title: s.title,
            query: ann('да', 'query-active') + '; ' + q + (s.availableWithinMonths ? '; ' + ann(String(s.availableWithinMonths), 'query-available-within-months') : '') + (s.sort ? '; ' + ann(s.sort, 'query-sort') : '')
        });
    }
    for (const [status, title] of Object.entries({
        awaiting_reply: 'Ждём ответа',
        needs_reply: 'Нужно ответить',
        not_interested: 'Неинтересно вручную',
        unavailable: 'Неактуально'
    })) definitions.set(`collections/${status}.md`, {
        title,
        query: ann(status === 'not_interested' ? 'manual_rejected' : status, 'query-status')
    });
    definitions.set('collections/automatic-rejected.md', {
        title: 'Не проходят критерии',
        query: ann('да', 'query-active') + '; ' + ann('да', 'query-automatic-rejected')
    });
    definitions.set('collections/viewed.md', {title: 'Были просмотры', query: ann('да', 'query-viewed')});
    definitions.set('collections/viewings.md', {title: 'Согласованные просмотры', query: ann('да', 'query-viewings')});
    definitions.set('collections/archive.md', {title: 'Все квартиры', query: ann('order', 'query-sort')});
    definitions.set(json.mapCollection?.file ?? 'collections/paphos-map.md', {
        title: json.mapCollection?.title ?? 'Карта квартир',
        query: ann('да', 'query-active') + '; ' + ann('да', 'query-criteria') + '; ' + ann('да', 'query-region')
    });
    for (const [file, d] of definitions) {
        const old = await readFile(resolve(root, file), 'utf8').catch(() => '');
        const tail = old.match(/(?:^|\n)(- \[[\s\S]*)/)?.[1] ?? '';
        await mkdir(dirname(resolve(root, file)), {recursive: true});
        await writeFile(resolve(root, file), `# ${d.title}\n\n${describeQuery(d.query)}.\n\n## Results\n\n${tail}\n\n${collectionMarker}\n`);
    }
    // Unused exports and reports remain in the external backup. Current facts are in cards.
    for (const r of cards) await rm(resolve(root, r.file));
    for (const path of ['locations', 'index', 'updates', 'providers', 'collections.json', 'import-report.json', 'collections/statistics.md', 'collections/flagged.md']) await rm(resolve(root, path), {
        recursive: true,
        force: true
    });
    const result = await buildCollections(root);
    await writeFile(resolve(backup, 'migration.json'), JSON.stringify({
        cards: cards.length,
        additionalPublications: additional,
        sources: sources.size,
        result
    }, null, 2));
    return {cards: cards.length, additionalPublications: additional, sources: sources.size, result};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    if (!process.argv[2] || !process.argv[3]) throw new Error('tsx migrate-schema.ts <workspace> <external-backup>');
    console.log(JSON.stringify(await migrateSchema(process.argv[2], process.argv[3]), null, 2));
}
