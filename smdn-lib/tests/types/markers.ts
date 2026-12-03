import type {CatalogNode, ProjectedNode, ProjectionCandidate} from '../../src/cat/index.js';
import type {ListMarker, MarkdownListItem} from '../../src/markdown/index.js';

const bullet: MarkdownListItem = {type: 'item', marker: {ordered: false, format: '-', text: '-'}, children: []};
const ordered: MarkdownListItem = {type: 'item', marker: {ordered: true, format: 'N.', text: '03.', value: '03'}, children: []};
// The contract accepts a string format without enumerating syntax variants.
declare const format: string;
const openFormat: ListMarker = {ordered: true, format, text: '03.', value: '03'};
// @ts-expect-error Ordered input without its exact label is incomplete.
const missingInput: ListMarker = {ordered: true, format: 'N.', text: '03.'};
// @ts-expect-error A bullet marker cannot have an ordered label.
const markedBullet: ListMarker = {ordered: false, format: '-', text: '-', value: '3'};
// @ts-expect-error The ordering semantics must be provided explicitly.
const missingOrdering: ListMarker = {format: 'N.', text: '3.'};
// @ts-expect-error The format identifier alone does not determine the original marker.
const missingText: ListMarker = {ordered: true, format: 'N.', value: '3'};

declare const node: CatalogNode;
declare const projection: ProjectedNode;
declare const candidate: ProjectionCandidate;
// @ts-expect-error Catalog results retain the ordered-label invariant.
const missingResult: CatalogNode = {...node, marker: {ordered: true, format: 'N.', text: '3.'}};
// @ts-expect-error Projected results retain the ordered-label invariant.
const missingProjection: ProjectedNode = {...projection, marker: {ordered: true, format: 'N.', text: '3.'}};
// @ts-expect-error Search callbacks receive the same marker contract.
const missingCandidate: ProjectionCandidate = {...candidate, marker: {ordered: true, format: 'N.', text: '3.'}};

export function orderedLabel(value: MarkdownListItem | CatalogNode | ProjectedNode | ProjectionCandidate): string | undefined {
    if (!value.marker) return undefined;
    if (value.marker.ordered) {
        const label: string = value.marker.value;
        return label;
    }
    const absent: undefined = value.marker.value;
    return absent;
}
