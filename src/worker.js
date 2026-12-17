import { point, parseSharedText, messageMapInput, googleRouteUrl, appleRouteUrl, twoGisRouteUrl, wazeRouteUrl } from './links.js';
import { normalizeName, localizeName, fallbackName, reverseName, navRouteURI, navLandingHTML, yandexWebRouteUrl } from './addresses.js';
import { escapeTelegramHTML, inputErrorCard } from './ui.js';
import { renderRoute, renderPending, renderWelcome, renderHelp, renderMore, renderInvite, renderReset, renderLanguage, renderSources, renderDemo, renderChooser, renderMapSent, renderAsk, renderShare, renderPrivacy, renderAddressChoices } from './views.js';
import { processGroupMessage, processGroupCallback, readGroupLink, addressSearchURL } from './groups.js';
import { ROUTE_DRAFT_TTL, reusableDraft, missingRouteSlot } from './route-state.js';
import { addressQuery, searchAddresses, signAddressChoices, openAddressChoice, addressChoiceLabel } from './address-search.js';

const NOW = () => Math.floor(Date.now() / 1000);
const UPDATE_CLAIM_SECONDS = 90;
const SHARE_TTL_SECONDS = 7 * 24 * 60 * 60;
const SHARE_TOKEN_REGEX = /^[a-f0-9]{32}$/;
const shareUrl = (botUsername, token) => `https://t.me/${botUsername}?start=r_${token}`;
const L = (env, ru, uz) => env.UI_LANG === 'uz' ? uz : ru;
const CAMPAIGN_RE = /^[a-z0-9_]{1,24}$/;
const isoDay = () => new Date().toISOString().slice(0,10);
async function metric(env,event,source='organic',lang='ru') {
  if (!/^[a-z_]{1,30}$/.test(event)) return;
  const s=CAMPAIGN_RE.test(source)?source:'organic';
  const l=lang==='uz'?'uz':'ru';
  try {
    await env.DB.prepare(`INSERT INTO analytics_daily(day,event,source,language,total)
      VALUES(?,?,?,?,1) ON CONFLICT(day,event,source,language)
      DO UPDATE SET total=total+1`)
      .bind(isoDay(),event,s,l).run();
  } catch { console.warn('Analytics unavailable; apply schema_growth.sql'); }
}
async function registerAudience(env,id,lang,source='organic') {
  try {
    const first=await env.DB.prepare('SELECT source FROM acquisition_users WHERE user_id=?').bind(id).first();
    if (first) return first.source;
    const src=CAMPAIGN_RE.test(source)?source:'organic';
    const insert=await env.DB.prepare('INSERT OR IGNORE INTO acquisition_users(user_id,source,first_seen,first_route_at) VALUES(?,?,?,NULL)')
      .bind(id,src,NOW()).run();
    const row=await env.DB.prepare('SELECT source FROM acquisition_users WHERE user_id=?').bind(id).first();
    if(insert?.meta?.changes>0) await metric(env,'new_users',src,lang);
    return row?.source||src;
  } catch { console.warn('Audience tracking unavailable'); return 'organic'; }
}
async function routeCompleted(env,id,lang) {
  try {
    const row=await env.DB.prepare('SELECT source,first_route_at FROM acquisition_users WHERE user_id=?').bind(id).first();
    const source=row?.source||'organic';
    await metric(env,'routes_ready',source,lang);
    if (row && !row.first_route_at) {
      const result=await env.DB.prepare('UPDATE acquisition_users SET first_route_at=? WHERE user_id=? AND first_route_at IS NULL')
        .bind(NOW(),id).run();
      if(result?.meta?.changes>0) await metric(env,'first_routes',source,lang);
    }
  } catch { console.warn('Route metric unavailable'); }
}
async function ownerStats(env,id) {
  if(String(id)!==String(env.ADMIN_TELEGRAM_ID||'')) return;
  const day=new Date(Date.now()-6*86400000).toISOString().slice(0,10);
  const sums=await env.DB.prepare('SELECT event,SUM(total) AS n FROM analytics_daily WHERE day>=? GROUP BY event')
    .bind(day).all();
  const origins=await env.DB.prepare("SELECT source,SUM(total) AS n FROM analytics_daily WHERE event='new_users' AND day>=? GROUP BY source ORDER BY n DESC LIMIT 8")
    .bind(day).all();
  const counts=Object.fromEntries((sums.results||[]).map(x=>[x.event,x.n]));
  const lines=(origins.results||[]).map(x=>`${escapeTelegramHTML(x.source)}: ${x.n}`).join('\n')||'—';
  return rich(env,id,`📊 <b>1YOL — последние 7 дней</b>\n\n`+
    `Новые пользователи: <b>${counts.new_users||0}</b>\n`+
    `Первые готовые маршруты: <b>${counts.first_routes||0}</b>\n`+
    `Всего построено маршрутов: <b>${counts.routes_ready||0}</b>\n`+
    `Создано ссылок на маршруты: <b>${counts.share_created||0}</b>\n`+
    `Открыто общих маршрутов: <b>${counts.share_opened||0}</b>\n\n`+
    `<b>Источники новых пользователей</b>\n${lines}\n\n`+
    `<i>Переходы в Yandex Go не подсчитываются: прямая кнопка сохранена без промежуточного редиректа. Поездки и выплаты смотрите в кабинете партнёра.</i>`);
}

