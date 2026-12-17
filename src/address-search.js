import { addressLanguage, localizeName } from './addresses.js';
import { point } from './coordinates.js';

const ADDRESS_WORD = /(?:^|[^\p{L}])(?:улица|ул\.?|проспект|пр-т|переулок|пер\.?|квартал|мкр\.?|микрорайон|махалля|ko[‘’'ʻ]chasi|ko[‘’'ʻ]cha|mahallasi|mavzesi|shohko[‘’'ʻ]cha|street|st\.?|avenue|ave\.?)(?=$|[^\p{L}])/iu;
const NUMBER_PART = /(?:^|,)\s*\d{1,5}\p{L}?(?:[/-]\d{1,4})?\s*(?=,|$)/u;
const CHOICE = /^[A-Za-z0-9_-]{27}$/;
const utf8 = new TextEncoder();

export function addressQuery(text, explicit = false) {
  const raw = typeof text === 'string' ? text.trim().replace(/ {2,}/g, ' ') : '';
  const prefix = /^(?:адрес|manzil|address)[ \t]*:[ \t]*/iu.exec(raw);
  const value = prefix ? raw.slice(prefix[0].length).trim() : raw;
  if (value.length < 3 || value.length > 150 || !/\p{L}/u.test(value) || !/^[\p{L}\p{N}]/u.test(value) ||
      !/^[\p{L}\p{M}\p{N}\p{Zs}.,'‘’ʻʼ№/\-]+$/u.test(value) ||
      /(?:https?|www)\./i.test(value)) return '';
  return prefix || explicit || (/\d/.test(value) && ADDRESS_WORD.test(value)) ||
    (value.includes(',') && NUMBER_PART.test(value)) ? value : '';
}

function candidate(lat, lon, name, lang) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || typeof name !== 'string') return null;
  const coordinates = point(lat, lon), label = localizeName(name, lang);
  return coordinates && label ? {point:coordinates, label} : null;
}

function geolithChoices(json, lang) {
  if (!Array.isArray(json?.features)) return null;
  return json.features.slice(0, 6).flatMap(feature => {
    const properties = feature?.properties;
    const coordinates = feature?.geometry?.coordinates;
    if (!['address', 'venue', 'building'].includes(properties?.layer) || feature.geometry?.type !== 'Point' ||
        !Array.isArray(coordinates)) return [];
    const [lon, lat] = coordinates;
    const address = [properties.street, properties.housenumber || properties.house_number].filter(Boolean).join(' ');
    const name = properties.label || [properties.name || address, properties.locality].filter(Boolean).join(' · ');
    const result = candidate(lat, lon, name, lang);
    return result ? [result] : [];
  });
}

function geoapifyChoices(json, lang) {
  if (!Array.isArray(json?.results)) return null;
  return json.results.slice(0, 6).flatMap(item => {
    if (!['amenity', 'building'].includes(item?.result_type)) return [];
    const result = candidate(item.lat, item.lon, item.formatted, lang);
    return result ? [result] : [];
  });
}

async function fetchAddresses(url, headers, read, lang) {
  try {
    // Workers supports manual redirects. Only a successful response can supply an address.
    const response = await fetch(url, {headers, redirect:'manual', signal:AbortSignal.timeout(3200)});
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    return read(await response.json(), lang);
  } catch { return null; }
}

export async function searchAddresses(env, query, lang) {
  const language = addressLanguage(lang);
  let results = null;
  if (env.GEOLITH_API_KEY) {
    const url = new URL('https://api.geolith.app/v1/search');
    url.search = new URLSearchParams({text:query, size:'6', lang:language, layers:'address,venue'});
    results = await fetchAddresses(url, {Accept:'application/json', Authorization:'Bearer ' + env.GEOLITH_API_KEY}, geolithChoices, language);
  }
  if (!results?.length && env.GEOAPIFY_API_KEY) {
    const url = new URL('https://api.geoapify.com/v1/geocode/search');
    url.search = new URLSearchParams({text:query, limit:'6', lang:language, format:'json', bias:'countrycode:none', apiKey:env.GEOAPIFY_API_KEY});
    results = await fetchAddresses(url, {Accept:'application/json'}, geoapifyChoices, language) ?? results;
  }
  const seen = new Set();
  const candidates = (results ?? []).filter(({point:p}) => {
    const key = [p.lat.toFixed(5), p.lon.toFixed(5)].join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 3);
  return {candidates, available: results !== null};
}

// Eight bytes of GPS plus a 96-bit MAC fit a group callback's remaining 27 characters.
// Scope binds the choice to the author and the current draft without retaining candidate locations.
const compact = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const expand = code => Uint8Array.from(atob(code.replaceAll('-', '+').replaceAll('_', '/') + '='), ch => ch.charCodeAt(0));
const keyFor = secret => crypto.subtle.importKey('raw', utf8.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
async function signature(key, coords, scope) {
  const input = utf8.encode(JSON.stringify(['1YOL address choice', scope, compact(coords)]));
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, input)).subarray(0, 12);
}

export async function signAddressChoices(secret, candidates, scope) {
  if (!candidates.length) return [];
  const key = await keyFor(secret);
  return Promise.all(candidates.map(async ({point:p, label}) => {
    const bytes = new Uint8Array(20), view = new DataView(bytes.buffer);
    view.setInt32(0, Math.round(p.lat * 1e7));
    view.setInt32(4, Math.round(p.lon * 1e7));
    bytes.set(await signature(key, bytes.subarray(0, 8), scope), 8);
    return {label, code:compact(bytes)};
  }));
}

export async function openAddressChoice(secret, code, scope) {
  if (!CHOICE.test(code)) return null;
  const bytes = expand(code);
  if (compact(bytes) !== code) return null;
  const expected = await signature(await keyFor(secret), bytes.subarray(0, 8), scope);
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= expected[i] ^ bytes[8 + i];
  if (mismatch) return null;
  const coords = new DataView(bytes.buffer);
  return point(coords.getInt32(0) / 1e7, coords.getInt32(4) / 1e7);
}

export function addressChoiceLabel(message, data) {
  const rows = message.reply_markup?.inline_keyboard;
  if (!Array.isArray(rows)) return '';
  const button = rows.flat().find(item => item?.callback_data === data);
  return typeof button?.text === 'string' ? button.text : '';
}
