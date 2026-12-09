import {renderCatalog} from 'smdn/adapters/markdown-it';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {assertValid} from 'smdn/ann';
import {projectCatalog} from 'smdn/cat';
import {createReferenceIndex} from 'smdn/ref';
import {parseRentals as parseCatalog, referenceAddress, rentalsProfile as profile} from './index.js';


function examples() {
    return {
        archive: readFileSync(new URL('./archive.md', import.meta.url), 'utf8'),
        selection: readFileSync(new URL('./selection.md', import.meta.url), 'utf8'),
    };
}

test('generated rental archive keeps typed cards, media and REF relations as CAT objects', () => {
    const source = examples().archive;
    const archive = assertValid(parseCatalog(source, {profile, positions: true}));
    const cards = archive.nodes.filter(node => node.type === 'item');
    const [listing, agency, location] = cards;
    assert.equal(archive.nodes.length, 4);
    assert.equal(archive.roots[0]!.type, 'section');
    assert.deepEqual(cards.map(node => node.properties.type), ['bazaraki-listing', 'agency-listing', 'location']);
    assert.deepEqual(cards.map(node => node.properties.id), ['bazaraki:1234567', 'agency:AB-42', 'location:complex-a']);
    assert.equal(listing!.properties.floor, '2');
    assert.equal(agency!.properties['agency-ref'], 'AB-42');
    assert.equal(location!.properties['location-kind'], 'complex');
    assert.equal(listing!.properties['agency-ref'], undefined);
    assert.deepEqual(listing!.properties.attachment, ['media/kitchen.jpg']);
    assert.deepEqual(location!.properties.attachment, ['media/entrance.jpg']);
    assert.ok(listing!.description.some(block => block.md.includes('history/bazaraki-1234567.md')));
    const index = createReferenceIndex({'archive.md': archive});
    assert.equal(listing!.properties.location, 'location:complex-a');
    assert.equal(listing!.properties.duplicate, 'agency:AB-42');
    assert.equal(index.resolve(referenceAddress(String(listing!.properties.location))).node, location);
    assert.equal(index.resolve(referenceAddress(String(agency!.properties.location))).node, location);
    assert.equal(index.resolve(referenceAddress(String(listing!.properties.duplicate))).node, agency);
    assert.deepEqual([listing!.properties.status, agency!.properties.status], ['waiting', 'new']);
    for (const annotation of archive.annotations) {
        assert.equal(source.slice(annotation.position!.start.offset, annotation.position!.end.offset), annotation.source);
    }
});

test('handwritten CAT selection resolves archive cards while retaining its own notes and hierarchy', () => {
    const sources = examples();
    const archive = assertValid(parseCatalog(sources.archive, {profile}));
    const selection = assertValid(parseCatalog(sources.selection));
    const index = createReferenceIndex({'archive.md': archive});
    const projections = new Map([['archive.md', projectCatalog(archive)]]);
    assert.equal(selection.roots.length, 2);
    assert.equal(selection.roots[0]!.children.length, 1);
    assert.equal(selection.roots[0]!.type, 'section');
    assert.equal(selection.roots[0]!.children[0]!.children.length, 1);
    assert.deepEqual(selection.nodes.map(node => Object.keys(node.properties)), [[], [], [], [], []]);
    assert.ok(selection.links.every(link => link.url === 'smdn-ref:'));
    assert.deepEqual(selection.links.map(link => index.resolveVisible(referenceAddress(link), projections)!.node.properties.id),
        ['bazaraki:1234567', 'agency:AB-42', 'location:complex-a']);
    const html = renderCatalog(selection, {link: link => ({
        tag: 'a', attributes: {href: `archive.html#smdn-${index.resolve(referenceAddress(link)).node.key}`},
    })});
    assert.match(html, /Уточнить общие расходы и время просмотра/);
    assert.match(html, /Проверить шум со стороны дороги/);
    const target = index.resolve(referenceAddress(selection.links[0]!)).node;
    assert.ok(html.includes(`href="archive.html#smdn-${target.key}"`));
    assert.equal(selection.source, sources.selection);
});

test('archive reordering and price updates preserve REF targets from an unchanged selection', () => {
    const sources = examples();
    const original = assertValid(parseCatalog(sources.archive, {profile}));
    const selection = assertValid(parseCatalog(sources.selection));
    const [heading, ...cards] = sources.archive.split(/(?=^- )/m);
    assert.equal(cards.length, 3);
    const updatedSource = (heading + cards.reverse().join(''))
        .replace('[1400](smdn: "price")', '[1350](smdn: "price")');
    const updated = assertValid(parseCatalog(updatedSource, {profile}));
    const before = createReferenceIndex({'archive.md': original});
    const after = createReferenceIndex({'archive.md': updated});
    for (const link of selection.links) {
        assert.equal(after.resolve(referenceAddress(link)).node.properties.id, before.resolve(referenceAddress(link)).node.properties.id);
    }
    const oldTarget = before.resolve(referenceAddress(selection.links[0]!)).node;
    const newTarget = after.resolve(referenceAddress(selection.links[0]!)).node;
    assert.equal(oldTarget.properties.price, 1400);
    assert.equal(newTarget.properties.price, 1350);
    assert.notEqual(newTarget.key, oldTarget.key);
    assert.equal(selection.source, sources.selection);
});

test('visible IDs containing spaces and URI punctuation resolve literally through typed relations', () => {
    const id = 'Объект / 100% #1 %2F';
    const archive = assertValid(parseCatalog(`- [Источник](smdn: "title") [listing](smdn: "type") [source](smdn: "id")
  [${id}](smdn-ref: "location")
- [Цель](smdn: "title") [location](smdn: "type") [${id}](smdn: "id")`, {profile}));
    assert.equal(archive.roots[0]!.properties.location, id);
    const index = createReferenceIndex({'archive.md': archive});
    const link = archive.links.find(link => link.url === 'smdn-ref:')!;
    assert.equal(index.resolve(referenceAddress(link)).node, archive.roots[1]);
    assert.equal(index.resolve(referenceAddress(id)).node, archive.roots[1]);
});

test('an empty visible reference ID is diagnosed before catalog rendering', () => {
    const selection = parseCatalog('- [](smdn-ref:)');
    assert.ok(selection.diagnostics.some(item => item.code === 'rentals.reference'));
    assert.throws(() => assertValid(selection), /ID карточки/);
});
