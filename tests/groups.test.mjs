import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../src/worker.js';
import {readGroupLink} from '../src/groups.js';

test('an unresolved group address can be resolved when the provider recovers and route is reopened',async()=>{
  const t=fixture({geolith:true});try{
    t.mockGeocoder(()=>Response.json({error:'temporary'},{status:503}));
    await t.group('',{text:undefined,location:PIN});
    const first=lastMessage(t);
    assert.ok(goTo(first));assert.doesNotMatch(first.text,/Восстановленный адрес/);
    await clickGroup(t,actionData(t,'put_d'));
    t.mockGeocoder(()=>Response.json({features:[{properties:{layer:'address',distance:0.001,street:'Восстановленный адрес',housenumber:'5',locality:'Ташкент'}}]}));
    await t.group('/route@YOL1_BOT');
    assert.match(lastMessage(t).text,/Восстановленный адрес/);
    assert.equal(Number(new URL(goTo(lastMessage(t)).url).searchParams.get('end-lat')),PIN.latitude);
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,0);
  }finally{t.restore()}
});

test('duplicate group callback delivery swaps a route only once',async()=>{
  const t=fixture();try{
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    const data=actionData(t,'swap'), token=data.split(':').at(-1);
    const callback={id:'same-swap-callback',from:{id:USER,is_bot:false},data,
      message:{message_id:900,date:Math.floor(Date.now()/1000),chat:{id:CHAT,type:'supergroup'}}};
    const edits=t.calls.filter(x=>x.method==='editMessageText').length;
    await Promise.all([t.send({callback_query:callback}),t.send({callback_query:callback})]);
    const value=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links WHERE token=?').get(token).destination_json);
    assert.equal(value.origin.lat,41.2);assert.equal(value.destination.lat,41.1);
    assert.equal(t.calls.filter(x=>x.method==='editMessageText').length,edits+1);
  }finally{t.restore()}
});

test('help preserves an actor pending point and complete routes expose the sharing action',async()=>{
  const t=fixture();try{
    await t.group('',{text:undefined,location:PIN});
    await clickGroup(t,actionData(t,'put_o'));
    await clickGroup(t,actionData(t,'ask_d'));
    await t.group('/help@YOL1_BOT');
    const context=t.db.prepare('SELECT slot FROM group_route_context WHERE chat_id=? AND thread_id=0 AND user_id=?').get(CHAT,USER);
    assert.equal(context.slot,'d');
    await t.group('https://yandex.ru/maps/?pt=69.8,41.8');
    const route=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json);
    assert.equal(route.origin.lat,PIN.latitude);assert.equal(route.destination.lat,41.8);
    assert.ok(buttons(lastCard(t)).some(b=>/^g:share:/.test(b.callback_data||'')));
    assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,0);
  }finally{t.restore()}
});

test('slow short-link resolution cannot burst a new post immediately after another group response',async()=>{
  const t=fixture();try{
    let resolveHead, headStarted;
    const started=new Promise(resolve=>headStarted=resolve);
    t.mockExternal(async()=>{headStarted();return new Promise(resolve=>resolveHead=resolve)});
    const slow=t.group('https://maps.app.goo.gl/slowexample');
    await started;
    await t.group('',{text:undefined,location:PIN});
    assert.equal(messages(t).length,1);
    resolveHead(new Response(null,{status:302,headers:{Location:'https://www.google.com/maps/?q=41.5,69.5'}}));
    assert.equal((await slow).status,200);
    assert.equal(messages(t).length,1);
  }finally{t.restore()}
});

const CHAT = -1009876543210;
const USER = 7000000001;
const PIN = {latitude:41.3111, longitude:69.2797};
const source = name => readFileSync(new URL('../'+name, import.meta.url),'utf8');

function fixture({geolith=false,geoapify=false}={}) {
  const db = new DatabaseSync(':memory:');
  db.exec(source('schema.sql'));
  db.exec(source('schema_groups.sql'));
  // Existing production analytics are independent of the new group state.
  db.exec(`CREATE TABLE IF NOT EXISTS acquisition_users(user_id INTEGER PRIMARY KEY,source TEXT,first_seen INTEGER,first_route_at INTEGER);
    CREATE TABLE IF NOT EXISTS analytics_daily(day TEXT,event TEXT,source TEXT,language TEXT,total INTEGER,PRIMARY KEY(day,event,source,language));`);
  const sql=[];
  let sqlFailure=null;
  const DB={prepare(query) {
    sql.push(query);
    const call = args => ({
      async first() {return db.prepare(query).get(...args)??null},
      async all() {return {results:db.prepare(query).all(...args)}},
      async run() {
        if(sqlFailure?.test(query)){sqlFailure=null;throw new Error('Simulated D1 failure before Telegram send')}
        const r=db.prepare(query).run(...args);return {success:true,meta:{changes:Number(r.changes)}}
      }
    });
    return {...call([]),bind(...args){return call(args)}};
  }};
  const env={BOT_TOKEN:'OFFLINE_TEST',WEBHOOK_SECRET:'offline_secret',BOT_USERNAME:'YOL1_BOT',DB,
    ...(geolith?{GEOLITH_API_KEY:'GEOLITH_TEST'}:{}),...(geoapify?{GEOAPIFY_API_KEY:'GEOAPIFY_TEST'}:{})};
  const calls=[], network=[],geocoderCalls=[];
  const originalFetch=globalThis.fetch, originalNow=Date.now;
  let now=Date.UTC(2026,9,29,8), updateId=1, messageId=1, telegramError=null, externalFetch=null,geocoderMock=null;
  Date.now=()=>now;
  globalThis.fetch=async(url, options={})=>{
    url=String(url); network.push(url);
    if(url.startsWith('https://api.geolith.app/v1/reverse')||url.startsWith('https://api.geoapify.com/v1/geocode/reverse')){
      const u=new URL(url), provider=u.hostname==='api.geolith.app'?'geolith':'geoapify';
      const lat=Number(u.searchParams.get(provider==='geolith'?'point.lat':'lat')),
        lon=Number(u.searchParams.get(provider==='geolith'?'point.lon':'lon')),lang=u.searchParams.get('lang');
      const request={provider,lat,lon,lang};geocoderCalls.push(request);
      if(provider==='geolith') assert.equal(options.headers.Authorization,'Bearer GEOLITH_TEST');
      else assert.equal(u.searchParams.get('apiKey'),'GEOAPIFY_TEST');
      if(geocoderMock) return geocoderMock(request);
      const street=(lang==='uz'?'Manzil ':'Адрес ')+lat;
      return provider==='geolith'?Response.json({features:[{properties:{layer:'address',distance:0.001,street,housenumber:'7',locality:lang==='uz'?'Toshkent':'Ташкент'}}]}):
        Response.json({results:[{street,housenumber:'7',city:lang==='uz'?'Toshkent':'Ташкент'}]});
    }
    if(!url.startsWith('https://api.telegram.org/')&&externalFetch) return externalFetch(url,options);
    assert.ok(url.startsWith('https://api.telegram.org/'),'Unexpected external network request');
    const method=url.split('/').at(-1), payload=JSON.parse(options.body||'{}');
    calls.push({method,payload});
    if(telegramError && method===telegramError.method) return Response.json({ok:false,error_code:telegramError.code,description:telegramError.description},{status:telegramError.code});
    return Response.json({ok:true,result:method==='getMe'?{id:123,is_bot:true,username:'YOL1_BOT'}:{message_id:900,chat:{id:payload.chat_id,type:payload.chat_id<0?'supergroup':'private'}}});
  };
  const raw=async(body,{secret=env.WEBHOOK_SECRET,headers={}}={})=>worker.fetch(new Request('https://one-yol.example/telegram',{
    method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':secret,...headers},body
  }),env);
  const send=async(update,{advance=true}={})=>{
    if(advance) now+=5000;
    return raw(JSON.stringify({update_id:updateId++,...update}));
  };
  const groupMessage=(text='/route@YOL1_BOT',extra={})=>{
    const command=text.match(/^\/[\w]+(?:@[\w]+)?/)?.[0];
    return {message_id:messageId++,date:Math.floor(now/1000),chat:{id:CHAT,type:'supergroup'},
      from:{id:USER,is_bot:false,language_code:'ru'},text,
      ...(command?{entities:[{type:'bot_command',offset:0,length:command.length}]}:{}),...extra};
  };
  const reply=(extra={})=>({message_id:800,date:Math.floor(now/1000),chat:{id:CHAT,type:'supergroup'},from:{id:900},location:PIN,...extra});
  const group=(text,extra={},opts)=>send({message:groupMessage(text,extra)},opts);
  const privateText=(text,id=USER)=>send({message:{message_id:messageId++,chat:{id,type:'private'},from:{id,is_bot:false,language_code:'ru'},text}});
  const seedPrivate=(id=USER)=>{
    db.prepare('INSERT INTO routes(user_id,o_lat,o_lon,d_lat,d_lon,updated_at) VALUES(?,?,?,?,?,?)').run(id,40.1,60.2,40.3,60.4,Math.floor(now/1000));
    db.prepare('INSERT INTO route_names(user_id,o_name,d_name,updated_at) VALUES(?,?,?,?)').run(id,'PRIVATE_ORIGIN','PRIVATE_DESTINATION',Math.floor(now/1000));
  };
  return {db,env,sql,calls,network,geocoderCalls,raw,send,group,groupMessage,reply,privateText,seedPrivate,
    advance:ms=>now+=ms,failTelegram:(method,code,description)=>telegramError={method,code,description},
    failSqlOnce:pattern=>sqlFailure=pattern,mockExternal:fn=>externalFetch=fn,mockGeocoder:fn=>geocoderMock=fn,
    restore(){globalThis.fetch=originalFetch;Date.now=originalNow;db.close()}};
}

