import type {AnnotatedMarkdown, Annotation, Position, PredefinedReference} from '../ann/index.js';
import type {ListMarker, MarkdownContainer, MarkdownContentBlock, MarkdownHeading, MarkdownListItem} from '../markdown/index.js';
export type {MarkdownBlock} from '../markdown/index.js';

export type Value = string | number | boolean;
export type Properties = Record<string, Value | Value[]>;
export interface Declaration {
    name: string;
    value: Value;
    /** Object where the annotation was written, also after copying/inheritance. */
    sourceKey: string;
    annotation: Annotation;
}
interface CatalogObject {
    key: string;
    position?: Position;
    header?: MarkdownContentBlock;
    description: (MarkdownContentBlock | MarkdownContainer)[];
    annotations: Annotation[];
    declared: Declaration[];
    properties: Properties;
    provenance: Record<string, Declaration[]>;
    children: CatalogNode[];
}
export interface CatalogItem extends CatalogObject {
    type: 'item';
    marker: ListMarker;
    /** Identity of the parsed list, not an extra tree level. */
    list: number;
    /** Corresponding parser-neutral list item, for host rendering/navigation. */
    item: MarkdownListItem;
    level?: never;
    heading?: never;
}
export interface CatalogSection extends CatalogObject {
    type: 'section';
    level: number;
    heading: MarkdownHeading;
    marker?: never;
    list?: never;
    item?: never;
}
export type CatalogNode = CatalogItem | CatalogSection;
export interface PropertyRule {
    multiple?: boolean;
    /** Applied locally after inheritance; a single fallback element when multiple. */
    default?: Value;
    read?: (annotation: Annotation) => Value;
    validate?: (value: Value) => boolean;
    required?: boolean | ((node: CatalogNode) => boolean);
}
export interface Emission { name: string; value: Value }
export interface InheritanceRule {
    default?: Value;
    merge?: (parent: Value | undefined, own: Value | undefined) => Value | undefined;
}
export interface Profile {
    properties: Readonly<Record<string, PropertyRule>>;
    /** Override decoding or expand a service input into several properties. */
    annotations?: Readonly<Record<string, (annotation: Annotation, node: CatalogNode) => readonly Emission[]>>;
    references?: readonly PredefinedReference[];
    copyToParent?: readonly {
        when: (node: CatalogNode) => boolean;
        properties: readonly string[];
    }[];
    /** A separate top-down phase, after local expansion and direct parent copies. */
    inherit?: Readonly<Record<string, InheritanceRule>>;
    validateCatalog?: (catalog: Catalog) => void;
    validateNode?: (node: CatalogNode, parent: CatalogNode | undefined) => void;
}
export interface Catalog extends AnnotatedMarkdown {
    roots: CatalogNode[];
    nodes: CatalogNode[];
    profile?: Profile;
}
interface ProjectedObject {
    key: string;
    properties: Properties;
    children: ProjectedNode[];
}
export type ProjectedNode = ProjectedObject & (
    | {type: 'item'; marker: ListMarker; level?: never}
    | {type: 'section'; level: number; marker?: never}
);
export interface Projection {
    catalog: Catalog;
    roots: ProjectedNode[];
    nodes: ReadonlyMap<string, ProjectedNode>;
    /** Visibility for display, including query/context selection. */
    visible: ReadonlySet<string>;
    /** Mandatory constraints, independent of a search query. */
    allowed: ReadonlySet<string>;
}
