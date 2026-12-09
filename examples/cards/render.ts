import MarkdownIt, {type Token} from 'markdown-it';
import type {ReferenceDefinition} from 'smdn/markdown';
import type {Card, Relation} from './cards.js';
import {cardUrl, pathUrl} from './address.js';
import {mediaUrl} from './media.js';
import {directoryOf} from './paths.js';

export type MediaResolver = (file: string, owner: string | undefined, source: string) => {path: string; within: string};
export function renderCard(source: string, definitions: readonly ReferenceDefinition[], relations: readonly Relation[], file: string, name: string, identityProperty = 'name', resolveMedia?: MediaResolver): string {
    return renderMarkdown(source, definitions, relations, true, file, [], name, identityProperty, resolveMedia);
}

export function renderDocument(source: string, definitions: readonly ReferenceDefinition[], relations: readonly Relation[], cards: readonly Card[], file: string, resolveMedia?: MediaResolver): string {
    return renderMarkdown(source, definitions, relations, false, file, cards, undefined, 'name', resolveMedia);
}

function renderMarkdown(source: string, definitions: readonly ReferenceDefinition[], relations: readonly Relation[], hideName: boolean, file: string, cards: readonly Card[] = [], name?: string, identityProperty = 'name', resolveMedia?: MediaResolver): string {
    const md = new MarkdownIt('commonmark');
    const renderImage = md.renderer.rules.image!;
    md.renderer.rules.image = (tokens, index, options, env, renderer) => {
        const token = tokens[index]!;
        const error = token.meta?.mediaError as string | undefined;
        const alt = renderer.renderInlineAsText(token.children ?? [], options, env) || 'Фото';
        const title = md.utils.escapeHtml(String(error ?? token.attrGet('title') ?? alt));
        const image = error ? '' : renderImage(tokens, index, options, env, renderer);
        return `<span class="card-media ${hideName ? 'media-large' : 'media-inline'}${error ? ' is-missing' : ''}" title="${title}">${image}<span class="media-placeholder" role="img" aria-label="${md.utils.escapeHtml(error ?? `Фото недоступно: ${alt}`)}">▧<span class="media-caption"> ${md.utils.escapeHtml(alt)}</span></span></span>`;
    };
    // Keep CommonMark's raw HTML boundaries but emit their source as escaped text.
    md.renderer.rules.html_inline = (tokens, index) => md.utils.escapeHtml(tokens[index]!.content);
    md.renderer.rules.html_block = (tokens, index) => `<pre class="raw-html">${md.utils.escapeHtml(tokens[index]!.content)}</pre>\n`;
    const normalize = md.normalizeLink.bind(md);
    md.normalizeLink = url => /^smdn-ref:/i.test(url) ? url : normalize(url);
    const references = Object.create(null) as Record<string, {href: string; title: string}>;
    for (const definition of definitions) {
        if (!Object.hasOwn(references, definition.label)) references[definition.label] = {href: definition.url, title: definition.title};
    }
    const tokens = md.parse(source, {references});
    const resource = (url: string) => {
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) return url;
        const target = new URL(url, 'http://smdn.local' + pathUrl(file));
        return target.pathname + target.search + target.hash;
    };
    let relationIndex = 0;
    const decorate = (children: Token[], owner: string | undefined) => {
        const stack: Token[] = [];
        for (const token of children) {
            if (token.type === 'link_open') {
                const url = String(token.attrGet('href') ?? '');
                const title = String(token.attrGet('title') ?? '');
                if (/^smdn-ref:/i.test(url)) {
                    const relation = relations[relationIndex++]!;
                    token.attrs = [];
                    if (relation.targetId) {
                        token.attrSet('href', relation.targetUrl ?? cardUrl(file, relation.target));
                        token.attrSet('data-card-target', relation.targetId);
                        token.attrSet('class', 'card-reference');
                        token.attrSet('title', `${relation.type}: ${relation.target}`);
                    } else {
                        token.tag = 'span';
                        token.attrSet('class', 'missing-reference');
                        token.attrSet('title', relation.error ?? 'Недоступная ссылка');
                    }
                } else if (/^smdn:$/i.test(url)) {
                    token.tag = 'span';
                    token.attrs = [['data-property', title]];
                } else {
                    token.attrSet('href', resource(url));
                    if (/^smdn:/i.test(title)) {
                        token.attrSet('data-property', title.slice(5));
                        token.attrSet('title', title.slice(5));
                    }
                }
                stack.push(token);
            } else if (token.type === 'link_close') token.tag = stack.pop()?.tag ?? token.tag;
            if (token.type === 'image') {
                try {
                    // Logical paths are resolved by the browser's storage adapter. No
                    // src is emitted, so inserting HTML cannot bypass that adapter.
                    const media = resolveMedia?.(file, owner, String(token.attrGet('src') ?? '')) ?? {
                        path: decodeURIComponent(mediaUrl(file, owner, String(token.attrGet('src') ?? '')).slice(1)),
                        within: (directoryOf(file) ? directoryOf(file) + '/' : '') + owner,
                    };
                    token.attrs = (token.attrs ?? []).filter(([key]) => key !== 'src');
                    token.attrSet('data-media-path', media.path);
                    token.attrSet('data-media-root', media.within);
                    token.attrSet('loading', 'lazy');
                    token.attrSet('decoding', 'async');
                } catch (error) {
                    token.meta = {...token.meta, mediaError: (error as Error).message};
                }
            }
            // Match the annotation walker, including links inside image alt text.
            if (token.children) decorate(token.children, owner);
        }
    };
    const byLine = new Map(cards.map(card => [card.line - 1, card]));
    const owners: (string | undefined)[] = [name];
    for (const token of tokens) {
        const card = token.type === 'list_item_open' && token.map ? byLine.get(token.map[0]) : undefined;
        if (token.type === 'list_item_open') owners.push(card?.name ?? owners.at(-1));
        if (token.children) decorate(token.children, owners.at(-1));
        if (token.type === 'list_item_close') owners.pop();
        if (token.type !== 'list_item_open') continue;
        if ((token.markup === '.' || token.markup === ')') && /^[0-9]+$/.test(token.info)) {
            token.attrSet('value', token.info);
            token.attrSet('data-marker', token.info + token.markup);
        }
        if (!card) continue;
        token.attrSet('id', card.id);
        token.attrSet('data-card-id', card.id);
        token.attrSet('tabindex', '0');
        token.attrSet('aria-label', card.name);
    }
    if (hideName && tokens[1]?.type === 'inline') {
        const children = tokens[1].children ?? [];
        for (let i = 0; i < children.length; i++) {
            if (children[i]!.type !== 'link_open' || children[i]!.attrGet('data-property') !== identityProperty) continue;
            let end = i + 1;
            while (end < children.length && children[end]!.type !== 'link_close') end++;
            children.splice(i, end - i + 1);
            i--;
        }
        if (!children.some(token => token.type === 'image') && !md.renderer.renderInline(children, md.options, {}).replace(/<[^>]*>/g, '').trim()) tokens.splice(0, 3);
    }
    return md.renderer.render(tokens, md.options, {});
}
