import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../src/worker.js';

const USER=7000000001,GROUP_USER=USER,CHAT=-1009876543210,THREAD=77;
const PIN={latitude:41.2,longitude:69.2};
const ROUTE='https://www.google.com/maps/dir/?api=1&origin=41.1,69.1&destination=41.2,69.2';
const source=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');

function fixture(lang='ru',{groupType='supergroup',topic=THREAD,onSearch}={}){
  const db=new DatabaseSync(':memory:');db.exec(source('schema.sql'));db.exec(source('schema_groups.sql'));
  db.exec(`CREATE TABLE IF NOT EXISTS acquisition_users(user_id INTEGER PRIMARY KEY,source TEXT,first_seen INTEGER,first_route_at INTEGER);
    CREATE TABLE IF NOT EXISTS analytics_daily(day TEXT,event TEXT,source TEXT,language TEXT,total INTEGER,PRIMARY KEY(day,event,source,language));`);
  const env={BOT_TOKEN:'PARITY_TEST',WEBHOOK_SECRET:'parity_secret',BOT_USERNAME:'YOL1_BOT',GEOLITH_API_KEY:'GEOLITH_TEST',DB:{prepare(sql){
    const bind=args=>({async first(){return db.prepare(sql).get(...args)??null},async all(){return {results:db.prepare(sql).all(...args)}},
      async run(){const r=db.prepare(sql).run(...args);return {success:true,meta:{changes:Number(r.changes)}}}});
    return {...bind([]),bind(...args){return bind(args)}};
  }}};
  const calls=[],addressSearches=[],originalFetch=globalThis.fetch,originalNow=Date.now;
  let timestamp=Date.UTC(2026,9,29,8),update=1,message=1,telegramMessage=900;
  Date.now=()=>timestamp;
  globalThis.fetch=async(url,options={})=>{
    url=String(url);
    const selectedApple='https://maps.apple.com/place?place-id=I1111111111111111';
    const selectedYandex='https://yandex.uz/maps/10335/tashkent/house/public/TEST_OBJECT/?ll=0,0';
    if(url==='https://yandex.uz/maps/-/test-poi-card')return new Response(null,{status:301,
      headers:{Location:'https://yandex.uz/maps/10335/tashkent/?ll=69.3%2C41.3&mode=poi&poi%5Bpoint%5D=69.2%2C41.2'}});
    if(url==='https://maps.apple/p/test~~object')return new Response(null,{status:301,headers:{Location:selectedApple}});
    if(url===selectedApple)return new Response(`<html><head><link rel="canonical" href="${selectedApple}"><meta property="place:location:latitude" content="41.2"><meta property="place:location:longitude" content="69.2"></head></html>`,{headers:{'Content-Type':'text/html'}});
    if(url==='https://yandex.uz/maps/-/test-object-card')return new Response(null,{status:301,headers:{Location:selectedYandex}});
    if(url===selectedYandex){
      const state={config:{originalUrl:selectedYandex,landing:{coordinates:[69.2,41.2]},query:{whatshere:{point:'69.2,41.2'}}},
        map:{center:[0,0]},stack:[{response:{items:[{coordinates:[69.2,41.2]}]}}]};
      return new Response(`<html><head></head><body><script type="application/json" class="state-view">${JSON.stringify(state)}</script></body></html>`,{headers:{'Content-Type':'text/html'}});
    }
    if(url==='https://maps.apple.com/place?place-id=I521E602783BA9605')return new Response('<html><head></head></html>',{headers:{'Content-Type':'text/html'}});
    // Observed Apple behavior: a valid short link returns HEAD 404, GET 301.
    if(url==='https://maps.apple/p/test-public-landmark')return options.method==='HEAD'
      ?new Response(null,{status:404}):new Response(null,{status:301,
        headers:{Location:'https://maps.apple.com/place?coordinate=41.2,69.2&name=Public%20Landmark'}});
    if(url==='https://maps.app.goo.gl/test-coordinate-path')return new Response(null,{status:302,
      headers:{Location:'https://www.google.com/maps/search/41.2,+69.2?entry=tts&g_ep=mock&skid=mock'}});
    if(url.startsWith('https://api.geolith.app/v1/search?')){
      const params=new URL(url).searchParams,language=params.get('lang');
      assert.equal(options.headers.Authorization,'Bearer GEOLITH_TEST');
      addressSearches.push({text:params.get('text'),language});
      if (onSearch) await onSearch();
      if (params.get('text').includes('99')) return Response.json({features:[]});
      const make=(label,lat,lon)=>({geometry:{type:'Point',coordinates:[lon,lat]},properties:{layer:'address',label}});
      return Response.json({features:[
        make(language==='uz'?'Namunaviy, 10 · Toshkent':'Примерная, 10 · Ташкент',41.31,69.31),
        make(language==='uz'?'Namunaviy, 10 · Chirchiq':'Примерная, 10 · Чирчик',41.42,69.42)
      ]});
    }
    if(url.startsWith('https://api.geolith.app/v1/reverse')){
      const u=new URL(url),language=u.searchParams.get('lang'),lat=u.searchParams.get('point.lat');
      assert.equal(options.headers.Authorization,'Bearer GEOLITH_TEST');
      return Response.json({features:[{properties:{layer:'address',distance:.001,
        street:(language==='uz'?'Manzil ':'Адрес ')+lat,housenumber:'7',locality:language==='uz'?'Toshkent':'Ташкент'}}]});
    }
    assert.ok(url.startsWith('https://api.telegram.org/'),'UI parity tests never make live requests');
    const method=url.split('/').at(-1),payload=JSON.parse(options.body||'{}');
    const messageId=method==='sendMessage'?++telegramMessage:payload.message_id;
    calls.push({method,payload,messageId});
    return Response.json({ok:true,result:method==='getMe'?{id:123,is_bot:true,username:'YOL1_BOT'}:
      {message_id:messageId,chat:{id:payload.chat_id,type:payload.chat_id<0?'supergroup':'private'}}});
  };
  const send=async body=>{
    timestamp+=5000;
    const response=await worker.fetch(new Request('https://one-yol.example/telegram',{method:'POST',
      headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify({update_id:update++,...body})}),env);
    assert.equal(response.status,200);
    return response;
  };
  const latest=scope=>calls.filter(c=>['sendMessage','editMessageText'].includes(c.method)&&c.payload.chat_id===(scope==='private'?USER:CHAT)).at(-1);
  const messageFor=(scope,extra)=>({message_id:message++,date:Math.floor(timestamp/1000),
    chat:{id:scope==='private'?USER:CHAT,type:scope==='private'?'private':groupType},from:{id:scope==='private'?USER:GROUP_USER,is_bot:false,language_code:lang},
    ...(scope==='group'&&topic?{message_thread_id:topic,is_topic_message:true}:{}),...extra});
  const text=(scope,value)=>send({message:messageFor(scope,{text:value})});
  const point=(scope,p=PIN,title='')=>send({message:messageFor(scope,title?{venue:{location:p,title}}:{location:p})});
  const press=async(scope,current,data,{userId,threadId}={})=>{
    await send({callback_query:{id:'parity-'+update,from:{id:userId??(scope==='private'?USER:GROUP_USER),is_bot:false,language_code:lang},data,
      message:{message_id:current.messageId,date:Math.floor(timestamp/1000),chat:{id:scope==='private'?USER:CHAT,type:scope==='private'?'private':groupType},
        ...(scope==='group'&&topic?{message_thread_id:threadId??topic}:{}),from:{id:123,is_bot:true,username:'YOL1_BOT'},text:current.payload.text,reply_markup:current.payload.reply_markup}}});
  };
  const click=async(scope,action,index=0)=>{
    const current=latest(scope),button=current.payload.reply_markup.inline_keyboard.flat().filter(b=>b.callback_data&&normalizeAction(b.callback_data)===action)[index];
    assert.ok(button,`${scope} view must expose the ${action} action`);
    await press(scope,current,button.callback_data);
  };
  const input=(scope,extra)=>send({message:messageFor(scope,extra)});
  return {db,env,calls,addressSearches,send,text,point,click,press,latest,input,advance(ms){timestamp+=ms},restore(){globalThis.fetch=originalFetch;Date.now=originalNow;db.close()}};
}

