// 1YOL — safe parsing of map links; no free-text geocoding or viewport guesses.
import {point, pair, textPoint, geoPoint, namedQueryPoint} from './coordinates.js';
export {point, pair} from './coordinates.js';

const URL_RE = /\b(?:(?:https?|yandexnavi|waze|dgis):\/\/|geo:)[^\s<>"'\u00ab\u00bb]+/gi;
const FETCH_HOSTS = new Set([
  'maps.app.goo.gl','goo.gl','maps.apple.com','maps.apple','google.com','www.google.com','maps.google.com',
  'yandex.ru','yandex.com','yandex.uz','yandex.kz','yandexnavi.ru',
  'maps.yandex.ru','maps.yandex.com','maps.yandex.uz','maps.yandex.kz',
  'yandex.com.tr','yandex.by','yandex.tj'
]);
const VIEWPORT_KEYS = ['bbox', 'bounds', 'center', 'll', 'map', 'viewport', 'z', 'zoom'];
const OSM_SHORT_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_~';
const ROUTE_ROLE = /(?:^|\s)(откуда|qayerdan|from|сюда|куда|qayerga|to)[ \t]*[:=]/giu;

export function printable(p) { return `${p.lat.toFixed(7)},${p.lon.toFixed(7)}`; }
function trimUrl(raw) {
  // Keep a balanced parenthesis in Android's geo: query label.
  const opens = (raw.match(/\(/g) || []).length;
  let closes = (raw.match(/\)/g) || []).length;
  let end = raw.length;
  while (end && /[.,;!?\])}»]/.test(raw[end - 1])) {
    if (raw[end - 1] === ')' && closes-- <= opens) break;
    end--;
  }
  return raw.slice(0, end);
}
export function extractUrls(text) {
  const hits = [...String(text || '').matchAll(URL_RE)].map(m => trimUrl(m[0]));
  return [...new Set(hits)];
}
const hostname = u => u.hostname.toLowerCase().replace(/\.$/, '');
const isFetchHost = u => u.protocol === 'https:' && !u.username && !u.password && !u.port && FETCH_HOSTS.has(hostname(u));
const sourcedPoint = (p, source = 'координаты') => p ? {point:p, source} : null;

function inputUrl(raw) {
  if (typeof raw !== 'string') return null;
  try { return new URL(raw); } catch { return null; }
}

export function mapHostAllowed(raw) {
  const u = inputUrl(raw);
  return Boolean(u && isFetchHost(u));
}

function isProviderMapUrl(u) {
  const h = hostname(u);
  if (u.protocol === 'yandexnavi:') return h === 'build_route_on_map' && !u.username && !u.password;
  if (!isFetchHost(u)) return false;
  if (h === 'maps.app.goo.gl') return u.pathname !== '/';
  if (h === 'goo.gl') return /^\/maps(?:\/|$)/.test(u.pathname);
  if (h === 'maps.apple') return /^\/p\/[^/]+\/?$/.test(u.pathname);
  if (h === 'maps.apple.com' || h === 'maps.google.com' || h.startsWith('maps.yandex.') || h === 'yandexnavi.ru') return true;
  if (h.startsWith('yandex.') && /^\/navi(?:\/|$)/.test(u.pathname)) return true;
  return /^\/maps(?:\/|$)/.test(u.pathname);
}

function wazePin(params) {
  const coordinates = params.getAll('ll'), navigate = params.getAll('navigate');
  if (coordinates.length !== 1 || navigate.length !== 1 || navigate[0] !== 'yes' ||
      ['q', 'favorite', 'place', 'preview_venue_id', 'venue_id'].some(key => params.has(key))) return null;
  return sourcedPoint(pair(coordinates[0]), 'Waze');
}

