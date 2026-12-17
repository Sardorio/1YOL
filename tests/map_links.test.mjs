import test from 'node:test';
import assert from 'node:assert/strict';
import {hasMapInput, mapUrls, messageMapInput, parseMapUrl, parseSharedText, resolveShortUrl, mapHostAllowed} from '../src/links.js';

// Public landmarks from provider documentation; no user locations or real requests.
const stadium = {lat: 47.5951518, lon: -122.3316393};
const garden = {lat: 59.944869, lon: 30.335429};
const start = {lat: 59.967870, lon: 30.242658};
const end = {lat: 59.898495, lon: 30.299559};
const googlePin = 'https://www.google.com/maps/search/?api=1&query=47.5951518%2C-122.3316393';
const yandexPin = 'https://yandex.ru/maps/?pt=30.335429,59.944869';
const redirect = location => new Response(null, {status: 302, headers: {Location: location}});

test('map ingress recognises links, linked entities, exact coordinates and geo without network', () => {
  for (const text of [googlePin, yandexPin, 'https://maps.app.goo.gl/example', 'https://goo.gl/maps/example',
    'https://yandex.ru/maps/-/example', 'https://maps.yandex.ru/-/example',
    '47.5951518, -122.3316393', 'geo:47.5951518,-122.3316393?z=16',
    'YandexNavi://build_route_on_map?lat_to=59.944869&lon_to=30.335429']) assert.equal(hasMapInput(text), true, text);
  assert.equal(hasMapInput('Смотрите сюда', {urls: [googlePin]}), true);
  assert.deepEqual(mapUrls(`Место: ${googlePin}`, {urls: [googlePin]}), [googlePin]);
});

test('map ingress keeps unrelated text, general provider pages and hostile URLs silent', () => {
  for (const text of ['добрый день', 'Москва, улица Пример', 'https://example.com/',
    'https://google.com/search?q=47.5951518,-122.3316393', 'https://yandex.ru/news/', 'https://goo.gl/other',
    'https://yandex.ru/-/unverified-map-form', 'https://google.com.evil.test/maps/?q=47,30',
    'https://api.google.com/maps/?q=47,30', 'http://www.google.com/maps/?q=47,30',
    'https://user:pass@yandex.ru/maps/?pt=30,59', 'https://yandex.ru:8443/maps/?pt=30,59',
    'geo:999,999', '99,181', 'yandexnavi://another_action?lat_to=59&lon_to=30']) assert.equal(hasMapInput(text), false, text);
});

test('coordinates can be pasted in decimal, labelled or degrees/minutes/seconds form', async () => {
  const options = {fetcher: () => assert.fail('Pasted coordinates do not require a lookup')};
  for (const text of ['41.25, 69.5', '(41.25, 69.5)', '41,25; 69,5', 'lng:69.5 lat:41.25',
    'Широта: 41,25, долгота: 69,5', '41°15′0″N 69°30′0″E', '41.25°N 69.5°E', '41°15.0′N 69°30.0′E']) {
    assert.equal(hasMapInput(text), true, text);
    assert.deepEqual(await parseSharedText(text, options), {point:{lat:41.25, lon:69.5}, source:'координаты'}, text);
  }
  assert.deepEqual((await parseSharedText('69°30\'W, 41°15\'S', options))?.point, {lat:-41.25, lon:-69.5});
  for (const text of ['41.25, 69.5 и 45, 70', 'у нас 41.25 и 69.5', '41°60′N 69°30′E',
    '41°15′60″N 69°30′E', '90°1′N 69°30′E', '41°15′N 69°30′N', 'lat=41.25 latitude=69.5']) {
    assert.equal(hasMapInput(text), false, text);
    assert.equal(await parseSharedText(text, options), null, text);
  }
});

test('geo URIs handle WGS84 and use an Android query pin instead of the map centre', async () => {
  const options = {fetcher: () => assert.fail('geo coordinates do not require a lookup')};
  for (const text of ['geo:41.25,69.5,425;crs=wgs84;u=20', 'geo:41.25,69.5?z=16',
    'geo:0,0?q=41.25%2C69.5%28Meeting%20point%29', 'Вот точка (geo:0,0?q=41.25,69.5(Meeting)).']) {
    assert.equal(hasMapInput(text), true, text);
    assert.deepEqual(await parseSharedText(text, options), {point:{lat:41.25, lon:69.5}, source:'координаты'}, text);
  }
  for (const text of ['geo:0,0?q=Some%20address', 'geo:41.25,69.5?q=1,2&q=3,4',
    'geo:41.25,69.5,unknown', 'geo:41.25,69.5;u=-10', 'geo:41.25,69.5;u=20=10',
    'geo:41.25,69.5;crs=unknown', 'notgeo:41.25,69.5']) {
    assert.equal(hasMapInput(text), false, text);
    assert.equal(await parseSharedText(text, options), null, text);
  }
});

