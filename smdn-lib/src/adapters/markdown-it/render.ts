import MarkdownIt, {type Token} from 'markdown-it';
import {assertValid} from '../../ann/index.js';
import type {Annotation, MarkdownLink} from '../../ann/index.js';
import {projectCatalog} from '../../cat/index.js';
import type {Catalog, CatalogNode, CatalogSection, Projection} from '../../cat/index.js';
import {renderStates, tokenMeta} from './parse.js';

export interface InlineElement {
    tag: 'a' | 'span';
    attributes?: Record<string, string | undefined>;
}
export interface RenderOptions {
    projection?: Projection;
    idPrefix?: string;
    allowHtml?: boolean;
    annotation?: (annotation: Annotation, node: CatalogNode | undefined) => InlineElement | undefined;
    link?: (link: MarkdownLink, node: CatalogNode | undefined) => InlineElement | undefined;
}

/** Render the parsed tokens: filtering never reparses Markdown or renumbers it. */
export function renderCatalog(catalog: Catalog, options: RenderOptions = {}): string {
    assertValid(catalog);
    const state = renderStates.get(catalog.document);
    if (!state) throw new Error('Для этого документа нет токенов адаптера markdown-it; используйте рендерер его приложения');
    const projection = options.projection ?? projectCatalog(catalog);
    if (projection.catalog !== catalog) throw new Error('Проекция принадлежит другому каталогу');
    const renderer = new MarkdownIt('commonmark', {html: options.allowHtml ?? false});
    const annotations = new Map(catalog.annotations.map(annotation => [annotation.link, annotation]));
    const clone = (token: Token): Token => {
        const result = Object.assign(new MarkdownIt.Token(token.type, token.tag, token.nesting), token);
        result.attrs = token.attrs?.map(([key, value]) => [key, value]) ?? null;
        result.children = token.children?.map(clone) ?? null;
        return result;
    };
    const decorate = (tokens: Token[], node?: CatalogNode) => {
        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i]!;
            if (token.children) decorate(token.children, node);
            const meta = tokenMeta(token).smdn;
            if (token.type !== 'link_open' || !meta?.link) continue;
            const {link} = meta;
            const annotation = annotations.get(link);
            let element = annotation ? options.annotation?.(annotation, node) : undefined;
            element ??= options.link?.(link, node);
            element ??= annotation?.form === 'service'
                ? {tag: 'span', attributes: {'data-property': annotation.name}}
                : /^smdn-ref:/i.test(link.url)
                    ? {tag: 'span', attributes: {'data-smdn-ref': link.url}}
                    : {tag: 'a', attributes: {href: link.url, ...(link.title ? {title: link.title} : {})}};
            const attrs = {...element.attributes};
            if (attrs.href !== undefined) {
                if (renderer.validateLink(attrs.href)) attrs.href = renderer.normalizeLink(attrs.href);
                else delete attrs.href;
            }
            token.tag = element.tag;
            token.attrs = Object.entries(attrs).filter((entry): entry is [string, string] => entry[1] !== undefined);
            let close = i + 1;
            while (close < tokens.length && tokens[close]!.type !== 'link_close') close++;
            if (tokens[close]) tokens[close]!.tag = element.tag;
        }
    };
    const ranges = new Map<CatalogNode, {start: number; end: number}>();
    const sections: CatalogSection[] = [];
    for (const node of catalog.nodes) {
        if (node.type === 'item') ranges.set(node, state.blocks.get(node.item)!);
        else {
            const start = state.blocks.get(node.heading)!.start;
            while (sections.length && sections.at(-1)!.level >= node.level) {
                ranges.get(sections.pop()!)!.end = start - 1;
            }
            ranges.set(node, {start, end: state.tokens.length - 1});
            sections.push(node);
        }
    }
    const byStart = new Map(catalog.nodes.map(node => [ranges.get(node)!.start, node]));
    const out: Token[] = [];
    const stack: CatalogNode[] = [];
    for (let i = 0; i < state.tokens.length; i++) {
        while (stack.length && ranges.get(stack.at(-1)!)!.end < i) stack.pop();
        const node = byStart.get(i);
        if (node && !projection.visible.has(node.key)) { i = ranges.get(node)!.end; continue; }
        if (node) stack.push(node);
        const token = clone(state.tokens[i]!);
        if (node) {
            token.attrSet('id', `${options.idPrefix ?? 'smdn-'}${node.key}`);
            token.attrSet('data-kind', node.type === 'section' ? 'section' : node.marker.format);
            if (node.marker?.ordered) {
                // HTML's li[value] accepts decimal integers. Other marker
                // notations remain available verbatim in data-marker.
                if (/^[0-9]+$/.test(node.marker.value)) token.attrSet('value', node.marker.value);
                token.attrSet('data-marker', node.marker.text);
            }
        }
        if (token.children) decorate(token.children, stack.at(-1));
        out.push(token);
    }
    // Raw HTML remains in the semantic parse, with opt-in emission.
    renderer.renderer.rules.html_inline = (tokens, index) => options.allowHtml
        ? tokens[index]!.content : renderer.utils.escapeHtml(tokens[index]!.content);
    renderer.renderer.rules.html_block = renderer.renderer.rules.html_inline;
    // Image destinations are not ANN and still need normal HTML URL policy.
    const image = renderer.renderer.rules.image!;
    renderer.renderer.rules.image = (tokens, index, config, env, self) => {
        const token = tokens[index]!;
        const url = String(token.attrGet('src') ?? '');
        token.attrSet('src', renderer.validateLink(url) ? renderer.normalizeLink(url) : '');
        return image(tokens, index, config, env, self);
    };
    return renderer.renderer.render(out, renderer.options, {});
}
