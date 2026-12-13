import assert from 'node:assert/strict';
import test from 'node:test';
import {documentUrl, documentTarget, documentView, readMapView, mapViewHash} from './navigation.js';

test('only collections default to maps; a saved map URL restores the camera and selected apartment', () => {
    assert.equal(documentView('index.md'), 'render');
    assert.equal(documentView('listings/123/index.md'), 'render');
    assert.equal(documentView('collections/coast.md'), 'map');
    assert.equal(documentView('communications/example/messages.md'), 'render');
    const saved = {latitude: 34.695457, longitude: 33.087123, zoom: 17, card: 'дом & сад'};
    assert.deepEqual(readMapView(mapViewHash(saved)), saved);
    assert.equal(documentView('index.md', mapViewHash(saved)), 'map');
    assert.equal(documentView('collections/coast.md', '#view=render'), 'render');
    assert.equal(documentView('listings/123/index.md', '#view=markdown'), 'markdown');
    for (const hash of ['#123', '#map=,,', '#map=91,33,12', '#map=34,181,12', '#map=34,33,NaN', '#map=34,33,99']) assert.equal(readMapView(hash), undefined);
});

test('all chat links open in a new tab even when rendered as ordinary Markdown or a property', () => {
    for (const target of ['', '_self', '_blank']) assert.equal(documentTarget('communications/whatsapp-example/messages.md', target), '_blank');
    assert.equal(documentTarget('listings/123/index.md'), '_self');
    assert.equal(documentTarget('listings/123/index.md', '_blank'), '_blank');
});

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
