/** Parser-neutral input to SMdN. All collections follow document order. */

/** UTF-16 offsets/columns, one-based lines/columns, half-open ranges. */
export interface Point { offset: number; line: number; column: number }
export interface Position { start: Point; end: Point }
export interface Diagnostic { code: string; message: string; position?: Position }

export interface SourceLocation {
    position?: Position;
    /** Original spelling, when the adapter can provide it. */
    source?: string;
}

export interface PredefinedReference { label: string; url: string; title: string }
export interface ReferenceDefinition extends PredefinedReference, SourceLocation {
    /** Label already normalized according to CommonMark by the adapter. */
    label: string;
    predefined: boolean;
}

export interface MarkdownLink extends SourceLocation {
    type: 'link';
    /** Label Markdown after block parsing; entities/escapes remain spelled out. */
    md: string;
    /** CommonMark-decoded destination/title, before HTML URI normalization. */
    url: string;
    title?: string;
    inline: readonly MarkdownInline[];
    definition?: ReferenceDefinition;
    autolink: boolean;
}

/** Structural roles, not an enumeration of supported Markdown syntaxes. */
export type MarkdownInline =
    | {type: 'text' | 'code' | 'html'; value: string}
    | {type: 'softbreak' | 'hardbreak'}
    /** Transparent inline formatting. */
    | {type: 'emphasis' | 'strong' | 'span'; inline: readonly MarkdownInline[]}
    | {type: 'image'; url: string; title?: string; inline: readonly MarkdownInline[]}
    | MarkdownLink;

interface MarkerFormat {
    /** Open format identifier agreed by adapters/profiles, not interpreted by core. */
    format: string;
    /** Exact source marker, excluding separating whitespace: e.g. '03.'. */
    text: string;
}
/** Ordering and notation are separate; labels retain their source spelling. */
export type ListMarker = MarkerFormat & (
    | {ordered: false; value?: never}
    /** Exact label used for child REF addressing; no numeric conversion. */
    | {ordered: true; value: string}
);
interface BlockSource extends SourceLocation { md: string }
export interface MarkdownTextBlock extends BlockSource {
    type: 'paragraph' | 'block';
    inline: readonly MarkdownInline[];
}
export interface MarkdownHeading extends BlockSource {
    type: 'heading';
    /** Independent of ATX or Setext spelling. */
    level: number;
    inline: readonly MarkdownInline[];
}
export type MarkdownContentBlock = MarkdownTextBlock | MarkdownHeading;
export interface MarkdownContainer extends BlockSource {
    /** A container is transparent to CAT traversal; a blockquote excludes objects. */
    type: 'blockquote' | 'container';
    children: readonly MarkdownBlock[];
}
export interface MarkdownList extends SourceLocation {
    type: 'list';
    children: readonly MarkdownListItem[];
}
export interface MarkdownListItem extends SourceLocation {
    type: 'item';
    marker: ListMarker;
    children: readonly MarkdownBlock[];
}
export type MarkdownBlock = MarkdownContentBlock | MarkdownContainer | MarkdownList | MarkdownListItem;

export interface MarkdownDocument {
    source?: string;
    blocks: readonly MarkdownBlock[];
    /** All explicit definitions, including unused duplicates, and injected ones. */
    definitions: readonly ReferenceDefinition[];
    /** All requested predefined definitions, with CommonMark-normalized labels. */
    references: readonly ReferenceDefinition[];
    diagnostics?: readonly Diagnostic[];
}
