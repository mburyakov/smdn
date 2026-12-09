const text = value => String(value ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
const key = value => text(value).toLocaleLowerCase('en').replace(/[’‘]/g, "'").replace(/\s*'\s*/g, "'");
const aliases = new Map([
    ['Diana Oasis / Complex Diana 52', 'Diana Oasis'],
    ['Paradise Gardens (очередь не установлена)', 'Paradise Gardens'],
    ['Limnaria Complex — Block A', 'Limnaria Complex'],
    ['Danaos 2 Complex', 'Danaos Complex 2'],
    ['Faros Court D', 'Faros Court'],
].map(([from, to]) => [key(from), to]));
const canonical = value => aliases.get(key(value)) ?? text(value);
const safeName = name => !!name && !/[/\\\p{Cc}]/u.test(name) && name !== '.' && name !== '..';
const movingDoors = entry => entry.metadata.source_key === 'movingdoors' || entry.id.startsWith('website-movingdoors-') || /movingdoors\.com/i.test(entry.metadata.url ?? '');

/** Promote real shared places, not every vendor's name for an individual apartment. */
export function selectLocations(entries) {
    entries = [...entries];
    const apartmentLabels = new Set(entries.filter(movingDoors).map(entry => key(entry.metadata.complex)));
    const vendorUnit = entry => movingDoors(entry) || apartmentLabels.has(key(entry.metadata.complex));
    const developments = new Map(entries.filter(entry => entry.metadata.complex && !vendorUnit(entry)).map(entry => [key(canonical(entry.metadata.complex)), canonical(entry.metadata.complex)]));
    const groups = new Map(), addresses = new Map(), byListing = new Map();
    const add = (name, entry) => {
        name = canonical(name);
        if (!safeName(name)) return;
        const k = key(name);
        const group = groups.get(k) ?? {name, aliases: new Set(), entries: []};
        if (!group.entries.some(previous => previous.id === entry.id)) group.entries.push(entry);
        if (entry.metadata.complex && entry.metadata.complex !== group.name) group.aliases.add(entry.metadata.complex);
        groups.set(k, group); byListing.set(entry.id, group.name);
    };
    for (const entry of entries) {
        const d = entry.metadata, raw = text(d.complex), address = text(d.geolocation_review?.final_location || d.address);
        const base = raw.replace(/\s+[IVXLCDM]+$/i, '');
        const publishedBuilding = /\b(court|gardens?|residences?|complex|building|studio|park|resort|village|tower|palace)\b/i.test(base)
            && (key(address) !== key(raw) && key(address).includes(key(base)) || /\/complexes\//.test(d.geolocation_review?.profile ?? ''));
        // For other sources complex is an explicit researched development name.
        // MovingDoors uses this field for apartment marketing titles, so those
        // require independent building evidence or distinct units at one address.
        const knownBase = developments.get(key(base));
        if (raw && (!vendorUnit(entry) || publishedBuilding || knownBase)) add(vendorUnit(entry) ? knownBase || base : raw, entry);
        const precise = /source_published_street_address|building|visually_confirmed/.test(d.geolocation_review?.coordinate_reliability ?? '')
            || !!d.address || /\d/.test(address) && /\b(street|str\.?|road|avenue|ave\.?|court|block|apt)\b/i.test(address);
        if (address && precise) {
            const k = key(address).replace(/[,.]/g, '').replace(/\s+/g, ' ');
            const group = addresses.get(k) ?? {address, entries: []};
            group.entries.push(entry); addresses.set(k, group);
        }
    }
    for (const group of addresses.values()) {
        const names = new Set(group.entries.map(entry => byListing.get(entry.id)).filter(Boolean));
        const apartments = new Set(group.entries.map(entry => entry.apartmentId ?? entry.id));
        // One already established building can include another unit at exactly
        // the same published address. Conflicting named places stay independent.
        if (names.size === 1) {
            const name = [...names][0];
            for (const entry of group.entries) if (!byListing.has(entry.id)) add(name, entry);
        } else if (names.size === 0 && apartments.size > 1) {
            for (const entry of group.entries) add(group.address, entry);
        }
    }
    return {locations: [...groups.values()], byListing};
}
import {isPoint} from '../geo.mjs';


export function hasApartmentPoint(metadata) {
    return isPoint(metadata.verified_coordinates) && ['apartment', 'unit', 'entrance', 'door'].includes(metadata.verified_coordinates.precision);
}

export function locationCoordinates(place, references = {}) {
    for (const name of [place.name, ...place.aliases]) if (isPoint(references[name])) return references[name];
    for (const {metadata} of place.entries) {
        const point = metadata.verified_coordinates;
        if (isPoint(point) && !hasApartmentPoint(metadata) && !/street_reference_not_building/.test(point.precision ?? '')) return point;
    }
    return undefined;
}
