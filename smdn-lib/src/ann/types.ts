import type {Diagnostic, MarkdownDocument, MarkdownInline, MarkdownLink, ReferenceDefinition, SourceLocation} from '../markdown/index.js';
export type {Diagnostic, Point, Position, PredefinedReference, MarkdownLink, ReferenceDefinition} from '../markdown/index.js';

export interface Annotation extends SourceLocation {
    name: string;
    md: string;
    /** Absent for the service address, present even for an empty pseudo-link URL. */
    url?: string;
    form: 'service' | 'link';
    inline: readonly MarkdownInline[];
    /** Identity of the parser-neutral link, also used by host renderers. */
    link: MarkdownLink;
    definition?: ReferenceDefinition;
}

export interface AnnotatedMarkdown {
    document: MarkdownDocument;
    source?: string;
    annotations: Annotation[];
    links: MarkdownLink[];
    definitions: readonly ReferenceDefinition[];
    diagnostics: Diagnostic[];
}

export class SmdnError extends Error {
    constructor(public readonly diagnostics: readonly Diagnostic[]) {
        super(diagnostics.map(d => {
            const place = d.position ? ` (${d.position.start.line}:${d.position.start.column})` : '';
            return `${d.code}${place}: ${d.message}`;
        }).join('\n'));
        this.name = 'SmdnError';
    }
}

export function assertValid<T extends {diagnostics: readonly Diagnostic[]}>(result: T): T {
    if (result.diagnostics.length) throw new SmdnError(result.diagnostics);
    return result;
}