test('named coordinates and documented marker links are parsed locally without trusting their hosts for requests', async () => {
  const examples = [
    ['https://other-map.example/place?lat=41.25&lon=69.5', 'координаты'],
    ['https://location.example/?Latitude=41.25&Longitude=69.5', 'координаты'],
    ['https://location.example/?lng=69.5&lat=41.25', 'координаты'],
    ['https://www.openstreetmap.org/?mlat=41.25&mlon=69.5#map=14/40/70', 'OpenStreetMap'],
    ['https://ul.waze.com/ul?ll=41.25%2C69.5&navigate=yes&zoom=17', 'Waze'],
    ['waze://?ll=41.25,69.5&navigate=yes', 'Waze'],
    ['https://2gis.uz/tashkent/geo/69.5%2C41.25', '2ГИС'],
    ['dgis://2gis.ru/geo/69.5,41.25', '2ГИС'],
  ];
  const fetcher = () => assert.fail('Direct marker links do not require a lookup');
  for (const [url, source] of examples) {
    assert.equal(mapHostAllowed(url), false, url);
    assert.equal(hasMapInput('Открыть', {urls:[url]}), true, url);
    const expected = {point:{lat:41.25, lon:69.5}, source};
    assert.deepEqual(parseMapUrl(url), expected, url);
    assert.deepEqual(await parseSharedText(`Метка (${url})`, {urls:[url], fetcher}), expected, url);
  }
});

test('map views, ambiguous axes and unrecognised short links cannot become new marker inputs', async () => {
  const fetcher = () => assert.fail('Unsupported links must not be requested');
  for (const url of ['https://other-map.example/?center=41.25,69.5', 'https://other-map.example/?lat=41.25&lon=69.5&zoom=17',
    'https://other-map.example/#map=18/41.25/69.5', 'https://other-map.example/?lat=41.25&lat=1&lon=69.5',
    'https://other-map.example/?lat=41.25&latitude=1&lon=69.5', 'https://other-map.example/?lat=91&lon=69.5',
    'https://other-map.example/?lat=41.25&lon=0x45', 'https://other-map.example/?lat=41.25',
    'https://user:pass@other-map.example/?lat=41.25&lon=69.5', 'http://other-map.example/?lat=41.25&lon=69.5',
    'https://other-map.example:8443/?lat=41.25&lon=69.5', 'https://other-map.example/maps/-/id',
    'https://www.openstreetmap.org/#map=18/41.25/69.5', 'https://www.waze.com/ul?ll=41.25,69.5&z=18',
    'https://www.waze.com/ul?ll=41.25,69.5&navigate=yes&favorite=work', 'https://www.waze.com/ul?ll=41.25,69.5&navigate=yes&place=other',
    'https://2gis.uz/tashkent?m=69.5,41.25/17', 'https://2gis.ru/geo/141476222740947']) {
    assert.equal(parseMapUrl(url), null, url);
    assert.equal(hasMapInput(url), false, url);
    assert.equal(await parseSharedText(url, {fetcher}), null, url);
  }
  assert.equal(parseMapUrl('https://yandex.uz/maps/?ll=69.5,41.25&lat=41.25&lon=69.5'), null);
});

test('2GIS directions keep the ordered endpoints and never drop a waypoint', async () => {
  const options = {fetcher:() => assert.fail('2GIS coordinates are in the link')};
  const base = 'https://2gis.uz/tashkent/directions/tab/car/points/';
  for (const link of [base + '69.2,41.25;123%7C69.5,41.5;456',
    'dgis://2gis.ru/directions/points/69.2,41.25;|69.5,41.5']) {
    assert.deepEqual(await parseSharedText(link, options), {
      origin:{lat:41.25,lon:69.2}, destination:{lat:41.5,lon:69.5}, source:'2ГИС'
    });
  }
  assert.deepEqual((await parseSharedText(base + '%7C69.5,41.5;', options)).point, {lat:41.5,lon:69.5});
  for (const raw of ['not-a-point%7C69.5,41.5;', '69.5,41.5|69.6,41.6|69.7,41.7',
    '69.5,41.5|69.6,91', '69.5,41.5|']) assert.equal(await parseSharedText(base + raw, options), null);
});

