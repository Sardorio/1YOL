import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../src/worker.js';
import {shortGeolithText,addressCacheKey,navLandingURL} from '../src/addresses.js';

function setup({geolith=false,geoapify=false}={}) {
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE routes(user_id INTEGER PRIMARY KEY,o_lat REAL,o_lon REAL,d_lat REAL,d_lon REAL,p_lat REAL,p_lon REAL,pending_id TEXT,expecting TEXT,updated_at INTEGER);
 CREATE TABLE processed_updates(update_id INTEGER PRIMARY KEY,created_at INTEGER);
 CREATE TABLE shared_routes(token TEXT PRIMARY KEY,owner_id INTEGER NOT NULL UNIQUE,o_lat REAL,d_lat REAL,o_lon REAL,d_lon REAL,created_at INTEGER,expires_at INTEGER);`);
 db.exec(readFileSync(new URL('../schema_names.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../schema_cache.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../schema_lang.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../schema_groups.sql',import.meta.url),'utf8'));
 const bound={prepare(sql){return {bind(...args){const stmt=db.prepare(sql);return {async first(){return stmt.get(...args)??null},async run(){return stmt.run(...args)}}},async first(){return db.prepare(sql).get()??null}}}};
 const env={BOT_TOKEN:'TEST_KEY',WEBHOOK_SECRET:'test_secret_12345',DB:bound,
 ...(geolith?{GEOLITH_API_KEY:'GEOLITH_TEST'}:{}),...(geoapify?{GEOAPIFY_API_KEY:'GEOAPIFY_TEST'}:{})};
 const calls=[];let geoCount=0;let n=1;
 const origFetch=globalThis.fetch;
 globalThis.fetch=async(url,opts={})=>{
  url=String(url);
  if(url.startsWith('https://api.telegram.org/')){
   const method=url.split('/').at(-1);const payload=JSON.parse(opts.body);calls.push({method,payload});
   return Response.json({ok:true,result:method==='getMe'?{username:'TaxiOneTestBot'}:true});
  }
  if(url.startsWith('https://api.geolith.app/v1/reverse')){
   geoCount++;
   assert.equal(opts.headers.Authorization,'Bearer GEOLITH_TEST');
   return Response.json({features:[{properties:{layer:'address',distance:0.01,street:'Zakovat ko‘chasi',housenumber:'21',locality:'Ташкент'}}]});
  }
  if(url.startsWith('https://api.geoapify.com/v1/geocode/reverse')){
   geoCount++;
   return Response.json({results:[{street:'Amir Temur',housenumber:'5',city:'Ташкент'}]});
  }
  throw Error('Unexpected network request '+url);
 };
 const send=async x=>worker.fetch(new Request('https://1yol.example.test/telegram',{method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify({update_id:n++,...x})}),env);
 const text=(body,id=7,lang='ru')=>send({message:{chat:{type:'private',id},from:{id,language_code:lang},text:body}});
 const loc=(lat,lon,title='',id=7)=>send({message:{chat:{type:'private',id},from:{id,language_code:'ru'},...(title?{venue:{location:{latitude:lat,longitude:lon},title}}:{location:{latitude:lat,longitude:lon}})}});
 const click=(data,id=7,lang='ru')=>send({callback_query:{id:'CB'+n,from:{id,language_code:lang},message:{chat:{type:'private',id}},data}});
 return {env,db,calls,text,loc,click,restore:()=>globalThis.fetch=origFetch,geoCount:()=>geoCount};
}

test('Geolith: nearest address gives short name with street, house and city',()=>{
 assert.equal(shortGeolithText({features:[{properties:{layer:'address',street:'Zakovat',housenumber:'21',locality:'Ташкент',distance:.012}}]}),'Zakovat, 21 · Ташкент');
 assert.equal(addressCacheKey({lat:41.2940541,lon:69.1731685}),'41.29405,69.17317');
});
test('Geolith marks addresses over 30 metres away or without a valid distance as nearby',()=>{
 const response = distance => ({features:[{properties:{layer:'address',street:'Navoiy',housenumber:'21',
  neighbourhood:'Mahalla',locality:'Toshkent',distance}}]});
 assert.equal(shortGeolithText(response(.03)),'Navoiy, 21 · Mahalla · Toshkent');
 for (const distance of [.0301,.2,undefined,null,'',false,-.001]) {
  assert.equal(shortGeolithText(response(distance)),'Рядом: Navoiy, 21 · Mahalla · Toshkent');
 }
 assert.equal(shortGeolithText(response(.052),'uz'),'Yaqin atrofda: Navoiy, 21 · Mahalla · Toshkent');
 assert.equal(shortGeolithText(response(.201)),'');
});
test('Geolith: no invented address from distant venue or building',()=>{
 assert.equal(shortGeolithText({features:[{properties:{layer:'venue',name:'Торговый центр',distance:.8}}]}),'');
 assert.equal(shortGeolithText({features:[{properties:{layer:'address',street:'Улица X',distance:.9}}]}),'');
 assert.match(shortGeolithText({features:[{properties:{layer:'venue',name:'Отель',distance:.01,locality:'Ташкент'}}]}),/Рядом: Отель/);
});
test('Main route has no copy, name or standalone Google Maps buttons',async()=>{
 const t=setup();try{
  await t.text('https://www.google.com/maps/dir/?api=1&origin=41.3111,69.2797&destination=41.2940541,69.1731685');
  const last=t.calls.at(-1).payload;
  const buttons=last.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some(x=>x.text.includes('По навигатору')));
  assert.ok(buttons.some(x=>x.text.includes('Yandex Go')));
  for(const button of buttons){
   assert.ok(!button.copy_text);
   assert.ok(!/Назвать|📋|Google Maps|Uklon|Fasten|WB Taxi/.test(button.text),button.text);
  }
  assert.equal((await t.text('/route')).status,200);
  assert.doesNotMatch(t.calls.at(-1).payload.text,/название не найдено|✏️/i);
 }finally{t.restore()}
});
test('geolith: labels appear automatically without coordinates changing',async()=>{
 const t=setup({geolith:true});try{
  const result=await t.text('https://www.google.com/maps/dir/?api=1&origin=41.3111,69.2797&destination=41.2940541,69.1731685');
  assert.equal(result.status,200);
  assert.match(t.calls.at(-1).payload.text,/Zakovat/);
  // Current UI keeps provider attribution in /sources, not on every route card.
  await t.text('/sources');
  assert.match(t.calls.at(-1).payload.text,/© OpenStreetMap contributors/);
  assert.equal(t.db.prepare('select o_lat,d_lon from routes').get().o_lat,41.3111);
  assert.equal(t.db.prepare('select o_lat,d_lon from routes').get().d_lon,69.1731685);
  assert.equal(t.geoCount(),2);
  await t.text('/route');assert.equal(t.geoCount(),2); // Both addresses served from D1.
  assert.equal(t.db.prepare('select count(*) n from address_cache').get().n,2);
 }finally{t.restore()}
});
test('Geoapify backup still works if geolith is not configured',async()=>{
 const t=setup({geoapify:true});try{
  await t.text('https://www.google.com/maps/dir/?api=1&origin=41.3111,69.2797&destination=41.2940541,69.1731685');
  assert.match(t.calls.at(-1).payload.text,/Amir Temur/);
  await t.text('/route');assert.equal(t.geoCount(),2);
 }finally{t.restore()}
});
test('Native Telegram venue name wins over geocoding',async()=>{
 const t=setup({geolith:true});try{
  await t.loc(41.3111,69.2797,'Tashkent City');
  assert.equal(t.geoCount(),0);
  const pending=t.db.prepare('select pending_id from routes').get().pending_id;
  await t.click('p:d:'+pending);
  assert.match(t.calls.at(-1).payload.text,/Tashkent City/);
  assert.equal(t.geoCount(),0);
 }finally{t.restore()}
});
test('Shared route restores labels with cached reverse geocoding',async()=>{
 const t=setup({geolith:true});try{
  await t.text('https://www.google.com/maps/dir/?api=1&origin=41.3111,69.2797&destination=41.2940541,69.1731685');
  await t.click('share');
  const url=t.calls.at(-1).payload.text.match(/https:\/\/t\.me\/TaxiOneTestBot\?start=r_[a-f0-9]{32}/)[0];
  await t.text('/start '+new URL(url).searchParams.get('start'),8);
  assert.match(t.calls.at(-1).payload.text,/Zakovat/);
  assert.equal(t.geoCount(),2);
 }finally{t.restore()}
});

test('Uzbek Telegram interface: automatic locale, route labels and buttons',async()=>{
 const t=setup();try{
  await t.text('/start',77,'uz');
  assert.match(t.calls.at(-1).payload.text,/barcha lokatsiyalar bir joyda/);
  await t.text('https://www.google.com/maps/dir/?api=1&origin=41.3111,69.2797&destination=41.2940541,69.1731685',77,'uz');
  const msg=t.calls.at(-1).payload;
  assert.match(msg.text,/Qayerdan:/);
  assert.match(msg.text,/Qayerga:/);
  assert.ok(msg.reply_markup.inline_keyboard.flat().some(b=>/Navigator orqali/.test(b.text)));
  const go=msg.reply_markup.inline_keyboard.flat().find(b=>/Yandex Go/.test(b.text));
  assert.equal(new URL(go.url).searchParams.get('lang'),'uz');
  const nav=msg.reply_markup.inline_keyboard.flat().find(b=>/Navigator orqali/.test(b.text));
  assert.equal(new URL(nav.url).searchParams.get('lang'),'uz');
 }finally{t.restore()}
});
test('Change language persists in D1 across user messages and callbacks',async()=>{
 const t=setup();try{
  await t.text('/start',10,'ru');
  await t.click('lang:uz',10,'ru');
  assert.equal(t.db.prepare('select language from user_languages where user_id=10').get().language,'uz');
  await t.text('/route',10,'ru');
  assert.match(t.calls.at(-1).payload.text,/Hozircha yo‘nalish yo‘q/);
  await t.click('lang:ru',10,'uz');
  assert.equal(t.db.prepare('select language from user_languages where user_id=10').get().language,'ru');
  await t.text('/route',10,'uz');
  assert.match(t.calls.at(-1).payload.text,/Пока нет маршрута/);
 }finally{t.restore()}
});
test('Sharing keeps receiver language, and URL includes two points',async()=>{
 const t=setup();try{
  await t.text('https://www.google.com/maps/dir/?api=1&origin=41.3111,69.2797&destination=41.2940541,69.1731685',7);
  await t.click('share');
  const share=t.calls.at(-1).payload;
  const key=share.text.match(/start=(r_[a-f0-9]{32})/)[1];
  await t.text('/start '+key,8,'uz');
  assert.match(t.calls.at(-1).payload.text,/Qayerdan:/);
  assert.equal(t.db.prepare('select o_lat,d_lon from routes where user_id=8').get().o_lat,41.3111);
  assert.equal(t.db.prepare('select o_lat,d_lon from routes where user_id=8').get().d_lon,69.1731685);
 }finally{t.restore()}
});
test('Navigator landing works in Uzbek',async()=>{
 const t=setup();try{
  const r=await worker.fetch(new Request('https://1yol.example.test/navigator?lat_from=41.31&lon_from=69.2&lat_to=41.32&lon_to=69.3&lang=uz'),t.env);
  assert.equal(r.status,200);
  const html=await r.text();
  assert.match(html,/lang="uz"/);
  assert.match(html,/Navigatorni tanlang/);
 }finally{t.restore()}
});