function twoGisLegacy(path) {
  const route = /^\/(?:[a-z0-9_-]+\/)?routeSearch\/(?:rsType\/(?:car|bus|pedestrian|taxi)\/)?(?:from\/([^/]+)\/)?to\/([^/]+)(\/go)?\/?$/i.exec(path);
  if (!route) return null;
  const [, from, to, navigate] = route;
  const read = segment => {
    if (!segment) return null;
    const fields = decodeURIComponent(segment).split(/[|╎]/u);
    if (fields.length !== 1 && (fields.length !== 3 || !/^\d*$/.test(fields[2]))) return null;
    return pair(fields[0], true);
  };
  const destination = read(to);
  if (!destination) return null;
  // 2GIS navigation starts at the driver's position when /go is present.
  if (!from || navigate) return sourcedPoint(destination, '2ГИС');
  const origin = read(from);
  return origin ? {origin, destination, source:'2ГИС'} : null;
}

function twoGis(u) {
  try {
    const path = u.pathname;
    const marker = /^\/(?:[a-z0-9_-]+\/)?geo\/([^/]+)\/?$/i.exec(path)?.[1];
    if (marker) return sourcedPoint(pair(decodeURIComponent(marker), true), '2ГИС');
    const route = /^\/(?:[a-z0-9_-]+\/)?directions\/(?:tab\/(?:car|bus|pedestrian|bicycle|scooter|truck|taxi)\/)?points\/([^/]+)\/?$/i.exec(path)?.[1];
    return route ? twoGisDirections(decodeURIComponent(route)) : twoGisLegacy(path);
  } catch { return null; }
}

function twoGisDirections(route) {
  const endpoints = route.split('|');
  if (endpoints.length !== 2) return null;
  const [from, to] = endpoints.map(endpoint => {
    const coordinates = /^([^;]+?)(?:;\d*)?$/.exec(endpoint)?.[1];
    return coordinates ? pair(coordinates, true) : null;
  });
  if (!to || (endpoints[0] && !from)) return null;
  return from ? {origin:from, destination:to, source:'2ГИС'} : sourcedPoint(to, '2ГИС');
}

function openStreetMap(u) {
  const params = u.searchParams;
  if (params.has('mlat') || params.has('mlon')) {
    return sourcedPoint(namedQueryPoint(params, ['mlat'], ['mlon']), 'OpenStreetMap');
  }
  const marker = params.getAll('m');
  if (marker.length !== 1 || marker[0] !== '') return null;
  const code = /^\/go\/([A-Za-z0-9_~@]{3,11})-{0,2}\/?$/.exec(u.pathname)?.[1];
  if (!code) return null;
  // The OSM shortlink encodes three longitude bits and three latitude bits per character.
  let x = 0, y = 0;
  for (const char of code) {
    const bits = OSM_SHORT_ALPHABET.indexOf(char === '@' ? '~' : char);
    for (const offset of [4, 2, 0]) {
      x = x * 2 + ((bits >> (offset + 1)) & 1);
      y = y * 2 + ((bits >> offset) & 1);
    }
  }
  const cells = 2 ** (3 * code.length);
  return sourcedPoint(point(y * 180 / cells - 90, x * 360 / cells - 180), 'OpenStreetMap');
}

