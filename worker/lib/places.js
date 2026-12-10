// House or apartment / hotel for the delivery fee, decided from the address with the shared
// rule in web/src/lib/address.js and the Moose Jaw lists in data/.
import { addressProblem, hasUnit, placeForAddress } from '../../web/src/lib/address.js';
import { HttpError } from './http.js';
import hotelData from '../../data/moose_jaw_hotels.json' with { type: 'json' };
import buildingData from '../../data/moose_jaw_apartment_buildings.json' with { type: 'json' };
import areaData from '../../data/moose_jaw_area_places.json' with { type: 'json' };
import streets from '../../data/moose_jaw_streets.json' with { type: 'json' };
import { DELIVERY_PLACES } from './util.js';

export const PLACES = { hotels: hotelData.hotels, buildings: buildingData.buildings, area: areaData.places, streets };

// 'house' | 'apartment' | 'km10' | 'km15' | 'km30' | 'far' (over 30 km)
export const deliveryPlaceFor = (address) => placeForAddress(address, PLACES);

// The website takes deliveries it can price; the rest are phone orders (owner, 2026-12).
const CALL = 'please call us at (306) 694-5566 to order.';
export const ADDRESS_PROBLEMS = {
  far: `This address is more than 30 km from the restaurant. For delivery there, ${CALL}`,
  unknown: `We could not find this address in Moose Jaw. Please check the street name. Outside the city, type the town (e.g. "Pasqua" or "15 Wing"), or ${CALL}`,
};
/** null, or the message the website shows for a delivery address it cannot take. */
export const webAddressProblem = (address) => ADDRESS_PROBLEMS[addressProblem(address, PLACES)] || null;
export function assertWebAddress(deliveryType, address) {
  const problem = deliveryType === 'delivery' && webAddressProblem(address);
  if (problem) throw new HttpError(400, problem, { address_error: true });
}

// Staff may override the automatic answer; customers on the website may not.
// Apartments, condos and hotels: the address must name the unit / suite / apt or room (or Lobby).
export const UNIT_REQUIRED = 'Apartment, hotel or trailer court delivery: please add the unit, suite, apt, room or lot number to the address.';
export function assertUnit(deliveryType, place, address) {
  if (deliveryType === 'delivery' && place === 'apartment' && !hasUnit(address)) {
    throw new HttpError(400, UNIT_REQUIRED, { unit_required: true });
  }
}

// Over 30 km staff may still deliver: charged like 15-30 km unless they pick another.
export function staffPlace(chosen, address) {
  if (DELIVERY_PLACES.includes(chosen)) return chosen;
  const place = deliveryPlaceFor(address);
  return place === 'far' ? 'km30' : place;
}
