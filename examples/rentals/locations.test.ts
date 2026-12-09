import assert from 'node:assert/strict';
import test from 'node:test';
import {selectLocations, locationCoordinates, hasApartmentPoint} from './migration/locations.mjs';

const unit = (id: string, apartmentId: string, title: string, address = '5 PLATAION, PAPHOS, 8020') => ({
    id: 'website-movingdoors-' + id, apartmentId,
    metadata: {source_key: 'movingdoors', complex: title, geolocation_review: {final_location: address, coordinate_reliability: 'source_published_street_address'}},
});

test('one unknown apartment keeps its location inline; duplicate advertisements do not create a shared place', () => {
    const entries = [unit('a', 'one-apartment', 'LOCUS I'), unit('b', 'one-apartment', 'Locus I')];
    const plan = selectLocations(entries);
    assert.equal(plan.locations.length, 0);
    assert.equal(plan.byListing.size, 0);
    const crossPosted = selectLocations([...entries, {id: '123', apartmentId: 'one-apartment', metadata: {complex: 'Locus I', geolocation_review: {final_location: 'Locus I'}}}]);
    assert.equal(crossPosted.locations.length, 0);
});

test('different apartments at one published address create one naturally named location', () => {
    const plan = selectLocations([unit('a', 'one', 'LOCUS I'), unit('b', 'two', 'LOCUS II')]);
    assert.equal(plan.locations.length, 1);
    assert.equal(plan.locations[0]!.name, '5 PLATAION, PAPHOS, 8020');
    assert.equal(new Set(plan.byListing.values()).size, 1);
});

test('a known development gets a name even with one apartment; vendor apartment numbers do not split a building', () => {
    const plan = selectLocations([
        {id: '123', apartmentId: 'one', metadata: {complex: 'Royal Seacrest'}},
        unit('a', 'two', 'ADOLINA COURT IX', '4 UNIVERSAL, FILIPPOU B4, ADOLINA COURT, PAPHOS, 8036'),
        unit('b', 'three', 'ADOLINA COURT V', '4 UNIVERSAL, FILIPPOU B4, ADOLINA COURT, PAPHOS, 8036'),
    ]);
    assert.deepEqual(plan.locations.map(location => location.name), ['Royal Seacrest', 'ADOLINA COURT']);
    assert.equal(plan.locations[1]!.entries.length, 2);
});

test('known aliases and case variants share a filename and retain original labels', () => {
    const plan = selectLocations([
        {id: '1', metadata: {complex: 'Danaos 2 Complex'}},
        {id: '2', metadata: {complex: 'Danaos Complex 2'}},
        {id: '3', metadata: {complex: 'Diana Oasis / Complex Diana 52'}},
    ]);
    assert.deepEqual(plan.locations.map(location => location.name), ['Danaos Complex 2', 'Diana Oasis']);
    assert.equal(plan.byListing.get('1'), plan.byListing.get('2'));
    assert.ok(plan.locations[1]!.aliases.has('Diana Oasis / Complex Diana 52'));
});

test('building points belong to locations; only explicit unit or entrance points are apartment refinements', () => {
    const metadata = {complex: 'Royal Seacrest', verified_coordinates: {latitude: 34.78, longitude: 32.4, precision: 'complex'}};
    const place = selectLocations([{id: '123', metadata}]).locations[0]!;
    assert.deepEqual(locationCoordinates(place), metadata.verified_coordinates);
    assert.equal(hasApartmentPoint(metadata), false);
    const precise = {...metadata, verified_coordinates: {...metadata.verified_coordinates, precision: 'entrance'}};
    assert.equal(hasApartmentPoint(precise), true);
    assert.equal(locationCoordinates(selectLocations([{id: '123', metadata: precise}]).locations[0]!), undefined);
    const complexReference = {...metadata, verified_coordinates: {...metadata.verified_coordinates, precision: 'confirmed_complex_reference_not_apartment_building'}};
    assert.equal(hasApartmentPoint(complexReference), false);
});
