import type {Rental} from './legacy-model.js';
import * as legacy from './legacy-model.js';
import {cardFile, isGroundFloor, objectLabels, parseCard, point, price, type ImportantNote} from './profile.js';
import {type Point, type Zones, zonesFor} from './geography.js';
import {distanceMeters} from './geo.mjs';
import {objectColors} from './statuses.js';
import type {ConversationSummary} from './conversations.js';

export type {Rental, Photo} from './legacy-model.js';
export {value, values, validId, availabilityWindow, renderNotes} from './legacy-model.js';
const {value, values} = legacy;
export const statusLabels = {...legacy.statusLabels, ...objectLabels};
export const isRentalFile = (file: string) => cardFile.test(file) || /^(listings|locations)\/[^/]+\.md$/.test(file);

export function parseRental(source: string, file: string, options: { render?: boolean } = {}) {
    return cardFile.test(file) ? parseCard(source, file, options) : legacy.parseRental(source, file, options);
}

export interface Criteria {
    maximumPrice?: string;
    excludeFloor?: string[];
    areaPattern?: string;
    timeZone?: string
}

type OldCatalogue = ReturnType<typeof legacy.buildCatalogue>;
export type Unit = OldCatalogue['units'][number] & {
    format?: 'markdown';
    message_files?: ConversationSummary[];
    important_notes?: ImportantNote[];
    body_html?: string;
    history_file?: string;
    source_key?: string;
    source_label?: string;
    location_certainty?: string;
    location_precision?: string;
    zone_ids?: string[];
    possible_zone_ids?: string[];
    automatic_reasons?: string[];
    checked_at?: string;
    published_at?: string;
    time_zone?: string;
    viewing_at?: string;
    worked?: boolean
};

export interface CatalogueOptions {
    includeHidden?: boolean;
    preserveOrder?: boolean;
    zones?: Zones;
    criteria?: Criteria
}