const commandList = lang => lang==='uz' ? [
  {command:'start',description:'Bosh sahifa'},
  {command:'route',description:'Mening yo‘nalishim'},
  {command:'share',description:'Yo‘nalishni ulashish'},
  {command:'lang',description:'Tilni tanlash'},
  {command:'help',description:'Yordam'},
  {command:'reset',description:'Yo‘nalishni tozalash'},
  {command:'privacy',description:'Maxfiylik'}
] : [
  {command:'start',description:'Главная'},
  {command:'route',description:'Мой маршрут'},
  {command:'share',description:'Поделиться маршрутом'},
  {command:'lang',description:'Выбрать язык'},
  {command:'help',description:'Помощь'},
  {command:'reset',description:'Очистить маршрут'},
  {command:'privacy',description:'Конфиденциальность'}
];

async function userLanguage(env,id,code='') {
  try {
    const row = await env.DB.prepare('SELECT language FROM user_languages WHERE user_id=?').bind(id).first();
    if (row?.language==='ru'||row?.language==='uz') return row.language;
  } catch (e) { console.warn('Language table missing; apply schema_lang.sql'); }
  return String(code).toLowerCase().startsWith('uz') ? 'uz' : 'ru';
}
async function setUserLanguage(env,id,language) {
  if (!['ru','uz'].includes(language)) return;
  await env.DB.prepare(`INSERT INTO user_languages(user_id,language,updated_at) VALUES(?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET language=excluded.language,updated_at=excluded.updated_at`)
    .bind(id,language,NOW()).run();
  env.UI_LANG=language;
  // Telegram command menus can be scoped to an individual private chat.
  // Reflect the user's /lang preference even if their Telegram app locale differs.
  try { await tg(env,'setMyCommands',{scope:{type:'chat',chat_id:id},commands:commandList(language)}); }
  catch { console.warn('Language saved; Telegram command menu could not be updated'); }
}
async function languageMenu(env,id,editMessageId=null) {
  return present(env,id,renderLanguage({lang:env.UI_LANG,env,button:rowButton}),editMessageId);
}
const empty = () => ({origin:null, destination:null, pending:null, pendingId:null, expecting:null});
const blankNames = () => ({o:'', d:'', p:'',expecting:''});
async function getNames(env,id) {
  const r=await env.DB.prepare('SELECT * FROM route_names WHERE user_id=?').bind(id).first();
  return r ? {o:r.o_name||'',d:r.d_name||'',p:r.p_name||'',expecting:r.expecting||''} : blankNames();
}
async function putNames(env,id,n) {
  await env.DB.prepare(`INSERT INTO route_names(user_id,o_name,d_name,p_name,expecting,updated_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET o_name=excluded.o_name,d_name=excluded.d_name,p_name=excluded.p_name,expecting=excluded.expecting,updated_at=excluded.updated_at`)
   .bind(id,normalizeName(n.o),normalizeName(n.d),normalizeName(n.p),n.expecting||'',NOW()).run();
}
async function routeLabels(env,id,r) {
  const names=await getNames(env,id);
  const lang=env.UI_LANG==='uz'?'uz':'ru';
  // Explicit native Telegram/venue names remain authoritative; script-localize them
  // for Uzbek if they were supplied in Cyrillic. Never change the underlying pin.
  const result={...names,o:localizeName(names.o,lang),d:localizeName(names.d,lang)};
  // Geocoder lookups use the user's language and a separate D1 cache per language.
  const [o,d] = await Promise.all([
    r.origin && !result.o ? reverseName(env,r.origin,lang) : Promise.resolve(''),
    r.destination && !result.d ? reverseName(env,r.destination,lang) : Promise.resolve('')
  ]);
  if(o) result.o=o;
  if(d) result.d=d;
  return result;
}
const titleFor=(name,kind,lang='ru')=>name||(lang==='uz'?(kind==='o'?'Jo‘nash nuqtasi':'Borish nuqtasi'):fallbackName(kind));

const rowButton = (text, data) => ({text, callback_data:data});
const urlButton = (text, url) => ({text, url});
const keyboard = rows => ({inline_keyboard:rows});

async function tg(env, method, params) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify(params), signal:AbortSignal.timeout(10000)
  });
  const json = await r.json();
  if (!r.ok || !json.ok) {
    // Telegram descriptions and network errors may contain user data. Keep logs credential-free.
    const error = new Error(`Telegram ${method} failed`);
    error.telegramCode = json.error_code || r.status;
    error.notModified = typeof json.description==='string'&&json.description.includes('message is not modified');
    throw error;
  }
  return json.result;
}
const say = (env,chat_id,text,reply_markup) => tg(env,'sendMessage', {
  chat_id,text,...(reply_markup ? {reply_markup}:{}),link_preview_options:{is_disabled:true}
});
async function rich(env,chat_id,text,reply_markup,editMessageId=null) {
  const common={chat_id,text,parse_mode:'HTML',...(reply_markup?{reply_markup}:{}),link_preview_options:{is_disabled:true}};
  if(Number.isSafeInteger(editMessageId)&&editMessageId>0){
    try { return await tg(env,'editMessageText',{...common,message_id:editMessageId}); }
    catch(err){
      if(err.notModified) return true;
      // Stale/old messages may not be editable. Send the updated card instead.
      console.warn('Card edit unavailable; sending a fresh card');
    }
  }
  return tg(env,'sendMessage',common);
}
const present = (env,id,view,editMessageId=null) => rich(env,id,view.text,view.reply_markup,editMessageId);

