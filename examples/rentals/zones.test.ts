import assert from 'node:assert/strict';
import test from 'node:test';
import {classifyLocation, type Zones} from './migration/interest_zones.mjs';
import {buildCatalogue, parseRental} from './model.js';

const zones: Zones = {version: 2, expanded_from_version: 1, features: [0, 1, 2].map(index => {
    const x = 32 + index * 0.04;
    return {properties: {id: `zone${index + 1}`}, geometry: {coordinates: [[[x, 34], [x + 0.02, 34], [x + 0.02, 34.02], [x, 34.02], [x, 34]]]}};
})};
const point = {latitude: 34.01, longitude: 32.09};

test('a third zone accepts established locations, while source pins and boundary points remain uncertain', () => {
    assert.equal(classifyLocation({verified_coordinates: point}, zones).section, 'zone3');
    assert.equal(classifyLocation({complex: 'Universal'}, zones, {Universal: point}).section, 'zone3');
    const unverified = classifyLocation({coordinates: point}, zones);
    assert.equal(unverified.section, 'unknown');
    assert.deepEqual(unverified.possible_zones, ['zone3']);
    assert.equal(classifyLocation({verified_coordinates: {...point, longitude: 32.08001}}, zones).section, 'unknown');
    assert.deepEqual(classifyLocation({}, zones).possible_zones, ['zone1', 'zone2', 'zone3']);
});

test('expansion invalidates previous outside assessments without erasing confirmed areas inside old zones', () => {
    const outside = {section: 'outside', reason: 'Previously outside both zones'};
    assert.equal(classifyLocation({coordinates: point, geolocation_review: {area_assessment: outside}}, zones).section, 'unknown');
    assert.equal(classifyLocation({coordinates: point, geolocation_review: {area_assessment: {...outside, zones_version: 2}}}, zones).section, 'outside');
    const area = {section: 'zone2', confirmed: true, extent: 'Entire street', source: 'Owner', reason: 'Street wholly within zone 2'};
    assert.equal(classifyLocation({geolocation_review: {area_assessment: area}}, zones).section, 'zone2');
    assert.equal(classifyLocation({geolocation_review: {user_confirmed_zone: {section: 'zone3'}}}, zones).section, 'zone3');
    assert.equal(classifyLocation({location_label: 'Chlorakas', coordinates: {latitude: 35, longitude: 33}}, zones).section, 'outside');
});

test('zone 3 passes the rental profile and duplicate grouping while preserving independent exclusions', () => {
    const a = parseRental('- [a](smdn: "id") [zone3](smdn: "section") [Дубликат](smdn-ref:b "duplicate")', 'listings/a.md');
    const b = parseRental('- [b](smdn: "id") [zone3](smdn: "section")', 'listings/b.md');
    assert.equal(buildCatalogue([a, b]).units[0]!.section, 'zone3');
    assert.equal(buildCatalogue([a, b]).units.length, 1);
    const expensive = parseRental('- [c](smdn: "id") [zone3](smdn: "section") [price](smdn: "exclusion")', 'listings/c.md');
    assert.equal(buildCatalogue([expensive]).units[0]!.section, 'zone3');
});
