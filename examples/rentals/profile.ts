import {assertValid, interpretAnnotations, plainText} from 'smdn/ann';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import type {Rental} from './legacy-model.js';
import {renderDocument} from '../cards/render.js';
import {cardUrl} from '../cards/address.js';
import {resolvePath, validatePath} from '../cards/paths.js';
import {rentalMedia} from './media.js';
import {objectLabels} from './statuses.js';
export {objectLabels} from './statuses.js';

export const cardFile = /^(listings|buildings|sources)\/([^/]+)\/index\.md$/;
const publicationLabels: Record<string, string> = {
    active: 'Объявление актуально',
    closed: 'Объявление закрыто',
    unknown: 'Актуальность не установлена'
};
const locationLabels: Record<string, string> = {
    unverified: 'Метка не проверена',
    confirmed: 'Метка подтверждена',
    approximate: 'Метка приблизительная',
    conflicting: 'Метки противоречат друг другу',
    rejected: 'Метка ошибочна'
};
const precisions: Record<string, string> = {
    entrance: 'подъезд',
    building: 'дом',
    complex: 'комплекс',
    street: 'улица',
    area: 'район'
};
const relations = new Set(['source', 'building', 'duplicate', 'possible-duplicate']);
const forbidden = new Set(['section', 'object-zone', 'primary', 'type', 'id', 'name', 'title', 'description', 'summary', 'source-name', 'source-id', 'source-label', 'currency', 'price-kind', 'object-floor', 'coordinates', 'latitude', 'longitude', 'source-latitude', 'source-longitude', 'status-reason', 'screening', 'exclusion']);
const sourceFacts = new Set(['location', 'price', 'bedrooms', 'available-from', 'published-at']);
const currentFacts = new Set(['status', 'checked-at', 'source', 'building', 'duplicate', 'possible-duplicate', 'location-status']);

export function enumValue(text: string, labels: Record<string, string>, property: string) {
    const code = Object.keys(labels).find(key => key === text || labels[key]!.toLocaleLowerCase() === text.toLocaleLowerCase());
    if (!code) throw new Error(`Неизвестное значение ${property}: ${text}`);
    return code;
}

export function point(text: string) {
    const match = /^geo:([-+]?\d+(?:\.\d+)?),([-+]?\d+(?:\.\d+)?)$/i.exec(text);
    if (!match) throw new Error('Ожидалась точка geo:широта,долгота');
    const latitude = Number(match[1]), longitude = Number(match[2]);
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new Error('Координаты вне диапазона');
    return {latitude, longitude};
}

export function price(text: string) {
    const supported = new Set(Intl.supportedValuesOf('currency'));
    const codes = [...(text.match(/\b[A-Z]{3}(?=\b|\d)/g) ?? []), ...(text.match(/^\s*([a-z]{3})\s*\d/i)?.slice(1) ?? [])].map(s => s.toUpperCase()).filter(code => supported.has(code));
    const currencies = [...new Set([...codes, ...(text.includes('€') ? ['EUR'] : []), ...(text.includes('£') ? ['GBP'] : [])])];
    const match = text.match(/\d[\d\s\u00a0.,]*/);
    if (currencies.length !== 1 || !match) return null;
    let number = match[0].trim().replace(/[\s\u00a0]/g, '');
    if (/^\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?$/.test(number)) number = number.replace(/[.,](?=\d{3}(?:[.,]|$))/g, '');
    number = number.replace(',', '.');
    const amount = Number(number);
    if (!Number.isFinite(amount) || amount < 0) return null;
    const period = /(?:week|недел|\/\s*w\b)/i.test(text) ? 'week' : /(?:day|сут|день|\/\s*d\b)/i.test(text) ? 'day' : /(?:year|год|\/\s*y\b)/i.test(text) ? 'year' : 'month';
    return {amount, currency: currencies[0]!, period, from: /(?:\bfrom\b|\bот\s)/i.test(text)};
}

export function isGroundFloor(text: string) {
    return /^(?:ground(?:[ _-]*floor)?|gf|0|нулевой этаж|цоколь)(?:\b|$)/i.test(text.trim());
}