function normalizeAction(data){
  if(/^adr:[A-Za-z0-9_-]{27}$|^g:a:[a-f0-9]{32}:[A-Za-z0-9_-]{27}$/.test(data))return 'address';
  if(/^g:[a-z_]+:[a-f0-9]{32}$/.test(data))return data.split(':')[1];
  if(/^p:[od]:[a-f0-9]{10}$/.test(data))return data.split(':')[1]==='o'?'put_o':'put_d';
  return {'ask:o':'ask_o','ask:d':'ask_d','lang:menu':'lang','lang:ru':'ru','lang:uz':'uz',
    'reset:ask':'reset','reset:confirm':'reset_confirm','map:o':'map_o','map:d':'map_d'}[data]||data;
}
const normalizeLink=value=>String(value).replace(/https:\/\/t\.me\/YOL1_BOT\?start=[rg]_[a-f0-9]{32}(?:_[a-f0-9]{8})?/g,'ROUTE_LINK');
function comparable(payload,{share=false}={}){
  const normalizeText=value=>share?normalizeLink(value).replace(/Действует (?:7 дней|15 минут)/g,'Действует TTL').replace(/(?:7 kun|15 daqiqa) amal qiladi/g,'TTL amal qiladi'):value;
  return {text:normalizeText(payload.text),parse_mode:payload.parse_mode,link_preview_options:payload.link_preview_options,
    rows:payload.reply_markup.inline_keyboard.map(row=>row.map(b=>{
      if(b.callback_data)return {text:b.text,action:normalizeAction(b.callback_data)};
      if(share&&b.url?.startsWith('https://t.me/share/url?')){
        const url=new URL(b.url);url.searchParams.set('url',normalizeLink(url.searchParams.get('url')));
        return {text:b.text,url:url.toString()};
      }
      return {text:b.text,url:share?normalizeLink(b.url):b.url};
    }))};
}
function assertParity(t,options={}){
  const privatePayload=t.latest('private').payload,groupPayload=t.latest('group').payload;
  assert.deepEqual(comparable(groupPayload,options),comparable(privatePayload,options));
  assert.equal(groupPayload.chat_id,CHAT);
  assert.ok(!('reply_parameters' in groupPayload),'Group cards must not add a reply block absent from private cards');
}
const prepareFull=async t=>{await t.text('private',ROUTE);await t.text('group',ROUTE)};

