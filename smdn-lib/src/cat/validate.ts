import {SmdnError} from '../ann/index.js';
import type {Diagnostic} from '../ann/index.js';
import type {Catalog, CatalogNode} from './types.js';

/** CAT itself permits duplicate markers; an application profile may restrict them. */
export function validateUniqueMarkers(catalog: Catalog, scope: 'list' | 'siblings' = 'list'): void {
    const diagnostics: Diagnostic[] = [];
    const check = (siblings: CatalogNode[]) => {
        const groups = new Map<number, Set<string>>();
        for (const node of siblings) {
            if (node.type === 'item') {
                const group = scope === 'list' ? node.list : 0;
                const markers = groups.get(group) ?? new Set<string>();
                groups.set(group, markers);
                if (node.marker.ordered) {
                    if (markers.has(node.marker.value)) diagnostics.push({
                        code: 'cat.marker', message: `Повтор маркера «${node.marker.value}»`, position: node.position,
                    });
                    markers.add(node.marker.value);
                }
            }
            check(node.children);
        }
    };
    check(catalog.roots);
    if (diagnostics.length) throw new SmdnError(diagnostics);
}