export function buildCatalogue(rentals: readonly Rental[], now = new Date(), options: CatalogueOptions = {}): Omit<OldCatalogue, 'units'> & {
    units: Unit[]
} {
    if (!rentals.some(r => r.format === 'markdown')) return legacy.buildCatalogue(rentals, now, options);
    const byFile = new Map(rentals.map(r => [r.file, r])), listings = rentals.filter(r => r.type === 'listing');
    const warnings: string[] = [], main = new Map<string, Rental>();
    for (const r of rentals) for (const rel of r.relations) {
        const target = byFile.get(rel.file ?? '');
        if (!target) warnings.push(`${r.file}: нет карточки ${rel.file ?? rel.target}`);
    }
    for (const r of listings) {
        const duplicates = r.relations.filter(rel => rel.type === 'duplicate');
        const target = duplicates[0] ? byFile.get(duplicates[0].file!) : r;
        if (duplicates.length > 1 || target === r && duplicates.length || target?.relations.some(rel => rel.type === 'duplicate')) warnings.push(`${r.file}: duplicate должен вести прямо на другую основную карточку без цепочек и циклов`);
        main.set(r.id, duplicates.length === 1 && target?.type === 'listing' && target !== r && !target.relations.some(rel => rel.type === 'duplicate') ? target : r);
    }
    const groupMap = new Map<string, Rental[]>();
    for (const r of listings) {
        const root = main.get(r.id)!;
        const g = groupMap.get(root.id) ?? [];
        g.push(r);
        groupMap.set(root.id, g);
    }
    const normalized: Rental[] = [], metadata = new Map<string, {
        root: Rental;
        group: Rental[];
        point: Point | null;
        certainty: string;
        precision: string;
        source: Rental | undefined;
        automatic: string[];
        zones: ReturnType<typeof zonesFor>
    }>();
    for (const [id, g] of groupMap) {
        const root = main.get(id) ?? g.find(r => r.id === id)!;
        g.sort((a, b) => Number(b.id === root.id) - Number(a.id === root.id) || a.file.localeCompare(b.file));
        const buildingRel = root.relations.find(rel => rel.type === 'building'),
            building = buildingRel ? byFile.get(buildingRel.file!) : undefined;
        const source = byFile.get(root.relations.find(rel => rel.type === 'source')?.file ?? '');
        let coordinates: Point | null = null, certainty = 'unknown',
            precision = value(root, 'object-location-precision', 'unknown');
        if (value(root, 'object-location')) {
            coordinates = point(value(root, 'object-location'));
            certainty = 'confirmed';
        } else if (building && value(building, 'location') && value(building, 'location-status') === 'confirmed') {
            coordinates = point(value(building, 'location'));
            certainty = 'confirmed';
            precision = value(building, 'location-precision', 'building');
        } else {
            const pins = g.filter(r => value(r, 'location') && value(r, 'location-status') !== 'rejected');
            const trusted = pins.filter(r => value(r, 'location-status') === 'confirmed');
            const picked = trusted[0] ?? pins[0];
            if (picked) {
                coordinates = point(value(picked, 'location'));
                certainty = value(picked, 'location-status', 'unverified');
            }
            if (trusted.length > 1 && trusted.some(r => distanceMeters(point(value(r, 'location')), coordinates!) > 500)) certainty = 'conflicting';
            if (!picked && g.some(r => value(r, 'location')) && g.filter(r => value(r, 'location')).every(r => value(r, 'location-status') === 'rejected') && value(root, 'object-fake-location')) {
                coordinates = point(value(root, 'object-fake-location'));
                certainty = 'fake';
            }
        }
        if (coordinates && building && value(building, 'location') && certainty === 'confirmed' && distanceMeters(coordinates, point(value(building, 'location'))) > 500) warnings.push(`${root.id}: уточнённая точка дальше 500 м от здания`);
        const zoneResult = zonesFor(certainty === 'fake' ? null : coordinates, options.zones, certainty === 'confirmed' && !['area', 'street'].includes(precision));
        const live = g.filter(r => value(r, 'status', 'unknown') === 'active');
        const budget = price(options.criteria?.maximumPrice ?? '');
        const prices = live.map(r => price(value(r, 'price'))).filter((p): p is NonNullable<typeof p> => !!p && p.period === 'month' && (!budget || p.currency === budget.currency));
        const automatic: string[] = [];
        if (budget && prices.length === live.length && prices.length && prices.every(p => p.amount > budget.amount)) automatic.push('price');
        const acceptedFloor = root.floorScope === 'object' ? value(root, 'floor') : '';
        const floors = acceptedFloor ? [acceptedFloor] : live.map(r => value(r, 'floor')).filter(Boolean);
        if (options.criteria?.excludeFloor?.some(isGroundFloor) && floors.length && floors.every(isGroundFloor)) automatic.push('ground_floor');
        metadata.set(root.id, {
            root,
            group: g,
            point: coordinates,
            certainty,
            precision,
            source,
            automatic,
            zones: zoneResult
        });
        for (const r of g) {
            const rSource = byFile.get(r.relations.find(rel => rel.type === 'source')?.file ?? '');
            const p = price(value(r, 'price')), state = value(root, 'object-status', 'none');
            const props = {
                ...r.properties,
                primary: r.id === root.id ? 'true' : 'false',
                screening: 'candidate',
                status: state === 'manual_rejected' ? 'not_interested' : state === 'unavailable' ? 'rented' : state,
                'source-closed': value(r, 'status', 'unknown') === 'closed' ? 'true' : 'false',
                'source-label': rSource ? value(rSource, 'title') : 'Источник',
                'source-id': /^\d+$/.test(r.id) ? r.id : value(r, 'reference-number') || (r.id.startsWith('publication-') ? '' : r.id.replace(/^website-[^-]+-/, '')),
                price: p?.amount,
                currency: p?.currency ?? '',
                'price-kind': p?.from ? 'from' : 'exact',
                bedrooms: value(root, 'object-bedrooms') || value(r, 'bedrooms'),
                floor: acceptedFloor || value(r, 'floor'),
                viewed: value(root, 'object-viewed'),
                summary: root.summarySource ?? '',
                description: '',
                complex: building ? value(building, 'title') : '',
                latitude: certainty !== 'fake' ? coordinates?.latitude : undefined,
                longitude: certainty !== 'fake' ? coordinates?.longitude : undefined,
                'map-latitude': coordinates?.latitude,
                'map-longitude': coordinates?.longitude,
            } as Rental['properties'];
            delete props.location;
            normalized.push({
                ...r,
                properties: props,
                relations: r.relations.filter(rel => rel.type === 'duplicate' && r.id !== root.id),
                links: [...r.links.filter(l => l.property !== 'source'), ...r.links.filter(l => l.property === 'url').map(l => ({
                    ...l,
                    property: 'source'
                }))]
            });
        }
    }
    const result = legacy.buildCatalogue(normalized, now, {...options, includeHidden: true, preserveOrder: true});
    const units: Unit[] = result.units.map(unit => {
        const m = metadata.get(unit.primary_listing_id)!, state = value(m.root, 'object-status', 'none');
        const sourceLabel = m.source ? value(m.source, 'title') : 'Источник';
        const status = state === 'none' ? null : {value: state, summary: '', reason: ''};
        const groupLive = m.group.some(r => value(r, 'status', 'unknown') === 'active');
        const allClosed = m.group.every(r => value(r, 'status', 'unknown') === 'closed');
        const current = unit.listings.filter(l => value(listings.find(r => r.id === l.id)!, 'status', 'unknown') === 'active');
        const uncertain = unit.listings.filter(l => value(listings.find(r => r.id === l.id)!, 'status', 'unknown') !== 'closed');
        // Prices/features use current offers. All publications remain available
        // separately, and the structural primary never changes on closure.
        unit.listings = current.length ? current : uncertain.length ? uncertain : unit.listings;
        return {
            ...unit,
            title: value(m.root, 'title'),
            format: 'markdown',
            history_file: m.root.file.replace(/index\.md$/, 'history.md'),
            source_key: m.source?.id,
            source_label: sourceLabel,
            checked_at: value(m.root, 'checked-at'),
            published_at: m.group.map(r => value(r, 'published-at')).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))[0],
            time_zone: options.criteria?.timeZone,
            viewing_at: value(m.root, 'object-viewing-at'),
            worked: !['none', 'unavailable'].includes(state) || m.group.some(r => r.hasWorkNotes || values(r, 'comment').some(text => !!text.trim()) || value(r, 'object-viewed') === 'true' || !!value(r, 'object-viewing-at')),
            status,
            status_text: status ? objectLabels[state]! : '',
            filter_status: allClosed || state === 'unavailable' ? 'unavailable' : state,
            active: groupLive && state !== 'unavailable',
            source_inactive: allClosed,
            visible: true,
            viewed: ['viewed', 'viewed_in_progress'].includes(state) || value(m.root, 'object-viewed') === 'true',
            map_color: objectColors[state] ?? objectColors.none!,
            map_label: objectLabels[state] ?? state,
            map_dash: m.certainty === 'confirmed' && !['area', 'street'].includes(m.precision) ? '' : '4 4',
            map_fill_opacity: m.certainty === 'fake' ? '0.2' : '0.8',
            map_visible: true,
            map_note: m.certainty === 'confirmed' && m.precision === 'area' ? 'Известен район; точка обозначает район, не адрес квартиры' : m.certainty === 'confirmed' && m.precision === 'street' ? 'Известна улица; точный дом не установлен' : ({
                confirmed: 'Принятая привязка',
                unverified: 'Исходная метка не проверена',
                approximate: 'Приблизительная исходная метка',
                conflicting: 'Противоречие исходных меток',
                fake: 'Фиктивная точка; исходные пины доказанно ошибочны',
                unknown: 'Местоположение неизвестно'
            } as Record<string, string>)[m.certainty] ?? m.certainty,
            location_certainty: m.certainty,
            location_precision: m.precision,
            zone_ids: m.zones.confirmed,
            possible_zone_ids: m.zones.possible,
            automatic_reasons: m.automatic,
            coordinates: m.certainty === 'fake' ? null : m.point,
            map_coordinates: m.point,
            publications: unit.publications.map(p => ({
                ...p,
                advertised_status: ('id' in p && value(listings.find(r => r.id === p.id)!, 'status', 'unknown') === 'closed') ? 'inactive' : ''
            })),
        };
    });
    return {...result, units, warnings: [...warnings, ...result.warnings]};
}
