import {interpretAnnotations} from '../../ann/index.js';
import {interpretCatalog} from '../../cat/index.js';
import type {Profile} from '../../cat/index.js';
import {parseMarkdown} from './parse.js';
import type {MarkdownItOptions} from './parse.js';

export {parseMarkdown, type MarkdownItOptions} from './parse.js';
export {renderCatalog, type RenderOptions, type InlineElement} from './render.js';

export function parseAnnotations(source: string, options: MarkdownItOptions = {}) {
    return interpretAnnotations(parseMarkdown(source, options));
}

export function parseCatalog(source: string, options: {profile?: Profile; positions?: boolean} = {}) {
    return interpretCatalog(parseMarkdown(source, {references: options.profile?.references, positions: options.positions}), options);
}
