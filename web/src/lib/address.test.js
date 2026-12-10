import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeForAddress, streetKey } from './address.js';
import hotelData from '../../../data/moose_jaw_hotels.json' with { type: 'json' };

const PLACES = {
  hotels: [{ name: 'Grant Hall Hotel', address: '401 Main St N' }, { name: 'Temple Gardens Hotel & Spa', address: '24 Fairford St E' }],
  buildings: [{ name: 'Example Towers', address: '1000 9th Ave NW' }],
};

test('houses', () => {
  assert.equal(placeForAddress('740 Thatcher Drive, Moose Jaw, SK', PLACES), 'house');
  assert.equal(placeForAddress('123 Main St N, Moose Jaw, SK', PLACES), 'house');
  assert.equal(placeForAddress('', PLACES), 'house');
});

test('units, rooms and hotels are apartments', () => {
  for (const a of [
    '123 Main St N, Apt 4, Moose Jaw, SK', '55 Oxford St W #204', '204-123 Main St N', '12 High St E, Unit 3',
    'Grant Hall Hotel, 401 Main St N, Room 210, Moose Jaw, SK', '401 main street north, Moose Jaw', '24 Fairford Street East',
    'Lobby',
  ]) assert.equal(placeForAddress(a, PLACES), 'apartment', a);
});

test('known apartment buildings without a unit number', () => {
  assert.equal(placeForAddress('1000 9th Avenue Northwest, Moose Jaw, SK', PLACES), 'apartment');
  assert.equal(streetKey('1000 9th Avenue Northwest, Moose Jaw'), '1000 9 av nw');
});

test('real Moose Jaw hotel list: by name or by street address', () => {
  const places = { hotels: hotelData.hotels, buildings: [] };
  assert.equal(placeForAddress('Super 8 by Wyndham, 1706 Main St N, Room 12, Moose Jaw, SK', places), 'apartment');
  assert.equal(placeForAddress('1590 Main Street North, Moose Jaw', places), 'apartment');
  assert.equal(placeForAddress('1592 Main St N, Moose Jaw', places), 'house');
});

test('owner apartment list: by street address, other addresses of a complex, quadrant left out', async () => {
  const { default: b } = await import('../../../data/moose_jaw_apartment_buildings.json', { with: { type: 'json' } });
  const places = { hotels: hotelData.hotels, buildings: b.buildings };
  assert.equal(placeForAddress('450 Langdon Crescent, Moose Jaw, SK', places), 'apartment');
  assert.equal(placeForAddress('610 2nd Avenue NE', places), 'apartment');
  assert.equal(placeForAddress('610 2nd Ave, Moose Jaw', places), 'apartment'); // no quadrant typed
  assert.equal(placeForAddress('610 2nd Ave SE, Moose Jaw', places), 'house'); // different quadrant
  assert.equal(placeForAddress('31 Wood Lily Drive', places), 'apartment'); // Woodlily Court "also"
  assert.equal(placeForAddress('Langdon Towers, 450 Langdon Cres, Unit 904', places), 'apartment');
  assert.equal(placeForAddress('955 Thatcher Dr, Moose Jaw', places), 'apartment'); // Prairie Oasis
  assert.equal(placeForAddress('957 Thatcher Dr E', places), 'house');
});

test('unit numbers', async () => {
  const { hasUnit } = await import('./address.js');
  for (const a of ['450 Langdon Cres, Unit 904', '55 Oxford St W #204', 'Grant Hall Hotel, 401 Main St N, Room 210', '11-47 Arrowhead Rd', 'Apt 4B, 610 2nd Ave NE', 'Langdon Towers, Lobby', 'Suite B, 12 Main St'])
    assert.equal(hasUnit(a), true, a);
  for (const a of ['Gordon Manor Apartments, 1350 Gordon Rd', 'Langdon Towers, 450 Langdon Cres', '740 Thatcher Dr', 'Comfort Inn & Suites, 155 Thatcher Dr W'])
    assert.equal(hasUnit(a), false, a);
});

