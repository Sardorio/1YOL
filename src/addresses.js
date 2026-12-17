// Safe optional reverse-geocoding. Native Telegram venue titles are preferred.
export const normalizeName = v => String(v || '').replace(/[\r\n\t<>]/g,' ').replace(/\s+/g,' ').trim().slice(0,90);
export const fallbackName = kind => kind==='o' ? 'Точка отправления' : 'Точка назначения';
export const addressLanguage = lang => lang === 'uz' ? 'uz' : 'ru';

// Geocoders do not always have an Uzbek-language name for every location.
// Prefer their requested-language response; this is a script fallback, not a new geocode.
const CYRILLIC_TO_LATIN = {
  'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'yo','ж':'j','з':'z',
  'и':'i','й':'y','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r',
  'с':'s','т':'t','у':'u','ф':'f','х':'x','ц':'ts','ч':'ch','ш':'sh',
  'щ':'shch','ы':'i','э':'e','ю':'yu','я':'ya','ь':'','ъ':'',
  'ў':'o‘','ғ':'g‘','қ':'q','ҳ':'h','ң':'ng','ә':'a','ү':'u','ө':'o','і':'i'
};
const verifiedUzNames = new Map([
  ['чимбайский район','Chimboy tumani'],
  ['куштепинский район','Qo‘shtepa tumani'],
  ['тамдынский район','Tomdi tumani']
]);
export function localizeName(value,lang='ru') {
  const name=normalizeName(value);
  if (addressLanguage(lang)!=='uz' || !/[А-Яа-яЁёЎўҒғҚқҲҳ]/u.test(name)) return name;
  const pieces=name.split(/(\s*[·,]\s*)/u);
  return normalizeName(pieces.map((part,index)=> {
    if(index % 2) return part;
    const exact=verifiedUzNames.get(part.trim().toLowerCase());
    if(exact) return exact;
    const latin=Array.from(part, ch=> {
      const lowered=ch.toLowerCase();
      const mapped=CYRILLIC_TO_LATIN[lowered];
      return mapped===undefined ? ch : ch!==lowered ? mapped.charAt(0).toUpperCase()+mapped.slice(1) : mapped;
    }).join('');
    return latin.replace(/\brayon\b/gi,'tumani').replace(/\boblast\b/gi,'viloyati');
  }).join(''));
}
export function shortGeocoderText(json) {
  const item = json?.response?.GeoObjectCollection?.featureMember?.[0]?.GeoObject;
  if (!item) return '';
  const meta = item.metaDataProperty?.GeocoderMetaData;
  const text = String(meta?.text || '').trim();
  if (text) {
    const parts = text.split(',').map(s=>s.trim()).filter(Boolean);
    return normalizeName(parts.slice(-Math.min(3,parts.length)).join(', '));
  }
  return normalizeName([item.name, item.description].filter(Boolean).join(', '));
}
// Geoapify offers a free key and reverse-geocoding of Uzbekistan coordinates.
// Labels are best-effort nearby addresses, NEVER used to change the original GPS points.
export function shortGeoapifyText(json) {
  const a=json?.results?.[0] || json?.features?.[0]?.properties;
  if (!a) return '';
  const street=normalizeName(a.street || '');
  const house=normalizeName(a.housenumber || '');
  const city=normalizeName(a.city || a.town || a.village || a.municipality || '');
  const amenity=normalizeName(a.name || '');
  const first=street ? [street,house].filter(Boolean).join(', ') : normalizeName(a.address_line1 || amenity);
  const result=first && city && first.toLowerCase().includes(city.toLowerCase()) ? first : [first,city].filter(Boolean).join(' · ');
  return normalizeName(result || city || a.address_line2 || '');
}
async function geoapifyName(env,p,lang) {
  if (!env.GEOAPIFY_API_KEY) return '';
  const url=new URL('https://api.geoapify.com/v1/geocode/reverse');
  url.searchParams.set('lat',String(p.lat));
  url.searchParams.set('lon',String(p.lon));
  url.searchParams.set('lang',addressLanguage(lang));
  url.searchParams.set('format','json');
  url.searchParams.set('limit','1');
  url.searchParams.set('apiKey',env.GEOAPIFY_API_KEY);
  const res=await fetch(url,{headers:{'Accept':'application/json'},signal:AbortSignal.timeout(4000)});
  if (!res.ok) { console.warn('Geoapify geocoder status:',res.status); return ''; }
  return localizeName(shortGeoapifyText(await res.json()),lang);
}
const GEOLITH_CLOSE_ADDRESS_KM = 0.03;
const GEOLITH_CACHE_SOURCE = 'geolith_v2';