// These inputs supply coordinates directly. Network expansion uses FETCH_HOSTS.
function portableMapPoint(u) {
  if (u.username || u.password || u.port) return null;
  if (u.protocol === 'geo:') return sourcedPoint(geoPoint(u));
  if (u.protocol === 'waze:') return !u.host && !u.pathname ? wazePin(u.searchParams) : null;
  const h = hostname(u).replace(/^www\./, '');
  if (['2gis.ru', '2gis.uz', '2gis.kz'].includes(h) && ['https:', 'dgis:'].includes(u.protocol)) return twoGis(u);
  if (u.protocol !== 'https:' || isFetchHost(u)) return null;
  if (h === 'openstreetmap.org' || h === 'osm.org') return openStreetMap(u);
  if (h === 'waze.com' || h === 'ul.waze.com') return /^\/ul\/?$/.test(u.pathname) ? wazePin(u.searchParams) : null;

  const params = new URLSearchParams([...u.searchParams].map(([key, value]) => [key.toLowerCase(), value]));
  if (VIEWPORT_KEYS.some(key => params.has(key)) || /^#(?:map|center|viewport)=/i.test(u.hash)) return null;
  return sourcedPoint(namedQueryPoint(params, ['lat', 'latitude'], ['lon', 'lng', 'longitude']));
}

function isMapUrl(raw) {
  const u = inputUrl(raw);
  return Boolean(u && (isProviderMapUrl(u) || (raw.length <= 4096 && portableMapPoint(u))));
}
// Synchronous ingress check: unrelated group text must not trigger map resolution/network calls.
export function mapUrls(text, {urls=[]}={}) {
  return [...new Set([...extractUrls(text), ...(Array.isArray(urls) ? urls : [])])].filter(isMapUrl);
}
export function messageMapInput(message) {
  const field = message.text == null ? 'caption' : 'text';
  const text = typeof message[field] === 'string' ? message[field] : '';
  const items = field === 'text' ? message.entities : message.caption_entities;
  const links = [];
  for (const item of Array.isArray(items) ? items : []) {
    const {offset, length, type} = item || {};
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length <= 0 || offset + length > text.length) continue;
    const url = type === 'text_link' ? item.url : type === 'url' ? text.slice(offset, offset + length) : null;
    if (typeof url === 'string') links.push({offset, length, url});
  }
  return {text, links, urls:links.map(link => link.url)};
}

const linksIn = (links, start, end) => links.filter(link => link.offset >= start && link.offset + link.length <= end);
const hasPointInput = part => mapUrls(part.text, part).length || textPoint(part.text);

function labelledInput(value, links) {
  const labels = [...value.matchAll(ROUTE_ROLE)];
  if (labels.length < 2 || value.slice(0, labels[0].index).trim()) return null;
  const parts = labels.map((label, i) => {
    const end = labels[i+1]?.index ?? value.length;
    const start = label.index + label[0].length;
    const role = /^(откуда|qayerdan|from)$/iu.test(label[1]) ? 'o' : 'd';
    return {text:value.slice(start,end).trim(), urls:linksIn(links,label.index,end).map(link => link.url), role};
  });
  if (!parts.some(hasPointInput)) return null;
  if (parts.length !== 2 || parts[0].role === parts[1].role) return [];
  return parts[0].role === 'd' ? [parts[1], parts[0]] : parts;
}

function pairedInput(text, {links=[]}={}) {
  const value = String(text || '');
  const labelled = labelledInput(value, links);
  if (labelled) return labelled;
  const rows = [...value.matchAll(/[^\r\n]+/g)].filter(row => row[0].trim());
  if (rows.length === 1) {
    const urls = value.trim().split(/[^\S\r\n]+/).map(trimUrl);
    if (urls.length !== 2 || !urls.every(isMapUrl)) return null;
    return urls.map(url => ({text:url, urls:[]}));
  }
  if (rows.length !== 2) return null;
  const parts = rows.map(row => {
    const raw = row[0].trim();
    const rowLinks = linksIn(links, row.index, row.index + row[0].length);
    const urls = rowLinks.map(link => link.url);
    const standaloneUrl = extractUrls(raw).includes(trimUrl(raw));
    const standaloneEntity = rowLinks.length === 1 && rowLinks[0].length === raw.length;
    return {text:raw, urls, standalone:standaloneUrl || standaloneEntity || Boolean(textPoint(raw))};
  });
  return parts.every(part => part.standalone) && parts.some(hasPointInput) ? parts : null;
}