async function load(env, id) {
  const r = await env.DB.prepare('SELECT * FROM routes WHERE user_id=?').bind(id).first();
  if (!r) return empty();
  return {
    origin: pointMaybe(r.o_lat,r.o_lon), destination:pointMaybe(r.d_lat,r.d_lon),
    pending:pointMaybe(r.p_lat,r.p_lon), pendingId:r.pending_id, expecting:r.expecting, updatedAt:r.updated_at
  };
}
function pointMaybe(a,b) { return a === null || a === undefined || b === null || b === undefined ? null : point(a,b); }
async function save(env,id,r) {
  await env.DB.prepare(`INSERT INTO routes
    (user_id,o_lat,o_lon,d_lat,d_lon,p_lat,p_lon,pending_id,expecting,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET
    o_lat=excluded.o_lat,o_lon=excluded.o_lon,d_lat=excluded.d_lat,d_lon=excluded.d_lon,
    p_lat=excluded.p_lat,p_lon=excluded.p_lon,pending_id=excluded.pending_id,
    expecting=excluded.expecting,updated_at=excluded.updated_at`)
    .bind(id,r.origin?.lat??null,r.origin?.lon??null,r.destination?.lat??null,r.destination?.lon??null,
      r.pending?.lat??null,r.pending?.lon??null,r.pendingId??null,r.expecting??null,r.updatedAt??NOW()).run();
}
function freshPrivateDraft(route,names) {
  if(reusableDraft(route,route.updatedAt,NOW())) return;
  if(!route.origin&&!route.destination&&Number.isSafeInteger(route.updatedAt)&&
    NOW()>=route.updatedAt&&NOW()-route.updatedAt<ROUTE_DRAFT_TTL) return;
  route.origin=null;route.destination=null;route.expecting=null;
  names.o='';names.d='';
  route.updatedAt=NOW();
}
async function forget(env,id) {
  await env.DB.prepare('DELETE FROM share_names WHERE owner_id=?').bind(id).run();
  await env.DB.prepare('DELETE FROM shared_routes WHERE owner_id=?').bind(id).run();
  await env.DB.prepare('DELETE FROM route_names WHERE user_id=?').bind(id).run();
  await env.DB.prepare('DELETE FROM routes WHERE user_id=?').bind(id).run();
}
async function revokeShares(env,id) {
  // Revoke access to group shares without deleting the actor's scoped routes.
  await env.DB.prepare(`UPDATE group_route_links SET destination_json=
    json_set(json_remove(destination_json,'$.shared_snapshot','$.share_nonce'),'$.share_revoked',json('true'),
      '$.share_revision',COALESCE(json_extract(destination_json,'$.share_revision'),0)+1)
    WHERE user_id=?`).bind(id).run();
  await env.DB.prepare('DELETE FROM share_names WHERE owner_id=?').bind(id).run();
  await env.DB.prepare('DELETE FROM shared_routes WHERE owner_id=?').bind(id).run();
}
async function createShare(env,id,r) {
  if (!r.origin || !r.destination) return present(env,id,renderShare({lang:env.UI_LANG,button:rowButton}));
  const names=await routeLabels(env,id,r);
  const shareableNames=await getNames(env,id);
  const token = crypto.randomUUID().replace(/-/g,'');
  const expires = NOW()+SHARE_TTL_SECONDS;
  await env.DB.prepare(`INSERT INTO shared_routes
    (owner_id,token,o_lat,o_lon,d_lat,d_lon,created_at,expires_at)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(owner_id) DO UPDATE SET
      token=excluded.token,o_lat=excluded.o_lat,o_lon=excluded.o_lon,
      d_lat=excluded.d_lat,d_lon=excluded.d_lon,
      created_at=excluded.created_at,expires_at=excluded.expires_at`)
    .bind(id,token,r.origin.lat,r.origin.lon,r.destination.lat,r.destination.lon,NOW(),expires).run();
  await env.DB.prepare(`INSERT INTO share_names(owner_id,token,o_name,d_name) VALUES (?,?,?,?)
    ON CONFLICT(owner_id) DO UPDATE SET token=excluded.token,o_name=excluded.o_name,d_name=excluded.d_name`)
    .bind(id,token,shareableNames.o||'',shareableNames.d||'').run();
  const bot = await tg(env,'getMe',{});
  const username=bot?.username;
  if (!username || !/^[A-Za-z0-9_]{5,32}$/.test(username)) throw new Error('Telegram getMe missing username');
  const link=shareUrl(username,token);
  const visible={o:titleFor(names.o,'o',env.UI_LANG),d:titleFor(names.d,'d',env.UI_LANG)};
  await metric(env,'share_created',await registerAudience(env,id,env.UI_LANG),env.UI_LANG);
  return present(env,id,renderShare({lang:env.UI_LANG,names:visible,link,button:rowButton}));
}
async function importSharedRoute(env,id,token) {
  if (!SHARE_TOKEN_REGEX.test(token)) return say(env,id,L(env,'⚠️ Некорректная ссылка на маршрут.','⚠️ Yo‘nalish havolasi noto‘g‘ri.'));
  const shared=await env.DB.prepare(`SELECT o_lat,o_lon,d_lat,d_lon FROM shared_routes
    WHERE token=? AND expires_at>?`).bind(token,NOW()).first();
  if (!shared) return say(env,id,L(env,
    '⌛ Ссылка недоступна: срок истёк или автор отозвал её. Попросите новую.',
    '⌛ Havola muddati tugagan yoki egasi uni bekor qilgan. Yangi havola so‘rang.'));
  const origin=point(shared.o_lat,shared.o_lon),destination=point(shared.d_lat,shared.d_lon);
  if (!origin || !destination) return say(env,id,L(env,'⚠️ Координаты маршрута повреждены.','⚠️ Yo‘nalish koordinatalari noto‘g‘ri.'));
  const route=empty();route.origin=origin;route.destination=destination;
  await save(env,id,route);
  const src=await env.DB.prepare('SELECT o_name,d_name FROM share_names WHERE token=?').bind(token).first();
  if(src) await putNames(env,id,{o:src.o_name||'',d:src.d_name||'',p:'',expecting:''});
  else await putNames(env,id,blankNames());
  await metric(env,'share_opened',await registerAudience(env,id,env.UI_LANG,'shared'),env.UI_LANG);
  await routeCompleted(env,id,env.UI_LANG);
  return show(env,id);
}
async function welcome(env,id,editMessageId=null) {
  return present(env,id,renderWelcome({lang:env.UI_LANG,env,button:rowButton}),editMessageId);
}
async function demo(env,id,editMessageId=null) {
  return present(env,id,renderDemo({lang:env.UI_LANG,env,button:rowButton}),editMessageId);
}
async function privacy(env,id,editMessageId=null) {
  return present(env,id,renderPrivacy({lang:env.UI_LANG,env,button:rowButton}),editMessageId);
}
const privateRouteVersion = r => JSON.stringify([r.origin,r.destination,r.pending,r.pendingId,r.expecting,r.updatedAt]);
function addressSlot(route) {
  return !route.pending && ['o','d'].includes(route.expecting) && !(route.origin && route.destination) &&
    Number.isSafeInteger(route.updatedAt) && NOW()>=route.updatedAt && NOW()-route.updatedAt<ROUTE_DRAFT_TTL ? route.expecting : null;
}
const privateAddressScope = (id,route) => ['private',id,route.pendingId,route.expecting];

