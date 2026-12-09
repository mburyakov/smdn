import assert from 'node:assert/strict';
import test from 'node:test';
import {documentUrl} from './navigation.js';

test('document links preserve the app path for normal navigation and opening another tab', () => {
    for (const path of ['/', '/rentals/', '/examples/rentals/index.html']) {
        const url = new URL(documentUrl('listings/123.md', 'https://example.org' + path + '?file=index.md#old', '#123'));
        assert.equal(url.pathname, path);
        assert.equal(url.searchParams.get('file'), 'listings/123.md');
        assert.equal(url.hash, '#123');
    }
});

test('a linked document retains Drive access parameters and encodes literal paths and identities', () => {
    const current = 'https://example.org/rentals/?drive=folder&resourcekey=key&file=index.md#old';
    const url = new URL(documentUrl('locations/Дом & сад.md', current, '#Дом%20%26%20сад'));
    assert.equal(url.pathname, '/rentals/');
    assert.equal(url.searchParams.get('drive'), 'folder');
    assert.equal(url.searchParams.get('resourcekey'), 'key');
    assert.equal(url.searchParams.get('file'), 'locations/Дом & сад.md');
    assert.equal(decodeURIComponent(url.hash.slice(1)), 'Дом & сад');
    assert.equal(new URL(documentUrl('index.md', current)).hash, '');
    assert.throws(() => documentUrl('../cards.md', current), /внутри проекта/);
});
