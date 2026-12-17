import test from 'node:test';
import assert from 'node:assert/strict';
import {hasMapInput, mapHostAllowed, parseMapUrl, parseSharedText, appleRouteUrl} from '../src/links.js';
import {navLandingHTML} from '../src/addresses.js';
import {welcomeCard, helpCard, pendingCard, inputErrorCard} from '../src/ui.js';
import * as views from '../src/views.js';
import worker from '../src/worker.js';

// Public landmarks/coordinates from Apple documentation. All short links are mocks.
const origin={lat:37.795442,lon:-122.393624};
const destination={lat:40.779092,lon:-73.962932};
const full='https://maps.apple.com/place?coordinate=40.779092,-73.962932&name=Public%20Landmark';
const short='https://maps.apple/p/test-public-landmark';
const redirect=where=>new Response(null,{status:301,headers:{Location:where}});

test('Apple ingress accepts modern, legacy, short and Telegram linked entities',()=>{
  for(const url of [full,short,'https://maps.apple.com/?q=40.779092,-73.962932',
    'https://maps.apple.com/?ll=40.779092,-73.962932&q=Marked%20Location']) {
    assert.ok(hasMapInput('Место: '+url));
    assert.ok(hasMapInput('Открыть место',{urls:[url]}));
  }
  for(const url of ['https://apple.com/','https://maps.apple/','https://maps.apple/account',
    'https://maps.apple.com.evil.test/place?coordinate=40,-73','https://maps.apple.evil.test/p/a',
    'https://maps.apple@evil.test/p/a','http://maps.apple/p/a','https://maps.apple:8443/p/a']) {
    assert.equal(hasMapInput(url),false,url);
  }
});

test('Apple modern place and look-around parse explicit coordinates, including zero and negative values',()=>{
  assert.deepEqual(parseMapUrl(full),{point:destination,source:'Apple Maps'});
  assert.deepEqual(parseMapUrl('https://maps.apple.com/look-around?coordinate=37.795442,-122.393624')?.point,origin);
  assert.deepEqual(parseMapUrl('https://maps.apple.com/place/?coordinate=0,0')?.point,{lat:0,lon:0});
  assert.deepEqual(parseMapUrl('https://MAPS.APPLE.COM./place?coordinate=-33.8567844,151.2152967')?.point,{lat:-33.8567844,lon:151.2152967});
});

test('Apple legacy pins retain ll only when q labels the pin',()=>{
  assert.deepEqual(parseMapUrl('https://maps.apple.com/?ll=40.779092,-73.962932&q=Marked%20Location')?.point,destination);
  assert.deepEqual(parseMapUrl('https://maps.apple.com/?q=40.779092,-73.962932')?.point,destination);
  assert.equal(parseMapUrl('https://maps.apple.com/?ll=40.779092,-73.962932&z=16'),null);
});

test('Apple directions retain both endpoints for modern and legacy links',()=>{
  for(const url of [
    'https://maps.apple.com/directions?source=37.795442,-122.393624&destination=40.779092,-73.962932&mode=driving&center=0,0',
    'https://maps.apple.com/?saddr=37.795442,-122.393624&daddr=40.779092,-73.962932&dirflg=d&ll=0,0&q=Camera'
  ]) assert.deepEqual(parseMapUrl(url),{origin,destination,source:'Apple Maps'});
});

test('Apple destination-only links never guess current location or use an unrelated camera pin',()=>{
  for(const url of ['https://maps.apple.com/directions?destination=40.779092,-73.962932',
    'https://maps.apple.com/directions?source=Current%20Location&destination=40.779092,-73.962932',
    'https://maps.apple.com/?daddr=40.779092,-73.962932&ll=0,0&q=Camera']) {
    assert.deepEqual(parseMapUrl(url),{point:destination,source:'Apple Maps'});
  }
  assert.equal(parseMapUrl('https://maps.apple.com/?saddr=37.795442,-122.393624&daddr=Unknown&ll=0,0&q=Camera'),null);
});

test('Apple camera, searches, place IDs, addresses and invalid coordinates never become guessed points',async()=>{
  const urls=[
    'https://maps.apple.com/frame?center=40.779092,-73.962932',
    'https://maps.apple.com/frame?coordinate=40.779092,-73.962932',
    'https://maps.apple.com/search?query=pizza&center=40.779092,-73.962932',
    'https://maps.apple.com/search?query=40.779092,-73.962932',
    'https://maps.apple.com/place?address=1000%20Fifth%20Avenue',
    'https://maps.apple.com/place?coordinate=91,0',
    'https://maps.apple.com/place?coordinate=40,181',
    'https://maps.apple.com/place?coordinate=NaN,0',
    'https://maps.apple.com/place?coordinate=40,-73garbage'
  ];
  for(const url of urls){
    assert.equal(parseMapUrl(url),null,url);
    await assert.rejects(parseSharedText(url,{fetcher:()=>assert.fail('Long Apple links without coordinates must not trigger network lookup')}));
  }
});