/** Compatibility with user notes and conversations preserved by the migration. */
function historicalWorkNotes(source: string) {
    const text = source.replace(/^(?:[ \t]*>[ \t]?)+/gm, '');
    if (/(?:Сообщение|Комментарий) пользователя(?:[,\s]+дословно)?\s*:|Пользователь:\s*[«"]\S|пользователь (?:уточнил|подтвердил|предположил|сообщил|написал|сказал|отметил|добавил)|подтверждено пользователем/iu.test(text)) return true;
    if (/\]\([^\n)]*(?:\/communications\/|correspondence[^/)]*\.json)/i.test(text)) return true;
    return text.split(/(?=^#{1,6}\s)/m).some(section => {
        const [heading = '', ...lines] = section.split('\n');
        if (!/^#{1,6}\s+(?:Комментарии пользователя|Комментарий пользователя|Исключение пользователя|Переписка|Переписки|WhatsApp|Чат)(?:\s|[·:—]|$)/iu.test(heading)) return false;
        return lines.some(line => {
            const content = line.replace(/^\s*[-*]\s*/, '').trim();
            return content && !/^(?:URL:|Статус архива:|комментарий:\s*$)/iu.test(content);
        });
    });
}

/** ANN is interpreted by domain scope; research never overwrites source statements. */
export function parseCard(source: string, file: string, options: { render?: boolean } = {}): Rental {
    validatePath(file);
    const match = cardFile.exec(file);
    if (!match) throw new Error('Ожидался файл карточки <раздел>/<папка>/index.md');
    const id = match[2]!, type = match[1] === 'listings' ? 'listing' : match[1] === 'buildings' ? 'location' : 'source';
    const document = parseMarkdown(source, {positions: true});
    const annotated = assertValid(interpretAnnotations(document));
    const heading = document.blocks.find(block => block.type === 'heading' && block.level === 1);
    if (!heading || !('inline' in heading)) throw new Error('Карточке нужен заголовок первого уровня');
    let sourceStart = Infinity, commentsStart = Infinity;
    for (const block of document.blocks) {
        if (block.type !== 'heading' || block.level !== 3) continue;
        if (plainText(block.inline).toLowerCase() === 'comments') commentsStart = block.position!.start.offset;
        const urls = annotated.annotations.filter(a => a.name === 'url' && a.position!.start.offset >= block.position!.start.offset && a.position!.end.offset <= block.position!.end.offset);
        if (urls.length) {
            if (sourceStart !== Infinity) throw new Error('У публикации один исходный раздел url');
            sourceStart = block.position!.start.offset;
        }
    }
    if (type === 'listing' && (!Number.isFinite(sourceStart) || !Number.isFinite(commentsStart) || sourceStart >= commentsStart)) throw new Error('Нужны исходный раздел со ссылкой url и следующий за ним раздел ### Comments');
    const endHeading = heading.position!.end.offset;
    const summaryEnd = Math.min(sourceStart, commentsStart);
    const summarySource = source.slice(endHeading, summaryEnd).trim();
    const listingSource = sourceStart < commentsStart ? source.slice(sourceStart, commentsStart).trim() : '';
    const commentsSource = Number.isFinite(commentsStart) ? source.slice(commentsStart).trim() : '';
    const properties: Rental['properties'] = {title: plainText(heading.inline)};
    let floorScope: Rental['floorScope'];
    const resultRelations: Rental['relations'] = [], links: Rental['links'] = [];
    for (const a of annotated.annotations) {
        const offset = a.position!.start.offset;
        // Accepted object facts may be recorded in Comments; source claims and
        // historical mentions of status there never replace the current values.
        if (offset >= commentsStart && !['floor', 'object-bedrooms'].includes(a.name)) continue;
        const inSource = offset >= sourceStart && offset < commentsStart;
        if (forbidden.has(a.name) || a.name.startsWith('map-')) throw new Error(`Свойство ${a.name} заменено новой схемой`);
        if (a.name === 'use') throw new Error('use применяется только в подборках');
        if (type === 'listing' && (currentFacts.has(a.name) || a.name.startsWith('object-')) && inSource) throw new Error(`${a.name} должно быть в summary`);
        if (type === 'listing' && sourceFacts.has(a.name) && !inSource) throw new Error(`${a.name} должно размечать текст источника`);
        if (a.name === 'floor') floorScope = inSource ? 'source' : 'object';
        let v: string | number | boolean = plainText(a);
        if (relations.has(a.name)) {
            if (!a.url) throw new Error(`${a.name}: нужна ссылка на карточку`);
            const targetFile = validatePath(resolvePath(file, decodeURIComponent(a.url)));
            const target = cardFile.exec(targetFile);
            const expected = a.name === 'source' ? 'sources' : a.name === 'building' ? 'buildings' : 'listings';
            if (!target || target[1] !== expected) throw new Error(`${a.name}: недопустимая цель ${targetFile}`);
            v = target[2]!;
            resultRelations.push({
                type: a.name,
                target: v,
                label: plainText(a),
                file: targetFile,
                targetId: v,
                targetUrl: cardUrl(targetFile, v)
            });
        } else if (['location', 'object-location', 'object-fake-location'].includes(a.name)) {
            point(a.url ?? '');
            v = a.url!;
        } else if (a.name === 'object-status') v = enumValue(String(v), objectLabels, a.name);
        else if (a.name === 'status') v = enumValue(String(v), publicationLabels, a.name);
        else if (a.name === 'location-status') v = enumValue(String(v), locationLabels, a.name);
        else if (a.name.endsWith('location-precision')) v = enumValue(String(v), precisions, a.name);
        else if (a.name === 'object-viewed') v = !['false', 'нет'].includes(String(v).toLowerCase());
        else if (['checked-at', 'object-viewing-at', 'available-from', 'published-at'].includes(a.name) && (!/^\d{4}-\d{2}-\d{2}(?:T.*(?:Z|[+-]\d{2}:\d{2}))?$/.test(String(v)) || !Number.isFinite(Date.parse(String(v))))) throw new Error(`${a.name}: нужна дата ISO 8601`);
        if (Object.hasOwn(properties, a.name) && (relations.has(a.name) && a.name !== 'possible-duplicate' || sourceFacts.has(a.name) || a.name === 'floor' || currentFacts.has(a.name) || a.name.startsWith('object-'))) throw new Error(`Повторное свойство ${a.name}`);
        if (properties[a.name] === undefined) properties[a.name] = v;
        else properties[a.name] = [...(Array.isArray(properties[a.name]) ? properties[a.name] : [properties[a.name]]) as string[], String(v)];
        if (a.url && !relations.has(a.name)) links.push({property: a.name, label: plainText(a), url: a.url});
    }
    if (type === 'listing' && !properties.source) throw new Error('У публикации должна быть связь source');
    if (properties.duplicate && (floorScope === 'object' || Object.keys(properties).some(k => k.startsWith('object-') || k === 'building'))) throw new Error('Общие свойства объекта должны быть только в основной карточке');
    const photos: Rental['photos'] = [];
    const collect = (nodes: readonly any[]) => {
        for (const n of nodes) {
            if (n.type === 'image') {
                const media = rentalMedia(file, id, n.url);
                if (!photos.some(p => p.key === media.path)) photos.push({
                    key: media.path,
                    listing_id: id,
                    filename: media.path.split('/').at(-1)!,
                    url: '/' + media.path.split('/').map(encodeURIComponent).join('/'),
                    within: media.within
                });
            }
            if (n.inline) collect(n.inline);
            if (n.children) collect(n.children);
        }
    };
    collect(document.blocks);
    const html = options.render === false ? '' : renderDocument(source, document.definitions, [], [], file, rentalMedia);
    return {
        id,
        file,
        type,
        format: 'markdown', floorScope,
        properties,
        relations: resultRelations,
        links,
        photos,
        source,
        summarySource,
        listingSource,
        commentsSource,
        hasWorkNotes: historicalWorkNotes(commentsSource) || annotated.annotations.some(a => a.position!.start.offset >= commentsStart && ['user-comment', 'correspondence'].includes(a.name) && !!plainText(a).trim()),
        html,
        descriptionHtml: html,
        updates: []
    };
}

export interface AnnotatedProperty {
    name: string;
    value: string;
    url?: string;
    scope: 'summary' | 'source' | 'comments';
    note?: string;
}

export interface ImportantNote {text: string; markdown?: boolean}
/** Authored comments and decision explanations precede specifications and conversations. */
export function importantNotes(rows: readonly AnnotatedProperty[]): ImportantNote[] {
    const notes: ImportantNote[] = [];
    for (const row of rows) if (['user-comment', 'comment', 'summary', 'status-summary', 'status-reason'].includes(row.name) && row.value.trim()) notes.push({text: row.value});
    for (const row of rows) if (row.name === 'object-status' && row.scope === 'summary' && row.note?.trim()) notes.push({text: row.note, markdown: true});
    return [...new Map(notes.map(note => [note.text.trim(), note])).values()];
}

/** The inspector exposes every annotation, including free properties in notes. */
export function cardProperties(rental: Pick<Rental, 'source' | 'file'>): AnnotatedProperty[] {
    const markdown = parseMarkdown(rental.source, {positions: true});
    const annotations = assertValid(interpretAnnotations(markdown)).annotations;
    const sourceStart = annotations.find(a => a.name === 'url')?.position?.start.offset ?? Infinity;
    const commentsStart = markdown.blocks.find(b => b.type === 'heading' && b.level === 3 && plainText(b.inline).toLowerCase() === 'comments')?.position?.start.offset ?? Infinity;
    return annotations.map(a => {
        const offset = a.position!.start.offset;
        const scope = offset >= commentsStart ? 'comments' : offset >= sourceStart ? 'source' : 'summary';
        let url = a.url;
        if (url && !/^[a-z][a-z\d+.-]*:/i.test(url)) {
            try {url = '/' + validatePath(resolvePath(rental.file, decodeURIComponent(url)));}
            catch {url = undefined;}
        }
        const tail = a.name === 'object-status' && scope === 'summary' ? rental.source.slice(a.position!.end.offset).split('\n')[0]!.replace(/^[.:—\s]+/, '') : '';
        return {name: a.name, value: a.url?.startsWith('geo:') ? a.url.slice(4) : plainText(a), url, scope, ...(tail ? {note: tail} : {})};
    });
}

/** Render one authored scope without rebuilding unrelated cards. */
export function renderCardPart(source: string, file: string) {
    const document = parseMarkdown(source);
    assertValid(interpretAnnotations(document));
    return renderDocument(source, document.definitions, [], [], file, rentalMedia);
}