test('legacy 2GIS routes and go-to-point links keep their navigation semantics', async () => {
  const options = {fetcher:() => assert.fail('Legacy 2GIS links contain the coordinates')};
  const legacy = 'https://2gis.uz/tashkent/routeSearch/rsType/car/from/69.2,41.25%7CStreet%204%2F3%7C101/to/69.5,41.5%7C%7C';
  assert.deepEqual(await parseSharedText(legacy, options), {
    origin:{lat:41.25,lon:69.2}, destination:{lat:41.5,lon:69.5}, source:'2ГИС'
  });
  for (const link of [legacy + '/go', 'dgis://2gis.ru/routeSearch/to/69.5,41.5/go']) {
    assert.deepEqual(await parseSharedText(link, options), {point:{lat:41.5,lon:69.5},source:'2ГИС'});
  }
  for (const link of ['https://2gis.uz/routeSearch/from/999,41/to/69.5,41.5',
    'https://2gis.ru/routeSearch/to/69.5,41.5%7Cbroken',
    'https://2gis.uz/routeSearch/to/69.5,41.5/via/69.6,41.6']) {
    assert.equal(await parseSharedText(link, options), null);
  }
});

test('OpenStreetMap shortlinks decode an explicitly marked point without requests', async () => {
  const options = {fetcher:() => assert.fail('OpenStreetMap shortlink is decoded locally')};
  const marked = 'https://osm.org/go/0EEQjEEb?m';
  assert.deepEqual(await parseSharedText(marked, options), {
    point:{lat:51.510998010635376, lon:0.05499601364135742}, source:'OpenStreetMap'
  });
  for (const raw of ['https://osm.org/go/0EEQjEEb', marked + '&m', 'https://osm.org/go/0EEQjEEb---?m',
    'https://osm.org.evil.test/go/0EEQjEEb?m']) assert.equal(await parseSharedText(raw, options), null);
});

test('two separate lines can combine recognised links and GPS in either labelled order', async () => {
  const options = {fetcher:() => assert.fail('Both points are in the input')};
  const a = 'https://2gis.uz/tashkent/geo/69.2,41.25';
  const b = 'https://maps.apple.com/place?coordinate=41.5,69.5';
  const expected = {origin:{lat:41.25,lon:69.2}, destination:{lat:41.5,lon:69.5}, source:'координаты'};
  for (const text of [a + ' ' + b, a + '\n' + b, '41.25, 69.2\n41.5, 69.5', 'Сюда: ' + b + '\nОткуда: ' + a,
    '  Откуда: ' + a + ' Сюда: ' + b, 'Откуда:\n' + a + '\nСюда:\n' + b,
    'Qayerdan: 41.25, 69.2\nQayerga: ' + b]) {
    assert.equal(hasMapInput(text), true);
    assert.deepEqual(await parseSharedText(text, options), expected);
  }
  const caption = 'Qayerga: Manzil\nQayerdan: Boshlash';
  const input = messageMapInput({caption, caption_entities:[
    {type:'text_link', offset:caption.indexOf('Manzil'), length:6, url:b},
    {type:'text_link', offset:caption.indexOf('Boshlash'), length:8, url:a}
  ]});
  assert.deepEqual(await parseSharedText(input.text, {...input, ...options}), expected);
  const inline = 'Qayerga: Manzil Qayerdan: Boshlash';
  const inlineInput = messageMapInput({text:inline, entities:[
    {type:'text_link', offset:inline.indexOf('Manzil'), length:6, url:b},
    {type:'text_link', offset:inline.indexOf('Boshlash'), length:8, url:a}
  ]});
  assert.deepEqual(await parseSharedText(inlineInput.text,{...inlineInput,...options}),expected);
  await assert.rejects(parseSharedText('Сравните ' + a + ' и ' + b, options), /одну ссылку/);
  await assert.rejects(parseSharedText(a + '\n' + b + '\n' + yandexPin, options), /одну ссылку/);
  await assert.rejects(parseSharedText('Откуда: ' + a + '\nСюда: неизвестно', options), /по одной точке/);
  await assert.rejects(parseSharedText('Откуда: ' + a + ' Откуда: неизвестно', options), /одно «Откуда»/);
});