export function hasMapInput(text, options={}) {
  return Boolean(mapUrls(text, options).length === 1 || textPoint(text) || pairedInput(text, options));
}
function google(u) {
  const q = u.searchParams;
  let path;
  try { path = decodeURIComponent(u.pathname); } catch { return null; }
  // Shared Google place URLs can put explicit pin data in the path OR in ?data=.
  // Deliberately inspect only the data field, never viewport @/center or arbitrary query values.
  const data = path + '!' + (q.get('data') || '');
  const markers = [...data.matchAll(/!3d([-+]?\d{1,2}(?:\.\d+)?)!4d([-+]?\d{1,3}(?:\.\d+)?)(?=!|\/|$)/g)]
    .map(m => point(m[1], m[2])).filter(Boolean);
  const alts = [...data.matchAll(/!2d([-+]?\d{1,3}(?:\.\d+)?)!3d([-+]?\d{1,2}(?:\.\d+)?)(?=!|\/|$)/g)]
    .map(m => point(m[2], m[1])).filter(Boolean);
  // Google Maps iOS shared directions links often redirect to
  // https://maps.google.com/?saddr=LAT,LON&daddr=LAT,LON
  // (not /maps/dir and not origin=/destination=).
  const isRoute = path.includes('/maps/dir') || ['origin', 'destination', 'saddr', 'daddr'].some(k => q.has(k));
  if (isRoute) {
    let origin = pair(q.get('origin')) || pair(q.get('saddr'));
    let destination = pair(q.get('destination')) || pair(q.get('daddr'));
    const match = path.match(/\/maps\/dir\/(.*)/);
    if (match) {
      const names = match[1].split('/data=')[0].split('/@')[0].split('/').filter(Boolean);
      if (!origin && names[0]) origin = pair(names[0]);
      if (!destination && names[1]) destination = pair(names[1]);
    }
    if (!destination && markers.length) destination = markers[markers.length-1];
    if (origin && destination) return {origin, destination, source:'Google Maps'};
    if (destination) return {point:destination, source:'Google Maps (цель)'};
    if (origin) return {point:origin, source:'Google Maps (отправление)'};
    return null;
  }
  for (const key of ['query','q']) {
    const p = pair(q.get(key));
    if (p) return {point:p, source:'Google Maps'};
  }
  if (markers.length) return {point:markers[markers.length-1], source:'Google Maps'};
  if (alts.length) return {point:alts[alts.length-1], source:'Google Maps'};
  // Shared coordinate searches can redirect to /maps/search/LAT,+LON.
  // The '+' after the comma is Google's space separator, including before a negative longitude.
  const coordinatePath = /^\/maps\/(?:search|place)\/([^/]+)\/?$/.exec(path);
  const exact = coordinatePath ? pair(coordinatePath[1].replace(/,\+/g, ', ')) : null;
  if (exact) return {point:exact, source:'Google Maps'};
  // @latitude,longitude is the camera center, not the selected pin.
  return null;
}
function yandex(u) {
  const q = u.searchParams;
  const source = /^\/navi(?:\/|$)/.test(u.pathname) || hostname(u) === 'yandexnavi.ru' ? 'Яндекс Навигатор' : 'Яндекс Карты';
  // Navigator shared link: explicit route endpoints are lat,lon.
  const a = point(q.get('lat_from'), q.get('lon_from'));
  const b = point(q.get('lat_to'), q.get('lon_to'));
  if (a && b) return {origin:a, destination:b, source:'Яндекс Навигатор'};
  if (b) return {point:b, source:'Яндекс Навигатор'};
  const r = (q.get('rtext') || '').split('~');
  if (r.length >= 2) {
    const origin = pair(r[0]), destination = pair(r[r.length-1]);
    if (origin && destination) return {origin, destination, source};
    if (destination) return {point:destination, source:source + ' (цель)'};
    if (origin) return {point:origin, source:source + ' (отправление)'};
  }
  for (const key of ['whatshere[point]', 'pt']) {
    const value = (q.get(key) || '').split('~')[0].replace(/,pm.*$/, '');
    const p = pair(value, true); // Yandex markers use longitude,latitude.
    if (p) return {point:p, source};
  }
  if (q.get('mode') === 'poi') {
    const selected = pair(q.get('poi[point]'), true);
    if (selected) return {point:selected, source};
  }
  // ll is map camera center; deliberately not treated as a location pin.
  return null;
}
function apple(u) {
  // Apple unified URLs (iOS 18.4+) use distinct actions. A frame/search center
  // is a camera position, never a selected place. Legacy ll requires a pin label.
  if (hostname(u) !== 'maps.apple.com') return null;
  const q = u.searchParams, path = u.pathname.replace(/\/$/, '') || '/';
  if (path === '/directions' || (path === '/' && (q.has('saddr') || q.has('daddr')))) {
    const origin = pair(q.get(path === '/directions' ? 'source' : 'saddr'));
    const destination = pair(q.get(path === '/directions' ? 'destination' : 'daddr'));
    if (origin && destination) return {origin, destination, source:'Apple Maps'};
    // A destination can be used without revealing or guessing the sender's location.
    return destination ? {point:destination, source:'Apple Maps'} : null;
  }
  if (path === '/place' || path === '/look-around') {
    const p = pair(q.get('coordinate'));
    return p ? {point:p, source:'Apple Maps'} : null;
  }
  if (path !== '/') return null;
  const pinLabel = (q.get('q') || '').trim();
  const p = (pinLabel && pair(q.get('ll'))) || pair(pinLabel);
  return p ? {point:p, source:'Apple Maps'} : null;
}
export function parseMapUrl(raw) {
  const u = inputUrl(raw);
  if (!u || raw.length > 4096) return null;
  if (!isProviderMapUrl(u)) return portableMapPoint(u);
  if (u.protocol === 'yandexnavi:') return yandex(u);
  const h = hostname(u);
  if (h === 'maps.apple.com' || h === 'maps.apple') return apple(u);
  if (h === 'google.com' || h === 'www.google.com' || h === 'maps.google.com' || h === 'maps.app.goo.gl' || h === 'goo.gl') return google(u);
  return yandex(u);
}
function isShortMapUrl(url) {
  try {
    const u = new URL(url);
    const h = hostname(u);
    if (h === 'maps.apple') return /^\/p\/[^/]+\/?$/.test(u.pathname);
    return h === 'maps.app.goo.gl' || (h === 'goo.gl' && /^\/maps(?:\/|$)/.test(u.pathname)) ||
      /^\/maps\/-\/[^/]+\/?$/.test(u.pathname) || (h.startsWith('maps.yandex.') && /^\/-\/[^/]+\/?$/.test(u.pathname));
  } catch { return false; }
}

