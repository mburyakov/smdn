import {assertValid, interpretAnnotations, plainText} from 'smdn/ann';
import {interpretCatalog, nonEmptyString} from 'smdn/cat';
import type {CatalogNode} from 'smdn/cat';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import type {MarkdownLink} from 'smdn/markdown';
import {parseReference} from 'smdn/ref';
import {itemContent} from './content.js';
import {renderCard, renderDocument} from './render.js';
import {cardUrl} from './address.js';
import {directoryOf, resolvePath, validatePath} from './paths.js';

export interface Relation {
    target: string;
    label: string;
    type: string;
    targetId?: string;
    targetUrl?: string;
    error?: string;
    inherited?: boolean;
    inheritedFrom?: string;
}
export interface Card {
    id: string;
    name: string;
    url: string;
    html: string;
    text: string;
    line: number;
    endLine: number;
    depth: number;
    category?: string;
    relations: Relation[];
    use?: Relation;
    inspector?: Pick<Card, 'name' | 'url' | 'html' | 'text' | 'category' | 'relations'> & {incoming: Relation[]};
}

export interface CardDocument {cards: Card[]; html: string}
export interface ParsedCardDocument {
    names: readonly string[];
    render(targets?: ReadonlyMap<string, readonly string[]>): CardDocument;
}

export const cardId = (name: string) => 'card-' + btoa(Array.from(new TextEncoder().encode(name), byte => String.fromCharCode(byte)).join(''))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

export function readRelation(link: MarkdownLink, file: string): Relation {
    const compact = /^smdn-ref:$/i.test(link.url);
    const label = plainText(link.inline);
    const relation: Relation = {
        target: compact ? label : link.url.slice(9), label,
        type: compact ? link.title ?? 'ссылка' : /^smdn:/i.test(link.title ?? '') ? link.title!.slice(5) : 'ссылка',
    };
    try {
        if (compact) {
            if (link.autolink || !label) throw new Error('В метке короткой ссылки должно быть имя карточки');
            if (!relation.type || /[\p{White_Space}\p{Cc}]/u.test(relation.type)) throw new Error('Тип связи должен быть непустым именем без пробелов');
        } else {
            const address = parseReference(link.url);
            if (address.file !== undefined) validatePath(resolvePath(file, address.file));
            if (address.path.length !== 1) throw new Error('В адресной ссылке ожидается имя карточки; символ / кодируется как %2F');
            relation.target = address.path[0]!;
        }
    } catch (error) { relation.error = error instanceof Error ? error.message : String(error); }
    return relation;
}

/** name declares a card; use displays an occurrence of an existing card. */
export function readCards(source: string, file = 'cards.md'): Card[] {
    return readDocument(source, file).cards;
}

export function readDocument(source: string, file = 'cards.md', targets?: ReadonlyMap<string, readonly string[]>): CardDocument {
    const document = parseCardDocument(source, file).render(targets);
    return resolveUseCards(document, file, new Map([[file, document]]));
}

