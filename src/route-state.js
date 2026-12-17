// Only an unfinished, recently selected route can supply a second endpoint.
// A complete route is a finished trip, never the default for a new location.
export const ROUTE_DRAFT_TTL = 15 * 60;
export function reusableDraft(route, selectedAt, timestamp) {
  return Boolean(route?.origin) !== Boolean(route?.destination) &&
    Number.isSafeInteger(selectedAt) && Number.isSafeInteger(timestamp) &&
    timestamp >= selectedAt && timestamp - selectedAt < ROUTE_DRAFT_TTL;
}
export function missingRouteSlot(route) {
  if (route.origin && !route.destination) return 'd';
  if (route.destination && !route.origin) return 'o';
  return null;
}
