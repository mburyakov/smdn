import assert from 'node:assert/strict';
import test from 'node:test';
import {parseRental, buildCatalogue} from './model.js';
import {markerStyle, featureStyle, markerIcon} from './map-style.js';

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

test('coincident apartments occupy equal semicircles or quarters, including repeated statuses', () => {
    const blue = {format: 'markdown', status: {value: 'awaiting_reply'}, map_color: '#2563eb'};
    const pink = {...blue, status: {value: 'short_term'}, map_color: '#db2777'};
    const halves = markerIcon([blue, pink]);
    assert.match(halves, /d="M 16 16 L 16 3 A 13 13 0 0 1 16 29 Z" fill="#2563eb"/);
    assert.match(halves, /d="M 16 16 L 16 29 A 13 13 0 0 1 16 3 Z" fill="#db2777"/);
    const quarters = markerIcon([blue, pink, blue, pink]);
    const sectors = [...quarters.matchAll(/<path[^>]+d="([^"]+)"[^>]+>/g)];
    assert.deepEqual(sectors.map(s => s[1]), [
        'M 16 16 L 16 3 A 13 13 0 0 1 29 16 Z',
        'M 16 16 L 29 16 A 13 13 0 0 1 16 29 Z',
        'M 16 16 L 16 29 A 13 13 0 0 1 3 16 Z',
        'M 16 16 L 3 16 A 13 13 0 0 1 16 3 Z'
    ]);
    assert.equal(sectors.filter(s => s[0].includes('fill="#2563eb"')).length, 2);
    assert.equal(sectors.filter(s => s[0].includes('fill="#db2777"')).length, 2);
    assert.match(quarters, /font-weight="bold">4<\/text>/);
});

test('group markers retain undecided sectors and uncertainty from any apartment, regardless of the first', () => {
    const decided = {format: 'markdown', status: {value: 'awaiting_reply'}, map_color: '#2563eb', location_certainty: 'confirmed'};
    const undecided = {format: 'markdown', status: null, map_color: '#64748b', location_certainty: 'unverified'};
    const group = markerIcon([decided, undecided, decided]);
    assert.equal((group.match(/data-marker-sector=/g) ?? []).length, 3);
    assert.match(group, /data-marker-sector="1"[^>]+fill="white" stroke="#64748b"/);
    assert.match(group, /stroke-dasharray="3 2"/);
    assert.match(group, /r="14\.5" fill="none" stroke="#475569" stroke-width="2" stroke-dasharray="3 2"/);
    assert.match(markerIcon([undecided, undecided]), /r="14\.5" fill="none" stroke="#475569" stroke-width="2" stroke-dasharray="3 2"/);
    assert.match(group, />\?<\/text>/);
    assert.match(markerIcon([decided, {...undecided, location_certainty: 'fake'}]), />×<\/text>/);
    assert.match(markerIcon([decided, {...decided, location_precision: 'street'}]), />\?<\/text>/);
    assert.doesNotMatch(markerIcon([decided, decided]), /stroke-dasharray|>\?<\/text>/);
});

test('a single apartment keeps its source symbol and status; marker text and colors cannot inject SVG', () => {
    const unit = {format: 'markdown', source_label: 'Moving Doors', status: {value: 'short_term'}, map_color: '#db2777', location_certainty: 'confirmed'};
    const single = markerIcon([unit]);
    assert.match(single, /<circle[^>]+fill="#db2777"/);
    assert.match(single, />MD<\/text>/);
    assert.doesNotMatch(single, /data-marker-sector=/);
    assert.match(markerIcon([{...unit, map_color: '#ffe600'}]), /<text[^>]+fill="#000000"/);
    assert.match(markerIcon([{...unit, map_color: '#000'}]), /<text[^>]+fill="#ffffff"/);
    assert.match(markerIcon([{...unit, status: null}]), /fill="white" stroke="#db2777"/);
    const unsafe = markerIcon([{...unit, source_label: '\"><script>alert(1)</script>', map_color: 'red" onload="alert(1)'}]);
    assert.doesNotMatch(unsafe, /<script>|onload=/);
    assert.match(unsafe, /fill="#64748b"/);
    assert.match(unsafe, /&quot;&gt;&lt;script&gt;/);
    assert.equal(markerIcon([]), '');
});