for (const lang of ['ru','uz']) {
  test(`${lang}: select one of two text address matches and keep its exact point in private and group routes`, async () => {
    const t = fixture(lang);
    const address = lang === 'uz' ? 'Namunaviy 10, Toshkent' : 'Примерная 10, Ташкент';
    const prefix = lang === 'uz' ? 'Manzil: ' : 'Адрес: ';
    try {
      for (const chat of ['private','group']) {
        await t.point(chat);
        await t.click(chat,'put_o');
        await t.text(chat,prefix+address);
      }
      assertParity(t);
      assert.deepEqual(t.addressSearches,[{text:address,language:lang},{text:address,language:lang}]);
      const group = t.latest('group'), buttons = group.payload.reply_markup.inline_keyboard.flat();
      assert.equal(group.payload.message_thread_id,THREAD);
      assert.equal(buttons.length,2);
      assert.equal(Buffer.byteLength(buttons[0].callback_data),64);
      assert.equal(t.db.prepare('SELECT d_lat FROM routes').get().d_lat,null);
      const before = t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json;
      assert.doesNotMatch(before,/41\.31|41\.42|69\.31|69\.42/);
      await t.press('group',group,buttons[0].callback_data,{userId:USER+1});
      await t.press('group',group,buttons[0].callback_data,{threadId:THREAD+1});
      assert.equal(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json,before);

      await t.click('group','address',1);
      await t.click('private','address',1);
      assertParity(t);
      const completed = t.latest('group');
      assert.equal(completed.method,'editMessageText');
      assert.equal(completed.messageId,group.messageId);
      assert.match(completed.payload.text,lang==='uz'?/Chirchiq/:/Чирчик/);
      const taxi = new URL(completed.payload.reply_markup.inline_keyboard.flat().find(button=>button.url?.includes('appmetrica')).url);
      assert.deepEqual(['start-lat','start-lon','end-lat','end-lon'].map(key=>Number(taxi.searchParams.get(key))),[41.2,69.2,41.42,69.42]);
      await t.press('group',group,buttons[0].callback_data);
      assert.equal(t.latest('group'),completed);
    } finally { t.restore(); }
  });
}

test('group text search is scoped to an awaited point and accepts a reply to the matching card', async () => {
  const t = fixture();
  try {
    await t.text('group','Примерная улица, 10, Ташкент');
    assert.equal(t.calls.length,0);
    await t.point('group');
    await t.click('group','put_o');
    const prompt=t.latest('group');
    await t.text('group','Буду через десять минут');
    await t.input('group',{text:'Примерная улица, 10, Ташкент',message_thread_id:THREAD+1});
    await t.input('group',{text:'Примерная улица, 10, Ташкент',from:{id:USER+1,is_bot:false}});
    assert.equal(t.latest('group'),prompt);
    assert.equal(t.addressSearches.length,0);
    await t.input('group',{text:'Место встречи',
      reply_to_message:{message_id:prompt.messageId,chat:{id:CHAT},message_thread_id:THREAD}});
    assert.equal(t.addressSearches[0].text,'Место встречи');
    const choices=t.latest('group');
    t.advance(16*60*1000);
    await t.press('group',choices,choices.payload.reply_markup.inline_keyboard[0][0].callback_data);
    assert.equal(t.latest('group'),choices);
  } finally { t.restore(); }
});

test('a newer address request and a new native pin invalidate private address choices', async () => {
  const t = fixture();
  try {
    await t.point('private');
    await t.click('private','put_o');
    await t.text('private','Примерная улица, 10, Ташкент');
    const older=t.latest('private'), data=older.payload.reply_markup.inline_keyboard[0][0].callback_data;
    await t.text('private','Примерная улица, 99, Ташкент');
    const empty=t.latest('private');
    assert.match(empty.payload.text,/Точный адрес не найден/);
    await t.press('private',older,data);
    assert.equal(t.latest('private'),empty);
    await t.point('private',{latitude:41.7,longitude:69.7});
    const route=t.latest('private');
    await t.press('private',older,data);
    assert.equal(t.latest('private'),route);
    assert.equal(t.db.prepare('SELECT d_lat FROM routes').get().d_lat,41.7);
  } finally { t.restore(); }
});

test('an in-flight address lookup cannot replace a newer confirmed location', async () => {
  for (const scope of ['private','group']) {
    const started=Promise.withResolvers(), resume=Promise.withResolvers();
    const t=fixture('ru',{onSearch:()=>{started.resolve();return resume.promise}});
    try {
      await t.point(scope);
      await t.click(scope,'put_o');
      const search=t.text(scope,'Примерная улица, 10, Ташкент');
      await started.promise;
      try {
        await t.point(scope,{latitude:41.7,longitude:69.7});
        const route=t.latest(scope);
        resume.resolve();
        await search;
        assert.equal(t.latest(scope),route);
        assert.match(route.payload.text,/41\.7/);
      } finally { resume.resolve(); await search; }
    } finally { t.restore(); }
  }
});

test('two points from different apps in one message create a new route in both chats', async () => {
  const t = fixture();
  try {
    const travel='Сюда: https://maps.apple.com/place?coordinate=41.5,69.5 Откуда: https://2gis.uz/geo/69.4,41.4';
    for (const chat of ['private','group']) await t.text(chat,travel);
    assertParity(t);
    const taxi=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica')).url);
    assert.deepEqual(['start-lat','start-lon','end-lat','end-lon'].map(key=>Number(taxi.searchParams.get(key))),[41.4,69.4,41.5,69.5]);
  } finally { t.restore(); }
});

