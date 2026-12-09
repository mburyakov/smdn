import assert from 'node:assert/strict';
import test from 'node:test';
import {parseRental, buildCatalogue} from './model.js';
import {markerStyle, featureStyle} from './map-style.js';

test('another country and arbitrary section names require only Markdown and GeoJSON data', () => {
    const listing = parseRental('- [jp-1](smdn: "id") [sumida-north](smdn: "section") [JPY](smdn: "currency") [150000](smdn: "price") [price](smdn: "exclusion") [#6a32bb](smdn: "map-color") [墨田区](smdn: "map-label") [35.71](smdn: "latitude") [139.81](smdn: "longitude")', 'listings/jp-1.md');
    const unit = buildCatalogue([listing]).units[0]!;
    assert.equal(unit.section, 'sumida-north'); assert.equal(unit.map_label, '墨田区');
    assert.equal(unit.listings[0]!.currency, 'JPY');
    assert.deepEqual(markerStyle(unit), {color: '#6a32bb', fillColor: '#6a32bb'});
    assert.deepEqual(featureStyle({id: 'arbitrary-region', stroke: '#112233', fill: '#abcdef', 'fill-opacity': 0.3, 'stroke-width': 4}), {color: '#112233', fillColor: '#abcdef', weight: 4, fillOpacity: 0.3});
});

test('map appearance inherits from a location and explicit apartment data override it', () => {
    const location = parseRental('- [House](smdn: "name") [#123456](smdn: "map-color") [River](smdn: "map-label")', 'locations/House.md');
    const listing = parseRental('- [1](smdn: "id") [House](smdn-ref: "location") [false](smdn: "map-visible") [#ff0000](smdn: "map-color") [4 4](smdn: "map-dash") [0.2](smdn: "map-fill-opacity")', 'listings/1.md');
    const unit = buildCatalogue([location, listing]).units[0]!;
    assert.equal(unit.map_label, 'River'); assert.equal(unit.map_visible, false);
    assert.deepEqual(markerStyle(unit), {color: '#ff0000', fillColor: '#ff0000', fillOpacity: 0.2, dashArray: '4 4'});
    assert.deepEqual(featureStyle({stroke: 'url(https://example.com/)', 'fill-opacity': -1}), {});
    assert.deepEqual(featureStyle(null), {});
});

test('a display position remains separate from the apartment location and survives missing real coordinates', () => {
    const source='- [1](smdn: "id") [34.75](smdn: "map-latitude") [32.39](smdn: "map-longitude") [Временная позиция в море; адрес не установлен](smdn: "map-note")';
    const unit=buildCatalogue([parseRental(source,'listings/1.md')]).units[0]!;
    assert.equal(unit.coordinates,null);
    assert.deepEqual(unit.map_coordinates,{latitude:34.75,longitude:32.39});
    assert.equal(unit.map_visible,true);
    assert.throws(()=>parseRental('- [1](smdn: "id") [34.75](smdn: "map-latitude")','listings/1.md'),/map-longitude/);
});
