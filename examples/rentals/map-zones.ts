import {assertValid, interpretAnnotations} from 'smdn/ann';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import {resolvePath, validatePath} from '../cards/paths.js';
import type {Zones} from './geography.js';

export interface MapZoneReference {file: string; id: string}

/** Map configuration belongs to the open document, never to its embedded cards. */
export function readMapZones(source: string, file: string): MapZoneReference[] | undefined {
    const header = source.split(/^## Results\s*$/m)[0]!;
    const links = assertValid(interpretAnnotations(parseMarkdown(header))).links.filter(link => link.title === 'smdn:map-zone');
    if (!links.length) return undefined;
    const refs = new Map<string, MapZoneReference>();
    for (const link of links) {
        const hash = link.url.indexOf('#');
        if (hash < 0 || !link.url.slice(hash + 1) || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(link.url)) throw new Error('map-zone: нужна ссылка на GeoJSON с #ID зоны');
        const path = link.url.slice(0, hash);
        const target = validatePath(path ? resolvePath(file, decodeURIComponent(path)) : file);
        if (!/\.geojson$/i.test(target) || target.includes('?')) throw new Error('map-zone: ожидается файл .geojson');
        const id = decodeURIComponent(link.url.slice(hash + 1));
        refs.set(target + '#' + id, {file: target, id});
    }
    return [...refs.values()];
}

/** Scoping changes the overlay and its bounds, not apartment membership. */
export function selectMapZones(zones: Zones, ids?: string[]): Zones {
    if (ids === undefined) return zones;
    const selected = new Set(ids);
    const missing = ids.filter(id => !zones.features.some(feature => feature.properties.id === id));
    if (missing.length) throw new Error('Не найдены зоны: ' + missing.join(', '));
    return {...zones, features: zones.features.filter(feature => selected.has(feature.properties.id)),
        uncertain_boundaries: zones.uncertain_boundaries?.filter(boundary => boundary.zone_ids?.some(id => selected.has(id)))};
}