for(const lang of ['ru','uz']){
  test(`${lang}: invitation menus match across chats and share only the bot link without route data`,async()=>{
    const t=fixture(lang);try{
      await prepareFull(t);
      const privateBefore=t.db.prepare('SELECT o_lat,o_lon,d_lat,d_lon FROM routes WHERE user_id=?').get(USER);
      const groupBefore=t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json;
      await t.click('private','more');await t.click('group','more');assertParity(t);
      await t.click('private','invite');await t.click('group','invite');assertParity(t);
      const payload=t.latest('group').payload,buttons=payload.reply_markup.inline_keyboard.flat();
      const share=new URL(buttons.find(b=>b.url?.startsWith('https://t.me/share/url?')).url);
      const link=new URL(share.searchParams.get('url'));
      assert.equal(link.origin+link.pathname,'https://t.me/YOL1_BOT');
      assert.equal(link.searchParams.get('start'),'src_friend_'+lang);
      assert.match(share.searchParams.get('text'),/1YOL/);
      assert.equal(buttons.find(b=>b.url?.includes('startgroup=')).url,'https://t.me/YOL1_BOT?startgroup=from_1yol');
      assert.doesNotMatch(payload.text+' '+buttons.map(b=>b.url||'').join(' '),/41\.1|41\.2|69\.1|69\.2|Адрес|Manzil 41|start=[rg]_/);
      assert.deepEqual(t.db.prepare('SELECT o_lat,o_lon,d_lat,d_lon FROM routes WHERE user_id=?').get(USER),privateBefore);
      assert.equal(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json,groupBefore);
      await t.click('private','more');await t.click('group','more');assertParity(t);
    }finally{t.restore()}
  });
  test(`${lang}: an invited newcomer keeps the first campaign source and ordinary route sharing still works`,async()=>{
    const t=fixture(lang);try{
      await t.text('private','/start src_friend_'+lang);
      assert.equal(t.db.prepare('SELECT source FROM acquisition_users WHERE user_id=?').get(USER).source,'friend_'+lang);
      await t.text('private','/start src_pilot_g02_'+lang);
      assert.equal(t.db.prepare('SELECT source FROM acquisition_users WHERE user_id=?').get(USER).source,'friend_'+lang);
      assert.equal(t.db.prepare("SELECT SUM(total) n FROM analytics_daily WHERE event='new_users'").get().n,1);
      await t.text('private','/invite');await t.text('group','/invite@YOL1_BOT');assertParity(t);
      await prepareFull(t);await t.click('private','share');await t.click('group','share');assertParity(t,{share:true});
    }finally{t.restore()}
  });
  test(`${lang}: a group route recipient is attributed to sharing and a valid first route, without counting an expired import`,async()=>{
    const t=fixture(lang);try{
      await t.text('group',ROUTE);await t.click('group','share');
      const payload=t.latest('group').payload;
      const link=payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.startsWith('https://t.me/share/url?')).url;
      const start=new URL(new URL(link).searchParams.get('url')).searchParams.get('start');
      await t.text('private','/start '+start);
      const audience=t.db.prepare('SELECT source,first_route_at FROM acquisition_users WHERE user_id=?').get(USER);
      assert.equal(audience.source,'group_shared');assert.ok(audience.first_route_at);
      assert.equal(t.db.prepare("SELECT SUM(total) n FROM analytics_daily WHERE event='share_opened'").get().n,1);
      assert.equal(t.db.prepare("SELECT SUM(total) n FROM analytics_daily WHERE event='first_routes'").get().n,1);
      t.advance(901000);await t.text('private','/start '+start);
      assert.equal(t.db.prepare("SELECT SUM(total) n FROM analytics_daily WHERE event='share_opened'").get().n,1);
      assert.equal(t.db.prepare("SELECT SUM(total) n FROM analytics_daily WHERE event='first_routes'").get().n,1);
    }finally{t.restore()}
  });
  test(`${lang}: a second group point posts a new route after the input and binds only the new controls`,async()=>{
    for(const groupType of ['group','supergroup'])for(const first of ['o','d']){
      const topic=groupType==='supergroup'?THREAD:null,t=fixture(lang,{groupType,topic});try{
        await t.point('group',{latitude:41.3,longitude:69.3});await t.click('group','put_'+first);
        const previous=t.latest('group'),before=t.calls.length;
        const second={message_id:50001,location:{latitude:41.4,longitude:69.4}};
        await t.input('group',second);
        const delivered=t.calls.slice(before).filter(c=>['sendMessage','editMessageText'].includes(c.method));
        assert.equal(delivered.length,1,'One received point must produce one visible response');
        const current=delivered[0];assert.equal(current.method,'sendMessage');
        assert.notEqual(current.messageId,previous.messageId);
        assert.equal(current.payload.chat_id,CHAT);assert.equal(current.payload.message_thread_id,topic??undefined);
        assert.equal(current.payload.disable_notification,true);assert.ok(!('reply_parameters' in current.payload));
        const go=new URL(current.payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
        assert.equal(Number(go.searchParams.get('start-lat')),first==='o'?41.3:41.4);
        assert.equal(Number(go.searchParams.get('end-lat')),first==='o'?41.4:41.3);
        const context=t.db.prepare('SELECT token,slot FROM group_route_context WHERE chat_id=? AND thread_id=? AND user_id=?').get(CHAT,topic??0,USER);
        assert.equal(context.slot,null);
        const stored=()=>JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links WHERE token=?').get(context.token).destination_json);
        assert.equal(stored().message_id,current.messageId);
        const count=t.calls.length;await t.input('group',second);
        assert.equal(t.calls.length,count,'A redelivered second point must not post again');
        await t.send({callback_query:{id:'obsolete-card-'+first,from:{id:USER,is_bot:false},data:`g:swap:${context.token}`,
          message:{message_id:previous.messageId,date:1,chat:{id:CHAT,type:groupType},...(topic?{message_thread_id:topic}:{}),
            text:previous.payload.text,reply_markup:previous.payload.reply_markup}}});
        assert.equal(t.calls.at(-1).method,'answerCallbackQuery');
        assert.equal(stored().origin.lat,first==='o'?41.3:41.4,'Old card controls must not change the new route');
        await t.click('group','swap');
        assert.equal(t.latest('group').method,'editMessageText');assert.equal(t.latest('group').messageId,current.messageId);
        assert.equal(stored().origin.lat,first==='o'?41.4:41.3);
      }finally{t.restore()}
    }
  });
  test(`${lang}: Apple and Yandex place links resolve to the selected point identically in private and groups`,async()=>{
    for(const url of ['https://maps.apple/p/test~~object','https://maps.apple.com/place?place-id=I1111111111111111',
      'https://yandex.uz/maps/-/test-object-card','https://yandex.uz/maps/10335/tashkent/house/public/TEST_OBJECT/?ll=0,0',
      'https://yandex.uz/maps/-/test-poi-card']){
      const t=fixture(lang);try{
        await t.text('private',url);await t.text('group',url);assertParity(t);
        const value=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json);
        assert.deepEqual(value.point,{lat:41.2,lon:69.2});
        assert.match(t.latest('group').payload.text,url.includes('apple')?/Apple Maps/:lang==='uz'?/Yandex Xaritalar/:/Яндекс Карты/);
        await t.click('private','put_d');await t.click('group','put_d');assertParity(t);
        const go=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
        assert.equal(Number(go.searchParams.get('end-lat')),41.2);assert.equal(Number(go.searchParams.get('end-lon')),69.2);
        assert.equal(go.searchParams.has('start-lat'),false);
      }finally{t.restore()}
    }
  });
  test(`${lang}: Google coordinate-path redirects and direct text/caption/entity links match private and group handling`,async()=>{
    const url='https://www.google.com/maps/search/41.2,+69.2?entry=tts&g_ep=mock&skid=mock';
    for(const input of [{text:'https://maps.app.goo.gl/test-coordinate-path'},{text:url},
      {caption:url,photo:[{file_id:'MOCK_PHOTO'}]},{text:'Открыть место',entities:[{type:'text_link',offset:0,length:13,url}]}]){
      const t=fixture(lang);try{
        await t.input('private',input);await t.input('group',input);assertParity(t);
        assert.match(t.latest('group').payload.text,/Google Maps/);
        const value=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json);
        assert.deepEqual(value.point,{lat:41.2,lon:69.2});
        await t.click('private','put_d');await t.click('group','put_d');assertParity(t);
        const go=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
        assert.equal(go.searchParams.has('start-lat'),false);assert.equal(Number(go.searchParams.get('end-lat')),41.2);
        assert.equal(Number(go.searchParams.get('end-lon')),69.2);
      }finally{t.restore()}
    }
  });
  test(`${lang}: Yandex navi links in text, captions and linked entities behave identically in private and groups`,async()=>{
    const url='https://yandex.ru/navi?whatshere%5Bzoom%5D=17&whatshere%5Bpoint%5D=69.2,41.2&si=mock';
    for(const input of [{text:url},{caption:url,photo:[{file_id:'MOCK_PHOTO'}]},
      {text:'Открыть место',entities:[{type:'text_link',offset:0,length:13,url}]}]){
      const t=fixture(lang);try{
        await t.input('private',input);await t.input('group',input);assertParity(t);
        assert.match(t.latest('group').payload.text,lang==='uz'?/Yandex Navigator/:/Яндекс Навигатор/);
        const value=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json);
        assert.deepEqual(value.point,{lat:41.2,lon:69.2});
        await t.click('private','put_d');await t.click('group','put_d');assertParity(t);
        const go=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
        assert.equal(go.searchParams.has('start-lat'),false);assert.equal(Number(go.searchParams.get('end-lat')),41.2);
        assert.equal(Number(go.searchParams.get('end-lon')),69.2);
      }finally{t.restore()}
    }
  });
  test(`${lang}: marker inputs from different sources build the same two-point route in private chats and topics`, async () => {
    const examples = [
      [{text:'Открыть место', entities:[{type:'text_link', offset:0, length:13,
        url:'https://other-map.example/?lat=41.2&lng=69.2'}]},
        'https://www.openstreetmap.org/?mlat=41.25&mlon=69.5#map=12/40/70', /координаты|koordinatalar/],
      [{caption:'https://ul.waze.com/ul?ll=41.2%2C69.2&navigate=yes', photo:[{file_id:'MOCK_PHOTO'}]},
        'geo:0,0?q=41.25,69.5%28Point%29', /Waze/],
      [{text:'https://2gis.uz/tashkent/geo/69.2,41.2'}, '41°15′N 69°30′E', /2ГИС|2GIS/]
    ];
    for (const [first, second, source] of examples) {
      const t = fixture(lang);
      try {
        await t.input('private', first);
        await t.input('group', first);
        assertParity(t);
        assert.match(t.latest('group').payload.text, source);

        await t.click('private', 'put_o');
        await t.click('group', 'put_o');
        await t.text('private', second);
        await t.text('group', second);
        assertParity(t);
        const group = t.latest('group');
        assert.equal(group.method, 'sendMessage');
        assert.equal(group.payload.message_thread_id, THREAD);
        const urls = group.payload.reply_markup.inline_keyboard.flat().filter(button => button.url).map(button => new URL(button.url));
        const taxi = urls.find(url => url.hostname.endsWith('.appmetrica.yandex.com'));
        const navigator = urls.find(url => url.pathname === '/navigator');
        assert.deepEqual(['start-lat', 'start-lon', 'end-lat', 'end-lon'].map(key => Number(taxi.searchParams.get(key))),
          [41.2, 69.2, 41.25, 69.5]);
        assert.deepEqual(['lat_from', 'lon_from', 'lat_to', 'lon_to'].map(key => Number(navigator.searchParams.get(key))),
          [41.2, 69.2, 41.25, 69.5]);
      } finally { t.restore(); }
    }
  });

  test(`${lang}: location role buttons are short and the requested second point completes a fresh trip`,async()=>{
    for(const first of ['o','d']){
      const t=fixture(lang);try{
        await prepareFull(t);
        await t.point('private',{latitude:41.3,longitude:69.3});await t.point('group',{latitude:41.3,longitude:69.3});assertParity(t);
        assert.deepEqual(t.latest('group').payload.reply_markup.inline_keyboard.at(-1).map(b=>b.text),
          lang==='uz'?['🟢 Qayerdan','🔴 Qayerga']:['🟢 Откуда','🔴 Сюда']);
        await t.click('private','put_'+first);await t.click('group','put_'+first);assertParity(t);
        let go=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
        assert.equal(go.searchParams.has(first==='o'?'end-lat':'start-lat'),false);
        assert.equal(Number(go.searchParams.get(first==='o'?'start-lat':'end-lat')),41.3);
        assert.doesNotMatch(t.latest('group').payload.text,/Адрес 41\.[12],|Manzil 41\.[12],/);
        assert.equal(t.db.prepare('SELECT expecting FROM routes WHERE user_id=?').get(USER).expecting,first==='o'?'d':'o');
        await t.point('private',{latitude:41.4,longitude:69.4});await t.point('group',{latitude:41.4,longitude:69.4});assertParity(t);
        go=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
        assert.equal(Number(go.searchParams.get('start-lat')),first==='o'?41.3:41.4);
        assert.equal(Number(go.searchParams.get('end-lat')),first==='o'?41.4:41.3);
        assert.equal(t.latest('group').payload.reply_markup.inline_keyboard.length,5);
        assert.equal(t.db.prepare('SELECT expecting FROM routes WHERE user_id=?').get(USER).expecting,null);
        // Another fresh point starts yet another trip, even immediately after completion.
        await t.point('private',{latitude:41.5,longitude:69.5});await t.point('group',{latitude:41.5,longitude:69.5});
        await t.click('private','put_'+first);await t.click('group','put_'+first);assertParity(t);
        go=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
        assert.equal(go.searchParams.has(first==='o'?'end-lat':'start-lat'),false);
        assert.doesNotMatch(t.latest('group').payload.text,/Адрес 41\.[34],|Manzil 41\.[34],/);
      }finally{t.restore()}
    }
  });
  test(`${lang}: asking for the first point from an empty route then sending both points works without another role click`,async()=>{
    for(const first of ['o','d']){
      const t=fixture(lang);try{
        await t.text('private','/route');await t.text('group','/route@YOL1_BOT');
        await t.click('private','ask_'+first);await t.click('group','ask_'+first);assertParity(t);
        await t.point('private',{latitude:41.3,longitude:69.3});await t.point('group',{latitude:41.3,longitude:69.3});assertParity(t);
        assert.match(t.latest('group').payload.text,lang==='uz'?/Endi «Qayer(?:dan|ga)»/:/Теперь отправьте.+«(?:Откуда|Сюда)»/);
        await t.text('private','https://maps.apple.com/place?coordinate=41.4,69.4');
        await t.text('group','https://maps.apple.com/place?coordinate=41.4,69.4');assertParity(t);
        const go=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
        assert.equal(Number(go.searchParams.get('start-lat')),first==='o'?41.3:41.4);
        assert.equal(Number(go.searchParams.get('end-lat')),first==='o'?41.4:41.3);
      }finally{t.restore()}
    }
  });
  test(`${lang}: stale unfinished points are not reused and menus do not prolong their 15-minute window`,async()=>{
    const t=fixture(lang);try{
      await t.point('private',{latitude:41.3,longitude:69.3});await t.point('group',{latitude:41.3,longitude:69.3});
      await t.click('private','put_o');await t.click('group','put_o');
      const selectedAt=t.db.prepare('SELECT updated_at FROM routes WHERE user_id=?').get(USER).updated_at;
      t.advance(10*60000);
      await t.text('private','/route');await t.text('group','/route@YOL1_BOT');assertParity(t);
      await t.text('private','/help');await t.text('group','/help@YOL1_BOT');assertParity(t);
      assert.equal(t.db.prepare('SELECT updated_at FROM routes WHERE user_id=?').get(USER).updated_at,selectedAt);
      t.advance(6*60000);
      await t.text('private','/route');await t.text('group','/route@YOL1_BOT');assertParity(t);
      assert.doesNotMatch(t.latest('group').payload.text,/Адрес 41\.3,|Manzil 41\.3,/);
      await t.point('private',{latitude:41.4,longitude:69.4});await t.point('group',{latitude:41.4,longitude:69.4});assertParity(t);
      await t.click('private','put_d');await t.click('group','put_d');assertParity(t);
      const go=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
      assert.equal(go.searchParams.has('start-lat'),false);assert.equal(Number(go.searchParams.get('end-lat')),41.4);
    }finally{t.restore()}
  });
  test(`${lang}: Apple direct, legacy, short, captions and text-link inputs match in private and groups`,async()=>{
    const inputs=[
      {text:'https://maps.apple.com/place?coordinate=41.2,69.2&name=Public%20Landmark'},
      {text:'https://maps.apple.com/?ll=41.2,69.2&q=Marked%20Location'},
      {text:'https://maps.apple/p/test-public-landmark'},
      {caption:'Место https://maps.apple.com/place?coordinate=41.2,69.2',photo:[{file_id:'MOCK_PHOTO'}]},
      {text:'Открыть место',entities:[{type:'text_link',offset:0,length:13,url:'https://maps.apple.com/place?coordinate=41.2,69.2'}]},
      {text:'https://maps.apple.com/directions?source=41.1,69.1&destination=41.2,69.2&mode=driving'},
      {text:'https://maps.apple.com/?saddr=41.1,69.1&daddr=41.2,69.2&dirflg=d'}
    ];
    for(const input of inputs){
      const t=fixture(lang);try{
        await t.input('private',input);await t.input('group',input);assertParity(t);
        const route=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json);
        if(/saddr|source=/.test(input.text||'')){
          assert.deepEqual(route.origin,{lat:41.1,lon:69.1});assert.deepEqual(route.destination,{lat:41.2,lon:69.2});
          assert.equal(t.latest('group').payload.reply_markup.inline_keyboard.length,5);
        }else{
          assert.match(t.latest('group').payload.text,/Apple Maps/);
          assert.deepEqual(route.point,{lat:41.2,lon:69.2});
          await t.click('private','put_d');await t.click('group','put_d');assertParity(t);
        }
      }finally{t.restore()}
    }
  });
  test(`${lang}: Apple cards without public point metadata explain missing coordinates without saving a group location`,async()=>{
    const t=fixture(lang);try{
      const input='https://maps.apple.com/place?place-id=I521E602783BA9605';
      await t.text('private',input);await t.text('group',input);
      assert.equal(t.latest('group').payload.text,t.latest('private').payload.text);
      assert.match(t.latest('group').payload.text,/<code>41\.25, 69\.5<\/code>/);
      assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n,0);
      assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,0);
    }finally{t.restore()}
  });
}

