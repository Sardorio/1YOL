import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMapDocument,parseSharedText} from '../src/links.js';

// Synthetic cards with public landmark coordinates. No live requests or user locations.
const pin={lat:59.944869,lon:30.335429};
const apple='https://maps.apple.com/place?place-id=I521E602783BA9605&_provider=9902';
const yandex='https://yandex.uz/maps/10335/example/house/public/TEST_ID/?ll=0,0';
const escape=s=>s.replaceAll('&','&amp;').replaceAll('"','&quot;');
const appleHTML=(extra='')=>`<html><head><link rel="canonical" href="${escape(apple)}"><meta property="place:location:latitude" content="${pin.lat}"><meta property="place:location:longitude" content="${pin.lon}">${extra}</head></html>`;
const yandexMeta=(image='https://static-maps.yandex.ru/1.x/?ll=0,0&pt=30.335429%2C59.944869%2Cplacemark')=>
  `<html><head></head><body><meta property="og:url" content="${escape(yandex)}"><meta property="og:image" content="${escape(image)}"></body></html>`;
function stateData(){return {config:{originalUrl:new URL(yandex).pathname+new URL(yandex).search,
  landing:{id:'house',coordinates:[pin.lon,pin.lat]},query:{ll:'0,0',whatshere:{point:`${pin.lon},${pin.lat}`}}},
  map:{center:[0,0]},mapRegion:{latitude:1,longitude:2},stack:[{response:{items:[{coordinates:[pin.lon,pin.lat],
    metro:[{coordinates:[10,20]}],panorama:{point:{coordinates:[30,40]}}}]}}]};}
const yandexJSON=state=>`<html><head><script>const commentString="<!--";</script></head><body><script type="application/json" class="state-view">${JSON.stringify(state)}</script></body></html>`;
const htmlResponse=html=>new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8'}});
const redirect=location=>new Response(null,{status:301,headers:{Location:location}});

test('Apple place ID cards use exact place metadata associated with their canonical ID',()=>{
  assert.deepEqual(parseMapDocument(apple,appleHTML()),{point:pin,source:'Apple Maps'});
  const reordered=`<html><head><LINK href='${escape(apple)}' rel='canonical'><META content='59.944869' PROPERTY='place:location:latitude'><META content=30.335429 property=place:location:longitude></head></html>`;
  assert.deepEqual(parseMapDocument(apple,reordered)?.point,pin);
  assert.equal(parseMapDocument(apple,appleHTML().replace('I521E602783BA9605','I1111111111111111')),null);
});

test('Apple metadata rejects missing, conflicting and invalid coordinates instead of using the image center',()=>{
  for(const html of [appleHTML().replace('59.944869','91'),appleHTML().replace('30.335429','181'),
    appleHTML('<meta property="place:location:latitude" content="40">'),
    `<html><head><link rel="canonical" href="${escape(apple)}"><meta property="og:image" content="https://example.test/?center=59.944869,30.335429"></head></html>`])
    assert.equal(parseMapDocument(apple,html),null);
});

test('card metadata handles zero, negative coordinates and HTML entities without trusting scripts or comments',()=>{
  const zero=appleHTML().replace('59.944869','0').replace('30.335429','0');
  assert.deepEqual(parseMapDocument(apple,zero)?.point,{lat:0,lon:0});
  const negative=appleHTML().replace('30.335429','-122.3316393').replace('59.944869','47.5951518');
  assert.deepEqual(parseMapDocument(apple,negative)?.point,{lat:47.5951518,lon:-122.3316393});
  assert.deepEqual(parseMapDocument(apple,appleHTML().replace('59.944869','&#53;9.944869'))?.point,pin);
  const fake=`<html><head><link rel="canonical" href="${escape(apple)}"><script>const text='<meta property="place:location:latitude" content="59.944869"><meta property="place:location:longitude" content="30.335429">';</script><!-- <meta property="place:location:latitude" content="59.944869"> --></head></html>`;
  assert.equal(parseMapDocument(apple,fake),null);
});

test('Yandex selected-card JSON corroborates the object point and ignores camera, region and nearby locations',()=>{
  assert.deepEqual(parseMapDocument(yandex,yandexJSON(stateData())),{point:pin,source:'Яндекс Карты'});
  const state=stateData();state.map.center=[99,99];state.stack[0].response.items[0].metro[0].coordinates=[60,70];
  assert.deepEqual(parseMapDocument(yandex,yandexJSON(state))?.point,pin);
});

