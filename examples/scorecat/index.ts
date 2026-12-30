/**
 * Application-owned profile and adapter wiring for docs/domains/scorecat.md.
 * Property rules use only parser-neutral SMdN data.
 */
import {parseCatalog, renderCatalog} from 'smdn/adapters/markdown-it';
import {assertValid, plainText, propertyReferences} from 'smdn/ann';
import type {Annotation} from 'smdn/ann';
import {defineProfile, nonEmptyString, projectCatalog, stringValue, validateUniqueMarkers} from 'smdn/cat';
import type {Catalog, CatalogNode, Emission} from 'smdn/cat';
import {createReferenceIndex} from 'smdn/ref';

export type Role = 'user' | 'admin';
export interface FileReference { key: string; page?: string; reference: string }

export function parseFileReference(reference: string): FileReference {
    const [key, fragment, ...extra] = reference.split('#');
    if (!key || !/^[\p{L}\p{N}._/-]+$/u.test(key) || key.startsWith('/') || key.endsWith('/')
        || key.includes('//') || key.split('/').includes('..') || extra.length
        || (fragment !== undefined && !/^page=[1-9][0-9]*$/.test(fragment))) {
        throw new Error(`Недопустимый ключ файла или метка страницы «${reference}»`);
    }
    return {key, ...(fragment === undefined ? {} : {page: fragment.slice(5)}), reference};
}

const address = (annotation: Annotation) => annotation.url ?? plainText(annotation);
const name = (annotation: Annotation): Emission[] => {
    const text = plainText(annotation);
    return text ? [{name: 'name', value: text}] : [];
};
const file = (annotation: Annotation): Emission[] => [
    ...name(annotation), {name: 'file', value: parseFileReference(address(annotation)).reference},
];
const isSupplement = (node: CatalogNode) => node.type === 'item' && !node.marker.ordered && node.marker.text === '+';
export const isMusic = (node: CatalogNode) => node.type === 'item' && !isSupplement(node);

export const scorecatProfile = defineProfile({
    properties: {
        name: {multiple: true, validate: stringValue},
        author: {multiple: true, validate: stringValue},
        lyrics: {multiple: true, validate: stringValue},
        tr: {multiple: true, validate: stringValue},
        id: {validate: nonEmptyString},
        file: {multiple: true, validate: nonEmptyString},
        access: {validate: value => value === 'all' || value === 'admin'},
    },
    references: propertyReferences(['name', 'author', 'lyrics', 'tr', 'id', 'file', 'access', 'fid']),
    annotations: {
        id: annotation => [
            ...(annotation.url === undefined ? [] : name(annotation)),
            {name: 'id', value: address(annotation)},
        ],
        file,
        fid: annotation => {
            const key = parseFileReference(address(annotation)).key;
            const basename = key.split('/').at(-1)!;
            const dot = basename.lastIndexOf('.');
            return [...file(annotation), {name: 'id', value: dot > 0 ? basename.slice(0, dot) : basename}];
        },
    },
    copyToParent: [{when: isSupplement, properties: ['author', 'lyrics', 'tr', 'id', 'file']}],
    inherit: {access: {default: 'all', merge: (parent, own) => parent === 'admin' || own === 'admin' ? 'admin' : 'all'}},
    validateNode(node, parent) {
        if (isSupplement(node) && (!parent || !isMusic(parent) || node.children.length)) {
            throw new Error('Дополнение + должно принадлежать музыкальной единице и не иметь дочерних объектов');
        }
    },
    validateCatalog(catalog) {
        validateUniqueMarkers(catalog, 'list');
        createReferenceIndex({'catalog.md': catalog}, {target: isMusic});
    },
});

export function parseScorecat(source: string): Catalog {
    return assertValid(parseCatalog(source, {profile: scorecatProfile}));
}

export function scorecatView(catalog: Catalog, role: Role, query?: string) {
    return projectCatalog(catalog, {
        allow: node => role === 'admin' || node.properties.access !== 'admin',
        match: query ? node => {
            const names = node.properties.name;
            return Array.isArray(names) && names.some(value => String(value).toLocaleLowerCase().includes(query.toLocaleLowerCase()));
        } : undefined,
    });
}

/** Use the FULL connected library on the backend, before every file request. */
export function scorecatFileAccess(catalogs: readonly Catalog[]): ReadonlyMap<string, 'all' | 'admin'> {
    const access = new Map<string, 'all' | 'admin'>();
    for (const catalog of catalogs) {
        assertValid(catalog);
        for (const node of catalog.nodes) {
            for (const declaration of node.declared) {
                if (declaration.name !== 'file') continue;
                const {key} = parseFileReference(String(declaration.value));
                const restricted = node.properties.access === 'admin' || access.get(key) === 'admin';
                access.set(key, restricted ? 'admin' : 'all');
            }
        }
    }
    return access;
}

export function renderScorecat(catalog: Catalog, role: Role = 'user', library: readonly Catalog[] = [catalog]): string {
    const files = scorecatFileAccess(library);
    return renderCatalog(catalog, {
        projection: scorecatView(catalog, role),
        annotation(annotation) {
            if (annotation.name === 'file' || annotation.name === 'fid') {
                const {key, page} = parseFileReference(address(annotation));
                if (role !== 'admin' && files.get(key) === 'admin') return {tag: 'span'};
                return {tag: 'a', attributes: {
                    href: '#', 'data-file': key, ...(page ? {'data-fragment': `page=${page}`} : {}),
                }};
            }
            if (annotation.name === 'id') return {tag: 'span', attributes: {'data-property': 'id'}};
            return undefined;
        },
    });
}
