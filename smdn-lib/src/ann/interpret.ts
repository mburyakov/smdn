import type {MarkdownBlock, MarkdownDocument, MarkdownInline} from '../markdown/index.js';
import type {AnnotatedMarkdown, Annotation, Diagnostic, MarkdownLink, ReferenceDefinition} from './types.js';

/** Interpret parsed links. Source coordinates never determine semantics or order. */
export function interpretAnnotations(document: MarkdownDocument): AnnotatedMarkdown {
    const diagnostics: Diagnostic[] = [...document.diagnostics ?? []];
    const reserved = new Map<string, ReferenceDefinition>();
    for (const reference of document.references) {
        if (!reference.label || reserved.has(reference.label)) {
            diagnostics.push({code: 'ann.reference', message: `Повторная или пустая предопределённая метка «${reference.label}»`});
        } else reserved.set(reference.label, reference);
    }
    for (const definition of document.definitions) {
        if (definition.predefined) continue;
        const expected = reserved.get(definition.label);
        if (expected && (expected.url !== definition.url || expected.title !== definition.title)) {
            diagnostics.push({code: 'ann.reference-conflict',
                message: `Определение «${definition.label}» противоречит профилю`, position: definition.position});
        }
    }
    const annotations: Annotation[] = [];
    const links: MarkdownLink[] = [];
    const visitInline = (items: readonly MarkdownInline[]) => {
        for (const item of items) {
            if (item.type === 'link') {
                links.push(item);
                const serviceScheme = /^smdn:/i.test(item.url);
                const service = /^smdn:$/i.test(item.url);
                const prefix = /^smdn:/i.test(item.title ?? '');
                if (!item.autolink) {
                    if (serviceScheme && !service) {
                        diagnostics.push({code: 'ann.form', message: 'Служебный адрес должен быть ровно smdn:', position: item.position});
                    } else if (service || prefix) {
                        const name = service ? item.title : item.title!.slice(5);
                        if (!name || /[\p{White_Space}\p{Cc}]/u.test(name)) {
                            diagnostics.push({code: 'ann.name', message: 'Пустое или недопустимое имя свойства', position: item.position});
                        } else annotations.push({
                            name, md: item.md, form: service ? 'service' : 'link',
                            ...(service ? {} : {url: item.url}),
                            inline: item.inline, definition: item.definition, link: item,
                            ...(item.position ? {position: item.position} : {}),
                            ...(item.source === undefined ? {} : {source: item.source}),
                        });
                    }
                }
            }
            if ('inline' in item) visitInline(item.inline);
        }
    };
    const visitBlocks = (blocks: readonly MarkdownBlock[]) => {
        for (const block of blocks) {
            if ('inline' in block) visitInline(block.inline);
            else visitBlocks(block.children);
        }
    };
    visitBlocks(document.blocks);
    return {document, source: document.source, annotations, links, definitions: document.definitions, diagnostics};
}

/** CommonMark-decoded text is consumed directly, never decoded a second time. */
export function plainText(value: Annotation | readonly MarkdownInline[]): string {
    const items = 'inline' in value ? value.inline : value;
    const text = (nodes: readonly MarkdownInline[]): string => nodes.map(node => {
        if ('inline' in node) return text(node.inline);
        if (node.type === 'softbreak' || node.type === 'hardbreak') return ' ';
        return node.type === 'text' || node.type === 'code' ? node.value : '';
    }).join('');
    return text(items).replace(/\p{White_Space}+/gu, ' ').trim();
}

export function propertyReferences(names: readonly string[]) {
    return names.map(label => ({label, url: 'smdn:', title: label}));
}
