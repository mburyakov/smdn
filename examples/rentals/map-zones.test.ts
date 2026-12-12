import assert from 'node:assert/strict';
import test from 'node:test';
import {readMapZones, selectMapZones} from './map-zones.js';
import type {Zones} from './geography.js';

test('a collection saves relative zone links independently of its query and embedded cards', () => {
    const source = '# Подборка\n\n[Море](../zones.geojson#coast "smdn:map-zone"). ' +
        '[Ещё раз](../zones.geojson#coast "smdn:map-zone"). [Парк][park]\n\n' +
        '[park]: ../maps/other%20city.geojson#park%202 "smdn:map-zone"\n\n' +
        '## Results\n\n[Зона вложенной карточки](../zones.geojson#other "smdn:map-zone")';
    assert.deepEqual(readMapZones(source, 'collections/coast.md'), [
        {file: 'zones.geojson', id: 'coast'}, {file: 'maps/other city.geojson', id: 'park 2'}
    ]);
    assert.equal(readMapZones('# Все\n[coast](smdn: "query-zone")', 'collections/all.md'), undefined);
});

test('map zone references must address a GeoJSON file within the workspace', () => {
    for (const target of ['../zones.geojson', '../zones.geojson#', 'https://example.org/zones.geojson#one', '//example.org/zones.geojson#one', '../../zones.geojson#one', '../index.md#one']) {
        assert.throws(() => readMapZones(`[Зона](${target} "smdn:map-zone")`, 'collections/coast.md'));
    }
});

test('scoped overlays retain only selected polygons and their explicitly associated uncertain boundaries', () => {
    const zones: Zones = {
        features: ['paphos', 'limassol'].map(id => ({properties: {id}, geometry: {type: 'Polygon', coordinates: []}})),
        uncertain_boundaries: [
            {coordinates: [[34, 32], [35, 32]], margin_m: 120, zone_ids: ['paphos']},
            {coordinates: [[34, 33], [35, 33]], margin_m: 120, zone_ids: ['limassol']},
            {coordinates: [[34, 34], [35, 34]], margin_m: 120}
        ]
    };
    const limassol = selectMapZones(zones, ['limassol']);
    assert.deepEqual(limassol.features.map(f => f.properties.id), ['limassol']);
    assert.deepEqual(limassol.uncertain_boundaries, [zones.uncertain_boundaries![1]]);
    assert.equal(selectMapZones(zones), zones);
    assert.equal(zones.features.length, 2);
    assert.throws(() => selectMapZones(zones, ['missing']), /missing/);
});
