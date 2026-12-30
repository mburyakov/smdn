import {mkdir, readdir, readFile, writeFile} from 'node:fs/promises';
import {dirname, relative, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {availabilityWindow, buildCatalogue, parseRental, value, type Unit} from './model.js';
import {
    buildCollections as buildLegacyCollections,
    type CollectionOptions as LegacyOptions
} from './legacy-collections.js';
import {readCriteria, readQuery} from './queries.js';
import {buildArchive} from './pack.js';
import {parseDocument} from './documents.js';
import {isGroundFloor} from './profile.js';

export interface CollectionOptions extends LegacyOptions {
    source?: string;
    zone?: string
}

export const collectionMarker = '[smdn-collections]: smdn:generated';
const label = (s: string) => s.replace(/[\\[\]*_<>`]/g, '\\$&').replace(/\s+/g, ' ');
const urlPath = (s: string) => s.split('/').map(encodeURIComponent).join('/');

export async function buildCollections(folder: string, options: CollectionOptions = {}) {
    const root = resolve(folder), now = options.now ?? new Date();
    const listingEntries = await readdir(resolve(root, 'listings'), {withFileTypes: true});
    if (listingEntries.some(e => e.isFile() && e.name.endsWith('.md'))) return buildLegacyCollections(root, options);
    if (options.section) throw new Error('section удалён: используйте запрос по zone или source');
    const cards = [];
    for (const dir of ['listings', 'buildings', 'sources']) for (const entry of await readdir(resolve(root, dir), {withFileTypes: true}).catch(() => [])) {
        if (!entry.isDirectory()) continue;
        const file = dir + '/' + entry.name + '/index.md';
        cards.push(parseRental(await readFile(resolve(root, file), 'utf8'), file, {render: false}));
    }
    const rules = await readFile(resolve(root, 'rules.md'), 'utf8').catch(() => ''), criteria = readCriteria(rules);
    const today = availabilityWindow(now, criteria.timeZone).today;
    const zones = await readFile(resolve(root, 'zones.geojson'), 'utf8').then(JSON.parse).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
    });
    const catalogue = buildCatalogue(cards, now, {includeHidden: true, preserveOrder: true, zones, criteria});
    if (catalogue.warnings.length) throw new Error(catalogue.warnings.join('\n'));
    const byId = new Map(cards.filter(c => c.type === 'listing').map(c => [c.id, c]));
    const written: string[] = [], unchanged: string[] = [];
    const put = async (file: string, source: string) => {
        const previous = await readFile(resolve(root, file), 'utf8').catch(() => undefined);
        if (previous === source) {
            unchanged.push(file);
            return;
        }
        if (previous !== undefined && !previous.includes(collectionMarker)) throw new Error('Не перезаписываю авторский документ ' + file);
        await mkdir(dirname(resolve(root, file)), {recursive: true});
        await writeFile(resolve(root, file), source);
        written.push(file);
    };
    let files = (await readdir(resolve(root, 'collections')).catch(() => [])).filter(f => f.endsWith('.md')).map(f => 'collections/' + f);
    if (options.output) {
        const file = options.output;
        const definition = `# Подборка квартир\n\n${options.source ? `Источник: [${label(options.source)}](../sources/${encodeURIComponent(options.source)}/index.md "smdn:query-source").\n` : ''}${options.zone ? `Зона: [${label(options.zone)}](smdn: "query-zone").\n` : ''}${options.status ? `Статус: [${label(options.status)}](smdn: "query-status").\n` : ''}${options.bedrooms ? `Спален: [${options.bedrooms}](smdn: "query-bedrooms").\n` : ''}[${options.sort ?? 'order'}](smdn: "query-sort")\n\n## Results\n\n${collectionMarker}\n`;
        await put(file, definition);
        files = [file];
    }
    const links: { file: string; title: string; count: number }[] = [];
    for (const file of files.sort()) {
        const source = await readFile(resolve(root, file), 'utf8');
        if (!source.includes(collectionMarker)) continue;
        const q = readQuery(source, file);
        if (!q.enabled) continue;
        const previousCards = parseDocument(source, file, undefined, {render: false}).cards.filter(c => c.use);
        const previousOrder = new Map(previousCards.map((c, i) => [c.targetIdentity, i]));
        const matchesZone = (unit: Unit) => !q.zone || !!unit.zone_ids?.includes(q.zone) || q.includeUncertainZone && !!unit.possible_zone_ids?.includes(q.zone);
        const keepWorked = (unit: Unit) => unit.worked && unit.all_listing_ids.some(id => previousOrder.has(id));
        const expansionFiles = new Set(q.expansionCandidates);
        const expansionCandidate = (unit: Unit) => unit.all_listing_ids.some(id => expansionFiles.has(byId.get(id)!.file));
        const matchesGeography = (unit: Unit) => q.zone ? matchesZone(unit) : !q.regionZones.length || [...(unit.zone_ids ?? []), ...(unit.possible_zone_ids ?? [])].some(id => q.regionZones.includes(id));
        const through = q.months === undefined ? undefined : availabilityWindow(now, criteria.timeZone, q.months).through;
        const selected = catalogue.units.filter(unit => {
            if (q.active && !unit.active || q.status && q.status !== unit.filter_status || q.viewed && !unit.viewed || q.unknown && unit.location_certainty === 'confirmed' || q.criteria && unit.automatic_reasons?.length || q.rejected && !unit.automatic_reasons?.length) return false;
            if (q.work === 'ever' && !unit.worked || q.work === 'never' && (!unit.active || unit.worked)) return false;
            if (q.work === 'current' && (!unit.active || !unit.worked || ['manual_rejected', 'short_term'].includes(unit.status?.value ?? '') || unit.viewed && unit.status?.value !== 'viewed_in_progress')) return false;
            if (!matchesZone(unit) && !keepWorked(unit) && !expansionCandidate(unit)) return false;
            if (q.viewings && !(unit.status?.value === 'viewing_scheduled' && unit.viewing_at && Date.parse(unit.viewing_at) >= now.getTime())) return false;
            if (q.allViewings && !unit.viewed && unit.status?.value !== 'viewing_scheduled') return false;
            const publications = unit.all_listing_ids.map(id => byId.get(id)!).filter(r => (!q.active || value(r, 'status', 'unknown') !== 'closed') && (!q.source || r.relations.some(rel => rel.type === 'source' && rel.file === q.source)));
            if (!publications.length) return false;
            if (q.excludeBedrooms.length) {
                const primary = byId.get(unit.primary_listing_id)!;
                const accepted = value(primary, 'object-bedrooms');
                const open = publications.filter(r => value(r, 'status', 'unknown') !== 'closed');
                const bedrooms = accepted ? [accepted] : (open.length ? open : publications).map(r => value(r, 'bedrooms'));
                if (bedrooms.length && bedrooms.every(count => count !== '' && q.excludeBedrooms.includes(count))) return false;
            }
            if (q.excludeFloors.length) {
                const primary = byId.get(unit.primary_listing_id)!;
                const acceptedFloor = primary.floorScope === 'object' ? value(primary, 'floor') : '';
                const openPublications = publications.filter(r => value(r, 'status', 'unknown') !== 'closed');
                const floors = acceptedFloor ? [acceptedFloor] : (openPublications.length ? openPublications : publications).map(r => value(r, 'floor')).filter(Boolean);
                const excluded = (floor: string) => q.excludeFloors.some(other => isGroundFloor(floor) && isGroundFloor(other) || floor.trim().toLowerCase() === other.trim().toLowerCase());
                if (floors.length && floors.every(excluded)) return false;
            }
            if (through && !publications.some(r => value(r, 'available-from') && value(r, 'available-from') <= through)) return false;
            const inRegionZone = unit.possible_zone_ids?.some(id => !q.regionZones.length || q.regionZones.includes(id));
            if (q.region && criteria.areaPattern && !publications.some(r => new RegExp(criteria.areaPattern!, 'i').test(value(r, 'address') + ' ' + value(r, 'title') + ' ' + r.links.filter(l => l.property === 'url').map(l => l.url).join(' '))) && !inRegionZone) return false;
            const bedrooms = options.bedrooms || q.bedrooms;
            if (bedrooms && !unit.listings.some(l => bedrooms === '3+' ? Number(l.bedrooms) >= 3 : String(l.bedrooms) === bedrooms)) return false;
            return true;
        });
        if (q.sort === 'price') selected.sort((a, b) => Math.min(...a.listings.map(l => Number(l.price ?? Infinity))) - Math.min(...b.listings.map(l => Number(l.price ?? Infinity))));
        else if (q.sort === 'title') selected.sort((a, b) => a.title.localeCompare(b.title));
        else if (q.sort === 'date') {
            const available = (unit: Unit) => unit.all_listing_ids.map(id => byId.get(id)!).filter(r => (!q.active || value(r, 'status', 'unknown') === 'active') && (!q.source || r.relations.some(rel => rel.type === 'source' && rel.file === q.source))).map(r => value(r, 'available-from')).filter(Boolean).sort()[0] ?? '';
            selected.sort((a,b) => available(a).localeCompare(available(b)));
        }
        else selected.sort((a, b) => (previousOrder.get(a.id) ?? Infinity) - (previousOrder.get(b.id) ?? Infinity) || a.id.localeCompare(b.id, 'en', {numeric: true}));
        const header = source.split(/^## Results\s*$/m)[0]!.trim();
        const rows = (units: Unit[]) => units.map(unit => {
            const target = byId.get(unit.primary_listing_id)!;
            return `- [${label(unit.title)}](${urlPath(relative(dirname(file), target.file))} "smdn:use")\n`;
        }).join('\n');
        const upcoming = (unit: Unit) => unit.status?.value === 'viewing_scheduled' && !unit.viewed && !!unit.viewing_at
            && (unit.viewing_at.length === 10 ? unit.viewing_at >= today : Date.parse(unit.viewing_at) >= now.getTime());
        const expansion = selected.filter(unit => (q.zone || q.region) && expansionCandidate(unit) && !matchesGeography(unit));
        const expansionIds = new Set(expansion.map(unit => unit.id));
        const regular = selected.filter(unit => !expansionIds.has(unit.id));
        const keptWorked = regular.filter(unit => !matchesZone(unit));
        const body = q.allViewings
            ? '### Предстоящие просмотры\n\n' + rows(selected.filter(upcoming).sort((a, b) => a.viewing_at!.localeCompare(b.viewing_at!)))
                + '\n### Результат просмотра требует уточнения\n\n' + rows(selected.filter(unit => !upcoming(unit) && !unit.viewed))
                + '\n### Состоявшиеся просмотры\n\n' + rows(selected.filter(unit => unit.viewed))
            : q.zone && (q.includeUncertainZone || keptWorked.length || expansion.length)
            ? (q.includeUncertainZone
                ? '### Местоположение подтверждено\n\n' + rows(regular.filter(unit => unit.zone_ids?.includes(q.zone))) + '\n### Местоположение требует проверки\n\n' + rows(regular.filter(unit => matchesZone(unit) && !unit.zone_ids?.includes(q.zone)))
                : rows(regular.filter(matchesZone)))
                + (keptWorked.length ? '\n### В работе после уточнения локации\n\n' + rows(keptWorked) : '')
                + (expansion.length ? '\n### Кандидаты на расширение зоны\n\n' + rows(expansion) : '')
            : q.region
            ? '### Местоположение подтверждено\n\n' + rows(regular.filter(unit => unit.location_certainty === 'confirmed')) + '\n### Местоположение требует проверки\n\n' + rows(regular.filter(unit => unit.location_certainty !== 'confirmed'))
                + (expansion.length ? '\n### Кандидаты на расширение зоны\n\n' + rows(expansion) : '')
            : rows(selected);
        await put(file, header + '\n\n## Results\n\nКвартир: **' + selected.length + '**.\n\n' + body + '\n' + collectionMarker + '\n');
        links.push({file, title: /^# (.+)$/m.exec(header)?.[1] ?? file, count: selected.length});
    }
    if (!options.output) {
        const home = '# Квартиры\n\nПодборки — сохранённые результаты запросов.\n\n' + links.map(l => `- [${l.title}](${l.file}) — ${l.count}`).join('\n') + '\n\n[Критерии](rules.md)\n\n' + collectionMarker + '\n';
        await put('index.md', home);
    }
    return {
        workspace: root,
        generatedAt: now.toISOString(),
        listings: byId.size,
        apartments: catalogue.units.length,
        written,
        unchanged,
        archive: await buildArchive(root)
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const args = process.argv.slice(2), folder = args.shift();
    if (!folder) throw new Error('npm run collections -- <workspace>');
    const options: CollectionOptions = {};
    while (args.length) {
        const key = args.shift();
        if (['--output', '--source', '--zone', '--status', '--bedrooms', '--sort'].includes(key ?? '')) {
            const v = args.shift();
            if (!v) throw new Error('Нет значения ' + key);
            (options as Record<string, unknown>)[key!.slice(2)] = v;
        } else throw new Error('Неизвестный параметр ' + key);
    }
    console.log(JSON.stringify(await buildCollections(folder, options), null, 2));
}