// Geolith measures distance to an address point, not to the building footprint.
export function shortGeolithText(json,lang='ru') {
  const features = Array.isArray(json?.features) ? json.features : [];
  for (const feature of features) {
    const a = feature?.properties || {};
    const km = Number.isFinite(a.distance) && a.distance >= 0 ? a.distance : null;
    const layer = String(a.layer || '');
    // Do not label a remote business as the selected destination.
    if (layer === 'venue' && (km === null || km > 0.08)) continue;
    if (layer === 'address' && km !== null && km > 0.20) continue;
    const street = normalizeName(a.street || '');
    const house = normalizeName(a.housenumber || a.house_number || '');
    const neighbourhood = normalizeName(a.neighbourhood || '');
    const city = normalizeName(a.locality || a.city || a.town || a.village || '');
    const placeName = normalizeName(a.name || '');
    let first = '';
    if (layer === 'venue' && placeName) first = placeName;
    else if (street) first = [street,house].filter(Boolean).join(', ');
    else if (layer === 'address') first = normalizeName((a.label||'').split(',').slice(0,2).join(', '));
    else if (layer === 'locality') first = city || placeName;
    if (!first) continue;
    for (const area of [neighbourhood,city]) {
      if (area && !first.toLowerCase().includes(area.toLowerCase())) first += ' · '+area;
    }
    const nearby = layer !== 'address' || km === null || km > GEOLITH_CLOSE_ADDRESS_KM;
    const prefix = lang === 'uz' ? 'Yaqin atrofda: ' : 'Рядом: ';
    return normalizeName(nearby ? prefix + first : first);
  }
  return '';
}
export function addressCacheKey(p,lang='ru') {
  if (!p || !Number.isFinite(Number(p.lat)) || !Number.isFinite(Number(p.lon))) return '';
  // ~1 metre in latitude: cache repeated pins without rounding route coordinates.
  const coords=`${Number(p.lat).toFixed(5)},${Number(p.lon).toFixed(5)}`;
  // Reuse existing ru cache (v2.9.1). Prefix uz to avoid Russian labels leaking into Uzbek.
  return addressLanguage(lang)==='uz' ? `uz:${coords}` : coords;
}
async function cachedName(env,p,lang) {
  if (!env.DB) return '';
  try {
    // Older Geolith entries contain no distance and may lack a nearby qualifier.
    const r=await env.DB.prepare("SELECT name FROM address_cache WHERE point_key=? AND updated_at>? AND source<>'geolith'")
      .bind(addressCacheKey(p,lang),Math.floor(Date.now()/1000)-30*86400).first();
    return normalizeName(r?.name || '');
  } catch { return ''; } // During a schema migration, the bot remains operational.
}
async function cacheName(env,p,name,source,lang) {
  if (!name || !env.DB) return;
  try {
    await env.DB.prepare(`INSERT INTO address_cache(point_key,name,source,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(point_key) DO UPDATE SET name=excluded.name,source=excluded.source,updated_at=excluded.updated_at`)
      .bind(addressCacheKey(p,lang),normalizeName(name),source,Math.floor(Date.now()/1000)).run();
  } catch { /* Cache is optional. */ }
}
async function geolithName(env,p,lang) {
  if (!env.GEOLITH_API_KEY) return '';
  const url=new URL('https://api.geolith.app/v1/reverse');
  url.searchParams.set('point.lat',String(p.lat));
  url.searchParams.set('point.lon',String(p.lon));
  url.searchParams.set('boundary.circle.radius','0.3');
  url.searchParams.set('size','5');
  url.searchParams.set('layers','address,venue');
  url.searchParams.set('lang',addressLanguage(lang));
  const res=await fetch(url,{headers:{'Authorization':`Bearer ${env.GEOLITH_API_KEY}`,'Accept':'application/json'},signal:AbortSignal.timeout(4500)});
  if (!res.ok) { console.warn('geolith status:',res.status); return ''; }
  return localizeName(shortGeolithText(await res.json(),lang),lang);
}
export async function reverseName(env,p,lang='ru',{cacheWrite=true}={}) {
  if (!p) return '';
  const language=addressLanguage(lang);
  const prev=await cachedName(env,p,language);
  if (prev) return prev;
  // Lookup order: Geolith, Geoapify, then Yandex Geocoder if configured.
  // Group cards may reuse existing labels without extending storage of their GPS/address.
  if (env.GEOLITH_API_KEY) {
    try {const name=await geolithName(env,p,language);if(name){if(cacheWrite)await cacheName(env,p,name,GEOLITH_CACHE_SOURCE,language);return name;}} catch { /* Try fallback */ }
  }
  if (env.GEOAPIFY_API_KEY) {
    try {const name=await geoapifyName(env,p,language);if(name){if(cacheWrite)await cacheName(env,p,name,'geoapify',language);return name;}} catch { /* Try fallback */ }
  }
  const key=env.GEOCODER_API_KEY;
  if (!key) return '';
  const url=new URL('https://geocode-maps.yandex.ru/v1/');
  url.searchParams.set('apikey',key);
  url.searchParams.set('geocode',`${p.lon},${p.lat}`);
  // Yandex Geocoder may not support uz_UZ; use Russian and transliterate as fallback.
  url.searchParams.set('lang','ru_RU');
  url.searchParams.set('format','json');
  url.searchParams.set('results','1');
  try {
    const res=await fetch(url,{signal:AbortSignal.timeout(3500)});
    if (!res.ok) return '';
    return localizeName(shortGeocoderText(await res.json()),language); // Yandex results are not persisted.
  } catch {return '';}
}
export function validNavPoint(p) {return p && Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&p.lat>=-90&&p.lat<=90&&p.lon>=-180&&p.lon<=180;}
export function navRouteURI(o,d) {
  if(!validNavPoint(d)) return null;
  const qs=new URLSearchParams();
  if(validNavPoint(o)){qs.set('lat_from',String(o.lat));qs.set('lon_from',String(o.lon));}
  qs.set('lat_to',String(d.lat));qs.set('lon_to',String(d.lon));
  return 'yandexnavi://build_route_on_map?'+qs.toString();
}
// HTTPS web fallback: unlike yandexnavi:// it works without an installed app.
// Yandex Maps understands rtext in latitude,longitude order, separated by ~.
export function yandexWebRouteUrl(origin,destination) {
  if (!validNavPoint(destination)) return null;
  const url = new URL('https://yandex.com/maps/');
  const coords = p => `${p.lat},${p.lon}`;
  url.searchParams.set('rtext', `${validNavPoint(origin) ? coords(origin) : ''}~${coords(destination)}`);
  url.searchParams.set('rtt','auto');
  return url.toString();
}
export function navLandingURL(base,origin,destination,lang='ru') {
  if(!validNavPoint(destination)) return null;
  const u=new URL('/navigator',base);
  if(validNavPoint(origin)){u.searchParams.set('lat_from',String(origin.lat));u.searchParams.set('lon_from',String(origin.lon));}
  u.searchParams.set('lat_to',String(destination.lat));u.searchParams.set('lon_to',String(destination.lon));
  u.searchParams.set('lang',lang==='uz'?'uz':'ru');
  return u.toString();
}
const escapeHtml=v=>String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
export function navLandingHTML(uri,googleUrl,lang='ru',yandexWebUrl='',appleUrl='',{twoGis,waze,hasOrigin=false}={}) {
  const u=escapeHtml(uri),g=escapeHtml(googleUrl);
  const safeWebURL = typeof yandexWebUrl === 'string' && /^https:\/\/yandex\.(?:com|ru|uz|kz)\/maps\/\?/i.test(yandexWebUrl) ? escapeHtml(yandexWebUrl) : '';
  const safeAppleURL = typeof appleUrl === 'string' && /^https:\/\/maps\.apple\.com\/directions\?/i.test(appleUrl) ? escapeHtml(appleUrl) : '';
  const uz=lang==='uz';
  const intro=uz?'Navigatorni tanlang':'Выберите навигатор';
  const subtitle=uz?'Manzillar tayyor. Qulay ilovani tanlang.':'Точки маршрута готовы. Выберите удобное приложение.';
  const yandex=uz?'Yandex Navigator':'Яндекс Навигатор';
  const google=uz?'Google Maps':'Google Maps';
  const yandexMaps=uz?'Yandex Xaritalar':'Яндекс Карты';
  // Keep the Maps choice as a normal button. HTTPS works without Navigator installed.
  const mapsButton=safeWebURL
    ? `<a class="action muted" href="${safeWebURL}"><span>🗺 ${yandexMaps}</span><span class="arrow">↗</span></a>`
    : '';
  const appleButton=safeAppleURL
    ? `<a class="action muted" href="${safeAppleURL}"><span>🗺 Apple Maps</span><span class="arrow">↗</span></a>`
    : '';
  const externalButton=(href,title)=>`<a class="action muted" href="${escapeHtml(href)}"><span>🗺 ${title}</span><span class="arrow">↗</span></a>`;
  const twoGisButton=typeof twoGis==='string'&&/^https:\/\/2gis\.ru\/directions\/tab\/car\/points\/[0-9.,;+-]*%7C[0-9.,;+-]+$/.test(twoGis)
    ? externalButton(twoGis,uz?'2GIS':'2ГИС') : '';
  const wazeButton=typeof waze==='string'&&/^https:\/\/waze\.com\/ul\?/.test(waze)
    ? externalButton(waze,hasOrigin?(uz?'Waze · joriy joydan':'Waze · с текущего места'):'Waze') : '';

  return `<!doctype html><html lang="${uz?'uz':'ru'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="referrer" content="no-referrer"><meta name="theme-color" content="#f6f7f9"><title>1YOL — ${intro}</title><style>
:root{color-scheme:light dark;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;font-synthesis:none}*{box-sizing:border-box}html{min-height:100%;background:#f6f7f9}body{margin:0;min-height:100svh;display:flex;align-items:center;justify-content:center;padding:24px 15px 36px;color:#182128;background:radial-gradient(circle at 50% -10%,#fff6c6 0,transparent 49%),#f6f7f9}.card{width:min(100%,430px);padding:30px 24px 24px;border:1px solid #e9eaec;border-radius:27px;background:white;box-shadow:0 14px 54px #151e3011}.brand{margin:0;font-weight:900;font-size:34px;letter-spacing:-1.5px;display:flex;align-items:center;gap:5px}.brand span{background:#ffd21a;display:inline-flex;align-items:center;justify-content:center;width:46px;height:46px;border-radius:13px;margin-right:3px;color:#161616;font-size:29px}.eyebrow{margin:29px 0 6px;font-size:12px;font-weight:750;letter-spacing:.12em;text-transform:uppercase;color:#757e85}.title{font-size:27px;line-height:1.2;letter-spacing:-.6px;margin:0 0 9px}.sub{color:#6a727b;font-size:14px;line-height:1.55;margin:0 0 26px}.action{display:flex;justify-content:space-between;align-items:center;gap:16px;text-decoration:none;border-radius:15px;padding:19px 18px;margin:11px 0;font-size:16px;font-weight:720;transition:transform .12s,filter .12s}.action:active{transform:scale(.985)}.yellow{color:#151515;background:#ffd21a}.muted{color:#222b35;background:#eef1f4}.arrow{font-size:20px;opacity:.7}.line{border:0;border-top:1px solid #eceef0;margin:26px 0 16px}.help{color:#838b94;font-size:12px;line-height:1.65;margin:0}.fine{font-size:11px;color:#9ba2a9;margin-top:10px;line-height:1.45}@media(prefers-color-scheme:dark){html,body{background:#11151b;color:#f6f7f8}.card{background:#1c222a;border-color:#303844;box-shadow:none}.muted{background:#303944;color:#f6f7f8}.sub,.help{color:#a8b0b9}.eyebrow{color:#a8b0b9}.line{border-color:#38404a}.fine{color:#87919c}}
</style></head><body><main class="card"><h1 class="brand"><span>1</span>YOL</h1><div class="eyebrow">1YOL · ${uz?'Yo‘nalish':'Маршрут'}</div><h2 class="title">${intro}</h2><p class="sub">${subtitle}</p><a class="action yellow" href="${u}"><span>🧭 ${yandex}</span><span class="arrow">↗</span></a>${mapsButton}<a class="action muted" href="${g}"><span>🗺 ${google}</span><span class="arrow">↗</span></a>${appleButton}${twoGisButton}${wazeButton}</main></body></html>`;
}
