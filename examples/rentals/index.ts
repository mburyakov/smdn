import {plainText} from 'smdn/ann';
import type {Annotation} from 'smdn/ann';
import {defineProfile, interpretCatalog, nonEmptyString} from 'smdn/cat';
import type {Profile} from 'smdn/cat';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import type {MarkdownBlock, MarkdownInline, MarkdownLink} from 'smdn/markdown';

const address = (annotation: Annotation) => annotation.url ?? plainText(annotation);
export const rentalsProfile = defineProfile({
    properties: {
        title: {required: node => node.type === 'item'}, type: {required: node => node.type === 'item'},
        id: {required: node => node.type === 'item', validate: nonEmptyString},
        source: {read: address}, price: {read: annotation => Number(plainText(annotation))},
        bedrooms: {}, floor: {}, status: {}, 'agency-ref': {}, 'location-kind': {},
        location: {}, duplicate: {}, attachment: {multiple: true, read: address},
    },
});

/** Prepare this example's short REF relation types for the existing ANN/CAT API. */
export function parseRentals(source: string, options: {profile?: Profile; positions?: boolean} = {}) {
    const document = parseMarkdown(source, {positions: options.positions, references: options.profile?.references});
    const diagnostics = [...document.diagnostics ?? []];
    const inline = (items: readonly MarkdownInline[]) => {
        for (const item of items) {
            if (item.type === 'link' && /^smdn-ref:$/i.test(item.url)) {
                if (item.autolink || !plainText(item.inline)) diagnostics.push({
                    code: 'rentals.reference', message: 'Видимый текст ссылки должен содержать ID карточки', position: item.position,
                });
                // The URL and visible ID stay intact; only the type becomes an ANN property.
                if (item.title !== undefined) item.title = `smdn:${item.title}`;
            }
            if ('inline' in item) inline(item.inline);
        }
    };
    const blocks = (items: readonly MarkdownBlock[]) => {
        for (const item of items) {
            if ('inline' in item) inline(item.inline);
            else blocks(item.children);
        }
    };
    blocks(document.blocks);
    document.diagnostics = diagnostics;
    return interpretCatalog(document, options);
}

/** The library index receives an encoded address derived solely from the visible ID. */
export function referenceAddress(value: string | MarkdownLink): string {
    if (typeof value !== 'string' && !/^smdn-ref:$/i.test(value.url)) return value.url;
    const id = typeof value === 'string' ? value : plainText(value.inline);
    if (!id) throw new Error('В ссылке отсутствует ID карточки');
    return `smdn-ref:${encodeURIComponent(id)}`;
}