const buttons=payload=>payload.reply_markup?.inline_keyboard?.flat()||[];
const messages=t=>t.calls.filter(c=>c.method==='sendMessage');
const lastMessage=t=>messages(t).at(-1)?.payload;
const cards=t=>t.calls.filter(c=>c.method==='sendMessage'||c.method==='editMessageText');
const lastCard=t=>cards(t).at(-1)?.payload;
const goTo=payload=>buttons(payload).find(b=>b.url?.includes('appmetrica.yandex.com/route')&&new URL(b.url).searchParams.has('end-lat'));
const goFrom=payload=>buttons(payload).find(b=>b.url?.includes('appmetrica.yandex.com/route')&&new URL(b.url).searchParams.has('start-lat')&&!new URL(b.url).searchParams.has('end-lat'));
const actionData=(t,action)=>{
  const data=buttons(lastCard(t)).find(b=>/^g:[a-z_]+:[a-f0-9]{32}$/.test(b.callback_data||''))?.callback_data;
  assert.ok(data,'A group route card must expose actions bound to its token');
  return `g:${action}:${data.split(':').at(-1)}`;
};
const clickGroup=(t,data,{user=USER,message:override={},inline=false}={})=>{
  const card=lastCard(t);
  const token=data.split(':').at(-1);
  // Telegram edits preserve the original message's topic even though editMessageText
  // does not include message_thread_id in its request payload.
  const original=t.calls.findLast(c=>c.method==='sendMessage'&&c.payload.chat_id===card.chat_id&&
    buttons(c.payload).some(b=>b.callback_data?.endsWith(':'+token)))?.payload;
  const topic=card.message_thread_id??original?.message_thread_id;
  return t.send({callback_query:{id:'group-cb-'+t.calls.length,from:{id:user,is_bot:false,language_code:'ru'},data,
    ...(inline?{inline_message_id:'untrusted-inline'}:{message:{message_id:card.message_id||900,date:Math.floor(Date.now()/1000),
      chat:{id:card.chat_id,type:'supergroup'},from:{id:123,is_bot:true,username:'YOL1_BOT'},
      ...(topic?{message_thread_id:topic}:{}),text:card.text,reply_markup:card.reply_markup,...override}})}});
};
const handoff=t=>{
  const all=buttons(lastCard(t));
  const b=all.find(b=>b.url&&/^https:\/\/t\.me\/YOL1_BOT\?start=g_[a-f0-9]{32}_[a-f0-9]{8}$/.test(b.url));
  const share=all.find(b=>b.url?.startsWith('https://t.me/share/url?'));
  const link=b?.url||(share?new URL(share.url).searchParams.get('url'):null);
  assert.match(link||'',/^https:\/\/t\.me\/YOL1_BOT\?start=g_[a-f0-9]{32}_[a-f0-9]{8}$/,
    'An explicit full-route share must offer a versioned private handoff');
  return new URL(link).searchParams.get('start');
};
const routeToken=t=>{
  const all=buttons(lastCard(t));
  const data=all.find(b=>/^g:[a-z_]+:[a-f0-9]{32}$/.test(b.callback_data||''))?.callback_data;
  assert.ok(data,'Group card actions must carry an opaque route token');
  return data.split(':').at(-1);
};
const geolithReply=({lat,lang})=>Response.json({features:[{properties:{layer:'address',distance:.001,
  street:(lang==='uz'?'Manzil ':'Адрес ')+lat,housenumber:'7',locality:lang==='uz'?'Toshkent':'Ташкент'}}]});
function deferLabels(t,language){
  let started;
  const ready=new Promise(resolve=>started=resolve),pending=[];
  t.mockGeocoder(request=>{
    if(request.lang!==language)return geolithReply(request);
    return new Promise(resolve=>{pending.push(()=>resolve(geolithReply(request)));if(pending.length===2)started()});
  });
  return {ready,resume(){for(const resolve of pending)resolve()}};
}

test('group help/start/privacy explain group mode in RU and UZ, with no private route access',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    for(const command of ['/start','/help@YOL1_BOT','/privacy@YOL1_BOT']){
      const count=messages(t).length;
      assert.equal((await t.group(command)).status,200);
      assert.equal(messages(t).length,count+1);
      assert.equal(lastMessage(t).chat_id,CHAT);
      assert.doesNotMatch(lastMessage(t).text,/PRIVATE_/);
    }
    await t.group('/help@YOL1_BOT',{from:{id:USER+1,language_code:'uz'}});
    assert.match(lastMessage(t).text,/guruh|yo‘nalish|manzil/i);
    assert.ok(!t.sql.some(q=>/SELECT.*FROM routes\b|SELECT.*FROM route_names\b/i.test(q)));
  }finally{t.restore()}
});

test('ordinary group traffic and commands for other bots are silent',async()=>{
  const t=fixture();try{
    const cases=[['hello',{}],['@YOL1_BOT hello',{}],['Ташкент, Амира Темура, 5',{}],['https://example.com/?q=41.3111,69.2797',{}],['/route@OtherBot',{}],['/help@OtherBot',{}],['/unknown@YOL1_BOT',{}],['/route@YOL1_BOT',{from:{id:USER,is_bot:true}}],['/route@YOL1_BOT',{sender_chat:{id:CHAT,type:'supergroup'}}]];
    for(const [text,extra] of cases) assert.equal((await t.group(text,extra)).status,200);
    assert.equal(messages(t).length,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,0);
  }finally{t.restore()}
});

test('channel and edited updates cannot trigger a group route',async()=>{
  const t=fixture();try{
    const m=t.groupMessage('/route@YOL1_BOT',{reply_to_message:t.reply()});
    await t.send({channel_post:{...m,chat:{id:CHAT,type:'channel'}}});
    await t.send({edited_message:m});
    await t.group('/route@YOL1_BOT',{chat:{id:CHAT,type:'channel'},reply_to_message:t.reply()});
    assert.equal(messages(t).length,0);
  }finally{t.restore()}
});

test('reply location creates a destination-only route without touching any private route',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    assert.equal((await t.group('/route@YOL1_BOT',{reply_to_message:t.reply()})).status,200);
    const m=lastMessage(t), all=buttons(m);
    assert.equal(m.chat_id,CHAT);
    const go=goTo(m);
    assert.ok(go,'Yandex Go button missing');
    const url=new URL(go.url);
    assert.equal(Number(url.searchParams.get('end-lat')),PIN.latitude);
    assert.equal(Number(url.searchParams.get('end-lon')),PIN.longitude);
    assert.equal(url.searchParams.has('start-lat'),false);
    assert.ok(all.some(b=>b.url?.includes('/navigator?')));
    assert.ok(goFrom(m),'A point must also be available as somebody else\'s pickup');
    assert.ok(all.every(b=>typeof b.url==='string'||/^g:[a-z_]+:[a-f0-9]{32}$/.test(b.callback_data||'')));
    routeToken(t);
    assert.equal(t.db.prepare('SELECT o_lat,d_lat FROM routes WHERE user_id=?').get(USER).o_lat,40.1);
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM acquisition_users').get().n,0);
  }finally{t.restore()}
});

test('large negative chat IDs and forum thread IDs are preserved on every reply',async()=>{
  const t=fixture();try{
    const thread=234567;
    await t.group('/route@YOL1_BOT',{message_thread_id:thread,is_topic_message:true,
      reply_to_message:t.reply({message_thread_id:thread,is_topic_message:true})});
    assert.equal(lastMessage(t).chat_id,CHAT);
    assert.equal(lastMessage(t).message_thread_id,thread);
    const token=routeToken(t);
    const record=t.db.prepare('SELECT * FROM group_route_links WHERE token=?').get(token);
    assert.equal(record.chat_id,CHAT);
    assert.equal(record.thread_id,thread);
    assert.equal(record.user_id,USER);
  }finally{t.restore()}
});

test('basic groups work and a missing destination opens instructions without revealing private data',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    await t.group('/route@YOL1_BOT',{chat:{id:-123456789,type:'group'}});
    const m=lastMessage(t);
    assert.equal(m.chat_id,-123456789);
    assert.match(m.text,/route@YOL1_BOT|нет маршрута/i);
    assert.doesNotMatch(m.text,/PRIVATE_|40\.1|60\.2/);
    assert.ok(buttons(m).some(b=>/^g:ask_[od]:/.test(b.callback_data||'')));
    assert.ok(!buttons(m).some(b=>b.url?.startsWith('https://t.me/')));
    const rows=t.db.prepare('SELECT destination_json FROM group_route_links').all();
    assert.equal(rows.length,1);
    assert.equal(JSON.parse(rows[0].destination_json).kind,'empty');
  }finally{t.restore()}
});

test('venue labels are escaped and native venue pins remain authoritative',async()=>{
  const t=fixture();try{
    await t.group('/route@YOL1_BOT',{reply_to_message:t.reply({location:undefined,venue:{location:PIN,title:'<unsafe>& Park'}})});
    assert.doesNotMatch(lastMessage(t).text,/<unsafe>/);
    assert.match(lastMessage(t).text,/&lt;unsafe&gt;/);
    assert.equal(t.network.filter(u=>!u.startsWith('https://api.telegram.org/')).length,0);
  }finally{t.restore()}
});

test('replied map routes preserve both endpoints while explicit coordinate arguments remain single points',async()=>{
  const t=fixture();try{
    await t.group('/route@YOL1_BOT',{reply_to_message:t.reply({location:undefined,text:'https://www.google.com/maps/dir/?api=1&origin=40.1,60.2&destination=41.3111,69.2797'})});
    let go=goTo(lastMessage(t));
    assert.equal(Number(new URL(go.url).searchParams.get('end-lat')),PIN.latitude);
    assert.equal(Number(new URL(go.url).searchParams.get('start-lat')),40.1);
    assert.equal(Number(new URL(go.url).searchParams.get('start-lon')),60.2);
    await t.group('/route@YOL1_BOT 41.3111,69.2797');
    go=goTo(lastMessage(t));
    assert.ok(go);
  }finally{t.restore()}
});

test('foreign-chat and foreign-topic reply payloads are never used as a route',async()=>{
  const t=fixture();try{
    await t.group('/route@YOL1_BOT',{reply_to_message:t.reply({chat:{id:-111,type:'supergroup'}})});
    assert.ok(!buttons(lastMessage(t)).some(b=>b.url?.includes('appmetrica.yandex.com/route')));
    await t.group('/route@YOL1_BOT',{message_thread_id:99,reply_to_message:t.reply({message_thread_id:88})});
    assert.ok(!buttons(lastMessage(t)).some(b=>b.url?.includes('appmetrica.yandex.com/route')));
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,0);
  }finally{t.restore()}
});

test('invalid coordinates and unavailable replies lead to a useful fallback, without fabricated pins',async()=>{
  const t=fixture();try{
    for(const extra of [{reply_to_message:t.reply({location:{latitude:200,longitude:69}})},
      {external_reply:{chat:{id:-111},message_id:1}},
      {reply_to_message:t.reply({location:undefined,photo:[{}]})}]){
      assert.equal((await t.group('/route@YOL1_BOT',extra)).status,200);
      assert.ok(!buttons(lastMessage(t)).some(b=>b.url?.includes('appmetrica.yandex.com/route')));
    }
  }finally{t.restore()}
});

test('a plain address is offered as a map search, never silently geocoded',async()=>{
  const t=fixture();try{
    await t.group('/route@YOL1_BOT',{reply_to_message:t.reply({location:undefined,text:'Ташкент, улица Амира Темура, 5'})});
    const m=lastMessage(t), all=buttons(m);
    const search=all.find(b=>b.url?.includes('yandex.')&&new URL(b.url).searchParams.has('text'));
    assert.ok(search,'Text address needs an explicit search/point selection fallback');
    assert.equal(new URL(search.url).searchParams.get('text'),'Ташкент, улица Амира Темура, 5');
    assert.ok(!all.some(b=>b.url?.includes('appmetrica.yandex.com/route')));
    assert.ok(!all.some(b=>b.url?.includes('/navigator?')));
    assert.match(m.text,/точк|геолокац|координат/i);
    routeToken(t);
  }finally{t.restore()}
});

