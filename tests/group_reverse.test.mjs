import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {reverseName, addressCacheKey} from '../src/addresses.js';

// Public Summer Garden landmark from Yandex URL documentation, never user GPS.
const publicPoint = Object.freeze({lat:59.944869, lon:30.335429});
const geolithLabel = {features:[{properties:{layer:'address', distance:0.01,
  street:'Garden Street', housenumber:'1', locality:'Saint Petersburg'}}]};

function fixture(t, keys={}) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema_cache.sql', import.meta.url),'utf8'));
  const statements = [], calls = [];
  const env = {...keys, DB:{prepare(sql) {
    statements.push(sql);
    return {bind(...args) {const stmt=db.prepare(sql);return {
      async first(){return stmt.get(...args) ?? null;},
      async run(){return stmt.run(...args);}
    };}};
  }}};
  const originalFetch = globalThis.fetch;
  let handler = () => {throw new Error('Unexpected provider request');};
  globalThis.fetch = async (url, options={}) => {
    const parsed = new URL(String(url));
    assert.ok(['api.geolith.app','api.geoapify.com','geocode-maps.yandex.ru'].includes(parsed.hostname));
    calls.push({url:parsed, options});
    return handler(parsed, options);
  };
  t.after(() => {globalThis.fetch=originalFetch;db.close();});
  return {db, env, statements, calls, respond:fn=>handler=fn,
    writes:()=>statements.filter(sql=>/\b(?:INSERT|UPDATE|DELETE)\b/i.test(sql)),
    count:()=>db.prepare('SELECT COUNT(*) n FROM address_cache').get().n};
}

test('group reverse lookup reuses existing language-specific cache without writes or requests', async t => {
  const f = fixture(t, {GEOLITH_API_KEY:'OFFLINE_GEOLITH'});
  for (const [language, name] of [['ru','Летний сад'],['uz','Yozgi bog‘']]) {
    f.db.prepare('INSERT INTO address_cache(point_key,name,source,updated_at) VALUES(?,?,?,?)')
      .run(addressCacheKey(publicPoint, language), name, 'existing', Math.floor(Date.now()/1000));
    assert.equal(await reverseName(f.env, publicPoint, language, {cacheWrite:false}), name);
  }
  assert.equal(f.calls.length,0); assert.equal(f.writes().length,0); assert.equal(f.count(),2);
});

test('group reverse cache miss returns provider label without storing new GPS/address', async t => {
  const f = fixture(t, {GEOLITH_API_KEY:'OFFLINE_GEOLITH'});
  f.respond((url, options) => {
    assert.equal(url.hostname,'api.geolith.app');
    assert.equal(url.searchParams.get('point.lat'),String(publicPoint.lat));
    assert.equal(url.searchParams.get('point.lon'),String(publicPoint.lon));
    assert.equal(url.searchParams.get('lang'),'ru');
    assert.equal(options.headers.Authorization,'Bearer OFFLINE_GEOLITH');
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(geolithLabel);
  });
  assert.equal(await reverseName(f.env,publicPoint,'ru',{cacheWrite:false}),'Garden Street, 1 · Saint Petersburg');
  assert.equal(f.count(),0); assert.equal(f.writes().length,0);
  assert.deepEqual(publicPoint,{lat:59.944869,lon:30.335429});
});

test('private reverse default still caches and reuses the provider label', async t => {
  const f = fixture(t, {GEOLITH_API_KEY:'OFFLINE_GEOLITH'});
  f.respond(() => Response.json(geolithLabel));
  const first = await reverseName(f.env,publicPoint);
  assert.equal(first,'Garden Street, 1 · Saint Petersburg');
  assert.equal(f.count(),1); assert.equal(f.writes().length,1);
  const cached=f.db.prepare('SELECT point_key,name,source FROM address_cache').get();
  assert.equal(cached.point_key,addressCacheKey(publicPoint));
  assert.equal(cached.name,first); assert.equal(cached.source,'geolith_v2');
  assert.equal(await reverseName(f.env,publicPoint),first); assert.equal(f.calls.length,1);
});

