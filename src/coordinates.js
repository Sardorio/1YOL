const NUM = '[-+]?\\d{1,3}(?:\\.\\d+)?';
const PAIR = new RegExp(`^\\s*(${NUM})\\s*[,;]\\s*(${NUM})\\s*$`);
const LOCAL_NUM = '[-+]?\\d{1,3}(?:[.,]\\d+)?';
const SEMICOLON_PAIR = new RegExp(`^(${LOCAL_NUM})\\s*;\\s*(${LOCAL_NUM})$`);
const AXIS = 'lat(?:itude)?|lng|lon(?:gitude)?|широта|долгота';
const LABELLED_PAIR = new RegExp(`^(${AXIS})\\s*[:=]\\s*(${LOCAL_NUM})(?:\\s*[,;]\\s*|\\s+)(${AXIS})\\s*[:=]\\s*(${LOCAL_NUM})$`, 'iu');
const LAT_NAMES = new Set(['lat', 'latitude', 'широта']);
const DMS = String.raw`(\d{1,3}(?:[.,]\d+)?)\s*°\s*(?:(\d{1,2}(?:[.,]\d+)?)\s*['′]\s*(?:(\d{1,2}(?:[.,]\d+)?)\s*["″]\s*)?)?([NSEW])`;
const DMS_PAIR = new RegExp(`^${DMS}\\s*[,;]?\\s*${DMS}$`, 'i');

const DECIMAL_VALUE = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;
function coordinateValue(value) {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && DECIMAL_VALUE.test(value.trim()) ? Number(value) : NaN;
}

export function point(lat, lon) {
  const a = coordinateValue(lat), b = coordinateValue(lon);
  return Number.isFinite(a) && Number.isFinite(b) && a >= -90 && a <= 90 && b >= -180 && b <= 180
    ? {lat: a, lon: b} : null;
}

export function pair(value, reversed = false) {
  const match = PAIR.exec(String(value || ''));
  return match ? (reversed ? point(match[2], match[1]) : point(match[1], match[2])) : null;
}

const localNumber = value => Number(value.replace(',', '.'));

function angle(degrees, minutes, seconds, hemisphere) {
  const d = localNumber(degrees), m = localNumber(minutes ?? '0'), s = localNumber(seconds ?? '0');
  if (m >= 60 || s >= 60 || (minutes && !Number.isInteger(d)) || (seconds && !Number.isInteger(m))) return NaN;
  return (/[SW]/i.test(hemisphere) ? -1 : 1) * (d + m / 60 + s / 3600);
}

export function textPoint(text) {
  const raw = String(text || '').trim();
  const value = (raw.startsWith('(') && raw.endsWith(')') ? raw.slice(1, -1).trim() : raw).replaceAll('−', '-');
  const decimal = pair(value);
  if (decimal) return decimal;
  const local = SEMICOLON_PAIR.exec(value);
  if (local) return point(localNumber(local[1]), localNumber(local[2]));
  const labelled = LABELLED_PAIR.exec(value);
  if (labelled) {
    const [, axisA, a, axisB, b] = labelled;
    const latFirst = LAT_NAMES.has(axisA.toLowerCase());
    if (latFirst === LAT_NAMES.has(axisB.toLowerCase())) return null;
    return latFirst ? point(localNumber(a), localNumber(b)) : point(localNumber(b), localNumber(a));
  }
  const dms = DMS_PAIR.exec(value);
  if (!dms) return null;
  const [, d1, m1, s1, h1, d2, m2, s2, h2] = dms;
  const latFirst = /[NS]/i.test(h1);
  if (latFirst === /[NS]/i.test(h2)) return null;
  const a = angle(d1, m1, s1, h1), b = angle(d2, m2, s2, h2);
  return latFirst ? point(a, b) : point(b, a);
}

export function namedQueryPoint(params, latKeys, lonKeys) {
  const lat = latKeys.flatMap(key => params.getAll(key));
  const lon = lonKeys.flatMap(key => params.getAll(key));
  return lat.length === 1 && lon.length === 1 ? pair(`${lat[0]},${lon[0]}`) : null;
}

export function geoPoint(url) {
  if (url.host || url.hash) return null;
  let path;
  try { path = decodeURIComponent(url.pathname); } catch { return null; }
  const [position, ...parameters] = path.split(';');
  const [lat, lon, altitude, ...extra] = position.split(',');
  if (extra.length || (altitude !== undefined && !/^-?\d+(?:\.\d+)?$/.test(altitude))) return null;
  const base = pair(`${lat},${lon}`);
  if (!base) return null;
  const seen = new Set();
  for (const parameter of parameters) {
    const match = /^([a-z0-9-]+)(?:=([^=]+))?$/.exec(parameter.toLowerCase());
    if (!match) return null;
    const [, key, value] = match;
    if (seen.has(key)) return null;
    if (key === 'crs' && value !== 'wgs84') return null;
    if (key === 'u' && !/^\d+(?:\.\d+)?$/.test(value || '')) return null;
    seen.add(key);
  }
  // Android can put the pin in q while the URI position describes the viewport.
  const queries = url.searchParams.getAll('q');
  if (!queries.length) return base;
  return queries.length === 1 ? pair(queries[0].replace(/\([\s\S]*\)$/, '')) : null;
}
