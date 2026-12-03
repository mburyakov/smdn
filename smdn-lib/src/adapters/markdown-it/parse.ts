import MarkdownIt, {type Token} from 'markdown-it';
import type {
    MarkdownBlock, MarkdownContentBlock, MarkdownDocument, MarkdownInline, MarkdownLink,
    Position, PredefinedReference, ReferenceDefinition,
} from '../../markdown/index.js';
import {sourceMap} from './source-map.js';

export interface MarkdownItOptions {
    references?: readonly PredefinedReference[];
    /** Restore precise source coordinates; disabled for semantic parsing. */
    positions?: boolean;
}

interface LinkMetadata {
    md: string;
    start?: number;
    end?: number;
    link?: MarkdownLink;
}
interface TokenMetadata {
    smdn?: LinkMetadata;
    label?: string;
    definition?: ReferenceDefinition;
}
export function tokenMeta(token: Token): TokenMetadata {
    return (token.meta ??= {}) as TokenMetadata;
}

interface BlockTokens { start: number; end: number }
interface RenderState {
    tokens: Token[];
    blocks: WeakMap<MarkdownBlock, BlockTokens>;
}
/** Host-only state is kept out of the parser-neutral document and public types. */
export const renderStates = new WeakMap<MarkdownDocument, RenderState>();