test('Apple short link uses the documented manual 301 redirect and stops before fetching the place',async()=>{
  const calls=[];
  const parsed=await parseSharedText(short,{fetcher:async(url,options)=>{
    calls.push(url);assert.equal(options.method,'HEAD');assert.equal(options.redirect,'manual');
    assert.ok(options.signal instanceof AbortSignal);return redirect(full);
  }});
  assert.deepEqual(parsed,{point:destination,source:'Apple Maps'});
  assert.deepEqual(calls,[short]);
});

test('Apple short links support HEAD/GET fallback and relative redirect hops',async()=>{
  const calls=[];
  const parsed=await parseSharedText(short,{fetcher:async(url,options)=>{
    calls.push([url,options.method]);
    if(url===short)return options.method==='HEAD'?new Response(''):redirect('https://maps.apple.com/p/resolved');
    return redirect('/place?coordinate=40.779092,-73.962932');
  }});
  assert.deepEqual(parsed?.point,destination);
  assert.deepEqual(calls,[[short,'HEAD'],[short,'GET'],['https://maps.apple.com/p/resolved','HEAD']]);
});

test('Apple observed HEAD 404 is retried with GET and its 301 resolves the exact pin',async()=>{
  const calls=[];
  const parsed=await parseSharedText(short,{fetcher:async(url,options)=>{
    calls.push([url,options.method]);
    assert.equal(options.redirect,'manual');assert.ok(options.signal instanceof AbortSignal);
    return options.method==='HEAD'?new Response(null,{status:404}):redirect(full);
  }});
  assert.deepEqual(parsed,{point:destination,source:'Apple Maps'});
  assert.deepEqual(calls,[[short,'HEAD'],[short,'GET']]);
});

test('Apple HEAD 404 plus genuinely missing GET is bounded and does not create a guessed location',async()=>{
  const calls=[];
  await assert.rejects(parseSharedText(short,{fetcher:async(url,options)=>{
    calls.push([url,options.method]);return new Response(null,{status:404});
  }}));
  assert.deepEqual(calls,[[short,'HEAD'],[short,'GET']]);
});

test('Apple HEAD 404 fallback validates a GET redirect before fetching any untrusted target',async()=>{
  for(const target of ['https://127.0.0.1/','https://maps.apple.com.evil.test/place?coordinate=40,-73',
    'http://maps.apple.com/place?coordinate=40,-73','https://user:pass@maps.apple.com/place?coordinate=40,-73']){
    const calls=[];
    await assert.rejects(parseSharedText(short,{fetcher:async(url,options)=>{
      calls.push([url,options.method]);
      return options.method==='HEAD'?new Response(null,{status:404}):redirect(target);
    }}));
    assert.deepEqual(calls,[[short,'HEAD'],[short,'GET']]);
  }
});

test('Apple short redirects cannot contact arbitrary sites, local addresses or credential-bearing URLs',async()=>{
  for(const target of ['https://127.0.0.1/','https://169.254.169.254/',
    'https://maps.apple.com.evil.test/place?coordinate=40,-73','http://maps.apple.com/place?coordinate=40,-73',
    'https://u:p@maps.apple.com/place?coordinate=40,-73','https://maps.apple.com:8443/place?coordinate=40,-73']){
    let calls=0;
    await assert.rejects(parseSharedText(short,{fetcher:async()=>{calls++;return redirect(target)}}));
    assert.equal(calls,1);assert.equal(mapHostAllowed(target),false);
  }
});

test('Apple route builder preserves coordinate order, both endpoints and destination-only behavior',()=>{
  const route=new URL(appleRouteUrl({origin,destination}));
  assert.equal(route.origin,'https://maps.apple.com');assert.equal(route.pathname,'/directions');
  assert.equal(route.searchParams.get('source'),'37.7954420,-122.3936240');
  assert.equal(route.searchParams.get('destination'),'40.7790920,-73.9629320');
  assert.equal(route.searchParams.get('mode'),'driving');
  for(const r of [{destination},{origin:destination}]){
    const u=new URL(appleRouteUrl(r));assert.equal(u.searchParams.get('destination'),'40.7790920,-73.9629320');
    assert.equal(u.searchParams.has('source'),false);
  }
  assert.equal(appleRouteUrl({}),null);
  assert.equal(appleRouteUrl({origin,destination:{lat:91,lon:0}}),null);
});