test('group isolation includes group, topic and actor; tokens do not reuse private shares',async()=>{
  const t=fixture();try{
    const tokens=[];
    for(const [chat,thread,user] of [[CHAT,10,USER],[CHAT-1,10,USER],[CHAT,11,USER],[CHAT,10,USER+1]]){
      await t.group('/route@YOL1_BOT',{chat:{id:chat,type:'supergroup'},message_thread_id:thread,from:{id:user,language_code:'ru'},
        reply_to_message:t.reply({chat:{id:chat,type:'supergroup'},message_thread_id:thread})});
      tokens.push(routeToken(t));
    }
    assert.equal(new Set(tokens).size,4);
    assert.equal(t.db.prepare('SELECT count(*) n FROM shared_routes').get().n,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,0);
  }finally{t.restore()}
});

test('an unshared point callback token cannot be used as a public private-chat handoff',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    await t.group('/route@YOL1_BOT',{reply_to_message:t.reply()});
    const token=routeToken(t),payload='g_'+token;
    const record=t.db.prepare('SELECT * FROM group_route_links WHERE token=?').get(token);
    assert.equal(record.expires_at-record.created_at,900);
    assert.equal(await readGroupLink(t.env,token),null);
    assert.equal((await t.privateText('/start '+payload)).status,200);
    const route=t.db.prepare('SELECT * FROM routes WHERE user_id=?').get(USER);
    assert.equal(route.o_lat,40.1);
    assert.equal(route.o_lon,60.2);
    assert.equal(route.d_lat,40.3);
    assert.equal(route.d_lon,60.4);
    assert.equal(lastMessage(t).chat_id,USER);
  }finally{t.restore()}
});

test('an unshared text address token cannot overwrite a saved private route',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    await t.group('/route@YOL1_BOT',{reply_to_message:t.reply({location:undefined,text:'Ташкент, улица Амира Темура, 5'})});
    const payload='g_'+routeToken(t);
    await t.privateText('/start '+payload);
    const route=t.db.prepare('SELECT o_lat,d_lat FROM routes WHERE user_id=?').get(USER);
    assert.equal(route.o_lat,40.1);
    assert.equal(route.d_lat,40.3);
  }finally{t.restore()}
});

test('expired, malformed and missing handoff links do not modify private routes',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    await clickGroup(t,actionData(t,'share'));
    const payload=handoff(t);
    t.advance(901000);
    for(const p of [payload,'g_invalid','g_'+'a'.repeat(32)]){
      assert.equal((await t.privateText('/start '+p)).status,200);
      assert.equal(t.db.prepare('SELECT o_lat FROM routes WHERE user_id=?').get(USER).o_lat,40.1);
    }
  }finally{t.restore()}
});

test('callbacks from group, inaccessible or inline messages are acknowledged without mutations',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    const variants=[{message:{message_id:1,chat:{id:CHAT,type:'supergroup'}}},
      {message:{message_id:1,date:0,chat:{id:CHAT,type:'supergroup'}}},
      {inline_message_id:'inline'}];
    for(const [i,extra] of variants.entries()){
      assert.equal((await t.send({callback_query:{id:'cb'+i,from:{id:USER,language_code:'ru'},data:'reset:confirm',...extra}})).status,200);
    }
    assert.equal(t.calls.filter(c=>c.method==='answerCallbackQuery').length,3);
    assert.equal(messages(t).length,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,1);
    assert.ok(!t.sql.some(q=>/SELECT.*FROM routes\b/i.test(q)));
  }finally{t.restore()}
});

test('unknown private callbacks are acknowledged before private route access',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    await t.send({callback_query:{id:'unknown',from:{id:USER},message:{message_id:1,chat:{id:USER,type:'private'}},data:'not:a:real:action'}});
    assert.equal(t.calls.filter(c=>c.method==='answerCallbackQuery').length,1);
    assert.equal(messages(t).length,0);
    assert.ok(!t.sql.some(q=>/SELECT.*FROM routes\b/i.test(q)));
  }finally{t.restore()}
});

test('same group message cannot generate two responses, including concurrent webhook attempts',async()=>{
  const t=fixture();try{
    const m=t.groupMessage('/route@YOL1_BOT',{reply_to_message:t.reply()});
    const responses=await Promise.all([t.send({message:m}),t.send({message:m})]);
    assert.ok(responses.every(r=>r.status===200));
    assert.equal(messages(t).length,1);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,1);
  }finally{t.restore()}
});

test('an overlapping delivery of the same private update swaps the route exactly once', {timeout:5000}, async () => {
  const t=fixture();
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  let first;
  try {
    t.seedPrivate();
    const original=globalThis.fetch;
    let pauseAcknowledgement=true;
    globalThis.fetch=async(url,options)=>{
      if(pauseAcknowledgement && String(url).endsWith('/answerCallbackQuery')){
        pauseAcknowledgement=false;
        entered.resolve();
        await release.promise;
      }
      return original(url,options);
    };
    const update=JSON.stringify({update_id:1234,callback_query:{id:'private-retry',data:'swap',
      from:{id:USER,is_bot:false,language_code:'ru'},
      message:{message_id:1,date:Math.floor(Date.now()/1000),chat:{id:USER,type:'private'}}}});
    first=t.raw(update);
    await entered.promise;
    const concurrent=await t.raw(update);
    release.resolve();
    assert.equal((await first).status,200);
    assert.equal(concurrent.status,503);
    assert.equal((await t.raw(update)).status,200);
    assert.equal(t.calls.filter(call=>call.method==='answerCallbackQuery').length,1);
    const route=t.db.prepare('SELECT o_lat,d_lat FROM routes WHERE user_id=?').get(USER);
    assert.deepEqual({...route},{o_lat:40.3,d_lat:40.1});
  } finally {
    release.resolve();
    if(first) await first;
    t.restore();
  }
});

test('a failed private update can retry, and an abandoned claim can expire', async () => {
  const t=fixture();
  try {
    const update=update_id=>JSON.stringify({update_id,message:{message_id:1,text:'/help',
      chat:{id:USER,type:'private'},from:{id:USER,is_bot:false,language_code:'ru'}}});
    t.failTelegram('sendMessage',503,'Mock retryable failure');
    assert.equal((await t.raw(update(1235))).status,500);
    assert.equal(t.db.prepare('SELECT count(*) n FROM processed_updates WHERE update_id=1235').get().n,0);
    t.failTelegram(null,0,'');
    assert.equal((await t.raw(update(1235))).status,200);

    const timestamp=Math.floor(Date.now()/1000);
    t.db.prepare('INSERT INTO processed_updates(update_id,created_at) VALUES(?,?)').run(1236,-(timestamp+1));
    assert.equal((await t.raw(update(1236))).status,503);
    t.advance(2000);
    assert.equal((await t.raw(update(1236))).status,200);
    assert.ok(t.db.prepare('SELECT created_at FROM processed_updates WHERE update_id=1236').get().created_at > 0);
  } finally { t.restore(); }
});

test('nightly cleanup keeps active update claims and recent receipts', async () => {
  const t=fixture();
  try {
    const timestamp=Math.floor(Date.now()/1000);
    const insert=t.db.prepare('INSERT INTO processed_updates(update_id,created_at) VALUES(?,?)');
    insert.run(1,-(timestamp+60));
    insert.run(2,-(timestamp-1));
    insert.run(3,timestamp-60);
    insert.run(4,timestamp-15*86400);
    let cleanup;
    await worker.scheduled({cron:'0 3 * * *'},t.env,{waitUntil(promise){cleanup=promise;}});
    await cleanup;
    assert.deepEqual(t.db.prepare('SELECT update_id FROM processed_updates ORDER BY update_id').all().map(row=>row.update_id),[1,3]);
  } finally { t.restore(); }
});

test('per-group throttling suppresses bursts but another group remains independent',async()=>{
  const t=fixture();try{
    await t.group('/help@YOL1_BOT');
    await t.group('/help@YOL1_BOT',{}, {advance:false});
    assert.equal(messages(t).length,1);
    await t.group('/help@YOL1_BOT',{chat:{id:CHAT-1,type:'supergroup'}},{advance:false});
    assert.equal(messages(t).length,2);
    t.advance(2100);
    await t.group('/help@YOL1_BOT',{}, {advance:false});
    assert.equal(messages(t).length,2,'Group limit must remain active after two seconds');
    t.advance(2000);
    await t.group('/help@YOL1_BOT',{}, {advance:false});
    assert.equal(messages(t).length,3);
  }finally{t.restore()}
});

test('permanent Telegram errors are acknowledged instead of repeatedly redelivering group updates',async()=>{
  const t=fixture();try{
    t.failTelegram('sendMessage',403,'Forbidden: bot was kicked from the supergroup chat');
    assert.equal((await t.group('/help@YOL1_BOT')).status,200);
    assert.equal(messages(t).length,1);
  }finally{t.restore()}
});

test('webhook validates its secret and actual payload size, without trusting Content-Length',async()=>{
  const t=fixture();try{
    assert.equal((await t.raw('{}',{secret:'wrong'})).status,403);
    assert.equal((await t.raw(JSON.stringify({update_id:999,padding:'я'.repeat(40000)}))).status,413);
    assert.equal((await t.raw('{')).status,400);
    assert.equal((await t.raw('null')).status,400);
    assert.equal(messages(t).length,0);
  }finally{t.restore()}
});

test('private delete removes own group records while revoke disables only own capabilities and preserves routes',async()=>{
  for(const command of ['/delete','/revoke']){
    const t=fixture();try{
      t.seedPrivate();
      const timestamp=Math.floor(Date.now()/1000), destination=JSON.stringify({kind:'point',point:{lat:41.1,lon:69.1},name:''});
      const insert=t.db.prepare('INSERT INTO group_route_links(token,chat_id,thread_id,user_id,destination_json,created_at,expires_at) VALUES(?,?,?,?,?,?,?)');
      insert.run('a'.repeat(32),CHAT,0,USER,destination,timestamp,timestamp+900);
      insert.run('b'.repeat(32),CHAT,0,USER+1,destination,timestamp,timestamp+900);
      assert.equal((await t.privateText(command)).status,200);
      assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links WHERE user_id=?').get(USER).n,command==='/delete'?0:1,command);
      assert.equal(await readGroupLink(t.env,'a'.repeat(32)),null);
      assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links WHERE user_id=?').get(USER+1).n,1,command);
      assert.ok(await readGroupLink(t.env,'b'.repeat(32)),'Another actor\'s legacy capability must remain valid');
      assert.equal(t.db.prepare('SELECT count(*) n FROM routes WHERE user_id=?').get(USER).n,command==='/delete'?0:1);
    }finally{t.restore()}
  }
});

