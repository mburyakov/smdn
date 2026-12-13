import {assertValid, interpretAnnotations, plainText} from 'smdn/ann';
import {interpretCatalog, nonEmptyString} from 'smdn/cat';
import type {Properties, PropertyRule} from 'smdn/cat';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import type {MarkdownBlock, MarkdownInline} from 'smdn/markdown';
import {parseReference} from 'smdn/ref';
import {itemContent} from '../cards/content.js';
import {renderCard, renderDocument} from '../cards/render.js';
import {rentalMedia} from './media.js';
import {cardUrl, pathUrl} from '../cards/address.js';
import {directoryOf, resolvePath, validatePath} from '../cards/paths.js';
import type {Relation} from '../cards/cards.js';
import {distanceMeters} from './geo.mjs';

export const statusLabels: Record<string, string> = {none: 'Без статуса', awaiting_reply: 'Ждём ответа', needs_reply: 'Нужно ответить', viewing_scheduled: 'Назначен просмотр', viewed: 'Был просмотр', not_interested: 'Неинтересно', rented: 'Неактуально'};
export interface Photo {key: string; listing_id: string; filename: string; url: string; within: string}
export interface Rental {
    id: string;
    file: string;
    type: 'listing' | 'location' | 'source';
    format?: 'markdown';
    floorScope?: 'source' | 'object';
    summarySource?: string;
    listingSource?: string;
    commentsSource?: string;
    hasWorkNotes?: boolean;
    properties: Properties;
    relations: (Relation & {file?: string})[];
    photos: Photo[];
    html: string;
    descriptionHtml: string;
    source: string;
    links: {property: string; label: string; url: string}[];
    updates: {date: string; properties: Properties}[];
}
export const values = (rental: Rental, key: string): string[] => {
    const value = rental.properties[key];
    return value === undefined ? [] : (Array.isArray(value) ? value : [value]).map(String);
};
export const value = (rental: Rental, key: string, fallback = '') => values(rental, key)[0] ?? fallback;
export const validId = (id: string) => !!id && !/[/\\\p{Cc}]/u.test(id) && id !== '.' && id !== '..';
const numberRule: PropertyRule = {read: annotation => Number(plainText(annotation)), validate: v => typeof v === 'number' && Number.isFinite(v) && v >= 0};