test('Yandex state must identify the same card and a single corroborated object',()=>{
  const mutations=[s=>{s.config.originalUrl=s.config.originalUrl.replace('TEST_ID','OTHER_ID')},
    s=>{s.config.landing.coordinates=[20,30]},s=>{s.config.query.whatshere.point='20,30'},
    s=>{s.stack[0].response.items.push({coordinates:[20,30]})},s=>{delete s.config.landing},
    s=>{s.stack[0].response.items[0].coordinates=[999,999]}];
  for(const mutate of mutations){const state=stateData();mutate(state);assert.equal(parseMapDocument(yandex,yandexJSON(state)),null);}
  assert.equal(parseMapDocument(yandex,yandexJSON(stateData()).replace('application/json','text/javascript')),null);
});

test('Yandex preview fallback reads a single pt marker rather than ll and never fetches its image',()=>{
  assert.deepEqual(parseMapDocument(yandex,yandexMeta()),{point:pin,source:'Яндекс Карты'});
  assert.equal(parseMapDocument(yandex,yandexMeta('https://static-maps.yandex.ru/1.x/?ll=30.335429,59.944869')),null);
  assert.equal(parseMapDocument(yandex,yandexMeta().replace('TEST_ID','OTHER_ID')),null);
  assert.equal(parseMapDocument(yandex,yandexMeta('https://static-maps.yandex.ru.evil.test/?pt=30.335429,59.944869')),null);
  assert.equal(parseMapDocument(yandex,yandexMeta('https://static-maps.yandex.ru/1.x/?pt=30,59~40,50')),null);
});

test('unrelated pages, malformed state JSON and incomplete metadata cannot become selected-card points',()=>{
  for(const url of ['https://example.test/place?place-id=I521E602783BA9605',
    'https://maps.apple.com.evil.test/place?place-id=I521E602783BA9605','http://maps.apple.com/place?place-id=I521E602783BA9605',
    'https://user:pass@maps.apple.com/place?place-id=I521E602783BA9605','https://yandex.uz/maps/?ll=30,59'])
    assert.equal(parseMapDocument(url,appleHTML()+yandexMeta()),null,url);
  assert.equal(parseMapDocument(yandex,'<html><script type="application/json" class="state-view">not JSON</script></html>'),null);
});

test('an Apple short URL containing tildes resolves by HEAD then GET of the place ID card',async()=>{
  const short='https://maps.apple/p/example~~card',calls=[];
  const result=await parseSharedText(short,{fetcher:async(url,options)=>{
    calls.push([url,options.method]);assert.equal(options.redirect,'manual');assert.ok(options.signal instanceof AbortSignal);
    if(url===short)return redirect(apple);
    assert.equal(url,apple);assert.equal(options.method,'GET');return htmlResponse(appleHTML());
  }});
  assert.deepEqual(result,{point:pin,source:'Apple Maps'});assert.deepEqual(calls,[[short,'HEAD'],[apple,'GET']]);
});

test('Yandex relative house redirects use the object point even when the URL camera differs',async()=>{
  const short='https://yandex.uz/maps/-/example',calls=[];
  const result=await parseSharedText(short,{fetcher:async(url,options)=>{
    calls.push([url,options.method]);
    if(url===short)return redirect(new URL(yandex).pathname+new URL(yandex).search);
    assert.equal(url,yandex);assert.equal(options.method,'GET');return htmlResponse(yandexJSON(stateData()));
  }});
  assert.deepEqual(result,{point:pin,source:'Яндекс Карты'});assert.deepEqual(calls,[[short,'HEAD'],[yandex,'GET']]);
});

test('direct selected-card links use a single bounded GET and reject unavailable or non-HTML responses',async()=>{
  for(const [url,body,source] of [[apple,appleHTML(),'Apple Maps'],[yandex,yandexJSON(stateData()),'Яндекс Карты']]){
    let calls=0;
    assert.deepEqual(await parseSharedText(url,{fetcher:async(actual,options)=>{
      calls++;assert.equal(actual,url);assert.equal(options.method,'GET');return htmlResponse(body);
    }}),{point:pin,source});assert.equal(calls,1);
  }
  for(const response of [new Response(null,{status:403}),Response.json({latitude:pin.lat,longitude:pin.lon}),htmlResponse('<html><head></head></html>')])
    await assert.rejects(parseSharedText(apple,{fetcher:async()=>response}));
});

test('card HTML is limited to one MiB and oversized streams are cancelled',async()=>{
  let cancelled=false;
  const stream=new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('x'.repeat(1024*1024+1)))},cancel(){cancelled=true}});
  await assert.rejects(parseSharedText(apple,{fetcher:async()=>new Response(stream,{headers:{'Content-Type':'text/html'}})}));
  assert.equal(cancelled,true);
});

test('selected cards retain redirect protections and cannot fetch arbitrary hosts',async()=>{
  const calls=[];
  await assert.rejects(parseSharedText(apple,{fetcher:async(url,options)=>{
    calls.push([url,options.method]);return redirect('https://127.0.0.1/private');
  }}));
  assert.deepEqual(calls,[[apple,'GET']]);
});