test('Google documented point/directions queries and coordinate path retain exact pins/endpoints', () => {
  assert.deepEqual(parseMapUrl(googlePin)?.point, stadium);
  const query = parseMapUrl('https://www.google.com/maps/dir/?api=1&origin=59.967870,30.242658&destination=59.898495,30.299559');
  assert.deepEqual(query?.origin, start); assert.deepEqual(query?.destination, end);
  const legacy = parseMapUrl('https://maps.google.com/?saddr=59.967870,30.242658&daddr=59.898495,30.299559');
  assert.deepEqual(legacy?.origin, start); assert.deepEqual(legacy?.destination, end);
  const path = parseMapUrl('https://www.google.com/maps/dir/59.967870,30.242658/59.898495,30.299559/@20,20,12z');
  assert.deepEqual(path?.origin, start); assert.deepEqual(path?.destination, end);
});

test('Google explicit place markers work in query data as well as path, never the viewport', () => {
  const markers = '!4m6!3m5!1sPublicLandmark!8m2!3d47.5951518!4d-122.3316393!16sExample';
  for (const url of [
    `https://www.google.com/maps/place/Landmark/@0,0,4z/data=${markers}`,
    `https://www.google.com/maps/place/Landmark/@0,0,4z?data=${encodeURIComponent(markers)}`,
    'https://www.google.com/maps/place/Landmark/data=!3d47.5951518!4d-122.3316393/',
    'https://www.google.com/maps/place/Landmark/?data=!2d-122.3316393!3d47.5951518'
  ]) assert.deepEqual(parseMapUrl(url)?.point, stadium);
  assert.deepEqual(parseMapUrl('https://WWW.GOOGLE.COM./maps/?q=47.5951518,-122.3316393')?.point, stadium);
});

test('Google viewport, malformed URI and malformed pin tokens do not produce a destination', () => {
  for (const url of [
    'https://www.google.com/maps/@47.5951518,-122.3316393,16z',
    'https://www.google.com/maps/@?api=1&map_action=map&center=47.5951518,-122.3316393',
    'https://www.google.com/maps/place/%invalid?data=!3d99!4d200',
    'https://www.google.com/maps/place/Landmark/?data=!3d47.5951518!4d-122.3316393garbage',
    'https://www.google.com/maps/?other=!3d47.5951518!4d-122.3316393',
    'https://www.google.com/maps/search/?api=1&query=Stadium'
  ]) assert.equal(parseMapUrl(url), null, url);
});

test('Google coordinate search and place paths accept comma, encoded spaces and Google plus-space formatting',()=>{
  for(const action of ['search','place'])for(const coordinates of ['47.5951518,-122.3316393','47.5951518,%20-122.3316393',
    '47.5951518,+-122.3316393','47.5951518%2C%20-122.3316393']){
    const url=`https://www.google.com/maps/${action}/${coordinates}?entry=tts&g_ep=mock&skid=mock`;
    assert.deepEqual(parseMapUrl(url),{point:stadium,source:'Google Maps'},url);
    assert.deepEqual(parseMapUrl(url.replace('?','/?'))?.point,stadium);
  }
  assert.deepEqual(parseMapUrl('https://www.google.com/maps/search/59.944869,+30.335429')?.point,garden);
  assert.deepEqual(parseMapUrl('https://www.google.com/maps/search/0,+0')?.point,{lat:0,lon:0});
});

test('Google coordinate path parsing keeps explicit pin metadata ahead of query text and rejects camera or arbitrary text',()=>{
  const selected='https://www.google.com/maps/search/47.5951518,+-122.3316393?data=!3d59.944869!4d30.335429';
  assert.deepEqual(parseMapUrl(selected)?.point,garden);
  for(const url of ['https://www.google.com/maps/search/coffee/@47.5951518,-122.3316393,16z',
    'https://www.google.com/maps/search/@47.5951518,-122.3316393,16z',
    'https://www.google.com/maps/search/coffee?center=47.5951518,-122.3316393',
    'https://www.google.com/maps/search/47.5951518,+-122.3316393garbage',
    'https://www.google.com/maps/search/91,+30','https://www.google.com/maps/search/40,+181',
    'https://www.google.com/maps/place/Hotel+47.5951518,+-122.3316393'])assert.equal(parseMapUrl(url),null,url);
});

