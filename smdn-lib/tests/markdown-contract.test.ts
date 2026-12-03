import assert from 'node:assert/strict';
import test from 'node:test';
import {assertValid, plainText} from '../src/ann/index.js';
import {interpretCatalog, projectCatalog, validateUniqueMarkers} from '../src/cat/index.js';
import type {CatalogNode, Profile} from '../src/cat/index.js';
import {parseMarkdown} from '../src/adapters/markdown-it/index.js';
import {createReferenceIndex} from '../src/ref/index.js';

const profile: Profile = {
    properties: {id: {}, name: {}, price: {read: a => Number(plainText(a))}, location: {}},
    inherit: {location: {default: 'Home'}},
};

function source(markers: readonly string[]): string {
    const items = markers.map((marker, index) =>
        `  ${marker} **[*Card ${index}*](smdn: "name")** [${100 + index}](smdn: "price")`).join('\n');
    return `- [root](smdn: "id")\n\n${items}\n\n  \`\`\`md\n  [ignored](smdn: "id")\n  \`\`\``;
}
const catalogFor = (markers: readonly string[]) => assertValid(interpretCatalog(parseMarkdown(source(markers)), {profile}));

test('CommonMark input retains properties, inheritance, exact markers and REF after filtering', () => {
    const input = parseMarkdown(source(['03.', '7.', '20.']));
    const before = JSON.stringify(input);
    const catalog = assertValid(interpretCatalog(input, {profile}));
    const root = catalog.roots[0]!;
    assert.equal(catalog.nodes.length, 4);
    assert.equal(catalog.annotations.length, 7);
    assert.equal(catalog.annotations.some(annotation => annotation.md === 'ignored'), false);
    assert.deepEqual(root.children.map(node => ({...node.properties})), [
        {name: 'Card 0', price: 100, location: 'Home'},
        {name: 'Card 1', price: 101, location: 'Home'},
        {name: 'Card 2', price: 102, location: 'Home'},
    ]);
    const view = projectCatalog(catalog, {allow: node => !node.marker?.ordered || node.marker.value !== '03'});
    assert.deepEqual(view.roots[0]!.children.map(node => node.marker?.text), ['7.', '20.']);
    const index = createReferenceIndex({archive: catalog});
    assert.equal(index.resolve('smdn-ref:root/7').node, root.children[1]);
    assert.equal(index.resolveVisible('smdn-ref:root/03', new Map([['archive', view]])), undefined);
    assert.equal(index.resolveVisible('smdn-ref:root/7', new Map([['archive', view]]))!.node, view.roots[0]!.children[0]);
    assert.throws(() => index.resolve('smdn-ref:root/3'), /не найдена/);
    assert.doesNotThrow(() => validateUniqueMarkers(catalog));
    view.roots[0]!.children[0]!.marker!.text = '07.';
    assert.equal(root.children[1]!.marker!.text, '7.');
    assert.equal(JSON.stringify(input), before);
});

test('CommonMark list marker formats do not change properties or hierarchy', () => {
    const formats = [
        ['03.', '7.', '20.'], ['03)', '7)', '20)'],
        ['-', '-', '-'], ['*', '*', '*'], ['+', '+', '+'],
    ];
    const properties = (nodes: readonly CatalogNode[]): unknown => nodes.map(node => ({properties: {...node.properties}, children: properties(node.children)}));
    const catalogs = formats.map(catalogFor);
    for (const catalog of catalogs) assert.deepEqual(properties(catalog.roots), properties(catalogs[0]!.roots));
    for (const catalog of catalogs.slice(2)) {
        const index = createReferenceIndex({archive: catalog});
        assert.throws(() => index.resolve('smdn-ref:root/1'), /не найдена/);
    }
});

test('ordered marker uniqueness compares exact source labels and ignores repeated bullet markers', () => {
    assert.doesNotThrow(() => validateUniqueMarkers(catalogFor(['03.', '3.'])));
    assert.throws(() => validateUniqueMarkers(catalogFor(['03.', '03.'])), /Повтор маркера «03»/);
    assert.doesNotThrow(() => validateUniqueMarkers(catalogFor(['-', '-'])));
});

test('the input contract works without source text, coordinates or adapter state', () => {
    const input = structuredClone(parseMarkdown(source(['03.', '7.', '20.'])));
    delete input.source;
    const catalog = assertValid(interpretCatalog(input, {profile}));
    assert.equal(catalog.source, undefined);
    assert.equal(catalog.nodes.every(node => node.position === undefined), true);
    assert.deepEqual(catalog.roots[0]!.children.map(node => node.marker?.value), ['03', '7', '20']);
    assert.equal(createReferenceIndex({archive: catalog}).resolve('smdn-ref:root/7').node.properties.price, 101);
});