test('the 15 minute cron expires group links and command receipts without private cleanup',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    t.db.prepare('UPDATE routes SET updated_at=0').run();
    const timestamp=Math.floor(Date.now()/1000), destination=JSON.stringify({kind:'point',point:{lat:41.1,lon:69.1},name:''});
    const insert=t.db.prepare('INSERT INTO group_route_links(token,chat_id,thread_id,user_id,destination_json,created_at,expires_at) VALUES(?,?,?,?,?,?,?)');
    insert.run('a'.repeat(32),CHAT,0,USER,destination,timestamp-1000,timestamp-1);
    insert.run('b'.repeat(32),CHAT,0,USER,destination,timestamp,timestamp+900);
    t.db.prepare('INSERT INTO group_command_limits(scope,next_at) VALUES(?,?)').run('expired',timestamp-1);
    t.db.prepare('INSERT INTO group_command_limits(scope,next_at) VALUES(?,?)').run('active',timestamp+100);
    const promises=[];
    await worker.scheduled({cron:'*/15 * * * *'},t.env,{waitUntil:p=>promises.push(p)});
    await Promise.all(promises);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,1);
    assert.equal(t.db.prepare('SELECT token FROM group_route_links').get().token,'b'.repeat(32));
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_command_limits').get().n,1);
    assert.equal(t.db.prepare('SELECT scope FROM group_command_limits').get().scope,'active');
    assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,1);
    assert.ok(t.sql.every(q=>!/DELETE FROM (?:routes|shared_routes|route_names|acquisition_users|analytics_daily)\b/i.test(q)));
  }finally{t.restore()}
});

test('a pre-send D1 failure releases the group claim so the same update can safely retry',async()=>{
  const t=fixture();try{
    const message=t.groupMessage('/route@YOL1_BOT',{reply_to_message:t.reply()});
    const body=JSON.stringify({update_id:789,message});
    t.failSqlOnce(/INSERT\s+INTO\s+group_route_links/i);
    assert.equal((await t.raw(body)).status,500);
    assert.equal(messages(t).length,0);
    assert.equal((await t.raw(body)).status,200);
    assert.equal(messages(t).length,1);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,1);
  }finally{t.restore()}
});

test('malformed text fields do not cause retry loops for private messages or replied group content',async()=>{
  const t=fixture();try{
    assert.notEqual((await t.privateText({unexpected:'object'})).status,500);
    assert.notEqual((await t.group('/route@YOL1_BOT',{reply_to_message:t.reply({location:undefined,text:{unexpected:'object'}})})).status,500);
    assert.ok(!buttons(lastMessage(t)||{}).some(b=>b.url?.includes('appmetrica.yandex.com/route')));
  }finally{t.restore()}
});

test('Telegram 429 for a group response is acknowledged without a webhook repost',async()=>{
  const t=fixture();try{
    t.failTelegram('sendMessage',429,'Too Many Requests: retry after 30');
    const body=JSON.stringify({update_id:456,message:t.groupMessage('/help@YOL1_BOT')});
    assert.equal((await t.raw(body)).status,200);
    assert.equal((await t.raw(body)).status,200);
    assert.equal(messages(t).length,1);
  }finally{t.restore()}
});

test('a replied text_link selects its explicit pin instead of geocoding the visible label',async()=>{
  const t=fixture();try{
    await t.group('/route@YOL1_BOT',{reply_to_message:t.reply({location:undefined,text:'Офис',entities:[{type:'text_link',offset:0,length:4,url:'https://maps.google.com/?q=41.3111,69.2797'}]})});
    const go=goTo(lastMessage(t));
    assert.ok(go);
    assert.equal(Number(new URL(go.url).searchParams.get('end-lat')),PIN.latitude);
    assert.equal(Number(new URL(go.url).searchParams.get('end-lon')),PIN.longitude);
  }finally{t.restore()}
});

test('a map short link redirect cannot make a request to an untrusted destination',async()=>{
  const t=fixture();try{
    const external=[];
    t.mockExternal((url)=>{
      external.push(url);
      assert.equal(url,'https://maps.app.goo.gl/example');
      return new Response(null,{status:302,headers:{Location:'http://127.0.0.1/private'}});
    });
    assert.equal((await t.group('/route@YOL1_BOT',{reply_to_message:t.reply({location:undefined,text:'https://maps.app.goo.gl/example'})})).status,200);
    assert.deepEqual(external,['https://maps.app.goo.gl/example']);
    assert.ok(!buttons(lastMessage(t)).some(b=>b.url?.includes('appmetrica.yandex.com/route')));
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,0);
  }finally{t.restore()}
});

test('native locations automatically open destination cards in basic groups and Uzbek forum topics',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    const before=t.db.prepare('SELECT * FROM routes WHERE user_id=?').get(USER);
    for(const [chatType,lang,thread] of [['group','ru',undefined],['supergroup','uz',54321]]){
      const count=messages(t).length;
      assert.equal((await t.group('',{text:undefined,chat:{id:CHAT,type:chatType},from:{id:USER,language_code:lang},
        ...(thread?{message_thread_id:thread,is_topic_message:true}:{}),location:PIN})).status,200);
      assert.equal(messages(t).length,count+1);
      const m=lastMessage(t), all=buttons(m);
      assert.equal(m.chat_id,CHAT);
      assert.equal(m.message_thread_id,thread);
      if(lang==='uz') assert.match(m.text,/Lokatsiya olindi/);
      else assert.match(m.text,/Локация получена/);
      const go=goTo(m);
      assert.ok(go);
      const url=new URL(go.url);
      assert.equal(Number(url.searchParams.get('end-lat')),PIN.latitude);
      assert.equal(Number(url.searchParams.get('end-lon')),PIN.longitude);
      assert.equal(url.searchParams.has('start-lat'),false);
      assert.equal(url.searchParams.get('lang'),lang);
      assert.ok(all.some(b=>b.url?.includes('/navigator?')));
      assert.ok(goFrom(m));
      assert.ok(all.every(b=>typeof b.url==='string'||/^g:[a-z_]+:[a-f0-9]{32}$/.test(b.callback_data||'')));
      const record=t.db.prepare('SELECT * FROM group_route_links WHERE token=?').get(routeToken(t));
      assert.equal(record.thread_id,thread||0);
      assert.equal(record.user_id,USER);
      assert.equal(record.expires_at-record.created_at,900);
      assert.equal(JSON.parse(record.destination_json).point.lat,PIN.latitude);
    }
    assert.deepEqual(t.db.prepare('SELECT * FROM routes WHERE user_id=?').get(USER),before);
    assert.ok(!t.sql.some(q=>/(?:SELECT.+FROM|INSERT INTO|UPDATE|DELETE FROM)\s+(?:routes|route_names|shared_routes|acquisition_users|analytics_daily)\b/i.test(q)));
    assert.ok(!t.sql.some(q=>/(?:INSERT INTO|UPDATE|DELETE FROM)\s+address_cache\b/i.test(q)));
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM acquisition_users').get().n,0);
  }finally{t.restore()}
});

test('forwarded native locations use the current group sender and need no command',async()=>{
  const t=fixture();try{
    await t.group('',{text:undefined,location:PIN,forward_origin:{type:'user',date:1700000000,sender_user:{id:12345,is_bot:false,first_name:'Original'}}});
    const m=lastMessage(t);
    assert.ok(m);
    const record=t.db.prepare('SELECT * FROM group_route_links WHERE token=?').get(routeToken(t));
    assert.equal(record.user_id,USER);
    assert.equal(record.chat_id,CHAT);
    assert.equal(JSON.parse(record.destination_json).point.lon,PIN.longitude);
    assert.doesNotMatch(m.text,/Original/);
  }finally{t.restore()}
});

test('automatic venues keep their native pin and escape the venue label',async()=>{
  const t=fixture();try{
    await t.group('',{text:undefined,venue:{location:PIN,title:'<b>Park</b> & Square',address:'Untrusted address'}});
    const m=lastMessage(t),all=buttons(m);
    assert.match(m.text,/&lt;b&gt;Park&lt;\/b&gt; &amp; Square/);
    assert.doesNotMatch(m.text,/<b>Park<\/b>/);
    const go=goTo(m);
    assert.equal(Number(new URL(go.url).searchParams.get('end-lat')),PIN.latitude);
    assert.equal(t.network.filter(u=>!u.startsWith('https://api.telegram.org/')).length,0);
  }finally{t.restore()}
});

test('automatic location handling rejects invalid or nonnumeric coordinates and untrusted senders silently',async()=>{
  const t=fixture();try{
    for(const location of [{latitude:91,longitude:69},{latitude:41,longitude:-181},{latitude:true,longitude:69},
      {latitude:41,longitude:false},{latitude:'41.3111',longitude:69},{latitude:41,longitude:'69.2797'},
      {latitude:null,longitude:69},{latitude:41},'location',{latitude:[],longitude:69}]){
      assert.equal((await t.group('',{text:undefined,location})).status,200);
    }
    for(const extra of [{from:{id:USER,is_bot:true}}, {sender_chat:{id:CHAT,type:'supergroup'}}, {chat:{id:CHAT,type:'channel'}}]){
      assert.equal((await t.group('',{text:undefined,location:PIN,...extra})).status,200);
    }
    assert.equal(messages(t).length,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,0);
  }finally{t.restore()}
});

test('repeated and concurrent delivery of the same native location creates one card and one handoff',async()=>{
  const t=fixture();try{
    const message=t.groupMessage('',{text:undefined,location:PIN});
    const responses=await Promise.all([t.send({message}),t.send({message})]);
    assert.ok(responses.every(r=>r.status===200));
    await t.send({message});
    assert.equal(messages(t).length,1);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,1);
  }finally{t.restore()}
});

test('an unconfirmed second-point post neither edits the previous card nor automatically retries',async()=>{
  for(const code of [403,500]){
    const t=fixture();try{
      await t.group('',{text:undefined,location:PIN});await clickGroup(t,actionData(t,'put_o'));
      const previous=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json);
      t.failTelegram('sendMessage',code,'Simulated uncertain send');
      const message=t.groupMessage('',{text:undefined,location:{latitude:41.4,longitude:69.4}}),before=t.calls.length;
      assert.equal((await t.send({message})).status,200);
      const visible=t.calls.slice(before).filter(c=>['sendMessage','editMessageText'].includes(c.method));
      assert.equal(visible.length,1);assert.equal(visible[0].method,'sendMessage');
      const current=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json);
      assert.equal(current.message_id,previous.message_id,'A failed send must not bind a new card');
      assert.equal(current.destination.lat,41.4);
      const count=t.calls.length;t.advance(20000);await t.send({message});
      assert.equal(t.calls.length,count,'An uncertain delivery must not cause a duplicate post');
    }finally{t.restore()}
  }
});