test('trailer courts: lot numbers and other spellings', async () => {
  const { hasUnit, placeForAddress } = await import('./address.js');
  const { default: b } = await import('../../../data/moose_jaw_apartment_buildings.json', { with: { type: 'json' } });
  const places = { hotels: hotelData.hotels, buildings: b.buildings };
  assert.equal(placeForAddress('A8 Prarie Oasis Trailer Court, Moose Jaw, SK', places), 'apartment');
  assert.equal(placeForAddress('1295 9th Avenue NE', places), 'apartment'); // Lakeview
  assert.equal(placeForAddress('1250 11th Ave SW', places), 'apartment'); // Prairie Meadows (housing authority)
  assert.equal(placeForAddress('308 Ross St W', places), 'apartment'); // Ross Street Terrace range
  for (const a of ['A8 Prarie Oasis Trailer Court', 'A24 - 1295 9th Ave NE', 'Lakeview Trailer Court, Lot B19', '#B19 1455 9th Ave NE'])
    assert.equal(hasUnit(a), true, a);
  assert.equal(hasUnit('1455 9th Ave NE, Moose Jaw'), false);
});

// ---------- Delivery area and fee (owner, 2026-12) ----------
import areaData from '../../../data/moose_jaw_area_places.json' with { type: 'json' };
import streetList from '../../../data/moose_jaw_streets.json' with { type: 'json' };
import { addressProblem, deliveryFee, deliveryLabel, placeForKm } from './address.js';

const AREA = { hotels: [], buildings: [], area: areaData.places, streets: streetList };

test('a place outside the city is charged by distance; a Moose Jaw street of the same name is not', () => {
  assert.equal(placeForAddress('15 9 Ave SW, 15 Wing', AREA), 'km10');
  assert.equal(placeForAddress('Bushell Park, 12 Hornet St', AREA), 'km10');
  assert.equal(placeForAddress('15 9 Ave SW, the base', AREA), 'km10'); // owner: "the base" is 15 Wing
  assert.equal(placeForAddress('Base, 21 Hornet Cres', AREA), 'km10');
  assert.equal(placeForAddress('Basement suite, 740 Thatcher Dr W', AREA), 'apartment');
  assert.equal(placeForAddress('Box 12, Pasqua, SK', AREA), 'km15'); // 10.8 km
  assert.equal(placeForAddress('Unit 2, 40 Main St, Caronport', AREA), 'km30'); // out of town beats apartment
  assert.equal(placeForAddress('Box 3, Mortlach', AREA), 'far');
  assert.equal(placeForAddress('1100 Marquis Ave', AREA), 'house'); // Marquis Avenue is in Moose Jaw
  assert.equal(placeForAddress('Apt 4, 1250 Caribou St W', AREA), 'apartment');
  assert.deepEqual([10, 10.1, 15, 15.1, 30, 30.1].map(placeForKm), ['km10', 'km15', 'km15', 'km30', 'km30', 'far']);
});

test('the website takes Moose Jaw streets and known towns; too far or not found = please call', () => {
  assert.equal(addressProblem('740 Thatcher Dr W, Moose Jaw, SK', AREA), null);
  assert.equal(addressProblem('1250 Caribou W', AREA), null); // street type left out
  assert.equal(addressProblem('12 Main St, Belle Plaine', AREA), null);
  assert.equal(addressProblem('Box 3, Mortlach', AREA), 'far');
  assert.equal(addressProblem('RR 1 Site 5, Moose Jaw', AREA), 'unknown');
  assert.equal(addressProblem('SW-12-17-26-W2', AREA), 'unknown');
  assert.equal(addressProblem('45 Nowhere Rd, Moose Jaw', AREA), 'unknown');
});

test('delivery fee: place, then large orders; the higher one wins', () => {
  assert.equal(deliveryFee('house', 2000), 700);
  assert.equal(deliveryFee('apartment', 29999), 800);
  assert.equal(deliveryFee('house', 30000), 1000);
  assert.equal(deliveryFee('apartment', 59999), 1000);
  assert.equal(deliveryFee('house', 60000), 1500);
  assert.equal(deliveryFee('house', 100000), 2000);
  assert.equal(deliveryFee('km10', 35000), 1000);
  assert.equal(deliveryFee('km10', 100000), 2000);
  assert.equal(deliveryFee('km15', 100000), 2000);
  assert.equal(deliveryFee('km30', 100000), 4000);
  assert.equal(deliveryLabel('house', 65000), 'Delivery (large order)');
  assert.equal(deliveryLabel('km15', 2000), 'Delivery (out of town, 10-15 km)');
  assert.equal(deliveryLabel('km15', 2000, true), 'Delivery (10-15 km)');
  assert.equal(deliveryLabel('house', 2000), 'Delivery');
});
