import assert from 'node:assert/strict';
import test from 'node:test';
import {assertValid, plainText, propertyReferences} from '../src/ann/index.js';
import {interpretCatalog, projectCatalog} from '../src/cat/index.js';
import type {Profile} from '../src/cat/index.js';
import {parseAnnotations, parseCatalog, parseMarkdown, renderCatalog} from '../src/adapters/markdown-it/index.js';

test('default adapter exposes semantic values without reconstructing link coordinates', () => {
    const source = '- ![before [**A**](smdn: "author")](cover.png) [first\r\n  second](smdn: "name")';
    const result = assertValid(parseAnnotations(source));
    assert.deepEqual(result.annotations.map(a => [a.name, a.md, plainText(a)]), [
        ['author', '**A**', 'A'], ['name', 'first\nsecond', 'first second'],
    ]);
    for (const link of result.links) {
        assert.equal(Object.hasOwn(link, 'position'), false);
        assert.equal(Object.hasOwn(link, 'source'), false);
    }
});

test('source mapping is optional and cannot change values read from label Markdown or URL', () => {
    const profile: Profile = {
        properties: {raw: {multiple: true, read: a => a.md}, url: {read: a => a.url ?? 'absent'}},
        references: propertyReferences(['raw', 'url']),
    };
    for (const source of [
        '- [a \\* b &amp; c][raw] [x](a%20b&amp;c "smdn:url")',
        '- root\r\n\r\n  03. ![before [**A**][raw]](cover.png) [first\r\n    second][raw]',
        '- before\n\t[first][raw] [second][raw] [last][raw]',
        '> [quoted][raw]\n\n- [][raw] [ ][raw]',
        '- [outer ![before [inner][raw]](cover.png)][raw]',
    ]) {
        const without = assertValid(parseCatalog(source, {profile}));
        const withPositions = assertValid(parseCatalog(source, {profile, positions: true}));
        assert.deepEqual(projectCatalog(withPositions).roots, projectCatalog(without).roots, source);
        assert.deepEqual(withPositions.annotations.map(a => [a.name, a.md, a.url]), without.annotations.map(a => [a.name, a.md, a.url]), source);
        assert.equal(renderCatalog(withPositions), renderCatalog(without), source);
    }
});

test('source mapping handles later lines and repeated links without changing their order', () => {
    const labels = Array.from({length: 256}, (_, index) => `[${index}](smdn: "p")`);
    const source = '- root\r\n  ' + labels.join('\r\n  ');
    const result = assertValid(parseAnnotations(source, {positions: true}));
    assert.deepEqual(result.annotations.map(a => a.md), labels.map((_, index) => String(index)));
    for (const [index, annotation] of result.annotations.entries()) {
        assert.equal(annotation.position!.start.line, index + 2);
        assert.equal(annotation.position!.start.column, 3);
        assert.equal(annotation.source, labels[index]);
    }
});

test('repeated properties preserve values and provenance without sharing mutable result arrays', () => {
    const labels = Array.from({length: 1024}, (_, index) => `[${index}](smdn: "p")`);
    const catalog = assertValid(parseCatalog('- ' + labels.join(' ') + '\n- [other](smdn: "p")', {
        profile: {properties: {p: {multiple: true}}},
    }));
    assert.deepEqual(catalog.roots[0]!.properties.p, labels.map((_, index) => String(index)));
    const projected = projectCatalog(catalog);
    (projected.roots[0]!.properties.p as string[]).push('view-only');
    assert.equal((catalog.roots[0]!.properties.p as string[]).length, labels.length);
    assert.deepEqual(catalog.roots[1]!.properties.p, ['other']);
    assert.equal(catalog.roots[0]!.provenance.p!.length, labels.length);
});

test('an adapted document can be interpreted repeatedly and rendered with separate profile results', () => {
    const document = parseMarkdown('- [42](smdn: "n")');
    const text = assertValid(interpretCatalog(document, {profile: {properties: {n: {}}}}));
    const number = assertValid(interpretCatalog(document, {profile: {properties: {n: {read: a => Number(plainText(a))}}}}));
    assert.equal(text.roots[0]!.properties.n, '42');
    assert.equal(number.roots[0]!.properties.n, 42);
    assert.equal(text.roots[0]!.annotations[0]!.link, number.roots[0]!.annotations[0]!.link);
    assert.match(renderCatalog(text, {annotation: a => ({tag: 'span', attributes: {'data-value': String(text.roots[0]!.properties[a.name])}})}), /data-value="42"/);
    assert.match(renderCatalog(number), /data-property="n"/);
});
