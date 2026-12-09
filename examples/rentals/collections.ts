import {readdir, readFile, mkdir, writeFile, copyFile} from 'node:fs/promises';
import {resolve, relative, dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildCatalogue, parseRental, availabilityWindow, statusLabels, value, values, type Rental} from './model.js';
import {validatePath} from '../cards/paths.js';
import {buildArchive} from './pack.js';

const marker = '[smdn-collections]: smdn:generated';
type Unit = ReturnType<typeof buildCatalogue>['units'][number];
export interface CollectionOptions {initialize?: boolean; output?: string; section?: string; status?: string; bedrooms?: string; sort?: string; now?: Date}
interface SectionSettings {id: string; title: string; sort?: string; availableWithinMonths?: number}
interface MapCollection {file: string; title: string; description?: string; includeSections?: string[]; areaPattern?: string; floorPattern?: string; excludedReasons?: string[]; excludedTagPattern?: string; maximumPrice?: number; priceCurrency?: string}
interface CollectionSettings {title?: string; timeZone?: string; sections?: SectionSettings[]; mapCollection?: MapCollection; statistics?: Record<string, string>}
const escape = (text: unknown) => String(text ?? '').replace(/[\\[\]*_<>`]/g, '\\$&').replace(/\s+/g, ' ');
const urlPath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** Offline maintenance only. Membership and order become ordinary Markdown. */
export async function buildCollections(folder: string, options: CollectionOptions = {}) {
    const root = resolve(folder), now = options.now ?? new Date();
    const settings: CollectionSettings = await readFile(resolve(root, 'collections.json'), 'utf8').then(JSON.parse).catch(error => {if (error.code === 'ENOENT') return {}; throw error;});
    const rentals: Rental[] = [];
    for (const directory of ['listings', 'locations']) {
        const files = await readdir(resolve(root, directory)).catch(error => {if (error.code === 'ENOENT') return []; throw error;});
        for (const file of files.filter(file => file.endsWith('.md')).sort()) {
            const path = directory + '/' + file;
            rentals.push(parseRental(await readFile(resolve(root, path), 'utf8'), path, {render: false}));
        }
    }
    const catalogue = buildCatalogue(rentals, now, {preserveOrder: true});
    if (catalogue.warnings.length) throw new Error('Исправьте связи перед обновлением подборок:\n' + catalogue.warnings.join('\n'));
    const archive = buildCatalogue(rentals, now, {includeHidden: true, preserveOrder: true});
    const configured = settings.sections ?? [];
    const sections: SectionSettings[] = [...configured, ...[...new Set(rentals.map(rental => value(rental, 'section')).filter(Boolean))].filter(id => !configured.some(section => section.id === id)).map(id => ({id, title: id}))];
    const sectionSettings = new Map(sections.map(section => [section.id, section]));
    const compare = (a: Unit, b: Unit) => {
        if (a.section === b.section && sectionSettings.get(a.section)?.sort === 'date') return (a.listings[0]?.availability.available_from_date ?? '').localeCompare(b.listings[0]?.availability.available_from_date ?? '');
        return a.order - b.order;
    };
    catalogue.units.sort(compare); archive.units.sort(compare);
    const byId = new Map(rentals.map(rental => [rental.id, rental]));
    const mapSettings = settings.mapCollection;
    const pattern = (source?: string) => source ? new RegExp(source, 'i') : undefined;
    const areaPattern = pattern(mapSettings?.areaPattern), floorPattern = pattern(mapSettings?.floorPattern), tagPattern = pattern(mapSettings?.excludedTagPattern);
    const mapUnits = mapSettings ? archive.units.filter(unit => {
        const records = unit.all_listing_ids.map(id => byId.get(id)!);
        const live = records.filter(record => value(record, 'source-closed') !== 'true' && value(record, 'screening') !== 'inactive');
        if (!live.length || unit.status?.value === 'rented') return false;
        const priced = live.filter(record => record.properties.price !== undefined && (!mapSettings.priceCurrency || value(record, 'currency') === mapSettings.priceCurrency));
        if (mapSettings.maximumPrice !== undefined && priced.length && priced.every(record => Number(record.properties.price) > mapSettings.maximumPrice!)) return false;
        const excluded = records.some(record => floorPattern?.test(value(record, 'floor').trim())
            || mapSettings.excludedReasons?.includes(value(record, 'exclusion')) || values(record, 'antitag').some(tag => tagPattern?.test(tag)));
        if (excluded) return false;
        if (!areaPattern && !mapSettings.includeSections?.length) return true;
        return live.some(record => mapSettings.includeSections?.includes(value(record, 'section'))
            || areaPattern?.test([
                value(record, 'address'), value(record, 'details.location-label'), value(record, 'details.current-source-location.name'),
                ...record.links.filter(link => link.property === 'source').map(link => link.url),
            ].join(' ')));
    }) : [];
    const written: string[] = [], unchanged: string[] = [];
    const read = async (path: string) => readFile(resolve(root, path), 'utf8').catch(error => {if (error.code === 'ENOENT') return undefined; throw error;});
    async function put(path: string, text: string) {
        validatePath(path);
        if (!path.endsWith('.md')) throw new Error('Подборка должна быть Markdown-файлом');
        const previous = await read(path);
        if (previous !== undefined && !previous.includes(marker)) throw new Error(`Не перезаписываю авторский документ ${path}`);
        if (previous === text) {unchanged.push(path); return;}
        await mkdir(dirname(resolve(root, path)), {recursive: true});
        await writeFile(resolve(root, path), text);
        written.push(path);
    }
    function select(units: Unit[], filter: CollectionOptions) {
        const result = units.filter(unit => (!filter.section || unit.section === filter.section)
            && (!filter.status || filter.status === 'all' || (filter.status === 'active' ? unit.active : filter.status === 'viewed' ? unit.viewed : unit.filter_status === filter.status))
            && (!filter.bedrooms || unit.listings.some(listing => filter.bedrooms === '3+' ? Number(listing.bedrooms) >= 3 : String(listing.bedrooms) === filter.bedrooms)));
        if (filter.sort === 'price') result.sort((a, b) => Math.min(...a.listings.map(l => Number(l.price ?? Infinity))) - Math.min(...b.listings.map(l => Number(l.price ?? Infinity))));
        else if (filter.sort === 'title') result.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
        else if (filter.sort === 'date') result.sort((a, b) => (a.listings[0]?.availability.available_from_date ?? '').localeCompare(b.listings[0]?.availability.available_from_date ?? ''));
        else if (filter.sort && filter.sort !== 'order') throw new Error('Сортировка: order, price, title или date');
        return result;
    }
    function document(path: string, title: string, units: Unit[], description = '') {
        const lines = [`# ${title}`, '', `[Главная](${urlPath(relative(dirname(path), 'index.md'))}) · [Все квартиры](${urlPath(relative(dirname(path), 'collections/archive.md'))})`, '', description,
            '', `Квартир: **${units.length}**. Состав и порядок обновляет служебный скрипт.`, ''];
        for (const unit of units) {
            const lead = unit.listings.find(listing => listing.id === unit.primary_listing_id) ?? unit.listings[0]!;
            const target = rentals.find(rental => rental.type === 'listing' && rental.id === lead.id)!;
            const currencies = [...new Set(unit.listings.map(listing => listing.currency).filter(Boolean))];
            const prices = [...new Set(unit.listings.flatMap(listing => listing.price === null ? [] : [Number(listing.price)]))].sort((a, b) => a - b);
            const currency = currencies.length === 1 ? currencies[0] : undefined;
            const format = (price: number) => new Intl.NumberFormat('ru-RU', {...(currency ? {style: 'currency', currency} : {}), maximumFractionDigits: 0}).format(price);
            const price = prices.length ? currencies.length > 1 ? [...new Set(unit.listings.filter(listing => listing.price !== null).map(listing => new Intl.NumberFormat('ru-RU', {...(listing.currency ? {style: 'currency', currency: listing.currency} : {}), maximumFractionDigits: 0}).format(Number(listing.price))))].join(' / ') : `${format(prices[0]!)}${prices.length > 1 ? '–' + format(prices.at(-1)!) : ''}` : 'цена не указана';
            const status = unit.status ? statusLabels[unit.status.value] : unit.active ? 'Активно' : 'Неактуально';
            const label = `${unit.title} · ${lead.bedrooms ?? '?'} сп. · ${price} · ${status} · ${unit.all_listing_ids.join(', ')}`;
            lines.push(`- [${escape(label)}](smdn-ref:${urlPath(relative(dirname(path), target.file))}#${encodeURIComponent(target.id)} "use")`, '');
        }
        if (!units.length) lines.push('В этой подборке пока нет квартир.', '');
        lines.push(marker, '');
        return lines.join('\n');
    }
    if (options.status && !['all', 'active', 'unavailable', ...Object.keys(statusLabels)].includes(options.status)) throw new Error('Неизвестный статус');
    if (options.output) {
        const units = select(archive.units, options);
        await put(options.output, document(options.output, 'Подборка квартир', units,
            `Раздел: ${options.section ?? 'все'}; статус: ${options.status ?? 'все'}; спальни: ${options.bedrooms ?? 'любые'}; порядок: ${options.sort ?? 'исходный'}.`));
    } else {
        const links: {path: string; title: string; count: number}[] = [];
        async function add(path: string, title: string, units: Unit[], description = '') {
            await put(path, document(path, title, units, description));
            links.push({path, title, count: units.length});
        }
        for (const section of sections) {
            let selected = select(catalogue.units, {section: section.id, status: 'active', sort: section.sort});
            const through = section.availableWithinMonths === undefined ? undefined : availabilityWindow(now, settings.timeZone, section.availableWithinMonths).through;
            if (through) selected = selected.filter(unit => unit.listings.some(listing => listing.availability.available_from_date && listing.availability.available_from_date <= through));
            await add(`collections/${encodeURIComponent(section.id)}.md`, section.title, selected, through ? `Доступны до ${through} включительно.` : 'Активные предложения.');
        }
        if (mapSettings) await add(validatePath(mapSettings.file), mapSettings.title, mapUnits, mapSettings.description);
        await add('collections/viewings.md', 'Предложения времени просмотра', catalogue.units.filter(unit => unit.viewing_negotiation?.upcoming).sort((a, b) => (a.viewing_negotiation?.date ?? '').localeCompare(b.viewing_negotiation?.date ?? '')));
        for (const status of ['awaiting_reply', 'needs_reply', 'viewed', 'not_interested', 'unavailable']) {
            await add(`collections/${status}.md`, status === 'unavailable' ? 'Неактуально' : statusLabels[status]!, select(catalogue.units, {status}));
        }
        await add('collections/archive.md', 'Все квартиры', archive.units, 'Полный архив, включая неактуальные и исключённые варианты.');
        const statistics = ['# Статистика отбора', '', '[Главная](../index.md)', '', `Объявлений: ${rentals.filter(rental => rental.type === 'listing').length}. Квартир: ${catalogue.statistics.total_apartments}. В основных разделах: ${catalogue.statistics.remaining}.`, '',
            ...catalogue.statistics.categories.flatMap(category => [`- ${escape(settings.statistics?.[category.key] ?? category.label)}: **${category.count}**`,
                ...Object.entries(category.reasons).map(([reason, count]) => `  - ${escape(reason)}: **${count}**`)]), '', 'Каждая группа дубликатов учитывается один раз.', '', marker, ''].join('\n');
        await put('collections/statistics.md', statistics);
        const previous = await read('index.md');
        let notes = 'notes.md';
        if (options.initialize && previous !== undefined && !previous.includes(marker)) {
            if (await read(notes) !== undefined) notes = `notes-${now.toISOString().replace(/[:.]/g, '-')}.md`;
            await copyFile(resolve(root, 'index.md'), resolve(root, notes));
            written.push(notes);
            // The original document survives byte for byte beside the new home.
            await writeFile(resolve(root, 'index.md'), marker);
        }
        const previousHome = await read('index.md');
        const previousNotes = previousHome?.match(/\[Рабочие заметки\]\(([^)]+)\)/)?.[1];
        if (previousNotes) notes = decodeURIComponent(previousNotes);
        const home = ['# ' + (settings.title ?? 'Квартиры'), '', 'Подборки — Markdown-документы. Их состав и порядок обновляет служебный скрипт.', '', '## Подборки', '',
            ...links.map(link => `- [${link.title}](${link.path}) — ${link.count}`), '', '## Рабочие материалы', '',
            '[Статистика отбора](collections/statistics.md)', '', ...((await read(notes)) !== undefined ? [`[Рабочие заметки](${urlPath(notes)})`, ''] : []),
            `Обновлено: ${now.toISOString().slice(0, 10)}.`, '', marker, ''].join('\n');
        if (previousHome === undefined || previousHome.includes(marker)) await put('index.md', home);
    }
    const report = {workspace: root, generatedAt: now.toISOString(), listings: rentals.filter(rental => rental.type === 'listing').length, apartments: archive.units.length, written, unchanged, archive: await buildArchive(root)};
    return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const args = process.argv.slice(2), folder = args.shift();
    if (!folder) throw new Error('npm run collections -- <workspace> [--init] [--output collections/custom.md --section <id> --status active --bedrooms 2 --sort price]');
    const options: CollectionOptions = {};
    while (args.length) {
        const key = args.shift();
        if (key === '--init') options.initialize = true;
        else if (['--output', '--section', '--status', '--bedrooms', '--sort', '--date'].includes(key ?? '')) {
            const argument = args.shift();
            if (!argument) throw new Error('Отсутствует значение ' + key);
            if (key === '--date') options.now = new Date(argument);
            else Object.assign(options, {[key!.slice(2)]: argument});
        } else throw new Error('Неизвестный аргумент ' + key);
    }
    console.log(JSON.stringify(await buildCollections(folder, options), null, 2));
}