test('automatic group processing stays silent for map views and an opaque link from an unknown service', async () => {
  const t = fixture('ru', {groupType:'group', topic:0});
  try {
    await t.text('group', 'https://www.openstreetmap.org/#map=18/41.25/69.5');
    await t.text('group', 'https://other-map.example/?lat=41.25&lng=69.5&zoom=18');
    await t.text('group', 'https://other-map.example/s/shared-id');
    assert.equal(t.calls.length, 0);
    assert.equal(t.db.prepare('SELECT count(*) n FROM group_route_links').get().n, 0);

    await t.text('group', 'https://other-map.example/?lat=41.25&lng=69.5');
    const group = t.latest('group');
    assert.equal(group.method, 'sendMessage');
    assert.equal('message_thread_id' in group.payload, false);
    assert.match(group.payload.text, /координаты/);
  } finally { t.restore(); }
});

for(const lang of ['ru','uz']){
  test(`${lang}: complete private and group route cards have identical text, five rows, button labels and URLs`,async()=>{
    const t=fixture(lang);try{
      await prepareFull(t);assertParity(t);
      const privatePayload=t.latest('private').payload,groupPayload=t.latest('group').payload;
      const names=lang==='uz'?['Manzil 41.1, 7 · Toshkent','Manzil 41.2, 7 · Toshkent']:['Адрес 41.1, 7 · Ташкент','Адрес 41.2, 7 · Ташкент'];
      const expected=lang==='uz'?`🗺 <b>1YOL YO‘NALISHI</b>\n\n🟢 <b>Qayerdan:</b> ${names[0]}\n🔴 <b>Qayerga:</b> ${names[1]}`:
        `🗺 <b>МАРШРУТ 1YOL</b>\n\n🟢 <b>Откуда:</b> ${names[0]}\n🔴 <b>Сюда:</b> ${names[1]}`;
      assert.equal(privatePayload.text,expected,'Private route output must retain its established formatting');
      assert.equal(groupPayload.reply_markup.inline_keyboard.length,5);
      assert.deepEqual(groupPayload.reply_markup.inline_keyboard.map(row=>row.map(b=>b.text)),lang==='uz'?
        [['🚕 Yandex Go — taksi chaqirish'],['🧭 Navigator orqali'],['📤 Yo‘nalishni yuborish'],['🔄 Nuqtalarni almashtirish'],['⋯ Yana']]:
        [['🚕 Yandex Go — заказать такси'],['🧭 По навигатору'],['📤 Отправить маршрут'],['🔄 Поменять точки'],['⋯ Ещё']]);
      assert.doesNotMatch(groupPayload.text,/Карточка видна|Kartochka guruhga|OpenStreetMap|Overture|Geoapify|15 минут|15 daqiqa/);
      assert.ok(!groupPayload.reply_markup.inline_keyboard.flat().some(b=>b.url?.startsWith('https://t.me/')));
    }finally{t.restore()}
  });

  test(`${lang}: empty, received-pin and assigned incomplete route cards match private behavior`,async()=>{
    for(const assignment of ['put_o','put_d']){
      const t=fixture(lang);try{
        await t.text('private','/route');await t.text('group','/route@YOL1_BOT');assertParity(t);
        await t.point('private');await t.point('group');assertParity(t);
        const pending=t.latest('private').payload;
        assert.match(pending.text,lang==='uz'?/Lokatsiya olindi · Telegram/:/Локация получена · Telegram/);
        assert.equal(pending.reply_markup.inline_keyboard.length,4);
        await t.click('private',assignment);await t.click('group',assignment);assertParity(t);
        const group=t.latest('group').payload;
        assert.match(group.text,lang==='uz'?/Tanlanmagan/:/Не указано/);
        assert.equal(group.reply_markup.inline_keyboard.length,4);
      }finally{t.restore()}
    }
  });

  test(`${lang}: More, Help, Sources, Language and Reset confirmation match the actual private views`,async()=>{
    for(const action of ['more','help','sources','lang','reset']){
      const t=fixture(lang);try{
        await prepareFull(t);
        await t.click('private','more');await t.click('group','more');assertParity(t);
        if(action==='more')continue;
        await t.click('private',action);await t.click('group',action);assertParity(t);
        if(action==='sources')assert.match(t.latest('group').payload.text,/OpenStreetMap contributors/);
        if(action==='reset'){
          assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,1,'Opening confirmation must preserve the private route');
          const value=JSON.parse(t.db.prepare('SELECT destination_json FROM group_route_links').get().destination_json);
          assert.equal(value.kind,'route','Opening confirmation must preserve the group route');
          await t.click('private','reset_confirm');await t.click('group','reset_confirm');assertParity(t);
          assert.equal(t.db.prepare('SELECT count(*) n FROM routes').get().n,0);
        }
      }finally{t.restore()}
    }
  });

  test(`${lang}: route sharing uses the same layout with honest private and group expiry`,async()=>{
    const t=fixture(lang);try{
      await prepareFull(t);await t.click('private','share');await t.click('group','share');
      const p=t.latest('private').payload,g=t.latest('group').payload;
      assert.match(p.text,lang==='uz'?/7 kun amal qiladi/:/Действует 7 дней/);
      assert.match(g.text,lang==='uz'?/15 daqiqa amal qiladi/:/Действует 15 минут/);
      assert.doesNotMatch(g.text,lang==='uz'?/7 kun/:/7 дней/);
      assertParity(t,{share:true});
    }finally{t.restore()}
  });

  test(`${lang}: privacy uses the actual shared view in private and group chats`,async()=>{
    const t=fixture(lang);try{
      await t.text('private','/privacy');await t.text('group','/privacy@YOL1_BOT');assertParity(t);
      assert.match(t.latest('group').payload.text,lang==='uz'?/15 daqiqa/:/15 минут/);
    }finally{t.restore()}
  });

  test(`${lang}: a new point after a completed trip clears the old pair and requests the other endpoint`,async()=>{
    const t=fixture(lang);try{
      await prepareFull(t);
      await t.point('private',{latitude:41.3,longitude:69.3});await t.point('group',{latitude:41.3,longitude:69.3});assertParity(t);
      await t.text('private','/route');await t.text('group','/route@YOL1_BOT');assertParity(t);
      assert.ok(!t.latest('group').payload.reply_markup.inline_keyboard.flat().some(b=>b.url?.includes('appmetrica.yandex.com/route')));
      await t.point('private',{latitude:41.3,longitude:69.3});await t.point('group',{latitude:41.3,longitude:69.3});
      await t.click('private','put_d');await t.click('group','put_d');assertParity(t);
      let go=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
      assert.equal(go.searchParams.has('start-lat'),false);assert.equal(Number(go.searchParams.get('end-lat')),41.3);
      assert.doesNotMatch(t.latest('group').payload.text,/Адрес 41\.[12],|Manzil 41\.[12],/);
      assert.match(t.latest('group').payload.text,lang==='uz'?/Endi «Qayerdan»/:/Теперь отправьте.+«Откуда»/);
      // The next message fills only the explicitly requested missing point.
      await t.point('private',{latitude:41.4,longitude:69.4});await t.point('group',{latitude:41.4,longitude:69.4});assertParity(t);
      go=new URL(t.latest('group').payload.reply_markup.inline_keyboard.flat().find(b=>b.url?.includes('appmetrica.yandex.com/route')).url);
      assert.equal(Number(go.searchParams.get('start-lat')),41.4);assert.equal(Number(go.searchParams.get('end-lat')),41.3);
      assert.equal(t.latest('group').payload.reply_markup.inline_keyboard.length,5);
    }finally{t.restore()}
  });
}
