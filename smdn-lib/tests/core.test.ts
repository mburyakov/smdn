import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {assertValid, interpretAnnotations, plainText} from '../src/ann/index.js';
import {interpretCatalog, projectCatalog} from '../src/cat/index.js';
import type {Catalog, CatalogNode, Profile} from '../src/cat/index.js';
import type {MarkdownBlock, MarkdownDocument, MarkdownInline, MarkdownLink} from '../src/markdown/index.js';
import {createReferenceIndex} from '../src/ref/index.js';
import {parseCatalog, renderCatalog} from '../src/adapters/markdown-it/index.js';

const link = (md: string, title: string, url = 'smdn:', inline: MarkdownInline[] = [{type: 'text', value: md}]): MarkdownLink =>
    ({type: 'link', md, title, url, inline, autolink: false});
const paragraph = (...inline: MarkdownInline[]): MarkdownBlock => ({type: 'paragraph', md: '', inline});
const profile: Profile = {
    properties: {
        name: {multiple: true}, id: {}, tag: {multiple: true}, location: {},
        count: {read: annotation => Number(plainText(annotation))}, status: {default: 'open'},
    },
    copyToParent: [{when: node => node.type === 'item' && !node.marker.ordered && node.marker.text === '+', properties: ['tag']}],
    inherit: {location: {}},
};

// Hand-built input stands for an application's parser, with no source or coordinates.
function document(): MarkdownDocument {
    return {definitions: [], references: [], blocks: [{type: 'list', children: [{
        type: 'item', marker: {ordered: false, format: '-', text: '-'}, children: [
            paragraph(link('Root', 'name'), link('root', 'id'), link('Home', 'location'), link('direct', 'tag')),
            {type: 'list', children: [{type: 'item', marker: {ordered: false, format: '+', text: '+'}, children: [
                paragraph(link('copied', 'tag'), link('7', 'count')),
            ]}]},
            {type: 'blockquote', md: '', children: [{type: 'list', children: [{
                type: 'item', marker: {ordered: false, format: '-', text: '-'}, children: [paragraph(link('quoted', 'id'))],
            }]}]},
            {type: 'list', children: [{type: 'item', marker: {ordered: true, format: 'N.', text: '03.', value: '03'}, children: [
                paragraph(link('Child', 'name'), link('child', 'id')),
            ]}]},
            paragraph(link('description', 'id')),
        ],
    }]}]};
}
const source = `- [Root](smdn: "name") [root](smdn: "id") [Home](smdn: "location") [direct](smdn: "tag")
  + [copied](smdn: "tag") [7](smdn: "count")

  > - [quoted](smdn: "id")

  03. [Child](smdn: "name") [child](smdn: "id")

  [description](smdn: "id")`;

function structure(catalog: Catalog) {
    const visit = (node: CatalogNode): unknown => ({
        marker: node.marker, list: node.list,
        properties: {...node.properties}, children: node.children.map(visit),
    });
    return catalog.roots.map(visit);
}

function freeze<T>(value: T): T {
    if (value && typeof value === 'object') {
        for (const child of Object.values(value)) freeze(child);
        Object.freeze(value);
    }
    return value;
}

test('parser-neutral input produces the expected tree, typed properties, provenance and REF without source coordinates', () => {
    const input = freeze(document());
    const before = JSON.stringify(input);
    const catalog = assertValid(interpretCatalog(input, {profile}));
    assert.deepEqual(structure(catalog), [{
        marker: {ordered: false, format: '-', text: '-'}, list: 0,
        properties: {name: ['Root'], id: 'root', location: 'Home', tag: ['direct', 'copied'], status: 'open'},
        children: [
            {marker: {ordered: false, format: '+', text: '+'}, list: 1, properties: {tag: ['copied'], count: 7, location: 'Home', status: 'open'}, children: []},
            {marker: {ordered: true, format: 'N.', text: '03.', value: '03'}, list: 3, properties: {name: ['Child'], id: 'child', location: 'Home', status: 'open'}, children: []},
        ],
    }]);
    assert.equal(catalog.source, undefined);
    assert.equal(catalog.roots[0]!.position, undefined);
    assert.equal(catalog.roots[0]!.description.length, 2);
    const index = createReferenceIndex({archive: catalog});
    assert.equal(index.resolve('smdn-ref:root/03').node, catalog.nodes[2]);
    const projection = projectCatalog(catalog, {allow: node => node.type === 'section' || node.marker.ordered || node.marker.text !== '+'});
    assert.deepEqual(projection.roots[0]!.properties.tag, ['direct']);
    assert.equal(JSON.stringify(input), before);
});