test('an initial live location creates a card while subsequent edited locations stay silent',async()=>{
  const t=fixture();try{
    const message=t.groupMessage('',{text:undefined,location:{...PIN,live_period:900,heading:30}});
    await t.send({message});
    assert.equal(messages(t).length,1);
    for(let i=1;i<=3;i++){
      await t.send({edited_message:{...message,edit_date:Math.floor(Date.now()/1000),location:{...PIN,latitude:PIN.latitude+i/1000,live_period:900}}});
    }
    assert.equal(messages(t).length,1);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,1);
    const destination=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json);
    assert.equal(destination.point.lat,PIN.latitude);
  }finally{t.restore()}
});

test('automatic location bursts share the group cooldown while other groups remain independent',async()=>{
  const t=fixture();try{
    await t.group('',{text:undefined,location:PIN});
    await t.group('',{text:undefined,location:PIN},{advance:false});
    assert.equal(messages(t).length,1);
    await t.group('',{text:undefined,location:PIN,chat:{id:CHAT-1,type:'group'}},{advance:false});
    assert.equal(messages(t).length,2);
    t.advance(2100);
    await t.group('',{text:undefined,location:PIN},{advance:false});
    assert.equal(messages(t).length,2);
    t.advance(2000);
    await t.group('',{text:undefined,location:PIN},{advance:false});
    assert.equal(messages(t).length,3);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,3);
  }finally{t.restore()}
});

test('plain Google and Yandex pin links plus explicit coordinates create automatic point cards',async()=>{
  const t=fixture();try{
    for(const text of ['https://maps.google.com/?q=41.3111,69.2797',
      'https://yandex.ru/maps/?pt=69.2797,41.3111&z=17','41.3111,69.2797']){
      const count=messages(t).length;
      assert.equal((await t.group(text)).status,200);
      assert.equal(messages(t).length,count+1,text);
      const m=lastMessage(t),destination=new URL(goTo(m).url),pickup=new URL(goFrom(m).url);
      assert.equal(Number(destination.searchParams.get('end-lat')),PIN.latitude);
      assert.equal(Number(destination.searchParams.get('end-lon')),PIN.longitude);
      assert.equal(Number(pickup.searchParams.get('start-lat')),PIN.latitude);
      assert.equal(Number(pickup.searchParams.get('start-lon')),PIN.longitude);
      assert.equal(pickup.searchParams.has('end-lat'),false);
    }
    assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,0);
  }finally{t.restore()}
});

test('automatic map processing follows only trusted short-link redirects',async()=>{
  const t=fixture();try{
    const external=[];
    t.mockExternal((url,options)=>{
      external.push({url,method:options.method});
      if(url==='https://maps.app.goo.gl/office') return new Response(null,{status:302,headers:{Location:'https://maps.google.com/?q=41.3111,69.2797'}});
      assert.equal(url,'https://maps.google.com/?q=41.3111,69.2797');
      return new Response(null,{status:200});
    });
    assert.equal((await t.group('https://maps.app.goo.gl/office')).status,200);
    const url=new URL(goTo(lastMessage(t)).url);
    assert.equal(Number(url.searchParams.get('end-lat')),PIN.latitude);
    assert.equal(Number(url.searchParams.get('end-lon')),PIN.longitude);
    assert.equal(external[0].url,'https://maps.app.goo.gl/office');
    assert.ok(external.every(x=>['https://maps.app.goo.gl/office','https://maps.google.com/?q=41.3111,69.2797'].includes(x.url)));
    assert.ok(external.length<=2);
  }finally{t.restore()}
});

test('hidden text links and caption links automatically retain their explicit map pin',async()=>{
  const t=fixture();try{
    for(const extra of [{text:'Офис',entities:[{type:'text_link',offset:0,length:4,url:'https://maps.google.com/?q=41.3111,69.2797'}]},
      {text:undefined,caption:'Joy',photo:[{file_id:'offline'}],caption_entities:[{type:'text_link',offset:0,length:3,url:'https://yandex.ru/maps/?pt=69.2797,41.3111'}]}]){
      const count=messages(t).length;
      assert.equal((await t.group('',extra)).status,200);
      assert.equal(messages(t).length,count+1);
      const url=new URL(goTo(lastMessage(t)).url);
      assert.equal(Number(url.searchParams.get('end-lat')),PIN.latitude);
      assert.equal(Number(url.searchParams.get('end-lon')),PIN.longitude);
    }
  }finally{t.restore()}
});

test('automatic full map routes retain both endpoints in Go, Navigator and explicit private handoff',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    for(const text of ['https://www.google.com/maps/dir/?api=1&origin=40.1,60.2&destination=41.3111,69.2797',
      'https://yandex.ru/maps/?rtext=40.1,60.2~41.3111,69.2797&rtt=auto']){
      assert.equal((await t.group(text)).status,200);
      const m=lastMessage(t),url=new URL(goTo(m).url);
      assert.equal(Number(url.searchParams.get('start-lat')),40.1);
      assert.equal(Number(url.searchParams.get('start-lon')),60.2);
      assert.equal(Number(url.searchParams.get('end-lat')),PIN.latitude);
      assert.equal(Number(url.searchParams.get('end-lon')),PIN.longitude);
      const nav=buttons(m).find(b=>b.url?.includes('/navigator?'));
      assert.ok(nav);
      const navUrl=new URL(nav.url);
      assert.equal(Number(navUrl.searchParams.get('lat_from')),40.1);
      assert.equal(Number(navUrl.searchParams.get('lon_from')),60.2);
      assert.equal(Number(navUrl.searchParams.get('lat_to')),PIN.latitude);
      assert.equal(Number(navUrl.searchParams.get('lon_to')),PIN.longitude);
      await clickGroup(t,actionData(t,'share'));
      assert.equal((await t.privateText('/start '+handoff(t))).status,200);
      const route=t.db.prepare('SELECT * FROM routes WHERE user_id=?').get(USER);
      assert.equal(route.o_lat,40.1);
      assert.equal(route.o_lon,60.2);
      assert.equal(route.d_lat,PIN.latitude);
      assert.equal(route.d_lon,PIN.longitude);
    }
  }finally{t.restore()}
});

test('arbitrary text, unknown URLs and foreign bot commands do not cause parsing fetches or posts',async()=>{
  const t=fixture();try{
    t.mockExternal(()=>{assert.fail('Unrelated group traffic must not trigger an external fetch')});
    for(const text of ['Встречаемся в офисе','https://example.org/maps?q=41.3111,69.2797',
      '/route@OtherBot https://maps.app.goo.gl/office','/other https://maps.app.goo.gl/office']){
      assert.equal((await t.group(text)).status,200);
    }
    assert.equal(messages(t).length,0);
    assert.equal(t.network.length,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,0);
  }finally{t.restore()}
});

test('explicit invalid map commands provide a fallback instead of fabricated pins',async()=>{
  const t=fixture();try{
    await t.group('/route@YOL1_BOT https://maps.google.com/maps/@41.3111,69.2797,15z');
    const m=lastMessage(t);
    assert.ok(m);
    assert.ok(!goTo(m));
    assert.ok(!goFrom(m));
    assert.ok(buttons(m).some(b=>b.url?.startsWith('https://t.me/YOL1_BOT'))||/геолокац|точк|ссылк/i.test(m.text));
  }finally{t.restore()}
});

test('a group user can assign a point, collect another point and swap without changing a private route',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    const before=t.db.prepare('SELECT * FROM routes WHERE user_id=?').get(USER);
    await t.group('',{text:undefined,location:PIN});
    assert.equal((await clickGroup(t,actionData(t,'put_d'))).status,200);
    assert.equal((await clickGroup(t,actionData(t,'ask_o'))).status,200);
    assert.equal((await t.group('40.1,60.2')).status,200);
    let url=new URL(goTo(lastCard(t)).url);
    assert.equal(Number(url.searchParams.get('start-lat')),40.1);
    assert.equal(Number(url.searchParams.get('start-lon')),60.2);
    assert.equal(Number(url.searchParams.get('end-lat')),PIN.latitude);
    assert.equal((await clickGroup(t,actionData(t,'swap'))).status,200);
    url=new URL(goTo(lastCard(t)).url);
    assert.equal(Number(url.searchParams.get('start-lat')),PIN.latitude);
    assert.equal(Number(url.searchParams.get('start-lon')),PIN.longitude);
    assert.equal(Number(url.searchParams.get('end-lat')),40.1);
    assert.equal(Number(url.searchParams.get('end-lon')),60.2);
    assert.deepEqual(t.db.prepare('SELECT * FROM routes WHERE user_id=?').get(USER),before);
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,0);
    assert.ok(!t.sql.some(q=>/(?:SELECT.+FROM|INSERT INTO|UPDATE|DELETE FROM)\s+(?:routes|route_names|shared_routes)\b/i.test(q)));
  }finally{t.restore()}
});

test('route command reads only the same actor\'s latest group and topic context',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    const cases=[{chat:CHAT,thread:10,user:USER,latitude:41.11},
      {chat:CHAT,thread:11,user:USER,latitude:41.22},
      {chat:CHAT,thread:10,user:USER+1,latitude:41.33},
      {chat:CHAT-1,thread:10,user:USER,latitude:41.44}];
    for(const c of cases){
      await t.group('',{text:undefined,chat:{id:c.chat,type:'supergroup'},message_thread_id:c.thread,
        from:{id:c.user,language_code:'ru'},location:{latitude:c.latitude,longitude:69.2}});
      await clickGroup(t,actionData(t,'put_d'),{user:c.user});
    }
    for(const c of cases){
      await t.group('/route@YOL1_BOT',{chat:{id:c.chat,type:'supergroup'},message_thread_id:c.thread,from:{id:c.user,language_code:'ru'}});
      assert.equal(Number(new URL(goTo(lastMessage(t)).url).searchParams.get('end-lat')),c.latitude);
    }
    assert.ok(!t.sql.some(q=>/SELECT.+FROM (?:routes|route_names)\b/i.test(q)));
    assert.equal(t.db.prepare('SELECT o_lat FROM routes WHERE user_id=?').get(USER).o_lat,40.1);
  }finally{t.restore()}
});