async function updateAddressDraft(env,id,before,after) {
  const result=await env.DB.prepare(`UPDATE routes SET o_lat=?,o_lon=?,d_lat=?,d_lon=?,
    pending_id=?,expecting=?,updated_at=? WHERE user_id=? AND pending_id IS ? AND expecting=?
    AND updated_at=? AND updated_at>? AND p_lat IS NULL AND p_lon IS NULL
    AND o_lat IS ? AND o_lon IS ? AND d_lat IS ? AND d_lon IS ?`)
    .bind(after.origin?.lat??null,after.origin?.lon??null,after.destination?.lat??null,after.destination?.lon??null,
      after.pendingId,after.expecting,after.updatedAt,id,before.pendingId,before.expecting,before.updatedAt,NOW()-ROUTE_DRAFT_TTL,
      before.origin?.lat??null,before.origin?.lon??null,before.destination?.lat??null,before.destination?.lon??null).run();
  return Number(result?.meta?.changes ?? result?.changes ?? 0)>0;
}

async function suggestPrivateAddress(env,id,query,draft,slot) {
  const updated={...draft,pendingId:'a_'+crypto.randomUUID().replace(/-/g,'')};
  if (!await updateAddressDraft(env,id,draft,updated)) return;
  const {candidates,available}=await searchAddresses(env,query,env.UI_LANG);
  const choices=await signAddressChoices(env.WEBHOOK_SECRET,candidates,privateAddressScope(id,updated));
  const current=await load(env,id);
  if (addressSlot(current)!==slot || privateRouteVersion(current)!==privateRouteVersion(updated)) return;
  return present(env,id,renderAddressChoices({lang:env.UI_LANG,slot,choices,available,env,button:(label,code)=>rowButton(label,'adr:'+code)}));
}
async function show(env,id,editMessageId=null) {
  const r=await load(env,id);
  const version=privateRouteVersion(r);
  if(Boolean(r.origin)!==Boolean(r.destination)&&!reusableDraft(r,r.updatedAt,NOW())) {
    r.origin=null;r.destination=null;r.expecting=null;
  }
  const names=r.origin||r.destination?await routeLabels(env,id,r):blankNames();
  // A newer message may have started another trip while the geocoder was running.
  if(privateRouteVersion(await load(env,id))!==version) return;
  return present(env,id,renderRoute({lang:env.UI_LANG,route:r,names,env,button:rowButton}),editMessageId);
}
async function moreMenu(env,id,editMessageId=null) {
  return present(env,id,renderMore({lang:env.UI_LANG,env,button:rowButton}),editMessageId);
}
async function sourcesMenu(env,id,editMessageId=null) {
  return present(env,id,renderSources({lang:env.UI_LANG,env,button:rowButton}),editMessageId);
}
async function resetPrompt(env,id,editMessageId=null) {
  return present(env,id,renderReset({lang:env.UI_LANG,env,button:rowButton}),editMessageId);
}
async function acceptPoint(env,id,p,source='',name='',addressDraft=null) {
  const r=addressDraft?{...addressDraft}:await load(env,id);
  const names=await getNames(env,id);
  name=normalizeName(name);
  freshPrivateDraft(r,names);
  if (addressDraft && !r.expecting) return;
  if(r.expecting==='o'||r.expecting==='d') {
    const isOrigin=r.expecting==='o';
    r[isOrigin?'origin':'destination']=p;
    r.expecting=missingRouteSlot(r);r.pending=null;r.pendingId=null;r.updatedAt=NOW();
    names[isOrigin?'o':'d']=name;names.p='';names.expecting='';
    if (addressDraft) {
      if (!await updateAddressDraft(env,id,addressDraft,r)) return;
    } else await save(env,id,r);
    await putNames(env,id,names);
    if (r.origin && r.destination) await routeCompleted(env,id,env.UI_LANG);
    return show(env,id);
  }
  r.pending=p;r.pendingId=crypto.randomUUID().replace(/-/g,'').slice(0,10);
  names.p=name;names.expecting='';
  await save(env,id,r);await putNames(env,id,names);
  const display=(name?localizeName(name,env.UI_LANG):await reverseName(env,p,env.UI_LANG))||L(env,'Точка на карте','Xaritadagi nuqta');
  if((await load(env,id)).pendingId!==r.pendingId) return;
  return present(env,id,renderPending({lang:env.UI_LANG,point:p,display,source,env,
    button:(text,action)=>rowButton(text,action.startsWith('p:')?`${action}:${r.pendingId}`:action)}));
}
async function acceptRoute(env,id,result) {
  const r=empty();r.origin=result.origin;r.destination=result.destination;
  await save(env,id,r);await putNames(env,id,blankNames());
  await routeCompleted(env,id,env.UI_LANG);
  return show(env,id);
}
async function processMessage(env,m) {
  if (m.chat?.type==='group' || m.chat?.type==='supergroup') return processGroupMessage(env,m,{tg,userLanguage});
  if (m.chat?.type!=='private' || m.from?.is_bot || !Number.isSafeInteger(m.from?.id) || m.from.id<=0 || m.chat.id!==m.from.id) return;
  const raw=m.text??m.caption??'';
  if(typeof raw!=='string') return;
  const id=m.from.id, text=raw.trim();
  env.UI_LANG=await userLanguage(env,id,m.from?.language_code||'');
  const startMatch=/^\/start(?:@\w+)?(?:\s+(\S+))?\s*$/i.exec(text);
  const campaign=startMatch?.[1]?.startsWith('src_')?startMatch[1].slice(4).toLowerCase():
    startMatch?.[1]?.startsWith('r_')?'shared':startMatch?.[1]?.startsWith('g_')?'group_shared':'organic';
  await registerAudience(env,id,env.UI_LANG,campaign);
  if (startMatch) {
    if (startMatch[1]?.startsWith('g_')) return importGroupRoute(env,id,startMatch[1].slice(2));
    if (startMatch[1]?.startsWith('r_')) return importSharedRoute(env,id,startMatch[1].slice(2));
    return welcome(env,id);
  }
  if (/^\/(lang|language|til)(?:@\w+)?(?:\s|$)/i.test(text)) return languageMenu(env,id);
  if (/^\/help(?:@\w+)?(?:\s|$)/i.test(text)) return present(env,id,renderHelp({lang:env.UI_LANG,button:rowButton}));
  if (/^\/invite(?:@\w+)?(?:\s|$)/i.test(text)) return present(env,id,renderInvite({lang:env.UI_LANG,env,button:rowButton}));
  if (/^\/share(?:@\w+)?(?:\s|$)/i.test(text)) return createShare(env,id,await load(env,id));
  if (/^\/revoke(?:@\w+)?(?:\s|$)/i.test(text)) {
    await revokeShares(env,id);return say(env,id,L(env,'🚫 Общая ссылка отозвана. Ваш личный маршрут сохранён.','🚫 Umumiy havola bekor qilindi. Shaxsiy yo‘nalishingiz saqlandi.'));
  }
  if (/^\/privacy(?:@\w+)?(?:\s|$)/i.test(text)) return privacy(env,id);
  if (/^\/sources(?:@\w+)?(?:\s|$)/i.test(text)) return sourcesMenu(env,id);
  if (/^\/stats(?:@\w+)?(?:\s|$)/i.test(text)) return ownerStats(env,id);
  if (/^\/myid(?:@\w+)?(?:\s|$)/i.test(text)) return say(env,id,`Telegram ID: ${id}`);
  if (/^\/delete(?:@\w+)?(?:\s|$)/i.test(text)) {
    await forget(env,id);
    await env.DB.prepare('DELETE FROM group_route_context WHERE user_id=?').bind(id).run();
    await env.DB.prepare('DELETE FROM group_route_links WHERE user_id=?').bind(id).run();
    try { await env.DB.prepare('DELETE FROM acquisition_users WHERE user_id=?').bind(id).run(); } catch {}
    await env.DB.prepare('DELETE FROM user_languages WHERE user_id=?').bind(id).run();
    return rich(env,id,L(env,'✅ Данные маршрута и настройки удалены.','✅ Yo‘nalish va sozlamalar o‘chirildi.'));
  }
  if (/^\/reset(?:@\w+)?(?:\s|$)/i.test(text)) {
    await forget(env,id);return show(env,id);
  }
  if (/^\/route(?:@\w+)?(?:\s|$)/i.test(text)) return show(env,id);
  const loc=m.location || m.venue?.location;
  if (loc) {
    const p=point(loc.latitude,loc.longitude);
    if (p) return acceptPoint(env,id,p,'Telegram',m.venue?.title||m.venue?.address||'');
  }
  const input=messageMapInput(m);
  try {
    const parsed=await parseSharedText(input.text,input);
    if (parsed?.origin && parsed?.destination) return acceptRoute(env,id,parsed);
    if (parsed?.point) return acceptPoint(env,id,parsed.point,parsed.source);
  } catch (err) {
    return rich(env,id,inputErrorCard(env.UI_LANG),
      keyboard([[rowButton(L(env,'❔ Как отправить место','❔ Manzilni qanday yuborish'),'help')]]));
  }
  const query=!input.urls.length && addressQuery(text,true);
  if (query) {
    const draft=await load(env,id), slot=addressSlot(draft);
    if (slot) return suggestPrivateAddress(env,id,query,draft,slot);
  }
  return rich(env,id,L(env,
    '📍 <b>Отправьте геолокацию, ссылку на метку или координаты</b>\n\nКоординаты можно ввести как <code>41.25, 69.5</code>.',
    '📍 <b>Geolokatsiya, xarita havolasi yoki koordinatalarni yuboring</b>\n\nKoordinatalarni <code>41.25, 69.5</code> shaklida yuboring.'),
    keyboard([[rowButton(L(env,'❔ Помощь','❔ Yordam'),'help')]]));
}
async function processCallback(env,c) {
  const id = c.from?.id;
  if (typeof c.id!=='string' || !c.id || c.id.length>256) return;
  const data=typeof c.data==='string'?c.data:'';
  if (data.startsWith('g:')) return processGroupCallback(env,c,{tg,userLanguage});
  const allowed = /^(?:lang:(?:menu|ru|uz)|p:[od]:[a-f0-9]{10}|adr:[A-Za-z0-9_-]{27}|ask:[od]|share|revoke|name:[od]|welcome|demo|help|more|invite|sources|show|reset(?::(?:ask|confirm))?|swap|chooser|map:[od])$/.test(data);
  // Group controls are handled above with their own ownership/context checks.
  // Legacy private buttons copied into groups must still be rejected.
  const privateContext=Number.isSafeInteger(id)&&id>0&&!c.from?.is_bot&&
    c.message?.chat?.type==='private'&&c.message.chat.id===id&&c.message.date!==0&&!c.inline_message_id;
  try {
    await tg(env,'answerCallbackQuery',{callback_query_id:c.id,
      ...(!privateContext?{text:String(c.from?.language_code||'').startsWith('uz')?'Botning shaxsiy chatini oching.':'Откройте личный чат бота.'}:{})});
  } catch (error) {
    if (error.telegramCode===400 || error.telegramCode===403) return;
    console.warn('Callback acknowledgement unavailable');
    return;
  }
  if (!privateContext || !allowed || new TextEncoder().encode(data).byteLength>64) return;
  env.UI_LANG=await userLanguage(env,id,c.from?.language_code||'');
  const r=await load(env,id);
  const mid=c.message?.message_id;
  if (data.startsWith('adr:')) {
    if (!addressSlot(r) || !r.pendingId?.startsWith('a_')) return;
    const selected=await openAddressChoice(env.WEBHOOK_SECRET,data.slice(4),privateAddressScope(id,r));
    if (!selected) return;
    return acceptPoint(env,id,selected,'',addressChoiceLabel(c.message,data),r);
  }
  if (data==='lang:menu') return languageMenu(env,id,mid);
  if (data==='lang:ru'||data==='lang:uz') {
    await setUserLanguage(env,id,data.slice(5));
    return show(env,id,mid);
  }
  if (data.startsWith('p:')) {
    const parts=data.split(':');
    if (parts.length!==3 || !r.pending || parts[2]!==r.pendingId || !['o','d'].includes(parts[1])) {
      return say(env,id,L(env,'Эта кнопка устарела. Пришлите геолокацию повторно.','Bu tugma eskirgan. Geolokatsiyani qayta yuboring.'));
    }
    const names=await getNames(env,id);
    freshPrivateDraft(r,names);
    r[parts[1]==='o'?'origin':'destination']=r.pending;
    names[parts[1]]=names.p||'';names.p='';names.expecting='';
    r.pending=null;r.pendingId=null;r.expecting=missingRouteSlot(r);r.updatedAt=NOW();
    await save(env,id,r);await putNames(env,id,names);
    if(r.origin&&r.destination) await routeCompleted(env,id,env.UI_LANG);
    return show(env,id,mid);
  }
  if (data==='ask:o' || data==='ask:d') {
    const names=await getNames(env,id);names.expecting='';names.p='';
    freshPrivateDraft(r,names);
    r.expecting = data.slice(-1);r.pending=null;r.pendingId=null;
    await save(env,id,r);await putNames(env,id,names);
    return present(env,id,renderAsk({lang:env.UI_LANG,slot:r.expecting,button:rowButton}));
  }
  if (data==='share') return createShare(env,id,r);
  if (data==='revoke') {
    await revokeShares(env,id);
    return say(env,id,L(env,'🚫 Ссылка отозвана. Ваш маршрут сохранён.','🚫 Havola bekor qilindi. Yo‘nalishingiz saqlandi.'));
  }
  if (data==='name:o'||data==='name:d') {
    const names=await getNames(env,id);names.expecting='';await putNames(env,id,names);
    return say(env,id,L(env,'Эта кнопка больше не используется. Отправьте /route.','Bu tugma endi ishlamaydi. /route yuboring.'));
  }

  if (data==='welcome') return welcome(env,id,mid);
  if (data==='demo') return demo(env,id,mid);
  if (data==='help') return present(env,id,renderHelp({lang:env.UI_LANG,button:rowButton}),mid);
  if (data==='more') return moreMenu(env,id,mid);
  if (data==='invite') return present(env,id,renderInvite({lang:env.UI_LANG,env,button:rowButton}),mid);
  if (data==='sources') return sourcesMenu(env,id,mid);
  if (data==='show') return show(env,id,mid);
  if (data==='reset' || data==='reset:ask') return resetPrompt(env,id,mid);
  if (data==='reset:confirm') { await forget(env,id);return show(env,id,mid); }
  if (data==='swap') {
    const temp=r.origin;r.origin=r.destination;r.destination=temp;
    r.expecting=null;r.pending=null;r.pendingId=null;
    const names=await getNames(env,id);const tempN=names.o;names.o=names.d;names.d=tempN;
    names.expecting='';await putNames(env,id,names);
    await save(env,id,r);return show(env,id,mid);
  }
  if (data==='chooser') {
    if (!r.origin && !r.destination) return say(env,id,L(env,'Сначала отправьте геолокацию.','Avval geolokatsiya yuboring.'));
    if (r.origin && r.destination) { const view=renderChooser({lang:env.UI_LANG,button:rowButton}); return say(env,id,view.text,view.reply_markup); }
    return sendMap(env,id,r.origin||r.destination);
  }
  if (data==='map:o' && r.origin) return sendMap(env,id,r.origin);
  if (data==='map:d' && r.destination) return sendMap(env,id,r.destination);
}
async function sendMap(env,id,p) {
  await tg(env,'sendLocation',{chat_id:id,latitude:p.lat,longitude:p.lon});
  return rich(env,id,renderMapSent({lang:env.UI_LANG}).text);

}
async function dispatch(env,update) {
  if (update.message) return processMessage(env,update.message);
  if (update.callback_query) return processCallback(env,update.callback_query);
}
async function importGroupRoute(env,id,token) {
  const destination=await readGroupLink(env,token);
  if (!destination) return say(env,id,L(env,
    '⌛ Ссылка из группы недоступна или истекла. Создайте новую командой /route@YOL1_BOT.',
    '⌛ Guruh havolasi mavjud emas yoki muddati tugagan. /route@YOL1_BOT bilan yangisini yarating.'));
  if (destination.kind==='address') {
    // A text search must never silently overwrite an existing precise private route.
    return rich(env,id,L(env,'📍 <b>Уточните пункт назначения</b>\n','📍 <b>Borish nuqtasini aniqlashtiring</b>\n')+
      escapeTelegramHTML(destination.address)+L(env,
        '\n\nНайдите точную точку на карте. Нажмите «Указать назначение», затем пришлите её геолокацию. Текущий маршрут пока сохранён.',
        '\n\nXaritada aniq nuqtani toping. «Borish nuqtasini tanlash»ni bosing, so‘ng lokatsiyasini yuboring. Joriy yo‘nalish hozircha saqlanadi.'),
      keyboard([[urlButton(L(env,'🗺 Найти адрес','🗺 Manzilni topish'),addressSearchURL(destination.address))],
        [rowButton(L(env,'📍 Указать назначение','📍 Borish nuqtasini tanlash'),'ask:d')]]));
  }
  const route=empty();
  if(destination.kind==='route') {
    route.origin=destination.origin||null;
    route.destination=destination.destination||null;
  } else route.destination=destination.point;
  await save(env,id,route);
  await putNames(env,id,{...blankNames(),
    o:destination.kind==='route'?destination.originName||'':'',
    d:destination.kind==='route'?destination.destinationName||'':destination.name||''});
  await metric(env,'share_opened',await registerAudience(env,id,env.UI_LANG,'group_shared'),env.UI_LANG);
  if(route.origin&&route.destination) await routeCompleted(env,id,env.UI_LANG);
  return show(env,id);
}

