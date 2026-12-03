import {assertValid, SmdnError} from '../ann/index.js';
import type {Diagnostic} from '../ann/index.js';
import type {Catalog, CatalogNode, ProjectedNode, Projection} from '../cat/index.js';

export interface ReferenceAddress { file?: string; path: string[] }
export interface ReferenceTarget { file: string; catalog: Catalog; node: CatalogNode }
export interface VisibleReferenceTarget { file: string; node: ProjectedNode }
export interface ReferenceIndex {
    resolve(address: string): ReferenceTarget;
    /** Every target catalog needs its own projection; absent/hidden means unavailable. */
    resolveVisible(address: string, projections: ReadonlyMap<string, Projection>): VisibleReferenceTarget | undefined;
}

function fail(code: string, message: string): never { throw new SmdnError([{code, message}]); }

export function parseReference(address: string): ReferenceAddress {
    if (!/^smdn-ref:/i.test(address)) return fail('ref.form', 'Ожидалась схема smdn-ref:');
    const parts = address.slice(9).split('#');
    if (parts.length > 2) return fail('ref.form', 'Допустим не более одного #');
    const file = parts.length === 2 ? parts[0] : undefined;
    const path = parts.at(-1)!.split('/');
    if (file === '' || path.some(part => !part)) return fail('ref.form', 'Пустое имя файла или компонент пути');
    try {
        return {...(file === undefined ? {} : {file: decodeURIComponent(file)}), path: path.map(part => decodeURIComponent(part))};
    } catch { return fail('ref.encoding', 'Недопустимое percent-encoding UTF-8'); }
}

export function createReferenceIndex(
    catalogs: Readonly<Record<string, Catalog>>,
    options: {target?: (node: CatalogNode) => boolean; search?: readonly string[]} = {},
): ReferenceIndex {
    const entries = Object.entries(catalogs);
    const enabled = options.target ?? (() => true);
    const search = options.search ?? entries.map(([name]) => name);
    const diagnostics: Diagnostic[] = [];
    for (const file of search) if (!Object.hasOwn(catalogs, file)) fail('ref.file', `Каталог «${file}» не подключён`);
    const byId = new Map<string, ReferenceTarget[]>();
    for (const [file, catalog] of entries) {
        assertValid(catalog);
        const visit = (nodes: CatalogNode[]) => {
            const ids = new Set<string>();
            for (const node of nodes) {
                const id = node.properties.id;
                if (enabled(node) && id !== undefined) {
                    if (typeof id !== 'string' || !id) {
                        diagnostics.push({code: 'ref.id', message: 'id должен быть непустой строкой', position: node.position});
                    } else {
                        if (ids.has(id)) diagnostics.push({code: 'ref.duplicate', message: `Повтор id «${id}» среди соседних целей`, position: node.position});
                        ids.add(id);
                        const targets = byId.get(id) ?? [];
                        targets.push({file, catalog, node});
                        byId.set(id, targets);
                    }
                }
                visit(node.children);
            }
        };
        visit(catalog.roots);
    }
    if (diagnostics.length) throw new SmdnError(diagnostics);
    const unique = (targets: ReferenceTarget[], step: string): ReferenceTarget => {
        if (!targets.length) return fail('ref.missing', `Цель «${step}» не найдена`);
        if (targets.length !== 1) return fail('ref.ambiguous', `Неоднозначная цель «${step}»`);
        return targets[0]!;
    };
    const resolve = (address: string): ReferenceTarget => {
        const {file, path} = parseReference(address);
        if (file !== undefined && !Object.hasOwn(catalogs, file)) return fail('ref.file', `Каталог «${file}» не подключён`);
        let current = unique((byId.get(path[0]!) ?? []).filter(target =>
            file === undefined ? search.includes(target.file) : target.file === file), path[0]!);
        for (const step of path.slice(1)) {
            const children = current.node.children.filter(node =>
                enabled(node) && (node.properties.id === step || (node.marker?.ordered && node.marker.value === step)));
            current = {...current, node: unique(children.map(node => ({...current, node})), step).node};
        }
        return current;
    };
    return {
        resolve,
        resolveVisible(address, projections) {
            const target = resolve(address);
            const view = projections.get(target.file);
            const node = view?.catalog === target.catalog ? view.nodes.get(target.node.key) : undefined;
            return node ? {file: target.file, node} : undefined;
        },
    };
}