test('group actions reject a different actor, chat, topic, message, forwarded copy and inaccessible message',async()=>{
  const t=fixture();try{
    await t.group('',{text:undefined,message_thread_id:77,location:PIN});
    const data=actionData(t,'put_o'), before=t.db.prepare('SELECT * FROM group_route_context').all();
    const count=cards(t).length;
    const invalid=[{user:USER+1},{message:{chat:{id:CHAT-1,type:'supergroup'}}},
      {message:{message_thread_id:78}},{message:{message_id:901}},
      {message:{message_id:902,forward_origin:{type:'user',date:1700000000,sender_user:{id:USER}}}},
      {message:{date:0}},{inline:true}];
    for(const override of invalid) assert.equal((await clickGroup(t,data,override)).status,200);
    assert.equal(t.calls.filter(c=>c.method==='answerCallbackQuery').length,invalid.length);
    assert.equal(cards(t).length,count);
    assert.deepEqual(t.db.prepare('SELECT * FROM group_route_context').all(),before);
    assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,0);
  }finally{t.restore()}
});

test('expired group action tokens are acknowledged without changing or recreating route state',async()=>{
  const t=fixture();try{
    await t.group('',{text:undefined,location:PIN});
    const data=actionData(t,'put_o'), count=cards(t).length;
    t.advance(901000);
    assert.equal((await clickGroup(t,data)).status,200);
    assert.equal(t.calls.filter(c=>c.method==='answerCallbackQuery').length,1);
    assert.equal(cards(t).length,count);
    assert.ok(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n<=1);
  }finally{t.restore()}
});

test('group language controls affect only that user\'s group context, preserving private preferences',async()=>{
  const t=fixture();try{
    t.db.prepare('INSERT INTO user_languages(user_id,language,updated_at) VALUES(?,?,?)').run(USER,'ru',Math.floor(Date.now()/1000));
    await t.group('',{text:undefined,message_thread_id:10,location:PIN});
    await clickGroup(t,actionData(t,'put_d'));
    assert.equal((await clickGroup(t,actionData(t,'uz'))).status,200);
    assert.match(lastCard(t).text,/nuqta|yo‘nalish|manzil/i);
    assert.equal(new URL(goTo(lastCard(t)).url).searchParams.get('lang'),'uz');
    await t.group('/route@YOL1_BOT',{message_thread_id:10});
    assert.equal(new URL(goTo(lastMessage(t)).url).searchParams.get('lang'),'uz');
    await t.group('',{text:undefined,message_thread_id:11,location:PIN});
    assert.equal(new URL(goTo(lastMessage(t)).url).searchParams.get('lang'),'ru');
    assert.equal(t.db.prepare('SELECT language FROM user_languages WHERE user_id=?').get(USER).language,'ru');
    assert.equal(t.calls.filter(c=>c.method==='setMyCommands').length,0);
  }finally{t.restore()}
});

test('group reset clears only the owner\'s current topic and keeps the private route and other topic',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    await t.group('',{text:undefined,message_thread_id:10,location:PIN});
    await clickGroup(t,actionData(t,'put_d'));
    await t.group('',{text:undefined,message_thread_id:11,location:{latitude:41.22,longitude:69.2}});
    await clickGroup(t,actionData(t,'put_d'));
    await t.group('/reset@YOL1_BOT',{message_thread_id:10});
    assert.ok(!goTo(lastMessage(t)));
    assert.equal(JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links WHERE token=(SELECT token FROM group_route_context WHERE chat_id=? AND thread_id=10 AND user_id=?)').get(CHAT,USER).destination_json).kind,'empty');
    await t.group('/route@YOL1_BOT',{message_thread_id:11});
    assert.equal(Number(new URL(goTo(lastMessage(t)).url).searchParams.get('end-lat')),41.22);
    await t.group('/route@YOL1_BOT',{message_thread_id:10});
    assert.ok(!goTo(lastMessage(t)));
    assert.equal(t.db.prepare('SELECT o_lat FROM routes WHERE user_id=?').get(USER).o_lat,40.1);
  }finally{t.restore()}
});

test('a pending point request is isolated from other actors and topics',async()=>{
  const t=fixture();try{
    await t.group('',{text:undefined,message_thread_id:10,location:PIN});
    await clickGroup(t,actionData(t,'put_d'));
    await clickGroup(t,actionData(t,'ask_o'));
    await t.group('40.1,60.2',{message_thread_id:10,from:{id:USER+1,language_code:'ru'}});
    await t.group('40.3,60.4',{message_thread_id:11});
    await t.group('/route@YOL1_BOT',{message_thread_id:10});
    const url=new URL(goTo(lastMessage(t)).url);
    assert.equal(Number(url.searchParams.get('end-lat')),PIN.latitude);
    assert.equal(url.searchParams.has('start-lat'),false);
    assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,0);
  }finally{t.restore()}
});

test('group share, language and sources commands operate on group state without private menu changes',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    await t.group('/share@YOL1_BOT');
    const share=buttons(lastMessage(t)).find(b=>b.url?.startsWith('https://t.me/share/url?'));
    assert.ok(share);
    assert.match(new URL(share.url).searchParams.get('url'),/^https:\/\/t\.me\/YOL1_BOT\?start=g_[a-f0-9]{32}_[a-f0-9]{8}$/);
    await t.group('/lang@YOL1_BOT');
    assert.ok(buttons(lastMessage(t)).some(b=>/^g:(?:ru|uz):/.test(b.callback_data||'')));
    await t.group('/sources@YOL1_BOT');
    assert.ok(lastMessage(t));
    assert.doesNotMatch(lastMessage(t).text,/PRIVATE_ORIGIN|PRIVATE_DESTINATION/);
    assert.equal(t.calls.filter(c=>c.method==='setMyCommands').length,0);
    assert.ok(!t.sql.some(q=>/(?:SELECT.+FROM|INSERT INTO|UPDATE|DELETE FROM)\s+(?:routes|route_names|shared_routes|user_languages)\b/i.test(q)&&!/SELECT language FROM user_languages/.test(q)));
    assert.equal(t.db.prepare('SELECT o_lat FROM routes WHERE user_id=?').get(USER).o_lat,40.1);
  }finally{t.restore()}
});

test('group revoke invalidates only current actor and topic capabilities while retaining all route state',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    const timestamp=Math.floor(Date.now()/1000);
    t.db.prepare('INSERT INTO shared_routes(token,owner_id,o_lat,o_lon,d_lat,d_lon,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)')
      .run('f'.repeat(32),USER,40.1,60.2,40.3,60.4,timestamp,timestamp+86400);
    const cases=[{chat:CHAT,thread:10,user:USER},{chat:CHAT,thread:11,user:USER},
      {chat:CHAT,thread:10,user:USER+1},{chat:CHAT-1,thread:10,user:USER}];
    const capabilities=[];
    for(const c of cases){
      await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2',
        {chat:{id:c.chat,type:'supergroup'},message_thread_id:c.thread,from:{id:c.user,language_code:'ru'}});
      await clickGroup(t,actionData(t,'share'),{user:c.user});
      capabilities.push(handoff(t).slice(2));
    }
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,4);
    await t.group('/revoke@YOL1_BOT',{message_thread_id:10});
    assert.equal(await readGroupLink(t.env,capabilities[0]),null);
    for(const capability of capabilities.slice(1))assert.ok(await readGroupLink(t.env,capability));
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,4);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_context').get().n,4);
    await t.group('/route@YOL1_BOT',{message_thread_id:10});
    assert.equal(Number(new URL(goTo(lastMessage(t)).url).searchParams.get('start-lat')),41.1);
    assert.equal(Number(new URL(goTo(lastMessage(t)).url).searchParams.get('end-lat')),41.2);
    assert.equal(t.db.prepare('SELECT count(*) n FROM shared_routes WHERE owner_id=?').get(USER).n,1);
    assert.equal(t.db.prepare('SELECT o_lat FROM routes WHERE user_id=?').get(USER).o_lat,40.1);
  }finally{t.restore()}
});

test('native group pins show geocoded addresses without changing coordinates or persisting a geocoder cache',async()=>{
  const t=fixture({geolith:true});try{
    t.seedPrivate();
    const before=t.db.prepare('SELECT * FROM routes WHERE user_id=?').get(USER);
    assert.equal((await t.group('',{text:undefined,location:PIN})).status,200);
    assert.match(lastMessage(t).text,/Адрес 41\.3111/);
    assert.deepEqual(t.geocoderCalls,[{provider:'geolith',lat:PIN.latitude,lon:PIN.longitude,lang:'ru'}]);
    const go=new URL(goTo(lastMessage(t)).url), nav=new URL(buttons(lastMessage(t)).find(b=>b.url?.includes('/navigator?')).url);
    assert.equal(Number(go.searchParams.get('end-lat')),PIN.latitude);
    assert.equal(Number(go.searchParams.get('end-lon')),PIN.longitude);
    assert.equal(Number(nav.searchParams.get('lat_to')),PIN.latitude);
    assert.equal(Number(nav.searchParams.get('lon_to')),PIN.longitude);
    const row=t.db.prepare('SELECT * FROM group_route_links WHERE token=?').get(routeToken(t)), value=JSON.parse(row.destination_json);
    assert.match(value.name,/Адрес 41\.3111/);
    assert.equal(row.expires_at-row.created_at,900);
    assert.deepEqual(t.db.prepare('SELECT * FROM routes WHERE user_id=?').get(USER),before);
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,0);
    assert.ok(!t.sql.some(q=>/(?:INSERT INTO|UPDATE|DELETE FROM)\s+(?:address_cache|routes|route_names|acquisition_users|analytics_daily)\b/i.test(q)));
  }finally{t.restore()}
});

test('group map links and full routes display readable labels for each original endpoint',async()=>{
  const t=fixture({geolith:true});try{
    await t.group('https://maps.google.com/?q=41.3111,69.2797');
    assert.match(lastMessage(t).text,/Адрес 41\.3111/);
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    const m=lastMessage(t),go=new URL(goTo(m).url);
    assert.match(m.text,/Адрес 41\.1,/);
    assert.match(m.text,/Адрес 41\.2,/);
    assert.equal(Number(go.searchParams.get('start-lat')),41.1);
    assert.equal(Number(go.searchParams.get('start-lon')),69.1);
    assert.equal(Number(go.searchParams.get('end-lat')),41.2);
    assert.equal(Number(go.searchParams.get('end-lon')),69.2);
    const row=t.db.prepare('SELECT * FROM group_route_links WHERE token=?').get(routeToken(t)),value=JSON.parse(row.destination_json);
    assert.match(value.originName,/Адрес 41\.1,/);assert.match(value.destinationName,/Адрес 41\.2,/);
    assert.equal(row.expires_at-row.created_at,900);
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,0);
    assert.ok(t.geocoderCalls.some(c=>c.lat===41.1&&c.lon===69.1));
    assert.ok(t.geocoderCalls.some(c=>c.lat===41.2&&c.lon===69.2));
  }finally{t.restore()}
});