/** Listings use external id; shared locations use their human-readable name. */
export function parseRental(source: string, file: string, options: {render?: boolean} = {}): Rental {
    validatePath(file);
    const match = /^(listings|locations)\/([^/]+)\.md$/.exec(file);
    if (!match) throw new Error('Ожидался файл listings/<id>.md или locations/<name>.md');
    const identityProperty = match[1] === 'locations' ? 'name' : 'id';
    const document = parseMarkdown(source, {positions: true});
    const markdown = assertValid(interpretAnnotations(document));
    const relations: Rental['relations'] = [];
    const byLink = new Map(markdown.links.filter(link => /^smdn-ref:/i.test(link.url)).map(link => {
        const relation: Rental['relations'][number] = {
            target: plainText(link.inline), label: plainText(link.inline),
            type: link.title?.replace(/^smdn:/i, '') ?? 'ссылка',
        };
        try {
            if (!relation.type || /[\p{White_Space}\p{Cc}]/u.test(relation.type)) throw new Error('Недопустимый тип связи');
            if (/^smdn-ref:$/i.test(link.url)) {
                if (link.autolink || !relation.target) throw new Error('В ссылке отсутствует ID');
            } else {
                const address = parseReference(link.url);
                if (address.path.length !== 1) throw new Error('В ссылке ожидается один ID');
                relation.target = address.path[0]!;
                if (!validId(relation.target)) throw new Error('В ссылке ожидается ID без разделителей пути');
                if (address.file !== undefined) relation.file = validatePath(resolvePath(file, address.file));
            }
        } catch (error) { relation.error = (error as Error).message; }
        relations.push(relation);
        // The example adapts relationship titles; the public REF syntax is unchanged.
        link.title = relation.error ? undefined : `smdn:${relation.type}`;
        return [link, relation] as const;
    }));
    const annotations = assertValid(interpretAnnotations(document));
    const properties: Record<string, PropertyRule> = Object.fromEntries(annotations.annotations.map(annotation => [annotation.name, {
        multiple: true, read: (a: typeof annotation) => byLink.get(a.link)?.target ?? plainText(a),
    }]));
    Object.assign(properties, {
        [identityProperty]: {validate: v => typeof v === 'string' && validId(v)},
        title: {validate: nonEmptyString},
        type: {validate: v => v === 'listing' || v === 'location' || v === 'update'},
        date: {validate: v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(v) && Number.isFinite(Date.parse(v))},
        price: numberRule,
        currency: {validate: v => typeof v === 'string' && /^[a-z]{3}$/i.test(v)},
        latitude: {read: a => Number(plainText(a)), validate: v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 90},
        longitude: {read: a => Number(plainText(a)), validate: v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 180},
        'map-latitude': {read: a => Number(plainText(a)), validate: v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 90},
        'map-longitude': {read: a => Number(plainText(a)), validate: v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 180},
        status: {validate: v => typeof v === 'string' && Object.hasOwn(statusLabels, v)},
        screening: {validate: v => ['candidate', 'flagged', 'hard_filter', 'inactive'].includes(String(v))},
        section: {validate: nonEmptyString},
    } satisfies Record<string, PropertyRule>);
    const catalog = assertValid(interpretCatalog(document, {profile: {properties, validateNode(node, parent) {
        if (!parent) {
            if (!node.properties[identityProperty]) throw new Error(`Обязательно свойство «${identityProperty}»`);
        } else if (node.type !== 'item' || parent.properties.type === 'update' || node.properties.type !== 'update' || !node.properties.date) {
            throw new Error('Вложенная карточка должна быть обновлением с type=update и date; обычные списки заключайте в цитату');
        }
    }}}));
    const node = catalog.roots[0];
    if (catalog.roots.length !== 1 || node?.type !== 'item') throw new Error('В файле должна быть ровно одна корневая карточка CAT');
    if ((node.properties.latitude === undefined) !== (node.properties.longitude === undefined)) throw new Error('Геометка должна содержать и latitude, и longitude');
    if ((node.properties['map-latitude'] === undefined) !== (node.properties['map-longitude'] === undefined)) throw new Error('Позиция на карте должна содержать и map-latitude, и map-longitude');
    const id = String(node.properties[identityProperty]);
    if (id !== match[2]) throw new Error(`${identityProperty} «${id}» не совпадает с именем файла «${match[2]}»`);
    const type = node.properties.type ?? (match[1] === 'locations' ? 'location' : 'listing');
    if (type !== 'listing' && type !== 'location') throw new Error('Корневая карточка должна быть объявлением или локацией');
    if ((type === 'location') !== (match[1] === 'locations')) throw new Error('Тип карточки не соответствует папке');
    const photos: Photo[] = [];
    const inline = (items: readonly MarkdownInline[]) => {
        for (const item of items) {
            if (item.type === 'image') {
                const {path, within} = rentalMedia(file, id, item.url);
                if (!photos.some(photo => photo.key === path)) photos.push({key: path, listing_id: id, filename: path.split('/').at(-1)!, url: '/' + path.split('/').map(encodeURIComponent).join('/'), within});
            }
            if ('inline' in item) inline(item.inline);
        }
    };
    const walk = (blocks: readonly MarkdownBlock[]) => {
        for (const block of blocks) {
            if ('inline' in block) inline(block.inline);
            else walk(block.children);
        }
    };
    walk([...(node.header ? [node.header] : []), ...node.description]);
    const renderRelations = relations.map(relation => ({...relation,
        targetId: relation.error ? undefined : relation.target,
        targetUrl: cardUrl(relation.file ?? `${relation.type === 'location' ? 'locations' : 'listings'}/${relation.target}.md`, relation.target),
    }));
    const links = node.annotations.filter(a => a.url && !/^smdn-ref:/i.test(a.url)).map(a => ({property: a.name, label: plainText(a), url: a.url!}));
    const own = options.render === false ? '' : itemContent(source, node, true);
    const paragraphEnd = own.indexOf('\n\n');
    const headerLinks = new Set(node.annotations.map(annotation => annotation.link));
    const rootLinks = new Set(interpretAnnotations({...document, blocks: [...(node.header ? [node.header] : []), ...node.description]}).links);
    const descriptionRelations = [...byLink].filter(([link]) => !headerLinks.has(link)).map(([, relation]) => renderRelations[relations.indexOf(relation)]!);
    const rootRelations = [...byLink].filter(([link]) => rootLinks.has(link)).map(([, relation]) => relation);
    return {id, file, type: type as Rental['type'], properties: node.properties, relations: rootRelations, photos, source, links,
        updates: node.children.map(update => ({date: String(update.properties.date), properties: update.properties})),
        html: options.render === false ? '' : renderCard(own, document.definitions, renderRelations, file, id, identityProperty, rentalMedia),
        descriptionHtml: paragraphEnd < 0 ? '' : renderCard(own.slice(paragraphEnd + 2), document.definitions, descriptionRelations, file, id, '', rentalMedia)};
}

