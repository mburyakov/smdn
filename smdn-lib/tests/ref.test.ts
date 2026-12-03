import {parseCatalog} from '../src/adapters/markdown-it/index.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {assertValid, propertyReferences} from '../src/ann/index.js';
import {projectCatalog} from '../src/cat/index.js';
import {createReferenceIndex, parseReference} from '../src/ref/index.js';

const profile = {
    properties: {id: {}, name: {multiple: true}, hidden: {}},
    references: propertyReferences(['id', 'name', 'hidden']),
};
const catalogFor = (source: string) => assertValid(parseCatalog(source, {profile}));

const source = '- [A][id]\n\n  03. [kyrie][id]\n  7. Gloria\n- [B][id]\n  1. [kyrie][id]';

test('REF resolves full catalogs by exact id, raw child marker or an explicit connected file', () => {
    const catalog = catalogFor(source);
    const index = createReferenceIndex({'catalog.md': catalog});
    const kyrie = catalog.roots[0]!.children[0]!;
    assert.equal(index.resolve('smdn-ref:A/03').node, kyrie);
    assert.equal(index.resolve('SMDN-REF:catalog.md#A/kyrie').node, kyrie);
    assert.equal(index.resolve('smdn-ref:A/7').node.properties.id, undefined);
    assert.throws(() => index.resolve('smdn-ref:A/3'), /не найдена/);
    assert.throws(() => index.resolve('smdn-ref:03'), /не найдена/);
    assert.throws(() => index.resolve('smdn-ref:kyrie'), /Неоднозначная/);
    assert.throws(() => index.resolve('smdn-ref:other.md#A'), /не подключён/);
});

test('percent decoding happens once after splitting literal separators', () => {
    const catalog = catalogFor('- [a/b#% x][id]\n  1. [a%2Fb][id]');
    const index = createReferenceIndex({'dir/catalog.md': catalog});
    assert.equal(index.resolve('smdn-ref:dir%2Fcatalog.md#a%2Fb%23%25%20x').node, catalog.roots[0]);
    assert.equal(index.resolve('smdn-ref:a%252Fb').node, catalog.roots[0]!.children[0]);
    assert.deepEqual(parseReference('smdn-ref:a%2Fb/03'), {path: ['a/b', '03']});
    for (const address of ['other:x', 'smdn-ref:', 'smdn-ref:a/', 'smdn-ref:#a', 'smdn-ref:f#a#b',
        'smdn-ref:%', 'smdn-ref:%C0%AF']) assert.throws(() => parseReference(address), Error, address);
});

test('ambiguity is diagnosed at each step without using the remaining path as a tiebreaker', () => {
    const profile = {properties: {id: {}}, references: propertyReferences(['id'])};
    const catalog = assertValid(parseCatalog('- [root][id]\n  1. First\n  2. [1][id]\n    - [target][id]', {profile}));
    const index = createReferenceIndex({c: catalog});
    assert.throws(() => index.resolve('smdn-ref:root/1/target'), /Неоднозначная/);
    const same = catalogFor('- [root][id]\n  1. [1][id]');
    assert.doesNotThrow(() => createReferenceIndex({c: same}).resolve('smdn-ref:root/1'));
});

test('REF validates sibling ids, allows repeated ids under different parents, and keeps CAT diagnostics separate', () => {
    const profile = {properties: {id: {}}, references: propertyReferences(['id'])};
    const invalid = assertValid(parseCatalog('- [x][id]\n- [x][id]', {profile}));
    assert.throws(() => createReferenceIndex({c: invalid}), /Повтор id/);
    assert.deepEqual(invalid.diagnostics, []);
    const catalog = catalogFor(source);
    assert.doesNotThrow(() => createReferenceIndex({c: catalog}));
    // Keep the current REF behavior of the open uniqueness question in TODO.md.
    const parentAndChild = catalogFor('- [x][id]\n  - [x][id]');
    assert.throws(() => createReferenceIndex({c: parentAndChild}).resolve('smdn-ref:x'), /Неоднозначная/);
});

test('file-free search is explicit and no catalog is loaded implicitly', () => {
    const a = catalogFor('- [x][id]');
    const b = catalogFor('- [x][id]');
    const index = createReferenceIndex({a, b}, {search: ['a']});
    assert.equal(index.resolve('smdn-ref:x').catalog, a);
    assert.equal(index.resolve('smdn-ref:b#x').catalog, b);
    assert.throws(() => createReferenceIndex({a}, {search: ['missing']}), /не подключён/);
});

test('resolution precedes filtering, and display requires the matching target projection', () => {
    const catalog = catalogFor('- [mass][id]\n  1. [kyrie][id] [yes][hidden]');
    const index = createReferenceIndex({c: catalog});
    const address = 'smdn-ref:mass/1';
    assert.equal(index.resolve(address).node, catalog.nodes[1]);
    assert.equal(index.resolveVisible(address, new Map()), undefined);
    assert.equal(index.resolveVisible(address, new Map([['c', projectCatalog(catalog, {allow: node => node.properties.hidden !== 'yes'})]])), undefined);
    assert.equal(index.resolveVisible(address, new Map([['c', projectCatalog(parseCatalog('- other'))]])), undefined);
    assert.equal(index.resolveVisible(address, new Map([['c', projectCatalog(catalog)]]))!.node.key, catalog.nodes[1]!.key);
});

test('visible REF results contain projected properties, including hidden copied id sources', () => {
    const catalog = assertValid(parseCatalog('- [Public name][name]\n  1. [private-id][id] [yes][hidden]', {
        profile: {...profile, copyToParent: [{when: node => node.marker?.ordered ?? false, properties: ['id']}]},
    }));
    const index = createReferenceIndex({c: catalog}, {target: node => catalog.roots.includes(node)});
    const view = projectCatalog(catalog, {allow: node => node.properties.hidden !== 'yes'});
    const result = index.resolveVisible('smdn-ref:private-id', new Map([['c', view]]))!;
    assert.equal(result.node.properties.id, undefined);
    assert.deepEqual(result.node.properties.name, ['Public name']);
    assert.equal(result.node.children.length, 0);
    assert.ok(!Object.hasOwn(result.node, 'annotations'));
});