const TOO_LARGE=Symbol('oversized update');
async function readUpdate(request) {
  const reader=request.body?.getReader();
  if (!reader) throw new Error('Invalid JSON');
  const chunks=[];let size=0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.byteLength;
      if(size>65536) { await reader.cancel(); return TOO_LARGE; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return JSON.parse(new TextDecoder().decode(bytes));
}
async function signNavigatorURI(url,client,keyPem) {
  if(!/^[a-zA-Z0-9_-]{1,60}$/.test(client)) throw Error('Invalid Navi client');
  const unsigned=url+'&client='+encodeURIComponent(client);
  const stripped=keyPem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,'');
  const der=Uint8Array.from(atob(stripped),c=>c.charCodeAt(0));
  const key=await crypto.subtle.importKey('pkcs8',der,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,new TextEncoder().encode(unsigned));
  const b64=btoa(String.fromCharCode(...new Uint8Array(signature)));
  return unsigned+'&signature='+encodeURIComponent(b64);
}
function navigatorPoint(params,slot) {
  const lat=params.getAll('lat_'+slot), lon=params.getAll('lon_'+slot);
  return lat.length===1 && lon.length===1 ? point(lat[0],lon[0]) : null;
}
const headers = {'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'};
export default {
  async fetch(request,env) {
    const u=new URL(request.url);
    if (request.method==='GET' && u.pathname==='/health') return new Response('1YOL ready\n',{headers});
    if (request.method==='GET' && u.pathname==='/navigator') {
      const to=navigatorPoint(u.searchParams,'to');
      const from=navigatorPoint(u.searchParams,'from');
      if (!to) return new Response('Invalid destination',{status:400,headers});
      if (!from && (u.searchParams.has('lat_from') || u.searchParams.has('lon_from')))
        return new Response('Invalid origin',{status:400,headers});
      let uri=navRouteURI(from,to);
      if (env.NAVI_CLIENT_ID && env.NAVI_SIGNING_KEY_PEM_PKCS8) {
        try {uri=await signNavigatorURI(uri,env.NAVI_CLIENT_ID,env.NAVI_SIGNING_KEY_PEM_PKCS8);} catch(e){console.error('Navigator signing failed');}
      }
      const lang=u.searchParams.get('lang')==='uz'?'uz':'ru';
      const route={origin:from,destination:to};
      const html=navLandingHTML(uri,googleRouteUrl(route),lang,yandexWebRouteUrl(from,to),appleRouteUrl(route),
        {twoGis:twoGisRouteUrl(from,to),waze:wazeRouteUrl(to),hasOrigin:Boolean(from)});
      return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store, private','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
    }
    if (request.method!=='POST' || u.pathname!=='/telegram') return new Response('Not found',{status:404,headers});
    if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET || !env.DB) return new Response('Not configured',{status:503,headers});
    if (request.headers.get('X-Telegram-Bot-Api-Secret-Token')!==env.WEBHOOK_SECRET)
      return new Response('Forbidden',{status:403,headers});
    if ((Number(request.headers.get('Content-Length'))||0)>65536)
      return new Response('Payload too large',{status:413,headers});
    let update;
    try {update=await readUpdate(request);}
    catch {return new Response('Invalid JSON',{status:400,headers});}
    if (update===TOO_LARGE) return new Response('Payload too large',{status:413,headers});
    if (!Number.isSafeInteger(update?.update_id) || update.update_id<0) return new Response('Invalid update',{status:400,headers});
    try {
      const receivedAt=NOW(), claim=-(receivedAt+UPDATE_CLAIM_SECONDS), id=update.update_id;
      // A negative timestamp stores the deadline of an in-flight update in the existing table.
      // Positive timestamps remain the receipts written by both old and new releases.
      const acquired=await env.DB.prepare(`INSERT INTO processed_updates(update_id,created_at) VALUES (?,?)
        ON CONFLICT(update_id) DO UPDATE SET created_at=excluded.created_at
        WHERE processed_updates.created_at BETWEEN ? AND -1 RETURNING update_id`)
        .bind(id,claim,-receivedAt).first();
      if (!acquired) {
        const existing=await env.DB.prepare('SELECT created_at FROM processed_updates WHERE update_id=?').bind(id).first();
        if (existing && existing.created_at>=0) return new Response('ok',{headers});
        return new Response('Update in progress',{status:503,headers});
      }
      try { await dispatch(Object.assign(Object.create(env), {PUBLIC_ORIGIN:u.origin}),update); }
      catch(error) {
        if(error?.telegramCode!==400 && error?.telegramCode!==403) {
          await env.DB.prepare('DELETE FROM processed_updates WHERE update_id=? AND created_at=?').bind(id,claim).run();
          throw error;
        }
        console.warn('Telegram rejected update action; retry suppressed');
      }
      await env.DB.prepare('UPDATE processed_updates SET created_at=? WHERE update_id=? AND created_at=?')
        .bind(NOW(),id,claim).run();
      return new Response('ok',{headers});
    } catch(e) {
      console.error('Webhook handler failed'); // Never log raw user updates, URLs, or credentials.
      return new Response('Retry later',{status:500,headers});
    }
  },
  async scheduled(event,env,ctx) {
    const groupCleanup=Promise.all([
      env.DB.prepare('DELETE FROM group_route_context WHERE expires_at<=?').bind(NOW()).run(),
      env.DB.prepare('DELETE FROM group_route_links WHERE expires_at<=?').bind(NOW()).run(),
      env.DB.prepare('DELETE FROM group_command_limits WHERE next_at<=?').bind(NOW()).run()
    ]);
    if(event.cron==='*/15 * * * *') {ctx.waitUntil(groupCleanup);return;}
    ctx.waitUntil(Promise.all([
      groupCleanup,
      env.DB.prepare('DELETE FROM routes WHERE updated_at<?').bind(NOW()-7*86400).run(),
      env.DB.prepare('DELETE FROM shared_routes WHERE expires_at<?').bind(NOW()).run(),
      env.DB.prepare('DELETE FROM share_names WHERE token NOT IN (SELECT token FROM shared_routes)').run(),
      env.DB.prepare('DELETE FROM route_names WHERE user_id NOT IN (SELECT user_id FROM routes)').run(),
      env.DB.prepare(`DELETE FROM processed_updates WHERE (created_at>=0 AND created_at<?) OR created_at BETWEEN ? AND -1`)
        .bind(NOW()-14*86400,-NOW()).run(),
      env.DB.prepare('DELETE FROM address_cache WHERE updated_at<?').bind(NOW()-30*86400).run(),
      env.DB.prepare('DELETE FROM acquisition_users WHERE first_seen<?').bind(NOW()-30*86400).run(),
      env.DB.prepare('DELETE FROM analytics_daily WHERE day<?').bind(new Date(Date.now()-90*86400000).toISOString().slice(0,10)).run()
    ]));
  }
};