export function renderNotes(source: string, file: string): string {
    const document = parseMarkdown(source);
    const markdown = assertValid(interpretAnnotations(document));
    const relations = markdown.links.filter(link => /^smdn-ref:/i.test(link.url)).map(link => {
        const type = link.title?.replace(/^smdn:/i, '') ?? 'ссылка';
        const relation: Relation = {label: plainText(link.inline), target: plainText(link.inline), type};
        try {
            const address = /^smdn-ref:$/i.test(link.url) ? undefined : parseReference(link.url);
            if (address && address.path.length !== 1) throw new Error('Ожидался ID карточки');
            relation.target = address?.path[0] ?? relation.target;
            if (!validId(relation.target)) throw new Error('Недопустимый ID');
            const targetFile = address?.file === undefined ? `${type === 'location' ? 'locations' : 'listings'}/${relation.target}.md` : validatePath(resolvePath(file, address.file));
            relation.targetId = relation.target;
            relation.targetUrl = cardUrl(targetFile, relation.target);
        } catch (error) { relation.error = (error as Error).message; }
        return relation;
    });
    return renderDocument(source, document.definitions, relations, [], file);
}

export function availabilityWindow(now = new Date(), timeZone = 'UTC', months = 2) {
    const today = new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'}).format(now);
    const [year, month, day] = today.split('-').map(Number);
    const end = new Date(Date.UTC(year!, month! - 1 + months, 1));
    const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
    end.setUTCDate(Math.min(day!, last));
    return {today, through: end.toISOString().slice(0, 10)};
}

