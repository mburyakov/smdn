import {assertValid, interpretAnnotations, plainText} from 'smdn/ann';
import {interpretCatalog} from 'smdn/cat';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import {parseReference} from 'smdn/ref';
import {itemContent} from '../cards/content.js';
import {renderCard, renderDocument} from '../cards/render.js';
import {cardUrl} from '../cards/address.js';
import {resolvePath, validatePath} from '../cards/paths.js';
import type {Card, Relation} from '../cards/cards.js';
import {rentalMedia} from './media.js';
import type {Rental} from './model.js';

export interface DocumentCard extends Card {
    identity?: string;
    targetFile?: string;
    targetIdentity?: string;
    historical?: boolean;
}
export interface RentalDocument {source: string; html: string; cards: DocumentCard[]; title: string}

/** A document retains its authored structure. Only explicit use items embed a target. */
export function parseDocument(source: string, file: string, rental?: Rental, options: {render?: boolean; card?: string} = {}): RentalDocument {
    const render = options.render !== false;
    const markdown = parseMarkdown(source, {positions: true});
    const annotations = assertValid(interpretAnnotations(markdown));
    const byLink = new Map(annotations.links.filter(link => /^smdn-ref:/i.test(link.url)).map(link => {
        const relation: Relation & {file?: string} = {label: plainText(link.inline), target: plainText(link.inline), type: link.title?.replace(/^smdn:/i, '') ?? 'ссылка'};
        try {
            const address = /^smdn-ref:$/i.test(link.url) ? undefined : parseReference(link.url);
            if (address && address.path.length !== 1) throw new Error('В ссылке ожидается один идентификатор');
            relation.target = address?.path[0] ?? relation.target;
            if (!relation.target || /[/\\\p{Cc}]/u.test(relation.target) || ['.', '..'].includes(relation.target)) throw new Error('Некорректный идентификатор');
            relation.file = address?.file === undefined ? `${relation.type === 'location' ? 'locations' : 'listings'}/${relation.target}.md` : validatePath(resolvePath(file, address.file));
            relation.targetId = relation.target;
            relation.targetUrl = cardUrl(relation.file, relation.target);
        } catch (error) {relation.error = (error as Error).message;}
        link.title = `smdn:${relation.type}`;
        return [link, relation] as const;
    }));
    const properties = Object.fromEntries(interpretAnnotations(markdown).annotations.map(annotation => [annotation.name, {multiple: true}]));
    const catalog = assertValid(interpretCatalog(markdown, {profile: {properties}}));
    const cards: DocumentCard[] = [];
    for (const node of catalog.nodes) {
        if (node.type !== 'item') continue;
        const links = node.annotations.map(annotation => byLink.get(annotation.link)).filter((link): link is NonNullable<typeof link> => !!link);
        const use = links.find(link => link.type === 'use');
        const first = (key: string) => {
            const property = node.properties[key];
            return String(Array.isArray(property) ? property[0] ?? '' : property ?? '');
        };
        const historical = first('type') === 'update';
        const identity = rental && !historical ? rental.id : first('name') || first('id');
        if (!use && !identity && !historical) continue;
        const name = historical ? `UPD ${first('date')}` : use?.label || identity;
        const display = render && (options.card === undefined || !use && !historical && identity === options.card);
        const own = display ? itemContent(source, node) : '';
        const ownLinks = interpretAnnotations({...markdown, blocks: [...(node.header ? [node.header] : []), ...node.description]}).links;
        const relations = ownLinks.flatMap(link => byLink.has(link) ? [byLink.get(link)!] : []);
        const id = `entry-${node.position!.start.line}`;
        cards.push({id, name, identity: identity || undefined, url: use?.targetUrl ?? cardUrl(file, identity || id), text: own,
            line: node.position!.start.line, endLine: node.position!.end.line - (node.position!.end.column === 1 ? 1 : 0), depth: 0, relations,
            html: display ? renderCard(own, markdown.definitions, relations, file, rental?.id ?? identity, historical ? '' : rental?.type === 'listing' ? 'id' : 'name', rental ? (path, _owner, media) => rentalMedia(path, rental.id, media) : undefined) : '',
            ...(use ? {use, targetFile: use.file, targetIdentity: use.target} : {}), historical});
    }
    const title = markdown.blocks.find(block => block.type === 'heading');
    return {source, title: title && 'inline' in title ? plainText(title.inline) : rental?.id ?? file,
        cards, html: render && options.card === undefined ? renderDocument(source, markdown.definitions, [...byLink.values()], cards, file,
            rental ? (path, _owner, media) => rentalMedia(path, rental.id, media) : undefined) : ''};
}
