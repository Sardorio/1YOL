import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../src/worker.js';
import {navLandingHTML} from '../src/addresses.js';

const dir = new URL('../',import.meta.url);
function botFixture(){
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE routes(user_id INTEGER PRIMARY KEY,o_lat REAL,o_lon REAL,d_lat REAL,d_lon REAL,p_lat REAL,p_lon REAL,pending_id TEXT,expecting TEXT,updated_at INTEGER);
  CREATE TABLE processed_updates(update_id INTEGER PRIMARY KEY,created_at INTEGER);
  CREATE TABLE shared_routes(token TEXT PRIMARY KEY,owner_id INTEGER NOT NULL UNIQUE,o_lat REAL,d_lat REAL,o_lon REAL,d_lon REAL,created_at INTEGER,expires_at INTEGER);`);
  for(const f of ['schema_names.sql','schema_cache.sql','schema_lang.sql','schema_groups.sql']) db.exec(readFileSync(new URL(f,dir),'utf8'));
  const bound={prepare(sql){return {bind(...args){const stmt=db.prepare(sql);return {async first(){return stmt.get(...args)??null;},async run(){return stmt.run(...args)}}},async first(){return db.prepare(sql).get()??null;}}}};
  const env={DB:bound, BOT_TOKEN:'TEST',WEBHOOK_SECRET:'SECRET',YANDEX_CLID:'',GEOLITH_API_KEY:''};
  const calls=[];
  const realFetch=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{
    if(!String(url).startsWith('https://api.telegram.org/botTEST/'))throw Error('Unknown request: '+url);
    const method=String(url).split('/').at(-1);const payload=JSON.parse(opts.body);
    calls.push({method,payload});return Response.json({ok:true,result:method==='getMe'?{username:'TaxiOneTestBot'}:true});
  };
  let seq=0;
  async function send(id,lang,text){
    return worker.fetch(new Request('https://1yol.example.test/telegram',{method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':'SECRET'},body:JSON.stringify({update_id:++seq,message:{chat:{id,type:'private'},from:{id,language_code:lang},text}})}),env);
  }
  return {db,send,calls,restore(){globalThis.fetch=realFetch;}};
}

test('All packaged application JS uses 1YOL branding, not TAXI ONE',()=>{
 for(const file of ['src/worker.js','src/links.js','src/addresses.js']) {
   const text=readFileSync(new URL('../'+file,import.meta.url),'utf8');
   assert.doesNotMatch(text,/TAXI[\s_-]*ONE|TaxiOneBot/i,file);
 }
});

test('Health endpoint uses 1YOL text',async()=>{
 const r=await worker.fetch(new Request('https://1yol.example.test/health'),{});
 assert.equal(r.status,200);assert.equal(await r.text(),'1YOL ready\n');
});

test('Navigator selection page brand is 1YOL in both languages and two navigators stay',()=>{
 for(const lang of ['ru','uz']){
  const html=navLandingHTML('yandexnavi://build_route_on_map?lat_to=41.3&lon_to=69.2','https://www.google.com/maps/dir/?api=1',lang);
  assert.match(html,/<title>1YOL/);
  assert.match(html,/<h1 class="brand"><span>1<\/span>YOL<\/h1>/);
  assert.match(html,/Яндекс Навигатор|Yandex Navigator/);
  assert.match(html,/Google Maps/);
  assert.doesNotMatch(html,/TAXI ONE/i);
 }
});

test('Start and route content branded 1YOL in Russian and Uzbek, and Yandex Go survives',async()=>{
 const t=botFixture();try{
  for(const [id,lang] of [[4,'ru'],[5,'uz']]){
   assert.equal((await t.send(id,lang,'/start')).status,200);
   assert.match(t.calls.at(-1).payload.text,/1YOL/);
   assert.doesNotMatch(t.calls.at(-1).payload.text,/TAXI ONE/i);
   assert.equal((await t.send(id,lang,'https://www.google.com/maps/dir/?api=1&origin=41.3111,69.2797&destination=41.2940541,69.1731685')).status,200);
   const route=t.calls.at(-1).payload;
   assert.match(route.text,/1YOL/);
   const buttons=route.reply_markup.inline_keyboard.flat();
   assert.equal(buttons.filter(b=>/Yandex Go/.test(b.text)).length,1);
   assert.equal(buttons.filter(b=>/навигатору|Navigator orqali/.test(b.text)).length,1);
   assert.equal(buttons.filter(b=>/Google Maps|Uklon|Fasten|WB Taxi|Скопировать|Назвать/.test(b.text)).length,0);
  }
 }finally{t.restore();}
});

test('Share links use username returned by Telegram Bot API',async()=>{
 const t=botFixture();try{
  await t.send(6,'ru','https://www.google.com/maps/dir/?api=1&origin=41.3111,69.2797&destination=41.2940541,69.1731685');
  assert.equal((await t.send(6,'ru','/share')).status,200);
  const output=t.calls.at(-1).payload.text;
  assert.match(output,/ССЫЛКА НА МАРШРУТ 1YOL/);
  assert.match(output,/https:\/\/t\.me\/TaxiOneTestBot\?start=r_[a-f0-9]{32}/);
  assert.doesNotMatch(output,/TAXI ONE/i);
 }finally{t.restore();}
});