test('the second group point reuses the first address in the same language', async () => {
  const t=fixture({geolith:true});
  try {
    await t.group('',{text:undefined,location:PIN});
    await clickGroup(t,actionData(t,'put_o'));
    await t.group('',{text:undefined,location:{latitude:41.4,longitude:69.4}});
    assert.deepEqual(t.geocoderCalls.map(call=>[call.lat,call.lon]),[[PIN.latitude,PIN.longitude],[41.4,69.4]]);
    const card=lastMessage(t);
    assert.match(card.text,/Адрес 41\.3111/);
    assert.match(card.text,/Адрес 41\.4/);
    const go=new URL(goTo(card).url);
    assert.equal(Number(go.searchParams.get('start-lat')),PIN.latitude);
    assert.equal(Number(go.searchParams.get('end-lat')),41.4);
  } finally { t.restore(); }
});

test('RU to UZ and back re-resolves generated labels for both group endpoints without extending retention',async()=>{
  const t=fixture({geolith:true});try{
    await t.group('https://yandex.ru/maps/?rtext=41.1,69.1~41.2,69.2');
    const token=routeToken(t),expires=t.db.prepare('SELECT expires_at FROM group_route_links WHERE token=?').get(token).expires_at;
    assert.equal((await clickGroup(t,actionData(t,'uz'))).status,200);
    assert.match(lastCard(t).text,/Manzil 41\.1,/);assert.match(lastCard(t).text,/Manzil 41\.2,/);
    assert.doesNotMatch(lastCard(t).text,/Адрес 41\.[12],/);
    assert.equal((await clickGroup(t,actionData(t,'ru'))).status,200);
    assert.match(lastCard(t).text,/Адрес 41\.1,/);assert.match(lastCard(t).text,/Адрес 41\.2,/);
    assert.doesNotMatch(lastCard(t).text,/Manzil 41\.[12],/);
    for(const lat of [41.1,41.2]){
      assert.ok(t.geocoderCalls.filter(c=>c.lat===lat&&c.lang==='ru').length>=2);
      assert.ok(t.geocoderCalls.some(c=>c.lat===lat&&c.lang==='uz'));
    }
    const go=new URL(goTo(lastCard(t)).url);
    assert.equal(Number(go.searchParams.get('start-lat')),41.1);assert.equal(Number(go.searchParams.get('end-lat')),41.2);
    assert.equal(t.db.prepare('SELECT expires_at FROM group_route_links WHERE token=?').get(token).expires_at,expires);
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM user_languages').get().n,0);
  }finally{t.restore()}
});

test('native venue names remain authoritative and switch script for Uzbek without external geocoding',async()=>{
  const t=fixture({geolith:true,geoapify:true});try{
    const title='Тошкент, Чимбайский район';
    await t.group('',{text:undefined,venue:{location:PIN,title}});
    assert.match(lastMessage(t).text,/Тошкент, Чимбайский район/);
    await clickGroup(t,actionData(t,'put_d'));
    await clickGroup(t,actionData(t,'uz'));
    assert.match(lastCard(t).text,/Toshkent, Chimboy tumani/);
    await clickGroup(t,actionData(t,'ru'));
    assert.match(lastCard(t).text,/Тошкент, Чимбайский район/);
    assert.equal(t.geocoderCalls.length,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,0);
    const go=new URL(goTo(lastCard(t)).url);
    assert.equal(Number(go.searchParams.get('end-lat')),PIN.latitude);
    assert.equal(Number(go.searchParams.get('end-lon')),PIN.longitude);
  }finally{t.restore()}
});

test('requesting a new group destination after a complete trip clears the old origin and its generated label',async()=>{
  const t=fixture({geolith:true});try{
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    const token=routeToken(t),expires=t.db.prepare('SELECT expires_at FROM group_route_links WHERE token=?').get(token).expires_at;
    await clickGroup(t,actionData(t,'ask_d'));
    assert.equal((await t.group('',{text:undefined,location:{latitude:41.3,longitude:69.3}})).status,200);
    const m=lastCard(t),go=new URL(goTo(m).url);
    assert.match(m.text,/Адрес 41\.3,/);
    assert.doesNotMatch(m.text,/Адрес 41\.[12],/);
    assert.equal(go.searchParams.has('start-lat'),false);assert.equal(Number(go.searchParams.get('end-lat')),41.3);
    assert.match(m.text,/Теперь отправьте.+«Откуда»/);
    const row=t.db.prepare('SELECT * FROM group_route_links WHERE token=?').get(token),value=JSON.parse(row.destination_json);
    assert.match(value.destinationName,/Адрес 41\.3,/);
    assert.equal(row.expires_at,expires);
    assert.ok(t.geocoderCalls.some(c=>c.lat===41.3&&c.lon===69.3));
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,0);
  }finally{t.restore()}
});

test('geocoder failures preserve group route buttons and Geoapify can still provide a fallback label',async()=>{
  const t=fixture({geolith:true,geoapify:true});try{
    t.mockGeocoder(()=>Response.json({error:'unavailable'},{status:503}));
    assert.equal((await t.group('',{text:undefined,location:PIN})).status,200);
    const m=lastMessage(t);
    assert.ok(goTo(m));assert.ok(goFrom(m));assert.ok(buttons(m).some(b=>b.url?.includes('/navigator?')));
    assert.doesNotMatch(m.text,/Адрес 41\.3111|Manzil 41\.3111|unavailable/);
    assert.deepEqual(t.geocoderCalls.map(c=>c.provider),['geolith','geoapify']);
    t.mockGeocoder(({provider,lat})=>provider==='geolith'?Response.json({error:'unavailable'},{status:503}):
      Response.json({results:[{street:'Резервный адрес '+lat,housenumber:'3',city:'Ташкент'}]}));
    assert.equal((await t.group('https://maps.google.com/?q=41.4,69.4')).status,200);
    assert.match(lastMessage(t).text,/Резервный адрес 41\.4/);
    assert.equal(Number(new URL(goTo(lastMessage(t)).url).searchParams.get('end-lat')),41.4);
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,0);
  }finally{t.restore()}
});

test('group labels reuse an existing geocoder cache entry read-only',async()=>{
  const t=fixture({geolith:true});try{
    const timestamp=Math.floor(Date.now()/1000),key=PIN.latitude.toFixed(5)+','+PIN.longitude.toFixed(5);
    t.db.prepare('INSERT INTO address_cache(point_key,name,source,updated_at) VALUES(?,?,?,?)').run(key,'Проверенный адрес из кэша','geolith_v2',timestamp);
    await t.group('',{text:undefined,location:PIN});
    assert.match(lastMessage(t).text,/Проверенный адрес из кэша/);
    assert.equal(t.geocoderCalls.length,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM address_cache').get().n,1);
    assert.equal(t.db.prepare('SELECT updated_at FROM address_cache WHERE point_key=?').get(key).updated_at,timestamp);
    assert.ok(!t.sql.some(q=>/(?:INSERT INTO|UPDATE|DELETE FROM)\s+address_cache\b/i.test(q)));
  }finally{t.restore()}
});

test('group Sources attributes configured address providers without exposing keys or private route names',async()=>{
  const t=fixture({geolith:true,geoapify:true});try{
    t.seedPrivate();
    assert.equal((await t.group('/sources@YOL1_BOT')).status,200);
    const text=lastMessage(t).text;
    assert.match(text,/OpenStreetMap contributors/);assert.match(text,/Overture Maps Foundation/);assert.match(text,/Powered by Geoapify/);
    assert.doesNotMatch(text,/GEOLITH_TEST|GEOAPIFY_TEST|PRIVATE_ORIGIN|PRIVATE_DESTINATION/);
    assert.equal(t.geocoderCalls.length,0);
  }finally{t.restore()}
});

test('explicit shares create immutable snapshots and a renewed nonce revokes the old capability',async()=>{
  const t=fixture();try{
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    const token=routeToken(t);
    assert.equal(await readGroupLink(t.env,token),null);
    t.advance(800000);
    await clickGroup(t,actionData(t,'share'));
    const first=handoff(t).slice(2),snapshot=await readGroupLink(t.env,first);
    assert.equal(snapshot.origin.lat,41.1);assert.equal(snapshot.destination.lat,41.2);
    assert.equal(await readGroupLink(t.env,token),null,'Callback token alone is never a published capability');
    assert.equal(await readGroupLink(t.env,token+'_00000000'),null);
    const expiry=t.db.prepare('SELECT expires_at FROM group_route_links WHERE token=?').get(token).expires_at;
    assert.equal(expiry-Math.floor(Date.now()/1000),900,'Share lifetime starts at explicit sharing');
    await clickGroup(t,actionData(t,'show'));await clickGroup(t,actionData(t,'swap'));
    assert.deepEqual(await readGroupLink(t.env,first),snapshot,'Editing the author\'s route cannot change an already shared route');
    await t.group('/share@YOL1_BOT');
    const second=handoff(t).slice(2);
    assert.notEqual(second,first);
    assert.equal(await readGroupLink(t.env,first),null);
    const revised=await readGroupLink(t.env,second);
    assert.equal(revised.origin.lat,41.2);assert.equal(revised.destination.lat,41.1);
    await clickGroup(t,actionData(t,'revoke'));
    assert.equal(await readGroupLink(t.env,second),null);
    const value=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links WHERE token=?').get(token).destination_json);
    assert.equal(value.origin.lat,41.2);assert.equal(value.destination.lat,41.1);
    await t.group('/route@YOL1_BOT');
    assert.equal(Number(new URL(goTo(lastMessage(t)).url).searchParams.get('start-lat')),41.2);
  }finally{t.restore()}
});

test('sharing a newer own context card invalidates its older share without deleting either route',async()=>{
  const t=fixture();try{
    const capabilities=[],tokens=[];
    for(const latitude of [41.1,41.3]){
      await t.group(`https://www.google.com/maps/dir/?api=1&origin=${latitude},69.1&destination=41.8,69.8`);
      tokens.push(routeToken(t));await clickGroup(t,actionData(t,'share'));capabilities.push(handoff(t).slice(2));
    }
    assert.notEqual(tokens[0],tokens[1]);
    assert.equal(await readGroupLink(t.env,capabilities[0]),null);
    assert.ok(await readGroupLink(t.env,capabilities[1]));
    for(const token of tokens)assert.equal(JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links WHERE token=?').get(token).destination_json).kind,'route');
    assert.equal(t.db.prepare('SELECT token FROM group_route_context WHERE chat_id=? AND thread_id=0 AND user_id=?').get(CHAT,USER).token,tokens[1]);
  }finally{t.restore()}
});

test('group reset confirmation preserves a live share until confirmed and never clears the private route',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    await clickGroup(t,actionData(t,'share'));const capability=handoff(t).slice(2);
    await clickGroup(t,actionData(t,'show'));await clickGroup(t,actionData(t,'reset'));
    assert.ok(await readGroupLink(t.env,capability));
    await clickGroup(t,actionData(t,'reset_confirm'));
    assert.equal(await readGroupLink(t.env,capability),null);
    assert.ok(!goTo(lastCard(t)));
    assert.equal(t.db.prepare('SELECT o_lat FROM routes WHERE user_id=?').get(USER).o_lat,40.1);
  }finally{t.restore()}
});

