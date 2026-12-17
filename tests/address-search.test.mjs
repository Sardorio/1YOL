import test from 'node:test';
import assert from 'node:assert/strict';
import {addressQuery, searchAddresses, signAddressChoices, openAddressChoice} from '../src/address-search.js';
import {renderAddressChoices} from '../src/views.js';

test('address search skips vague group text, stops at provider redirects and reads exact places from the fallback', async t => {
  assert.equal(addressQuery('Буду через 10 минут'), '');
  assert.equal(addressQuery('/foreigncommand',true), '');
  assert.equal(addressQuery('Namunaviy ko‘chasi, 10, Toshkent'), 'Namunaviy ko‘chasi, 10, Toshkent');
  assert.equal(addressQuery('Адрес: Навои 12, Ташкент'), 'Навои 12, Ташкент');
  assert.equal(addressQuery('Manzil: Navoiy 12, Toshkent'), 'Navoiy 12, Toshkent');
  assert.equal(addressQuery('Адрес: https://example.test'), '');
  const query='Example street, 10, Test City';
  const calls=[];
  const mock=t.mock.method(globalThis,'fetch',async(raw,options)=>{
    const request=new URL(raw);
    calls.push(request.hostname);
    assert.equal(request.searchParams.get('text'),query);
    assert.equal(options.redirect,'manual');
    if (request.hostname==='api.geolith.app') {
      assert.equal(options.headers.Authorization,'Bearer geolith-test');
      return new Response(null,{status:302,headers:{Location:'https://unexpected-service.example/'}});
    }
    assert.equal(request.pathname,'/v1/geocode/search');
    assert.equal(request.searchParams.get('apiKey'),'geoapify-test');
    return Response.json({results:[
      {lat:40,lon:60,formatted:'Test City',result_type:'city'},
      {lat:41.25,lon:69.5,formatted:'Example street 10, Test City',result_type:'building'},
      {lat:41.25000001,lon:69.5,formatted:'Duplicate',result_type:'building'}
    ]});
  });
  try {
    const result=await searchAddresses({GEOLITH_API_KEY:'geolith-test',GEOAPIFY_API_KEY:'geoapify-test'},query,'ru');
    assert.deepEqual(calls,['api.geolith.app','api.geoapify.com']);
    assert.deepEqual(result,{candidates:[{point:{lat:41.25,lon:69.5},label:'Example street 10, Test City'}],available:true});
  } finally { mock.mock.restore(); }
});

test('address search distinguishes provider failures from an empty successful response', async t => {
  const env={GEOLITH_API_KEY:'test',GEOAPIFY_API_KEY:'test'};
  let geolithWorks=false;
  t.mock.method(globalThis,'fetch',async raw => new URL(raw).hostname==='api.geolith.app' && geolithWorks
    ? Response.json({features:[]}) : new Response(null,{status:503}));
  const query='Example street 10, Test City';
  const down=await searchAddresses(env,query,'ru');
  assert.deepEqual(down,{candidates:[],available:false});
  assert.match(renderAddressChoices({...down,choices:[]}).text,/Поиск адресов временно недоступен/);
  assert.match(renderAddressChoices({...down,choices:[],lang:'uz'}).text,/Manzil qidiruvi vaqtincha ishlamayapti/);
  geolithWorks=true;
  const empty=await searchAddresses(env,query,'ru');
  assert.deepEqual(empty,{candidates:[],available:true});
  assert.match(renderAddressChoices({...empty,choices:[]}).text,/Точный адрес не найден/);
});

test('address selection tokens reject edited coordinates and a different draft', async () => {
  const scope=['private',123,'test-draft','d'], secret='test-only-key';
  const point={lat:-41.2512345,lon:169.5};
  const [choice]=await signAddressChoices(secret,[{point,label:'Example destination'}],scope);
  assert.equal(choice.code.length,27);
  assert.deepEqual(await openAddressChoice(secret,choice.code,scope),point);
  const changed=(choice.code.startsWith('A')?'B':'A')+choice.code.slice(1);
  assert.equal(await openAddressChoice(secret,changed,scope),null);
  assert.equal(await openAddressChoice(secret,choice.code,['private',123,'new-draft','d']),null);
});