export function parseMarkdown(source: string, options: MarkdownItOptions = {}): MarkdownDocument {
    const md = new MarkdownIt('commonmark');
    md.normalizeLink = value => value;
    md.validateLink = () => true;
    const positions = options.positions ? sourceMap(source) : undefined;
    const lines = source.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? [];
    const blockSource = (token: Token) => token.map ? lines.slice(...token.map).join('') : token.content;
    const location = (token: Token) => positions && token.map ? {
        position: positions.block(token.map), source: blockSource(token),
    } : {};
    const definitions: ReferenceDefinition[] = [];
    const references = (options.references ?? []).map(ref => ({
        ...ref, label: md.utils.normalizeReference(ref.label), predefined: true,
    }));
    const reserved = new Map<string, ReferenceDefinition>();
    for (const ref of references) if (ref.label && !reserved.has(ref.label)) reserved.set(ref.label, ref);

    // Collect every definition, including duplicates normally discarded by CommonMark.
    const referenceRule = md.block.ruler.__rules__.find(rule => rule.name === 'reference')!.fn;
    md.block.ruler.at('reference', (state, start, end, silent) => {
        if (silent) return referenceRule(state, start, end, silent);
        const previous = state.env.references;
        state.env.references = Object.create(null) as NonNullable<typeof previous>;
        const tokenStart = state.tokens.length;
        const ok = referenceRule(state, start, end, silent);
        const found = state.env.references;
        state.env.references = previous ?? Object.create(null) as NonNullable<typeof previous>;
        if (ok) {
            const token = state.tokens[tokenStart]!;
            const label = tokenMeta(token).label!;
            const ref = found[label]!;
            const definition: ReferenceDefinition = {
                label, url: ref.href, title: ref.title, predefined: false, ...location(token),
            };
            definitions.push(definition);
            tokenMeta(token).definition = definition;
            if (!Object.hasOwn(state.env.references!, label)) state.env.references![label] = ref;
        }
        return ok;
    });
    md.core.ruler.after('block', 'smdn_references', state => {
        state.env.references ??= Object.create(null) as NonNullable<typeof state.env.references>;
        for (const [label, ref] of reserved) {
            if (!Object.hasOwn(state.env.references, label)) {
                state.env.references[label] = {href: ref.url, title: ref.title};
                definitions.push(ref);
            }
        }
    });

    // Capture the label at the parser's own link rule. No source search or
    // absolute coordinates are needed to obtain the ANN value.
    let inlineBase = 0;
    for (const name of ['link', 'autolink'] as const) {
        const rule = md.inline.ruler.__rules__.find(rule => rule.name === name)!.fn;
        md.inline.ruler.at(name, (state, silent) => {
            const start = state.pos;
            const tokenStart = state.tokens.length;
            const labelEnd = name === 'link' && state.src[start] === '['
                ? md.helpers.parseLinkLabel(state, start, true) : -1;
            const ok = rule(state, silent);
            if (ok && !silent) {
                const open = state.tokens.slice(tokenStart).find(token => token.type === 'link_open');
                if (open) tokenMeta(open).smdn = {
                    md: name === 'link' ? state.src.slice(start + 1, labelEnd) : state.src.slice(start + 1, state.pos - 1),
                    ...(positions ? {start: inlineBase + start, end: inlineBase + state.pos} : {}),
                };
            }
            return ok;
        });
    }
    if (positions) {
        const imageRule = md.inline.ruler.__rules__.find(rule => rule.name === 'image')!.fn;
        md.inline.ruler.at('image', (state, silent) => {
            const previous = inlineBase;
            inlineBase += state.pos + 2;
            try { return imageRule(state, silent); }
            finally { inlineBase = previous; }
        });
    }

    const tokens = md.parse(source, {});
    const byLabel = new Map<string, ReferenceDefinition>();
    for (const definition of definitions) if (!byLabel.has(definition.label)) byLabel.set(definition.label, definition);
    const convertInline = (tokens: readonly Token[], locate?: (start: number, end: number) => Position): MarkdownInline[] => {
        const root: MarkdownInline[] = [];
        const stack = [root];
        for (const token of tokens) {
            if (token.nesting === -1) { stack.pop(); continue; }
            const target = stack.at(-1)!;
            if (token.type === 'link_open') {
                const meta = tokenMeta(token).smdn!;
                const position = locate && meta.start !== undefined && meta.end !== undefined ? locate(meta.start, meta.end) : undefined;
                const inline: MarkdownInline[] = [];
                const link: MarkdownLink = {
                    type: 'link', md: meta.md, url: String(token.attrGet('href') ?? ''),
                    title: token.attrGet('title') === null ? undefined : String(token.attrGet('title')),
                    inline, autolink: token.info === 'auto',
                    definition: byLabel.get(tokenMeta(token).label ?? ''),
                    ...(position ? {position, source: source.slice(position.start.offset, position.end.offset)} : {}),
                };
                meta.link = link;
                target.push(link);
                stack.push(inline);
            } else if (token.type === 'image') target.push({
                type: 'image', url: String(token.attrGet('src') ?? ''),
                title: token.attrGet('title') === null ? undefined : String(token.attrGet('title')),
                inline: convertInline(token.children ?? [], locate),
            });
            else if (token.nesting === 1) {
                const inline: MarkdownInline[] = [];
                target.push({type: token.type === 'em_open' ? 'emphasis' : token.type === 'strong_open' ? 'strong' : 'span', inline});
                stack.push(inline);
            } else if (token.type === 'text' || token.type === 'code_inline' || token.type === 'html_inline') {
                target.push({type: token.type === 'text' ? 'text' : token.type === 'code_inline' ? 'code' : 'html', value: token.content});
            } else if (token.type === 'softbreak' || token.type === 'hardbreak') target.push({type: token.type});
        }
        return root;
    };

    const blocks: MarkdownBlock[] = [];
    const frames: {block: MarkdownBlock; start: number}[] = [];
    const blockTokens = new WeakMap<MarkdownBlock, BlockTokens>();
    for (const [index, token] of tokens.entries()) {
        if (token.nesting === -1) {
            const frame = frames.pop()!;
            blockTokens.set(frame.block, {start: frame.start, end: index});
            continue;
        }
        if (token.type === 'inline') {
            const parent = frames.at(-1)?.block;
            if (parent && 'inline' in parent) {
                parent.md = token.content;
                parent.inline = convertInline(token.children ?? [], positions?.inline(token));
            }
            continue;
        }
        const position = positions && token.map ? {position: positions.block(token.map)} : {};
        let block: MarkdownBlock;
        if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') block = {type: 'list', children: [], ...position};
        else if (token.type === 'list_item_open') {
            const marker = token.markup === '.' || token.markup === ')'
                ? {ordered: true as const, format: `N${token.markup}`, text: token.info + token.markup, value: token.info}
                : {ordered: false as const, format: token.markup, text: token.markup};
            block = {
                type: 'item', children: [], ...position, marker,
            };
        } else {
            const spelling = blockSource(token);
            const common = {md: spelling, ...position, ...(positions && token.map ? {source: spelling} : {})};
            if (token.type === 'blockquote_open') block = {type: 'blockquote', children: [], ...common};
            else if (token.type === 'heading_open') block = {type: 'heading', level: Number(token.tag.slice(1)), inline: [], ...common};
            else if (token.type === 'paragraph_open' || token.nesting === 0) block = {
                type: token.type === 'paragraph_open' ? 'paragraph' : 'block',
                inline: [], ...common,
            } satisfies MarkdownContentBlock;
            else block = {type: 'container', children: [], ...common};
        }
        const parent = frames.at(-1)?.block;
        const target = parent && 'children' in parent ? parent.children as MarkdownBlock[] : blocks;
        target.push(block);
        blockTokens.set(block, {start: index, end: index});
        if (token.nesting === 1) frames.push({block, start: index});
    }
    const document: MarkdownDocument = {source, blocks, definitions, references};
    renderStates.set(document, {tokens, blocks: blockTokens});
    return document;
}
