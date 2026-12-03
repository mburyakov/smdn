import assert from 'node:assert/strict';
import test from 'node:test';
import {assertValid} from '../src/ann/index.js';
import {projectCatalog} from '../src/cat/index.js';
import type {ListMarker} from '../src/markdown/index.js';
import {parseCatalog} from '../src/adapters/markdown-it/index.js';

test('CommonMark markers retain ordering, format, exact source spelling and label through CAT and projections', () => {
    const catalog = assertValid(parseCatalog('- dash\n\n* star\n\n+ plus\n\n03. first\n7. next\n\n42) paren'));
    const expected: ListMarker[] = [
        {ordered: false, format: '-', text: '-'},
        {ordered: false, format: '*', text: '*'},
        {ordered: false, format: '+', text: '+'},
        {ordered: true, format: 'N.', text: '03.', value: '03'},
        {ordered: true, format: 'N.', text: '7.', value: '7'},
        {ordered: true, format: 'N)', text: '42)', value: '42'},
    ];
    assert.deepEqual(catalog.nodes.map(node => node.marker), expected);
    assert.deepEqual(catalog.nodes.map(node => node.item?.marker), expected);
    assert.deepEqual(projectCatalog(catalog).roots.map(node => node.marker), expected);
    for (const node of catalog.nodes.slice(0, 3)) assert.equal(Object.hasOwn(node.marker!, 'value'), false);
});