test('a Google short link resolving to a coordinate search path stops before fetching the map page',async()=>{
  const calls=[];
  const result=await parseSharedText('https://maps.app.goo.gl/example',{fetcher:async(url,options)=>{
    calls.push([url,options.method]);assert.equal(options.redirect,'manual');
    assert.equal(url,'https://maps.app.goo.gl/example','The coordinate URL must be parsed without a second network request');
    return redirect('https://www.google.com/maps/search/59.944869,+30.335429?entry=tts&g_ep=mock&skid=mock');
  }});
  assert.deepEqual(result,{point:garden,source:'Google Maps'});
  assert.deepEqual(calls,[['https://maps.app.goo.gl/example','HEAD']]);
});

test('a direct Google coordinate path in a linked entity needs no network call',async()=>{
  const url='https://www.google.com/maps/search/59.944869,+30.335429?entry=tts';
  assert.equal(hasMapInput('Открыть',{urls:[url]}),true);
  assert.deepEqual(await parseSharedText('Открыть',{urls:[url],fetcher:()=>assert.fail('Explicit coordinates need no network')}),
    {point:garden,source:'Google Maps'});
});

test('Yandex explicit point and route parameters respect coordinate order and partial routes', () => {
  assert.deepEqual(parseMapUrl(yandexPin)?.point, garden);
  assert.deepEqual(parseMapUrl(yandexPin + ',pm2rdm')?.point, garden);
  assert.deepEqual(parseMapUrl('https://yandex.ru/maps/?whatshere%5Bpoint%5D=30.335429,59.944869&ll=0,0')?.point, garden);
  const route = parseMapUrl('https://yandex.ru/maps/?rtext=59.967870,30.242658~59.898495,30.299559&rtt=auto');
  assert.deepEqual(route?.origin, start); assert.deepEqual(route?.destination, end);
  assert.deepEqual(parseMapUrl('https://yandex.ru/maps/?rtext=~59.898495,30.299559')?.point, end);
  assert.deepEqual(parseMapUrl('https://yandex.ru/maps/?rtext=59.967870,30.242658~')?.point, start);
  assert.equal(parseMapUrl('https://yandex.ru/maps/?ll=30.335429,59.944869&z=16'), null);
  assert.equal(parseMapUrl('https://yandex.ru/maps/org/123/?ll=30.335429,59.944869'), null);
});

test('Yandex Maps POI links resolve the selected pin in both direct and shortened form', async () => {
  const short = 'https://yandex.uz/maps/-/example-poi';
  const target = 'https://yandex.uz/maps/10335/tashkent/?ll=30.3%2C59.9&mode=poi&poi%5Bpoint%5D=30.335429%2C59.944869&poi%5Buri%5D=ymapsbm1%3A%2F%2Forg%3Foid%3D123&z=19.43';
  const expected = {point:garden, source:'Яндекс Карты'};
  const calls = [];
  assert.deepEqual(await parseSharedText(short, {fetcher: async (url, {method, redirect: mode}) => {
    calls.push([url, method, mode]);
    assert.equal(url, short);
    return new Response(null, {status:301, headers:{Location:target}});
  }}), expected);
  assert.deepEqual(calls, [[short, 'HEAD', 'manual']]);
  assert.deepEqual(await parseSharedText(target, {fetcher: () => assert.fail('The URL already contains the selected pin')}), expected);
});

test('Yandex Maps POI links without a valid selected pin never use the map center', () => {
  const camera = 'https://yandex.uz/maps/10335/tashkent/?ll=30.3,59.9';
  for (const extra of [
    '&mode=poi&poi%5Buri%5D=ymapsbm1%3A%2F%2Forg%3Foid%3D123',
    '&mode=poi&poi%5Bpoint%5D=30.3%2C91',
    '&mode=poi&poi%5Bpoint%5D=181%2C59.9',
    '&mode=poi&poi%5Bpoint%5D=30.3%2C59.9extra',
    '&mode=search&poi%5Bpoint%5D=30.3%2C59.9',
  ]) assert.equal(parseMapUrl(camera + extra), null, extra);
});

