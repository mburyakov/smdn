import {assertValid} from '../ann/index.js';
import type {Catalog, CatalogNode, ProjectedNode, Projection, Properties} from './types.js';

type WithoutChildren<T> = T extends unknown ? Omit<T, 'children'> : never;
export type ProjectionCandidate = WithoutChildren<ProjectedNode>;
export interface ProjectionOptions {
    /** Mandatory constraints: failure always excludes the whole subtree. */
    allow?: (node: CatalogNode) => boolean;
    /** Search sees properties with mandatory source restrictions already applied. */
    match?: (node: ProjectionCandidate) => boolean;
    keepAncestors?: boolean;
}

export function projectCatalog(catalog: Catalog, options: ProjectionOptions = {}): Projection {
    assertValid(catalog);
    const allowed = new Set<string>();
    const permit = (node: CatalogNode) => {
        if (options.allow && !options.allow(node)) return;
        allowed.add(node.key);
        node.children.forEach(permit);
    };
    catalog.roots.forEach(permit);
    const visible = new Set<string>();
    const nodes = new Map<string, ProjectedNode>();
    const select = (node: CatalogNode): ProjectedNode | undefined => {
        if (!allowed.has(node.key)) return undefined;
        const properties: Properties = Object.create(null) as Properties;
        for (const [name, value] of Object.entries(node.properties)) {
            const sources = node.provenance[name] ?? [];
            if (!sources.length || sources.every(source => allowed.has(source.sourceKey))) {
                properties[name] = Array.isArray(value) ? [...value] : value;
            } else if (Array.isArray(value)) {
                const values = sources.filter(source => allowed.has(source.sourceKey)).map(source => source.value);
                if (values.length) properties[name] = values;
            }
            // A scalar computation with a hidden input is withheld altogether.
        }
        const shape = node.type === 'item' ? {type: node.type, marker: {...node.marker}} : {type: node.type, level: node.level};
        const candidate = {key: node.key, ...shape, properties};
        const matches = !options.match || options.match(candidate);
        if (!matches && options.keepAncestors === false) return undefined;
        const children = node.children.map(select).filter((child): child is ProjectedNode => child !== undefined);
        if (!matches && !children.length) return undefined;
        const result: ProjectedNode = {...candidate, children};
        nodes.set(node.key, result);
        visible.add(node.key);
        return result;
    };
    const roots = catalog.roots.map(select).filter((node): node is ProjectedNode => node !== undefined);
    return {catalog, roots, nodes, visible, allowed};
}