test('an old Geolith cache entry cannot present a distant address without a nearby label', async t => {
  const f = fixture(t, {GEOLITH_API_KEY:'OFFLINE_GEOLITH'});
  const key = addressCacheKey(publicPoint);
  const storedName = () => f.db.prepare('SELECT name FROM address_cache WHERE point_key=?').get(key).name;
  f.db.prepare('INSERT INTO address_cache(point_key,name,source,updated_at) VALUES(?,?,?,?)')
    .run(key, 'Garden Street, 1', 'geolith', Math.floor(Date.now()/1000));
  f.respond(() => Response.json({features:[{properties:{...geolithLabel.features[0].properties,distance:.06}}]}));
  const nearby = 'Рядом: Garden Street, 1 · Saint Petersburg';
  assert.equal(await reverseName(f.env, publicPoint, 'ru', {cacheWrite:false}), nearby);
  assert.equal(storedName(),'Garden Street, 1');
  assert.equal(f.writes().length,0);
  assert.equal(await reverseName(f.env, publicPoint), nearby);
  assert.equal(storedName(),nearby);
  assert.equal(await reverseName(f.env, publicPoint), nearby);
  assert.equal(f.calls.length,2);
});

test('group reverse falls back from failed Geolith to Geoapify with requested language and no writes', async t => {
  const f = fixture(t, {GEOLITH_API_KEY:'OFFLINE_GEOLITH',GEOAPIFY_API_KEY:'OFFLINE_GEOAPIFY'});
  f.respond((url, options) => {
    if(url.hostname==='api.geolith.app') throw new Error('Offline simulated provider failure');
    assert.equal(url.hostname,'api.geoapify.com');
    assert.equal(url.searchParams.get('lang'),'uz');
    assert.equal(url.searchParams.get('lat'),String(publicPoint.lat));
    assert.equal(url.searchParams.get('lon'),String(publicPoint.lon));
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json({results:[{street:'Bog‘ ko‘chasi',housenumber:'1',city:'Saint Petersburg'}]});
  });
  assert.equal(await reverseName(f.env,publicPoint,'uz',{cacheWrite:false}),'Bog‘ ko‘chasi, 1 · Saint Petersburg');
  assert.deepEqual(f.calls.map(c=>c.url.hostname),['api.geolith.app','api.geoapify.com']);
  assert.equal(f.count(),0); assert.equal(f.writes().length,0);
});

test('group lookup does not renew an expired cache row when it obtains a fresh label', async t => {
  const f = fixture(t,{GEOLITH_API_KEY:'OFFLINE_GEOLITH'});
  const expired = Math.floor(Date.now()/1000)-31*86400;
  f.db.prepare('INSERT INTO address_cache(point_key,name,source,updated_at) VALUES(?,?,?,?)')
    .run(addressCacheKey(publicPoint),'Old label','existing',expired);
  f.respond(()=>Response.json(geolithLabel));
  assert.equal(await reverseName(f.env,publicPoint,'ru',{cacheWrite:false}),'Garden Street, 1 · Saint Petersburg');
  const row=f.db.prepare('SELECT name,updated_at FROM address_cache').get();
  assert.equal(row.name,'Old label'); assert.equal(row.updated_at,expired); assert.equal(f.writes().length,0);
});

test('absent or unsuitable provider results return no invented address or GPS text', async t => {
  const f=fixture(t);
  assert.equal(await reverseName(f.env,publicPoint,'ru',{cacheWrite:false}),'');
  assert.equal(await reverseName(f.env,null,'ru',{cacheWrite:false}),'');
  f.env.GEOLITH_API_KEY='OFFLINE_GEOLITH'; f.env.GEOAPIFY_API_KEY='OFFLINE_GEOAPIFY';
  f.respond(url=>Response.json(url.hostname==='api.geolith.app'
    ? {features:[{properties:{layer:'venue',distance:2,name:'Distant business'}},{properties:{layer:'address',distance:2,street:'Distant street'}}]}
    : {results:[]}));
  assert.equal(await reverseName(f.env,publicPoint,'ru',{cacheWrite:false}),'');
  assert.equal(f.count(),0); assert.equal(f.writes().length,0);
});

test('already-configured Yandex fallback remains available and never persists results', async t => {
  const f=fixture(t,{GEOCODER_API_KEY:'OFFLINE_YANDEX'});
  f.respond(url=> {
    assert.equal(url.hostname,'geocode-maps.yandex.ru');
    assert.equal(url.searchParams.get('geocode'),`${publicPoint.lon},${publicPoint.lat}`);
    return Response.json({response:{GeoObjectCollection:{featureMember:[{GeoObject:{metaDataProperty:{GeocoderMetaData:{text:'Russia, Saint Petersburg, Summer Garden'}}}}]}}});
  });
  assert.equal(await reverseName(f.env,publicPoint,'ru',{cacheWrite:false}),'Russia, Saint Petersburg, Summer Garden');
  assert.equal(f.count(),0); assert.equal(f.writes().length,0);
});