test('Yandex Navigator web links are recognised with navi paths and remain restricted to provider hosts',()=>{
  for(const host of ['yandex.ru','yandex.com','yandex.uz','yandex.kz'])for(const path of ['/navi','/navi/']){
    const url=`https://${host}${path}?whatshere%5Bzoom%5D=17&whatshere%5Bpoint%5D=30.335429,59.944869&si=mock`;
    assert.equal(hasMapInput(url),true,url);
    assert.equal(hasMapInput('Открыть метку',{urls:[url]}),true);
  }
  for(const url of ['https://yandex.ru/navigation?whatshere%5Bpoint%5D=30,59',
    'https://yandex.ru/navi-news?whatshere%5Bpoint%5D=30,59','https://google.com/navi?whatshere%5Bpoint%5D=30,59',
    'https://yandex.ru.evil.test/navi?whatshere%5Bpoint%5D=30,59','http://yandex.ru/navi?whatshere%5Bpoint%5D=30,59',
    'https://user:pass@yandex.ru/navi?whatshere%5Bpoint%5D=30,59'])assert.equal(hasMapInput(url),false,url);
});

test('Yandex navi explicit marker is longitude,latitude, independent of zoom, tracking and camera',()=>{
  for(const url of [
    'https://yandex.ru/navi?whatshere%5Bzoom%5D=17&whatshere%5Bpoint%5D=30.335429,59.944869&si=mock',
    'https://yandex.ru/navi/?whatshere[point]=30.335429%2C59.944869&lang=ru&from=navi&ll=0,0',
    'https://yandex.com/navi?pt=30.335429,59.944869',
    'https://YANDEX.RU./navi?whatshere%5Bpoint%5D=30.335429,59.944869'
  ])assert.deepEqual(parseMapUrl(url),{point:garden,source:'Яндекс Навигатор'});
  assert.deepEqual(parseMapUrl('https://yandex.ru/navi?whatshere%5Bpoint%5D=0,0')?.point,{lat:0,lon:0});
  assert.equal(parseMapUrl(yandexPin)?.source,'Яндекс Карты');
});

test('Yandex navi routes keep explicit endpoints in latitude,longitude order',()=>{
  const full=parseMapUrl('https://yandex.ru/navi?rtext=59.967870,30.242658~59.898495,30.299559&rtt=auto&ll=0,0');
  assert.deepEqual(full,{origin:start,destination:end,source:'Яндекс Навигатор'});
  assert.deepEqual(parseMapUrl('https://yandex.ru/navi?rtext=~59.898495,30.299559')?.point,end);
});

test('Yandex navi camera-only, missing and invalid pins never produce guessed coordinates',()=>{
  for(const url of ['https://yandex.ru/navi?ll=30.335429,59.944869&z=17',
    'https://yandex.ru/navi?whatshere%5Bzoom%5D=17&si=mock',
    'https://yandex.ru/navi?whatshere%5Bpoint%5D=181,59&ll=30.335429,59.944869',
    'https://yandex.ru/navi?whatshere%5Bpoint%5D=30,91',
    'https://yandex.ru/navi?whatshere%5Bpoint%5D=30.3,59.9garbage'])assert.equal(parseMapUrl(url),null,url);
});

test('Yandex navi exact markers are parsed locally without fetching the map',async()=>{
  const parsed=await parseSharedText('https://yandex.ru/navi?whatshere%5Bzoom%5D=17&whatshere%5Bpoint%5D=30.335429,59.944869&si=mock',
    {fetcher:()=>assert.fail('Explicit navi coordinates require no network lookup')});
  assert.deepEqual(parsed,{point:garden,source:'Яндекс Навигатор'});
});

test('short map redirects can resolve directly to Yandex navi without requesting the destination page',async()=>{
  const calls=[];
  const parsed=await parseSharedText('https://yandex.ru/maps/-/example',{fetcher:async(url,options)=>{
    calls.push(url);assert.equal(url,'https://yandex.ru/maps/-/example');assert.equal(options.redirect,'manual');
    return redirect('/navi?whatshere%5Bpoint%5D=30.335429,59.944869');
  }});
  assert.deepEqual(parsed,{point:garden,source:'Яндекс Навигатор'});
  assert.equal(calls.length,1);
});