export function parseCardDocument(source: string, file = 'cards.md'): ParsedCardDocument {
    const document = parseMarkdown(source, {positions: true});
    const markdown = assertValid(interpretAnnotations(document));
    const byLink = new Map<MarkdownLink, Relation>();
    for (const link of markdown.links) {
        if (!/^smdn-ref:/i.test(link.url)) continue;
        const relation = readRelation(link, file);
        byLink.set(link, relation);
        link.title = ['category', 'use'].includes(relation.type) ? `smdn:${relation.type}` : undefined;
    }
    const catalog = assertValid(interpretCatalog(document, {profile: {
        properties: {
            // User properties are open and repeatable; only the application's
            // structural properties below impose additional constraints.
            ...Object.fromEntries(markdown.annotations.map(({name}) => [name, {multiple: true}])),
            name: {validate: nonEmptyString},
            use: {
                validate: nonEmptyString,
                read(annotation) {
                    const relation = byLink.get(annotation.link);
                    if (!relation || relation.error) throw new Error(relation?.error ?? 'use должна быть ссылкой smdn-ref:');
                    return relation.target;
                },
            },
            category: {
                validate: nonEmptyString,
                read(annotation) {
                    const relation = byLink.get(annotation.link);
                    if (!relation || relation.error) throw new Error(relation?.error ?? 'category должна быть ссылкой smdn-ref:');
                    return relation.target;
                },
            },
        },
        inherit: {category: {}},
    }}));
    const outside = interpretAnnotations({...document, blocks: document.blocks.filter(block => 'inline' in block)});
    if (outside.annotations.some(annotation => annotation.name === 'name')) {
        throw new Error('Карточки должны быть пунктами CAT: начните строку с - и укажите свойство name');
    }
    const parents = new Map<CatalogNode, CatalogNode>();
    const nodes = new Map(catalog.nodes.map(node => [node.key, node]));
    const depths = new Map<CatalogNode, number>();
    for (const node of catalog.nodes) {
        const parent = parents.get(node);
        depths.set(node, parent?.type === 'item' ? depths.get(parent)! + 1 : 0);
        for (const child of node.children) parents.set(child, node);
    }
    const names = new Set<string>();
    for (const node of catalog.nodes) {
        if (node.type !== 'item' || typeof node.properties.name !== 'string') continue;
        const name = node.properties.name;
        if (names.has(name)) throw new Error(`Строка ${node.position!.start.line}: повторное имя карточки «${name}»`);
        names.add(name);
    }
    return {names: [...names], render(targets = new Map()) {
        // The current source (including an unsaved draft) replaces its disk index.
        const files = new Map(targets);
        files.set(file, [...names]);
        const resolved = new Map<MarkdownLink, Relation>();
        for (const [link, original] of byLink) {
            const relation = {...original};
            resolved.set(link, relation);
            if (relation.error) continue;
            // Addressed references keep their explicit scope; compact references search siblings.
            const address = /^smdn-ref:$/i.test(link.url) ? undefined : parseReference(link.url);
            const targetFile = address?.file === undefined ? file : resolvePath(file, address.file);
            const matches = /^smdn-ref:$/i.test(link.url)
                ? [...files].filter(([candidate, names]) => directoryOf(candidate) === directoryOf(file) && names.includes(relation.target)).map(([candidate]) => candidate)
                : files.get(targetFile)?.includes(relation.target) ? [targetFile] : [];
            if (matches.length === 1) {
                relation.targetId = cardId(relation.target);
                if (matches[0] !== file) relation.targetUrl = cardUrl(matches[0]!, relation.target);
            } else relation.error = matches.length
                ? `Неоднозначная карточка «${relation.target}»: ${matches.join(', ')}`
                : `Карточка «${relation.target}» не найдена`;
        }
        const cards: Card[] = [];
        for (const node of catalog.nodes) {
            if (node.type !== 'item') continue;
            const named = typeof node.properties.name === 'string';
            const name = named ? node.properties.name as string : node.properties.use;
            if (typeof name !== 'string') continue;
            const use = !named ? resolved.get(node.provenance.use![0]!.annotation.link)! : undefined;
            const ownBlocks = [...(node.header ? [node.header] : []), ...node.description];
            const own = interpretAnnotations({...document, blocks: ownBlocks});
            const direct = own.links.flatMap(link => resolved.has(link) ? [{...resolved.get(link)!}] : []);
            const relations = [...direct];
            const origin = node.provenance.category?.[0];
            if (origin && origin.sourceKey !== node.key) {
                const ancestor = nodes.get(origin.sourceKey)!;
                relations.push({
                    ...resolved.get(origin.annotation.link)!, inherited: true,
                    inheritedFrom: ancestor.type === 'section' ? `раздел «${plainText(ancestor.heading.inline)}» со строки ${ancestor.position!.start.line}`
                        : typeof ancestor.properties.name === 'string' ? ancestor.properties.name : `группа со строки ${ancestor.position!.start.line}`,
                });
            }
            const text = itemContent(source, node);
            cards.push({
                id: use ? `card-use-${node.position!.start.line}` : cardId(name), name,
                url: use?.targetUrl ?? cardUrl(file, name), html: renderCard(text, document.definitions, direct, file, name), text,
                line: node.position!.start.line,
                endLine: node.position!.end.line - (node.position!.end.column === 1 ? 1 : 0),
                depth: depths.get(node)!,
                ...(typeof node.properties.category === 'string' ? {category: node.properties.category} : {}), relations,
                ...(use ? {use: {...use}} : {}),
            });
        }
        return {cards, html: renderDocument(source, document.definitions, [...resolved.values()], cards, file)};
    }};
}

/** Attach inspector data without inserting the target's body into the local Markdown. */
export function resolveUseCards(document: CardDocument, file: string, documents: ReadonlyMap<string, CardDocument>): CardDocument {
    return {...document, cards: document.cards.map(card => {
        if (!card.use?.targetId) return card;
        const url = card.use.targetUrl ?? cardUrl(file, card.use.target);
        for (const [targetFile, targetDocument] of documents) {
            const target = targetDocument.cards.find(candidate => !candidate.use && candidate.url === url);
            if (!target) continue;
            const qualify = (relation: Relation): Relation => relation.targetId
                ? {...relation, targetUrl: relation.targetUrl ?? cardUrl(targetFile, relation.target)} : {...relation};
            const incoming = targetDocument.cards.filter(source => !source.use).flatMap(source => source.relations
                .filter(relation => !relation.error && (relation.targetUrl ?? cardUrl(targetFile, relation.target)) === url)
                .map(relation => ({target: source.name, label: source.name, type: relation.type, targetId: source.id, targetUrl: source.url,
                    inherited: relation.inherited, inheritedFrom: relation.inheritedFrom})));
            return {...card, url: target.url, inspector: {
                name: target.name, url: target.url, html: target.html, text: target.text,
                ...(target.category !== undefined ? {category: target.category} : {}),
                relations: target.relations.map(qualify), incoming,
            }};
        }
        return card;
    })};
}