/** Duplicate links group presentation; each source document remains independently editable. */
export function buildCatalogue(rentals: readonly Rental[], now = new Date(), options: {includeHidden?: boolean; preserveOrder?: boolean} = {}) {
    const warnings: string[] = [];
    const index = new Map<string, Rental>();
    const places = new Map<string, Rental>();
    for (const rental of rentals) {
        const targets = rental.type === 'location' ? places : index;
        if (targets.has(rental.id)) throw new Error(`Повторное ${rental.type === 'location' ? 'имя' : 'ID'} «${rental.id}»`);
        targets.set(rental.id, rental);
    }
    const listings = rentals.filter(rental => rental.type === 'listing');
    const parent = new Map(listings.map(rental => [rental.id, rental.id]));
    const find = (id: string): string => {
        const previous = parent.get(id)!;
        if (previous !== id) parent.set(id, find(previous));
        return parent.get(id)!;
    };
    for (const rental of rentals) for (const relation of rental.relations) {
        const target = relation.type === 'location' ? places.get(relation.target) ?? index.get(relation.target) : index.get(relation.target) ?? places.get(relation.target);
        const error = relation.error ?? (!target ? `Нет карточки «${relation.target}»` : relation.file && target.file !== relation.file ? 'ID не найден в указанном файле' : undefined)
            ?? (relation.type === 'location' && target?.type !== 'location' ? 'Цель location должна быть локацией' : undefined)
            ?? (relation.type === 'duplicate' && (rental.type !== 'listing' || target?.type !== 'listing') ? 'duplicate связывает объявления' : undefined);
        if (error) { warnings.push(`${rental.id}: ${error}`); continue; }
        if (relation.type === 'location' && value(rental, 'location') === relation.target
            && rental.properties.latitude !== undefined && target!.properties.latitude !== undefined) {
            const distance = distanceMeters({latitude: Number(rental.properties.latitude), longitude: Number(rental.properties.longitude)},
                {latitude: Number(target!.properties.latitude), longitude: Number(target!.properties.longitude)});
            if (distance > 500) warnings.push(`${rental.id}: геометка квартиры удалена от «${target!.id}» на ${Math.round(distance)} м; проверьте уточнение`);
        }
        if (relation.type === 'duplicate') parent.set(find(relation.target), find(rental.id));
    }
    const groups = new Map<string, Rental[]>();
    for (const rental of listings) {
        const key = find(rental.id);
        const group = groups.get(key) ?? [];
        group.push(rental); groups.set(key, group);
    }
    const units = [...groups.values()].map(group => {
        group.sort((a, b) => Number(value(b, 'primary') === 'true') - Number(value(a, 'primary') === 'true') || a.id.localeCompare(b.id, 'en', {numeric: true}));
        const included = options.includeHidden ? group : group.filter(rental => value(rental, 'screening') !== 'hard_filter');
        const lead = included.find(rental => value(rental, 'screening') !== 'inactive') ?? included[0] ?? group[0]!;
        const locationId = value(lead, 'location');
        const location = places.get(locationId);
        const ownOrLocation = (key: string, fallback = '') => value(lead, key) || (location ? value(location, key) || (key === 'complex' ? location.id : '') : '') || fallback;
        const states = group.filter(rental => value(rental, 'status', 'none') !== 'none');
        states.sort((a, b) => Number(['not_interested', 'rented'].includes(value(b, 'status'))) - Number(['not_interested', 'rented'].includes(value(a, 'status'))) || value(b, 'status-updated').localeCompare(value(a, 'status-updated')));
        const state = states[0] ?? lead;
        const stateValue = value(state, 'status', 'none');
        if (new Set(states.map(rental => value(rental, 'status'))).size > 1) warnings.push(`${lead.id}: разные статусы связанных объявлений; показан ${statusLabels[stateValue]}`);
        const status = stateValue === 'none' ? null : {value: stateValue, summary: value(state, 'status-summary'), reason: value(state, 'status-reason')};
        const section = ownOrLocation('section');
        const live = included.some(rental => value(rental, 'screening') !== 'inactive' && value(rental, 'source-closed') !== 'true');
        const closed = ['not_interested', 'rented', 'viewed'].includes(stateValue);
        const sourceInactive = !live && !closed;
        const pointOwner = lead.properties.latitude !== undefined ? lead : location;
        const latitude = pointOwner ? value(pointOwner, 'latitude') : '', longitude = pointOwner ? value(pointOwner, 'longitude') : '';
        const coordinates = latitude && longitude ? {latitude: Number(latitude), longitude: Number(longitude)} : null;
        const mapLatitude = ownOrLocation('map-latitude'), mapLongitude = ownOrLocation('map-longitude');
        const mapCoordinates = mapLatitude && mapLongitude ? {latitude: Number(mapLatitude), longitude: Number(mapLongitude)} : null;
        const unique = (key: string) => [...new Set(group.flatMap(rental => values(rental, key)))];
        const list = included.map(rental => {
            const external = (key: string) => rental.links.filter(link => link.property === key);
            return {id: rental.id, display_id: value(rental, 'source-id', rental.id), url: external('source')[0]?.url ?? '', source: value(rental, 'source-label', 'Источник'),
                price: rental.properties.price ?? null, currency: value(rental, 'currency'), bedrooms: value(rental, 'bedrooms') || null,
                complex: ownOrLocation('complex'), title: value(rental, 'title') || value(rental, 'name') || rental.id,
                location: ownOrLocation('address'), coordinates, description: value(rental, 'description'), summary: value(rental, 'summary'),
                comments: values(rental, 'comment'), antitags: values(rental, 'antitag'), seller: value(rental, 'seller'),
                features: Object.fromEntries(['Floor', 'Property area', 'Bathrooms'].map(key => [key, value(rental, key === 'Floor' ? 'floor' : key === 'Bathrooms' ? 'bathrooms' : 'area')]).filter(([,v]) => v)),
                availability: {available_from_text: value(rental, 'available-text'), available_from_date: value(rental, 'available-from')},
                pricing: {kind: value(rental, 'price-kind')}, notes: values(rental, 'note'), photo_note: '',
                record_url: cardUrl(rental.file, rental.id), photos: rental.photos, html: rental.descriptionHtml,
                chats: ['whatsapp', 'bazaraki'].flatMap(channel => external('chat-' + channel).map(chat => ({channel, contact: chat.label, url: chat.url}))),
            };
        });
        const title = ownOrLocation('complex') || value(lead, 'title') || value(lead, 'name') || lead.id;
        const visible = included.length > 0;
        const viewing = group.find(rental => values(rental, 'viewing-seller').length || values(rental, 'viewing-user').length || values(rental, 'viewing-conclusion').length);
        const mapLink = lead.links.find(link => link.property === 'map');
        let mapImage: string | undefined;
        if (mapLink) {
            try { mapImage = pathUrl(validatePath(resolvePath(lead.file, mapLink.url))); }
            catch { warnings.push(`${lead.id}: недопустимый путь карты`); }
        }
        const publications = list.map(listing => ({...listing, available_from_text: listing.availability.available_from_text,
            advertised_status: value(index.get(listing.id)!, 'source-closed') === 'true' || value(index.get(listing.id)!, 'screening') === 'inactive' ? 'inactive' : ''}));
        const seenPublications = new Set(publications.map(publication => publication.url));
        const additionalPublications = group.flatMap(rental => rental.links.filter(link => link.property === 'publication').filter(link => {
            if (seenPublications.has(link.url)) return false;
            seenPublications.add(link.url); return true;
        }).map(link => ({source: link.label, url: link.url, display_id: '', price: null, currency: '', seller: '', record_url: cardUrl(rental.file, rental.id)})));
        return {id: lead.id, title, section, complex: ownOrLocation('complex'), coordinates, listings: list, all_listing_ids: group.map(rental => rental.id), primary_listing_id: lead.id,
            map_image: mapImage,
            map_coordinates: mapCoordinates,
            map_color: ownOrLocation('map-color'), map_label: ownOrLocation('map-label'),
            map_visible: ownOrLocation('map-visible') !== 'false', map_dash: ownOrLocation('map-dash'),
            map_fill_opacity: ownOrLocation('map-fill-opacity'), map_note: ownOrLocation('map-note'),
            complex_info: location && value(location, 'description') ? {description: value(location, 'description'), construction: value(location, 'construction')} : null,
            status, status_text: status ? `${statusLabels[stateValue]}${status.summary || status.reason ? ': ' + (status.summary || status.reason) : ''}` : sourceInactive ? 'Объявление снято' : '',
            active: !closed && live, viewed: stateValue === 'viewed' || group.some(rental => value(rental, 'viewed') === 'true'), source_inactive: sourceInactive,
            filter_status: sourceInactive || stateValue === 'rented' ? 'unavailable' : stateValue,
            comments: unique('comment'), antitags: unique('antitag'), photos: [...new Map(list.flatMap(listing => listing.photos).map(photo => [photo.key, photo])).values()],
            chat_links: [...new Map(list.flatMap(listing => listing.chats).map(chat => [chat.url, chat])).values()],
            publications: [...publications, ...additionalPublications],
            viewing_negotiation: viewing ? {seller: value(viewing, 'viewing-seller'), user: value(viewing, 'viewing-user'), conclusion: value(viewing, 'viewing-conclusion'), date: value(viewing, 'viewing-date'), upcoming: value(viewing, 'viewing-upcoming') === 'true'} : null,
            visible, exclusion: value(lead, 'exclusion'), exclusionReason: value(state, 'status-reason'), order: Number(value(lead, 'order', '1000000')),
        };
    });
    if (!options.preserveOrder) units.sort((a, b) => a.order - b.order);
    const categories = [['geography', 'Геолокация'], ['price', 'Цена'], ['ground_floor', 'Ground floor'], ['rejected_before_viewing', 'Неинтересно без просмотра'], ['rejected_after_viewing', 'Неинтересно после просмотра'], ['rented', 'Неактуально'], ['studio', 'Студия'], ['other', 'Другие причины']].map(([key, label]) => ({key: key!, label: label!, count: 0, reasons: {} as Record<string, number>}));
    let remaining = 0;
    for (const unit of units) {
        const key = unit.exclusion || (unit.status?.value === 'not_interested' ? unit.viewed ? 'rejected_after_viewing' : 'rejected_before_viewing' : unit.status?.value === 'rented' || unit.source_inactive ? 'rented' : '');
        const category = categories.find(category => category.key === key);
        if (!category) { remaining++; continue; }
        category.count++;
        if (unit.exclusionReason) category.reasons[unit.exclusionReason] = (category.reasons[unit.exclusionReason] ?? 0) + 1;
    }
    return {units: options.includeHidden ? units : units.filter(unit => unit.visible), warnings,
        statistics: {total_listings: listings.length, total_apartments: units.length, remaining, categories, notes: ['Каждая группа дубликатов учитывается один раз.']}};
}