test('Google short link resolves by manual HEAD and stops on a parseable allowlisted target', async () => {
  const calls = [];
  const parsed = await parseSharedText('https://maps.app.goo.gl/example', {fetcher: async (url, options) => {
    calls.push(url); assert.equal(options.method, 'HEAD'); assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal); return redirect(googlePin);
  }});
  assert.deepEqual(parsed?.point, stadium);
  assert.deepEqual(calls, ['https://maps.app.goo.gl/example']);
});

test('short link GET fallback resolves a Google HEAD 200 without fetching arbitrary sites', async () => {
  const calls = [];
  const parsed = await parseSharedText('https://goo.gl/maps/example', {fetcher: async (url, options) => {
    calls.push({url, method: options.method}); assert.equal(options.redirect, 'manual');
    return options.method === 'HEAD' ? new Response('') : redirect(googlePin);
  }});
  assert.deepEqual(parsed?.point, stadium);
  assert.deepEqual(calls.map(c => c.method), ['HEAD', 'GET']);
});

test('Yandex short links handle relative redirects and HEAD/GET differences', async () => {
  const calls = [];
  const parsed = await parseSharedText('https://yandex.ru/maps/-/example', {fetcher: async (url, options) => {
    calls.push({url, method: options.method});
    return options.method === 'HEAD' ? new Response(null, {status: 405}) : redirect('/maps/?pt=30.335429,59.944869');
  }});
  assert.deepEqual(parsed?.point, garden);
  assert.deepEqual(calls.map(c => c.method), ['HEAD', 'GET']);
  const legacy = await parseSharedText('https://maps.yandex.ru/-/example', {fetcher: async () => redirect(yandexPin)});
  assert.deepEqual(legacy?.point, garden);
});

test('all redirect hops reject unsupported hosts, credentials, HTTP and nonstandard ports before fetching', async () => {
  for (const target of ['https://127.0.0.1/maps/?q=47,30', 'https://169.254.169.254/',
    'http://yandex.ru/maps/?pt=30,59', 'https://yandex.ru.evil.test/maps/?pt=30,59',
    'https://user:pass@yandex.ru/maps/?pt=30,59', 'https://yandex.ru:8443/maps/?pt=30,59',
    'https://other-map.example/?lat=47&lon=30']) {
    let calls = 0;
    await assert.rejects(resolveShortUrl('https://maps.app.goo.gl/example', async () => { calls++; return redirect(target); }));
    assert.equal(calls, 1, target); assert.equal(mapHostAllowed(target), false, target);
  }
});

test('redirect resolution is bounded and rejects oversized redirect destinations', async () => {
  let calls = 0;
  await assert.rejects(resolveShortUrl('https://yandex.ru/maps/-/loop', async () => { calls++; return redirect('/maps/-/loop'); }), /перенаправлений/);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(resolveShortUrl('https://yandex.ru/maps/-/chain', async () => {
    calls++; return redirect('/maps/-/chain-' + calls);
  }), /перенаправлений/);
  assert.equal(calls, 6);
  calls = 0;
  await assert.rejects(resolveShortUrl('https://maps.app.goo.gl/example', async () => {
    calls++; return redirect('https://www.google.com/maps/' + 'a'.repeat(4096));
  }));
  assert.equal(calls, 1);
});

test('short-link HEAD and GET share an overall deadline across redirects', async t => {
  let time=0;
  t.mock.method(Date,'now',()=>time);
  const methods=[];
  await assert.rejects(resolveShortUrl('https://yandex.ru/maps/-/slow',async(_url,{method})=>{
    methods.push(method);
    time+=4500;
    if(methods.length===1) return new Response(null,{status:405});
    return redirect('/maps/-/next-'+methods.length);
  }), /время/iu);
  assert.deepEqual(methods,['HEAD','GET']);
});

test('parsing accepts one unique supported link and does not fetch unrelated URLs', async () => {
  let calls = 0;
  const fetcher = async () => { calls++; throw new Error('Unexpected request'); };
  assert.deepEqual((await parseSharedText(googlePin, {urls: [googlePin], fetcher}))?.point, stadium);
  await assert.rejects(parseSharedText('Сравните ' + googlePin + ' и ' + yandexPin, {fetcher}), /одну ссылку/);
  assert.equal(await parseSharedText('https://yandex.ru/news/', {fetcher}), null);
  assert.equal(await parseSharedText('Обычная переписка https://example.com/', {fetcher}), null);
  assert.equal(calls, 0);
});