test('markdown-it and an independent application tree yield identical structures and property values', () => {
    const expected = assertValid(interpretCatalog(document(), {profile}));
    for (const positions of [false, true]) {
        const actual = assertValid(parseCatalog(source, {profile, positions}));
        assert.deepEqual(structure(actual), structure(expected));
        assert.deepEqual(actual.annotations.map(a => [a.name, a.md, a.url]), expected.annotations.map(a => [a.name, a.md, a.url]));
    }
});

test('positions never reorder declarations or affect copied property values', () => {
    const input = structuredClone(document());
    let offset = 1000;
    const addMisleadingPositions = (value: unknown) => {
        if (!value || typeof value !== 'object') return;
        if ('type' in value) {
            const point = {offset: offset--, line: 1, column: 1};
            Object.assign(value, {position: {start: point, end: point}});
        }
        for (const child of Object.values(value)) addMisleadingPositions(child);
    };
    addMisleadingPositions(input);
    const actual = assertValid(interpretCatalog(freeze(input), {profile}));
    const expected = assertValid(interpretCatalog(document(), {profile}));
    assert.deepEqual(structure(actual), structure(expected));
    assert.deepEqual(actual.annotations.map(a => a.md), expected.annotations.map(a => a.md));
});

test('ANN traverses link and image contents in document order without decoding text twice', () => {
    const nested = link('a &amp; b', 'inner', 'smdn:', [{type: 'text', value: 'a & b'}]);
    const outer = link('![a &amp; b](cover.png)', 'outer', 'smdn:', [{type: 'image', url: 'cover.png', inline: [nested]}]);
    const result = assertValid(interpretAnnotations({
        definitions: [], references: [], blocks: [paragraph(outer, link('', 'smdn:empty', ''))],
    }));
    assert.deepEqual(result.annotations.map(a => [a.name, a.md, a.url]), [
        ['outer', '![a &amp; b](cover.png)', undefined], ['inner', 'a &amp; b', undefined], ['empty', '', ''],
    ]);
    assert.equal(plainText(result.annotations[0]!), 'a & b');
    const invalid = interpretAnnotations({definitions: [], references: [], blocks: [paragraph(link('x', 'bad name'))]});
    assert.deepEqual(invalid.diagnostics.map(d => d.code), ['ann.name']);
    assert.equal(invalid.diagnostics[0]!.position, undefined);
    assert.throws(() => assertValid(invalid), /Недопустимое|недопустимое/);
});

test('core entry points load and interpret data when parser and adapter imports are forbidden', () => {
    const script = `
        import {registerHooks} from 'node:module';
        import assert from 'node:assert/strict';
        registerHooks({resolve(specifier, context, next) {
            if (specifier.includes('markdown-it') || specifier.includes('/adapters/')) throw new Error('Parser dependency: ' + specifier);
            return next(specifier, context);
        }});
        const ann = await import('./src/ann/index.ts');
        const cat = await import('./src/cat/index.ts');
        const ref = await import('./src/ref/index.ts');
        const catalog = ann.assertValid(cat.interpretCatalog(${JSON.stringify(document())}, {profile: {
            properties: {id: {}, name: {multiple: true}, tag: {multiple: true}, location: {}, count: {}}
        }}));
        assert.equal(ref.createReferenceIndex({archive: catalog}).resolve('smdn-ref:root').node.properties.id, 'root');
        assert.equal(cat.projectCatalog(catalog).roots.length, 1);
    `;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
        cwd: new URL('..', import.meta.url), encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr || String(child.error));
});

test('markdown-it renderer reports missing host state for independently supplied documents', () => {
    const catalog = assertValid(interpretCatalog(document(), {profile}));
    assert.throws(() => renderCatalog(catalog), /нет токенов адаптера markdown-it/);
});