test('private reset preserves same-actor group state while delete removes all own groups and leaves other actors intact',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    const caps=[];
    for(const user of [USER,USER+1]){
      await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2',{from:{id:user,language_code:'ru'}});
      await clickGroup(t,actionData(t,'share'),{user});caps.push(handoff(t).slice(2));
    }
    await t.privateText('/reset');
    assert.equal(t.db.prepare('SELECT count(*) n FROM routes WHERE user_id=?').get(USER).n,0);
    assert.ok(await readGroupLink(t.env,caps[0]));assert.ok(await readGroupLink(t.env,caps[1]));
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_context').get().n,2);
    await t.privateText('/delete');
    assert.equal(await readGroupLink(t.env,caps[0]),null);assert.ok(await readGroupLink(t.env,caps[1]));
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links WHERE user_id=?').get(USER).n,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_context WHERE user_id=?').get(USER).n,0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links WHERE user_id=?').get(USER+1).n,1);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_context WHERE user_id=?').get(USER+1).n,1);
  }finally{t.restore()}
});

test('group geolocation chooser preserves forum topic and rejects nonowners and duplicate callbacks',async()=>{
  const t=fixture();try{
    t.seedPrivate();
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2',{message_thread_id:77});
    await clickGroup(t,actionData(t,'chooser'));
    const data=actionData(t,'map_o');
    await clickGroup(t,data,{user:USER+1});
    assert.equal(t.calls.filter(c=>c.method==='sendLocation').length,0);
    const callback={id:'same-group-map-selection',from:{id:USER,is_bot:false},data,
      message:{message_id:900,date:Math.floor(Date.now()/1000),chat:{id:CHAT,type:'supergroup'},message_thread_id:77}};
    await Promise.all([t.send({callback_query:callback}),t.send({callback_query:callback})]);
    const locations=t.calls.filter(c=>c.method==='sendLocation');
    assert.equal(locations.length,1);
    assert.equal(locations[0].payload.chat_id,CHAT);assert.equal(locations[0].payload.message_thread_id,77);
    assert.equal(locations[0].payload.latitude,41.1);assert.equal(locations[0].payload.longitude,69.1);
    assert.equal(t.db.prepare('SELECT o_lat FROM routes WHERE user_id=?').get(USER).o_lat,40.1);
  }finally{t.restore()}
});

test('a delayed label update cannot resurrect a capability revoked in the private chat',{timeout:5000},async()=>{
  const t=fixture({geolith:true});let gate;try{
    t.seedPrivate();
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2',{message_thread_id:55});
    const token=routeToken(t);await clickGroup(t,actionData(t,'share'));const capability=handoff(t).slice(2);
    assert.ok(await readGroupLink(t.env,capability));
    gate=deferLabels(t,'uz');
    const slow=clickGroup(t,actionData(t,'uz'));
    await gate.ready;
    await t.privateText('/revoke');
    assert.equal(await readGroupLink(t.env,capability),null);
    gate.resume();assert.equal((await slow).status,200);
    assert.equal(await readGroupLink(t.env,capability),null,'A stale geocoder completion must not undo revocation');
    const row=t.db.prepare('SELECT * FROM group_route_links WHERE token=?').get(token),value=JSON.parse(row.destination_json);
    assert.equal(value.share_revoked,true);assert.equal(value.share_nonce,undefined);assert.equal(value.shared_snapshot,undefined);
    assert.equal(row.user_id,USER);assert.equal(row.chat_id,CHAT);assert.equal(row.thread_id,55);
    assert.equal(t.db.prepare('SELECT token FROM group_route_context WHERE chat_id=? AND thread_id=55 AND user_id=?').get(CHAT,USER).token,token);
    assert.equal(t.db.prepare('SELECT o_lat FROM routes WHERE user_id=?').get(USER).o_lat,40.1);
  }finally{gate?.resume();t.restore()}
});

test('a delayed old write cannot replace a renewed share nonce or shorten its lifetime',{timeout:5000},async()=>{
  const t=fixture({geolith:true});let gate;try{
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    const token=routeToken(t);await clickGroup(t,actionData(t,'share'));const oldCapability=handoff(t).slice(2);
    const oldExpiry=t.db.prepare('SELECT expires_at FROM group_route_links WHERE token=?').get(token).expires_at;
    gate=deferLabels(t,'uz');const slow=clickGroup(t,actionData(t,'uz'));await gate.ready;
    // Resolve the newer operation immediately while retaining the older operation's pending responses.
    t.mockGeocoder(geolithReply);t.advance(60000);
    await t.group('/share@YOL1_BOT');const newCapability=handoff(t).slice(2);
    assert.notEqual(newCapability,oldCapability);
    const renewedExpiry=t.db.prepare('SELECT expires_at FROM group_route_links WHERE token=?').get(token).expires_at;
    assert.ok(renewedExpiry>oldExpiry);assert.equal(renewedExpiry-Math.floor(Date.now()/1000),900);
    gate.resume();assert.equal((await slow).status,200);
    assert.equal(await readGroupLink(t.env,oldCapability),null);
    assert.ok(await readGroupLink(t.env,newCapability),'A stale completion must not overwrite the new share capability');
    assert.equal(t.db.prepare('SELECT expires_at FROM group_route_links WHERE token=?').get(token).expires_at,renewedExpiry);
  }finally{gate?.resume();t.restore()}
});

test('revocation cancels a first share whose address lookup was already in flight',{timeout:5000},async()=>{
  const t=fixture({geolith:true});let gate;try{
    t.mockGeocoder(()=>Response.json({error:'temporary'},{status:503}));
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    const token=routeToken(t),data=actionData(t,'share');
    const callback={id:'share-waiting-before-revoke',from:{id:USER,is_bot:false},data,
      message:{message_id:900,date:Math.floor(Date.now()/1000),chat:{id:CHAT,type:'supergroup'}}};
    gate=deferLabels(t,'ru');const slow=t.send({callback_query:callback});await gate.ready;
    await t.privateText('/revoke');
    gate.resume();assert.equal((await slow).status,200);
    const assertRevoked=()=>{
      const value=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links WHERE token=?').get(token).destination_json);
      assert.equal(value.share_revoked,true,'A share started before revocation must not become active after revocation');
      assert.equal(value.share_nonce,undefined);assert.equal(value.shared_snapshot,undefined);
      assert.equal(value.origin.lat,41.1);assert.equal(value.destination.lat,41.2);
    };
    assertRevoked();assert.equal(await readGroupLink(t.env,token),null);
    t.mockGeocoder(geolithReply);
    assert.equal((await t.send({callback_query:callback})).status,200);
    assertRevoked();assert.equal(await readGroupLink(t.env,token),null);
  }finally{gate?.resume();t.restore()}
});

test('a delayed label write cannot restore a route cleared by a concurrent group reset',{timeout:5000},async()=>{
  const t=fixture({geolith:true});let gate;try{
    t.seedPrivate();
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    const token=routeToken(t);await clickGroup(t,actionData(t,'share'));const capability=handoff(t).slice(2);
    gate=deferLabels(t,'uz');const slow=clickGroup(t,actionData(t,'uz'));await gate.ready;
    await t.group('/reset@YOL1_BOT');
    assert.equal(JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links WHERE token=?').get(token).destination_json).kind,'empty');
    gate.resume();assert.equal((await slow).status,200);
    const value=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links WHERE token=?').get(token).destination_json);
    assert.equal(value.kind,'empty','An earlier address lookup cannot undo a later reset');
    assert.equal(value.share_revoked,true);assert.equal(await readGroupLink(t.env,capability),null);
    assert.equal(t.db.prepare('SELECT o_lat FROM routes WHERE user_id=?').get(USER).o_lat,40.1);
  }finally{gate?.resume();t.restore()}
});

test('late labels from a completed group trip cannot restore its old origin after a new destination is selected',{timeout:5000},async()=>{
  const t=fixture({geolith:true});let gate;try{
    await t.group('https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2');
    const token=routeToken(t);
    gate=deferLabels(t,'uz');const slow=clickGroup(t,actionData(t,'uz'));await gate.ready;
    t.mockGeocoder(geolithReply);
    await clickGroup(t,actionData(t,'ask_d'));
    await t.group('41.3,69.3');
    gate.resume();assert.equal((await slow).status,200);
    const value=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links WHERE token=?').get(token).destination_json);
    assert.equal(value.origin,undefined);assert.equal(value.destination.lat,41.3);
    assert.doesNotMatch(lastCard(t).text,/Manzil 41\.[12],|Адрес 41\.[12],/);
    const context=t.db.prepare('SELECT slot FROM group_route_context WHERE token=?').get(token);
    assert.equal(context.slot,'o');
    await t.group('41.4,69.4');
    const go=new URL(goTo(lastCard(t)).url);
    assert.equal(Number(go.searchParams.get('start-lat')),41.4);assert.equal(Number(go.searchParams.get('end-lat')),41.3);
  }finally{gate?.resume();t.restore()}
});

test('late private route rendering cannot show the completed old pair after a new trip starts',{timeout:5000},async()=>{
  const t=fixture({geolith:true});let gate;try{
    t.seedPrivate();t.db.prepare('DELETE FROM route_names WHERE user_id=?').run(USER);
    gate=deferLabels(t,'ru');const slow=t.privateText('/route');await gate.ready;
    t.mockGeocoder(geolithReply);
    await t.privateText('41.3,69.3');
    const fresh=t.calls.filter(c=>c.method==='sendMessage'&&c.payload.chat_id===USER).at(-1).payload;
    assert.match(fresh.text,/Локация получена/);
    gate.resume();assert.equal((await slow).status,200);
    const latest=t.calls.filter(c=>c.method==='sendMessage'&&c.payload.chat_id===USER).at(-1).payload;
    assert.equal(latest.text,fresh.text,'A previous address lookup must not publish the obsolete trip later');
    assert.doesNotMatch(latest.text,/Адрес 40\.[13],/);
    const stored=t.db.prepare('SELECT * FROM routes WHERE user_id=?').get(USER);
    assert.equal(stored.o_lat,null);assert.equal(stored.d_lat,null);assert.equal(stored.p_lat,41.3);
  }finally{gate?.resume();t.restore()}
});