for(const lang of ['ru','uz']) test(`${lang}: navigator page offers 2GIS routes and Waze destination alongside the established choices`,async()=>{
  const r=await worker.fetch(new Request(`https://one-yol.example/navigator?lat_from=37.795442&lon_from=-122.393624&lat_to=40.779092&lon_to=-73.962932&lang=${lang}`),{});
  assert.equal(r.status,200);assert.equal(r.headers.get('Referrer-Policy'),'no-referrer');
  assert.match(r.headers.get('Cache-Control'),/no-store/);
  const html=await r.text();
  assert.match(html,/Apple Maps/);assert.match(html,/Google Maps/);assert.match(html,/Яндекс Навигатор|Yandex Navigator/);assert.match(html,/Яндекс Карты|Yandex Xaritalar/);
  const links=[...html.matchAll(/href="([^"]+)"/g)].map(m=>m[1].replaceAll('&amp;','&'));
  assert.equal(links.length,6);
  const apple=new URL(links.find(x=>x.startsWith('https://maps.apple.com/')));
  assert.equal(apple.searchParams.get('source'),'37.7954420,-122.3936240');
  assert.equal(apple.searchParams.get('destination'),'40.7790920,-73.9629320');
  const google=new URL(links.find(x=>x.startsWith('https://www.google.com/')));
  assert.equal(google.searchParams.get('origin'),apple.searchParams.get('source'));
  assert.equal(google.searchParams.get('destination'),apple.searchParams.get('destination'));
  const twoGis = new URL(links.find(x => x.startsWith('https://2gis.ru/')));
  assert.equal(decodeURIComponent(twoGis.pathname), '/directions/tab/car/points/-122.393624,37.795442;|-73.962932,40.779092;');
  const waze = new URL(links.find(x => x.startsWith('https://waze.com/')));
  assert.deepEqual(Object.fromEntries(waze.searchParams), {ll:'40.7790920,-73.9629320', navigate:'yes'});
  assert.match(html,lang==='uz'?/Waze · joriy joydan/:/Waze · с текущего места/);
  assert.doesNotMatch(html,/<script|http-equiv="refresh"|location\.(?:href|replace)/i);
});

test('a single-point navigator menu opens the exact point from the current location', async () => {
  const response = await worker.fetch(new Request('https://one-yol.example/navigator?lat_to=41.25&lon_to=69.5'), {});
  const html = await response.text();
  assert.match(html, /https:\/\/2gis\.ru\/directions\/tab\/car\/points\/%7C69\.5,41\.25;/);
  assert.match(html, /https:\/\/waze\.com\/ul\?ll=41\.2500000%2C69\.5000000&amp;navigate=yes/);
});

test('navigator rejects invalid destination and Apple markup rejects untrusted URLs',async()=>{
  const r=await worker.fetch(new Request('https://one-yol.example/navigator?lat_to=91&lon_to=0'),{});
  assert.equal(r.status,400);
  for(const bad of ['javascript:alert(1)','https://maps.apple.com.evil.test/directions?destination=0,0'])
    assert.doesNotMatch(navLandingHTML('yandexnavi://build_route_on_map','https://www.google.com/maps','ru','',bad),/Apple Maps|alert\(1\)|evil\.test/);
});

test('navigator rejects malformed coordinates and preserves decimal and scientific notation', async () => {
  const base='https://one-yol.example/navigator?';
  for (const query of ['lat_to=%20&lon_to=69', 'lat_to=41&lon_to=0x45', 'lat_to=41&lat_to=40&lon_to=69',
    'lat_from=41&lat_to=41.25&lon_to=69.5', 'lat_from=&lon_from=69&lat_to=41.25&lon_to=69.5']) {
    assert.equal((await worker.fetch(new Request(base+query),{})).status,400,query);
  }
  const result=await worker.fetch(new Request(base+'lat_from=0&lon_from=0&lat_to=1e-7&lon_to=-1.25'),{});
  assert.equal(result.status,200);
  assert.match(await result.text(), /destination=0\.0000001%2C-1\.2500000/);
});

test('RU/UZ texts list Apple consistently and user-facing views escape names with valid Telegram limits',()=>{
  for(const lang of ['ru','uz']){
    for(const text of [welcomeCard(lang),helpCard(lang)]) assert.match(text,/Apple Maps/);
    assert.match(inputErrorCard(lang),/<code>41\.25, 69\.5<\/code>/);
    const options={lang,route:{origin,destination},names:{o:'<script>&"',d:'<b>fake</b>'},env:{PUBLIC_ORIGIN:'https://one-yol.example'},
      point:destination,display:'<script>&"',source:'Apple Maps',link:'https://t.me/YOL1_BOT?start=example'};
    for(const name of ['renderRoute','renderPending','renderWelcome','renderHelp','renderMore','renderReset','renderLanguage','renderSources','renderShare','renderAsk','renderChooser','renderMapSent','renderDemo','renderPrivacy']){
      const v=views[name](options);
      assert.ok(v.text.length<4096,name);
      assert.doesNotMatch(v.text,/<script>|<b>fake<\/b>|undefined|NaN|TODO/,name);
      for(const b of v.reply_markup.inline_keyboard.flat())if(b.callback_data)assert.ok(Buffer.byteLength(b.callback_data)<=64,name);
    }
  }
  assert.match(pendingCard('uz','Joy','Яндекс Карты (цель)'),/Yandex Xaritalar \(borish\)/);
  assert.doesNotMatch(helpCard('uz'),/[А-Яа-яЁё]/u);
  assert.doesNotMatch(helpCard('ru'),/Откуда \/ Куда/);
});
