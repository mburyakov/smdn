import {assertValid, interpretAnnotations, plainText} from 'smdn/ann';
import {interpretCatalog} from 'smdn/cat';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import {parseReference} from 'smdn/ref';
import {itemContent} from '../cards/content.js';
import {renderCard, renderDocument} from '../cards/render.js';
import {cardUrl, pathUrl} from '../cards/address.js';
import {resolvePath, validatePath} from '../cards/paths.js';
import type {Card, Relation} from '../cards/cards.js';
import {rentalMedia} from './media.js';
import type {Rental} from './model.js';
import type {AnnotatedProperty} from './profile.js';
import {isMessagesFile, renderConversation} from './conversations.js';
import {parseMessages, type MessageConversation} from '../cards/messages.js';

export interface DocumentCard extends Card {
    properties?: AnnotatedProperty[];
    identity?: string;
    targetFile?: string;
    targetIdentity?: string;
    historical?: boolean;
}
export interface RentalDocument {source: string; html: string; cards: DocumentCard[]; title: string; kind?: 'messages'; conversation?: MessageConversation}

/** A document retains its authored structure. Only explicit use items embed a target. */
export function parseDocument(source: string, file: string, rental?: Rental, options: {render?: boolean; card?: string} = {}): RentalDocument {
    const render = options.render !== false;
    if (isMessagesFile(file)) {
        const conversation = parseMessages(source);
        return {source, kind: 'messages', title: conversation.title, cards: [], conversation, html: render ? renderConversation(conversation, file) : ''};
    }
    if (rental?.format === 'markdown') {
        const markdown = parseMarkdown(source);
        assertValid(interpretAnnotations(markdown));
        const body = render ? renderDocument(source, markdown.definitions, [], [], file, rentalMedia) : '';
        const history = pathUrl(file.replace(/index\.md$/, 'history.md'));
        const html = body + (render ? `<p><a href="${history}">История</a></p>` : '');
        const card: DocumentCard = {id:'entry-1',name:String(rental.properties.title),identity:rental.id,url:cardUrl(file,rental.id),text:source,line:1,endLine:source.split('\n').length,depth:0,relations:rental.relations,html};
        return {source,title:card.name,cards:[card],html:render ? `<article data-card-id="entry-1" id="entry-1" tabindex="0">${html}</article>` : ''};
    }
    const historyOwner = /^(listings|buildings)\/([^/]+)\/history\.md$/.exec(file);
    const renderFile = historyOwner ? `${historyOwner[1] === 'buildings' ? 'locations' : 'listings'}/${historyOwner[2]}.md` : file;
    const mediaResolver = rental ? (path: string, _owner: string | undefined, media: string) => rentalMedia(path, rental.id, media) : historyOwner ? (_path: string, _owner: string | undefined, media: string) => {const result = rentalMedia(renderFile, historyOwner[2], media); return {path: result.path.replace(/^locations\//, 'buildings/'), within: result.within.replace(/^locations\//, 'buildings/')};} : undefined;
    const markdown = parseMarkdown(source, {positions: true});
    const annotations = assertValid(interpretAnnotations(markdown));
    const byLink = new Map(annotations.links.filter(link => /^smdn-ref:/i.test(link.url) || link.title === 'smdn:use').map(link => {
        const relation: Relation & {file?: string} = {label: plainText(link.inline), target: plainText(link.inline), type: link.title?.replace(/^smdn:/i, '') ?? 'ссылка'};
        try {
            if (link.title === 'smdn:use' && !/^smdn-ref:/i.test(link.url)) {
                const targetFile = validatePath(resolvePath(file,decodeURIComponent(link.url)));
                const match = /^(listings|buildings|sources)\/([^/]+)\/index\.md$/.exec(targetFile);
                if (!file.startsWith('collections/') || !match) throw new Error('use должен вести из подборки на файл карточки');
                relation.target=match[2]!;relation.file=targetFile;relation.targetId=relation.target;relation.targetUrl=cardUrl(targetFile,relation.target);
                return [link,relation] as const;
            }
            const address = /^smdn-ref:$/i.test(link.url) ? undefined : parseReference(link.url);
            if (address && address.path.length !== 1) throw new Error('В ссылке ожидается один идентификатор');
            relation.target = address?.path[0] ?? relation.target;
            if (!relation.target || /[/\\\p{Cc}]/u.test(relation.target) || ['.', '..'].includes(relation.target)) throw new Error('Некорректный идентификатор');
            relation.file = address?.file === undefined ? `${relation.type === 'location' ? 'locations' : 'listings'}/${relation.target}.md` : validatePath(resolvePath(renderFile, address.file));
            if (historyOwner) relation.file = relation.file.replace(/^(listings)\/([^/]+)\.md$/, '$1/$2/index.md').replace(/^locations\/([^/]+)\.md$/, 'buildings/$1/index.md');
            relation.targetId = relation.target;
            relation.targetUrl = cardUrl(relation.file, relation.target);
        } catch (error) {relation.error = (error as Error).message;}
        link.title = `smdn:${relation.type}`;
        return [link, relation] as const;
    }));
    const refRelations = new Set(annotations.links.filter(link => /^smdn-ref:/i.test(link.url)).map(link => byLink.get(link)!));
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
            html: display ? renderCard(own, markdown.definitions, relations.filter(r => refRelations.has(r)), renderFile, rental?.id ?? identity, historical ? '' : rental?.type === 'listing' ? 'id' : 'name', mediaResolver) : '',
            ...(use ? {use, targetFile: use.file, targetIdentity: use.target} : {}), historical});
    }
    const title = markdown.blocks.find(block => block.type === 'heading');
    return {source, title: title && 'inline' in title ? plainText(title.inline) : rental?.id ?? file,
        cards, html: render && options.card === undefined ? renderDocument(source, markdown.definitions, [...byLink.values()].filter(r => refRelations.has(r)), cards, renderFile,
            mediaResolver) : ''};
}