function documentKind(raw) {
  if (!mapHostAllowed(raw)) return null;
  const u = new URL(raw), h = hostname(u), path = u.pathname.replace(/\/$/, '');
  if (h === 'maps.apple.com' && path === '/place' && /^I[a-f0-9]{8,32}$/i.test(u.searchParams.get('place-id') || '')) return 'apple';
  if ((h.startsWith('yandex.') || h.startsWith('maps.yandex.')) &&
    /^\/maps\/(?:\d+\/[^/]+\/)?(?:house|org|geo)(?:\/[^/]+){1,3}$/.test(path)) return 'yandex';
  return null;
}
const htmlEntities = value => String(value || '').replace(/&(?:amp|quot|apos|lt|gt|#\d{1,7}|#x[a-f0-9]{1,6});/gi, token => {
  const named = {amp:'&',quot:'"',apos:"'",lt:'<',gt:'>'}, name = token.slice(1,-1).toLowerCase();
  if (named[name]) return named[name];
  const n = name.startsWith('#x') ? parseInt(name.slice(2),16) : parseInt(name.slice(1),10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
});
function attributes(tag) {
  const result = Object.create(null);
  for (const m of tag.matchAll(/\b([a-z_:][a-z0-9_:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)) {
    const name = m[1].toLowerCase();
    if (Object.hasOwn(result,name)) return null;
    result[name] = htmlEntities(m[2] ?? m[3] ?? m[4]);
  }
  return result;
}
function sameCard(source, candidate) {
  try {
    if (documentKind(source) !== documentKind(candidate)) return false;
    const a = new URL(source), b = new URL(candidate);
    if (documentKind(source) === 'apple') return a.searchParams.get('place-id').toUpperCase() === b.searchParams.get('place-id').toUpperCase();
    const identity = u => {
      const parts = u.pathname.split('/').filter(Boolean), i = parts.findIndex(p => ['house','org','geo'].includes(p));
      return i < 0 ? '' : parts[i] + ':' + parts.at(-1);
    };
    return Boolean(identity(a)) && identity(a) === identity(b);
  } catch { return false; }
}
function yandexDocumentPoint(url,html) {
  const candidates = new Map();
  const coordinateArray = value => Array.isArray(value) && value.length === 2 && value.every(n => typeof n === 'number' && Number.isFinite(n))
    ? pair(value.join(','),true) : null;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const a = attributes(m[1]);
    if (a?.type?.toLowerCase() !== 'application/json' || !/(?:^|\s)state-view(?:\s|$)/.test(a.class || '')) continue;
    try {
      const state = JSON.parse(m[2]), config = state?.config;
      if (typeof config?.originalUrl !== 'string' || !sameCard(url,new URL(config.originalUrl,url).href)) continue;
      const selected = coordinateArray(config.landing?.coordinates), items = state.stack?.[0]?.response?.items;
      if (!selected || !Array.isArray(items) || items.length !== 1) continue;
      const object = coordinateArray(items[0]?.coordinates);
      if (!object || object.lat !== selected.lat || object.lon !== selected.lon) continue;
      // Corroborate the selected object. Map/region centers and nearby stops are never considered.
      const requested = config.query?.whatshere?.point;
      if (requested !== undefined) {
        const p = pair(requested,true);
        if (!p || p.lat !== selected.lat || p.lon !== selected.lon) continue;
      }
      candidates.set(`${selected.lat},${selected.lon}`,selected);
    } catch { /* The state script is data only; it is never executed. */ }
  }
  return candidates.size === 1 ? [...candidates.values()][0] : null;
}
// Only public metadata of an explicitly selected card can supply a missing point.
// Never scan arbitrary script coordinates, map centers, nearby places or image pixels.
export function parseMapDocument(url, html) {
  const kind = documentKind(url);
  if (!kind || typeof html !== 'string' || html.length > 1024*1024) return null;
  if (kind === 'yandex') {
    const p = yandexDocumentPoint(url,html);
    if (p) return {point:p,source:'Яндекс Карты'};
  }
  // Some provider pages stream their Open Graph tags just after </head>.
  // Read semantic tags throughout the bounded document, excluding script/style contents.
  const markup = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,'');
  const meta = new Map(), canonical = [];
  for (const m of markup.matchAll(/<(meta|link)\b[^>]*>/gi)) {
    const a = attributes(m[0]); if (!a) continue;
    if (m[1].toLowerCase() === 'link' && /(?:^|\s)canonical(?:\s|$)/i.test(a.rel || '') && a.href) canonical.push(a.href);
    if (m[1].toLowerCase() === 'meta' && a.property && a.content !== undefined) {
      const key = a.property.toLowerCase();
      if (!meta.has(key)) meta.set(key,[]);
      meta.get(key).push(a.content.trim());
    }
  }
  if (kind === 'apple') {
    if (!canonical.some(c => sameCard(url,c))) return null;
    const lat = [...new Set(meta.get('place:location:latitude') || [])], lon = [...new Set(meta.get('place:location:longitude') || [])];
    const p = lat.length === 1 && lon.length === 1 ? pair(`${lat[0]},${lon[0]}`) : null;
    return p ? {point:p,source:'Apple Maps'} : null;
  }
  if (!(meta.get('og:url') || []).some(c => sameCard(url,c))) return null;
  const pins = new Map();
  for (const raw of [...(meta.get('og:image') || []),...(meta.get('og:image:secure_url') || [])]) {
    try {
      const u = new URL(raw);
      if (u.protocol !== 'https:' || hostname(u) !== 'static-maps.yandex.ru' || u.username || u.password || (u.port && u.port !== '443')) continue;
      const pin = u.searchParams.get('pt') || '';
      // More than one marker is ambiguous. ll describes the camera and is ignored.
      if (pin.includes('~')) return null;
      const fields = pin.split(',');
      if (fields.length !== 2 && !(fields.length === 3 && /^[a-z0-9_-]{1,32}$/i.test(fields[2]))) continue;
      const p = pair(fields.slice(0,2).join(','),true);
      if (p) pins.set(`${p.lat},${p.lon}`,p);
    } catch { /* Invalid preview metadata cannot become a location. */ }
  }
  return pins.size === 1 ? {point:[...pins.values()][0],source:'Яндекс Карты'} : null;
}
async function documentURL(response, url) {
  if (!response.ok || !/^\s*(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(response.headers.get('content-type') || '')) {
    try { await response.body?.cancel(); } catch {}
    throw new Error('Карточка места недоступна.');
  }
  const reader = response.body?.getReader(), decoder = new TextDecoder();
  let bytes = 0, html = '';
  try {
    if (reader) while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 1024*1024) throw new Error('Слишком большая карточка места.');
      html += decoder.decode(chunk.value,{stream:true});
    }
  } finally { try { await reader?.cancel(); } catch {} }
  const result = parseMapDocument(url,html);
  if (!result) throw new Error('В карточке нет однозначной метки выбранного места.');
  const u = new URL(url), p = result.point;
  u.searchParams.set(documentKind(url) === 'apple' ? 'coordinate' : 'pt',documentKind(url) === 'apple' ? `${p.lat},${p.lon}` : `${p.lon},${p.lat}`);
  return u.href;
}
// Manual redirects, strict host allowlist, timeout, no arbitrary URL fetch (SSRF protection).
export async function resolveShortUrl(url, fetcher = fetch) {
  if (!mapHostAllowed(url) || url.length > 4096) throw new Error('Неподдерживаемый адрес.');
  const deadline = Date.now() + 9000, visited = new Set();
  const request = (target, method) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Истекло время раскрытия ссылки.');
    return fetcher(target, {method, redirect:'manual',
      headers:{'User-Agent':'Mozilla/5.0 (compatible; 1YOLBot/2.9.3)'},
      signal:AbortSignal.timeout(Math.min(4500, remaining))});
  };
  let current = url;
  for (let i = 0; i < 6; i++) {
    if (!mapHostAllowed(current) || current.length > 4096) throw new Error('Ссылка ведёт на неподдерживаемый сайт.');
    if (parseMapUrl(current)) return current;
    const key = new URL(current);
    key.hash = '';
    if (visited.has(key.href)) throw new Error('Слишком много перенаправлений.');
    visited.add(key.href);
    const card = documentKind(current);
    const response = await request(current, card ? 'GET' : 'HEAD');
    if ([301,302,303,307,308].includes(response.status)) {
      const where = response.headers.get('Location');
      try { await response.body?.cancel(); } catch {}
      if (!where) throw new Error('У короткой ссылки нет адреса перенаправления.');
      current = new URL(where, current).href;
      continue;
    }
    if (card) return documentURL(response,current);
    // Google may answer HEAD with 200 HTML; Apple may answer HEAD with 404
    // for a valid short link whose GET correctly returns a 301 place redirect.
    // Retry with GET only for an allowlisted short-link host; never arbitrary URLs.
    const tryGet = response.status === 405 || response.status === 403 ||
      (response.status === 404 && isShortMapUrl(current)) ||
      (response.ok && isShortMapUrl(current));
    if (tryGet) {
      const r = await request(current, 'GET');
      if ([301,302,303,307,308].includes(r.status)) {
        const where = r.headers.get('Location');
        if (!where) throw new Error('Не удалось раскрыть ссылку.');
        current = new URL(where,current).href;
        try { await r.body?.cancel(); } catch {}
        continue;
      }
      try { await r.body?.cancel(); } catch {}
      if (r.ok) return current;
    }
    if (response.ok) return current;
    throw new Error('Ссылка не открывается с сервера.');
  }
  throw new Error('Слишком много перенаправлений.');
}
async function parseSingleInput(text, {fetcher=fetch, urls=[]}={}) {
  const candidates = mapUrls(text, {urls});
  if (candidates.length > 1) throw new Error('Пожалуйста, отправьте одну ссылку за раз.');
  if (candidates.length) {
    const original = candidates[0];
    if (original.length > 4096) throw new Error('Слишком длинная ссылка.');
    let parsed = parseMapUrl(original);
    if (parsed) return parsed;
    if (!isShortMapUrl(original) && !documentKind(original)) throw new Error('Точные координаты не найдены. Поделитесь самой меткой, а не центром карты.');
    let expanded;
    try { expanded = await resolveShortUrl(original, fetcher); }
    catch { throw new Error('Не удалось раскрыть короткую ссылку. Проверьте, что она публичная.'); }
    parsed = parseMapUrl(expanded);
    if (!parsed) throw new Error('Ссылка открыта, но координаты точки не обнаружены. Пришлите другую ссылку на отмеченное место.');
    return parsed;
  }
  return sourcedPoint(textPoint(text));
}
export async function parseSharedText(text, options={}) {
  const parts = pairedInput(text, options);
  if (!parts) return parseSingleInput(text, options);
  if (parts.length !== 2) throw new Error('Укажите одно «Откуда» и одно «Сюда».');
  const [from, to] = await Promise.all(parts.map(part => parseSingleInput(part.text, {...options, urls:part.urls})));
  if (!from?.point || !to?.point) throw new Error('Обе строки должны содержать по одной точке.');
  return {origin:from.point, destination:to.point, source:'координаты'};
}
export function yandexRideUrl(route, clid = '', lang='ru') {
  const p = new URLSearchParams({appmetrica_tracking_id:'25395763362139037',lang:lang==='uz'?'uz':'ru'});
  if (route.origin) { p.set('start-lat',route.origin.lat.toFixed(7)); p.set('start-lon',route.origin.lon.toFixed(7)); }
  if (route.destination) { p.set('end-lat',route.destination.lat.toFixed(7)); p.set('end-lon',route.destination.lon.toFixed(7)); }
  if (clid && /^[a-zA-Z0-9_.-]+$/.test(clid)) p.set('ref',clid);
  return 'https://3.redirect.appmetrica.yandex.com/route?' + p;
}
export function googleRouteUrl(route) {
  const p = new URLSearchParams({api:'1'});
  if (route.origin && route.destination) {
    p.set('origin', printable(route.origin));p.set('destination', printable(route.destination));p.set('travelmode','driving');
    return 'https://www.google.com/maps/dir/?' + p;
  }
  p.set('query', printable(route.origin || route.destination));
  return 'https://www.google.com/maps/search/?' + p;
}
export function appleRouteUrl(route) {
  const origin = point(route?.origin?.lat, route?.origin?.lon);
  const destination = route?.destination ? point(route.destination.lat, route.destination.lon) : origin;
  if (!destination) return null;
  const p = new URLSearchParams({destination:printable(destination), mode:'driving'});
  if (origin && route.destination) p.set('source',printable(origin));
  // HTTPS opens Maps on supported Apple devices and offers Apple's web fallback.
  return 'https://maps.apple.com/directions?' + p;
}
export function twoGisRouteUrl(origin, destination) {
  const a = point(origin?.lat, origin?.lon), b = point(destination?.lat, destination?.lon);
  if (!b) return null;
  const from = a ? `${a.lon},${a.lat};` : '';
  return `https://2gis.ru/directions/tab/car/points/${from}%7C${b.lon},${b.lat};`;
}
export function wazeRouteUrl(destination) {
  const p = point(destination?.lat, destination?.lon);
  if (!p) return null;
  return 'https://waze.com/ul?' + new URLSearchParams({ll:printable(p), navigate:'yes'});
}
