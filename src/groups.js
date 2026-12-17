import { point, parseSharedText, hasMapInput, messageMapInput } from './links.js';
import { reverseName, localizeName } from './addresses.js';
import { escapeTelegramHTML, inputErrorCard } from './ui.js';
import { reusableDraft, missingRouteSlot } from './route-state.js';
import { renderRoute, renderPending, renderWelcome, renderHelp, renderMore, renderInvite, renderReset, renderLanguage,
  renderSources, renderDemo, renderChooser, renderMapSent, renderAsk, renderShare, renderPrivacy, renderAddressChoices } from './views.js';
import { addressQuery, searchAddresses, signAddressChoices, openAddressChoice, addressChoiceLabel } from './address-search.js';

export const GROUP_LINK_TTL = 15 * 60;
const TOKEN = /^[a-f0-9]{32}$/;
const now = () => Math.floor(Date.now() / 1000);
const positiveId = id => Number.isSafeInteger(id) && id > 0;
const label = value => String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
const labelInLanguage = (name, lang) => label(lang === 'uz' && /[А-Яа-яЁёЎўҒғҚқҲҳ]/u.test(name) ? localizeName(name, lang) : name);
const choose = (lang, ru, uz) => lang === 'uz' ? uz : ru;
const urlButton = (text, url) => ({text, url});
const actionButton = (text, action, token) => ({text, callback_data: `g:${action}:${token}`});
const changes = result => Number(result?.meta?.changes ?? result?.changes ?? 0);
const numericPoint = value => value && typeof value.lat === 'number' && typeof value.lon === 'number' ? point(value.lat, value.lon) : null;
const thread = message => message.message_thread_id || 0;
export const botUsername = env => /^[A-Za-z0-9_]{5,32}$/.test(env.BOT_USERNAME || '') ? env.BOT_USERNAME : 'YOL1_BOT';

export function groupCommand(text, username) {
  const match = /^\/([a-z][a-z0-9_]{0,31})(?:@([a-z0-9_]{5,32}))?(?:\s+([\s\S]*))?$/i.exec(typeof text === 'string' ? text.trim() : '');
  if (!match || (match[2] && match[2].toLowerCase() !== username.toLowerCase())) return null;
  const name = match[1].toLowerCase();
  return ['start', 'help', 'route', 'privacy', 'share', 'lang', 'reset', 'revoke', 'sources', 'invite'].includes(name)
    ? {name, argument: (match[3] || '').trim()} : null;
}

function messageText(message) {
  const value = message.text ?? message.caption ?? '';
  return typeof value === 'string' ? value.trim() : '';
}

function telegramDestination(message) {
  const location = message.location || message.venue?.location;
  if (!location || typeof location.latitude !== 'number' || typeof location.longitude !== 'number') return null;
  const p = point(location.latitude, location.longitude);
  const nativeTitle = label(message.venue?.title || message.venue?.address);
  return p ? {kind: 'point', point: p, name: nativeTitle, nativeTitle, source: 'Telegram'} : null;
}

async function parseDestination(input, allowAddress = false) {
  if (input.location || input.venue?.location) return telegramDestination(input);
  const text = messageText(input);
  if (text.length > 4096) return null;
  const mapInput = messageMapInput(input);
  try {
    const parsed = await parseSharedText(mapInput.text, mapInput);
    if (parsed?.origin && parsed?.destination) return {kind: 'route', origin: parsed.origin, destination: parsed.destination, originName: '', destinationName: '', source: label(parsed.source).slice(0, 60)};
    if (parsed?.point) return {kind: 'point', point: parsed.point, name: '', source: label(parsed.source).slice(0, 60)};
  } catch { return null; }
  if (allowAddress && !mapInput.urls.length && text && text.length <= 300 && !/[\u0000-\u001f\u007f]/.test(text) &&
    !/(?:https?:|geo:|yandexnavi:|dgis:|waze:|^\/)/i.test(text) && /\p{L}/u.test(text)) return {kind: 'address', address: text};
  return null;
}

export async function groupDestination(message, argument) {
  if (argument) return parseDestination({text: argument}, true);
  const reply = message.reply_to_message;
  if (!reply || reply.chat?.id !== message.chat.id || (reply.message_thread_id !== undefined && reply.message_thread_id !== thread(message))) return null;
  return parseDestination(reply, true);
}

// Public handoffs omit callback ownership and message metadata.
export function validGroupDestination(value) {
  const language = value?.language === 'uz' ? 'uz' : 'ru';
  if (value?.kind === 'point') {
    const p = numericPoint(value.point);
    return p ? {kind: 'point', point: p, name: label(value.name), language} : null;
  }
  if (value?.kind === 'route') {
    const origin = numericPoint(value.origin), destination = numericPoint(value.destination);
    if (!origin && !destination) return null;
    return {kind: 'route', ...(origin ? {origin} : {}), ...(destination ? {destination} : {}),
      originName: origin ? label(value.originName || value.names?.o) : '',
      destinationName: destination ? label(value.destinationName || value.names?.d) : '', language};
  }
  if (value?.kind === 'address' && typeof value.address === 'string' && value.address.length <= 300 && value.address.trim()) return {kind: 'address', address: label(value.address), language};
  return null;
}

function cardValue(value) {
  if (value?.kind === 'empty') return {kind: 'empty', language: value.language === 'uz' ? 'uz' : 'ru'};
  const result = validGroupDestination(value);
  if (!result) return null;
  const labelLanguage = ['ru', 'uz'].includes(value.labelLanguage) ? value.labelLanguage : null;
  // Old cards only had native names. New generated names are always tagged with their language.
  // Explicit empty canonical fields distinguish generated labels during a point replacement.
  if (result.kind === 'point') {
    result.nativeTitle = Object.hasOwn(value, 'nativeTitle') ? label(value.nativeTitle) : !labelLanguage ? result.name : '';
    result.source = label(value.source).slice(0, 60);
    if (value.baseRoute?.kind === 'route') {
      const base = cardValue({...value.baseRoute, baseRoute: undefined});
      if (base) result.baseRoute = base;
    }
  } else if (result.kind === 'route') {
    if (Number.isSafeInteger(value.draftUpdatedAt) && value.draftUpdatedAt > 0) result.draftUpdatedAt = value.draftUpdatedAt;
    result.nativeOriginName = result.origin ? Object.hasOwn(value, 'nativeOriginName') ? label(value.nativeOriginName) : !labelLanguage ? result.originName : '' : '';
    result.nativeDestinationName = result.destination ? Object.hasOwn(value, 'nativeDestinationName') ? label(value.nativeDestinationName) : !labelLanguage ? result.destinationName : '' : '';
  }
  if (labelLanguage && ['point', 'route'].includes(result.kind)) result.labelLanguage = labelLanguage;
  return result;
}

async function readRecord(env, token) {
  if (!TOKEN.test(token)) return null;
  const row = await env.DB.prepare('SELECT * FROM group_route_links WHERE token=? AND expires_at>?').bind(token, now()).first();
  if (!row) return null;
  try {
    const raw = JSON.parse(row.destination_json), value = cardValue(raw);
    const snapshot = raw.shared_snapshot?.kind === 'route' ? validGroupDestination(raw.shared_snapshot) : null;
    return value ? {...row, value, languageSet: raw.language_set === true, messageId: positiveId(raw.message_id) ? raw.message_id : null,
      shareRevoked: typeof raw.share_revoked === 'boolean' ? raw.share_revoked : undefined,
      shareRevision: Number.isSafeInteger(raw.share_revision) && raw.share_revision >= 0 ? raw.share_revision : 0,
      shareNonce: typeof raw.share_nonce === 'string' && /^[a-f0-9]{8}$/.test(raw.share_nonce) ? raw.share_nonce : undefined,
      sharedSnapshot: snapshot?.origin && snapshot?.destination ? snapshot : undefined} : null;
  } catch { return null; }
}

export async function readGroupLink(env, token) {
  const match = /^([a-f0-9]{32})(?:_([a-f0-9]{8}))?$/.exec(typeof token === 'string' ? token : '');
  if (!match) return null;
  const record = await readRecord(env, match[1]);
  if (!record || record.shareRevoked === true) return null;
  if (record.shareNonce) return record.shareNonce === match[2] && record.sharedSnapshot ? validGroupDestination(record.sharedSnapshot) : null;
  // Bare links from older releases remain valid only when no explicit sharing policy was stored.
  if (match[2] || record.shareRevoked !== undefined || record.value.kind === 'empty') return null;
  return validGroupDestination(record.value.kind === 'point' && record.value.baseRoute ? record.value.baseRoute : record.value);
}

export const addressSearchURL = address => `https://yandex.ru/maps/?text=${encodeURIComponent(address)}`;

async function writeRecord(env, record, advanceRevision = false, activeSlot = null) {
  // Ordinary route/label changes cannot replace a capability or its expiry using a stale read.
  // The revision guard also stops late geocoder results restoring coordinates cleared by reset.
  const result = await env.DB.prepare(`UPDATE group_route_links SET destination_json=json_patch(?,json_object(
    'share_revoked',json(CASE json_type(destination_json,'$.share_revoked') WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE 'null' END),
    'share_nonce',json_extract(destination_json,'$.share_nonce'),
    'shared_snapshot',json(CASE json_type(destination_json,'$.shared_snapshot') WHEN 'object' THEN json_extract(destination_json,'$.shared_snapshot') ELSE 'null' END),
    'share_revision',COALESCE(json_extract(destination_json,'$.share_revision'),0)+?))
    WHERE token=? AND COALESCE(json_extract(destination_json,'$.share_revision'),0)=?
    ${activeSlot ? `AND EXISTS (SELECT 1 FROM group_route_context c WHERE c.chat_id=group_route_links.chat_id
      AND c.thread_id=group_route_links.thread_id AND c.user_id=group_route_links.user_id
      AND c.token=group_route_links.token AND c.slot=? AND c.expires_at>?)` : ''}`)
    .bind(stateJSON(record), advanceRevision ? 1 : 0, record.token, record.shareRevision || 0,
      ...(activeSlot ? [activeSlot, now()] : [])).run();
  if (changes(result)) { if (advanceRevision) record.shareRevision=(record.shareRevision||0)+1; return true; }
  await refreshRecord(env, record);
  return false;
}

function stateJSON(record) {
  return JSON.stringify({...record.value, ...(record.languageSet ? {language_set: true} : {}), ...(record.messageId ? {message_id: record.messageId} : {})});
}

async function refreshRecord(env, record) {
  const fresh = await readRecord(env, record.token);
  if (fresh) Object.assign(record, fresh);
  else {
    record.value = {kind: 'empty', language: record.value.language};
    record.shareRevoked = true;
    delete record.shareNonce;
    delete record.sharedSnapshot;
  }
  return Boolean(fresh);
}

async function ensureLabels(env, record, mode = 'show') {
  const before = JSON.stringify(record.value), value = cardValue(record.value);
  if (!value) return;
  record.value = value;
  const labels = value.kind === 'point' && mode !== 'pending' ? value.baseRoute : value;
  if (labels && ['point', 'route'].includes(labels.kind)) labels.language = value.language;
  const missingLabel = labels?.kind === 'point' ? !labels.name : labels?.kind === 'route' &&
    ((labels.origin && !labels.originName) || (labels.destination && !labels.destinationName));
  if (labels && ['point', 'route'].includes(labels.kind) && (labels.labelLanguage !== labels.language || missingLabel)) {
    const language = labels.language;
    const reuseLabels = labels.labelLanguage === language;
    const resolve = async (p, nativeName, previousName) => {
      if (!p) return '';
      if (nativeName) return labelInLanguage(nativeName, language);
      if (reuseLabels && previousName) return previousName;
      // Group coordinates must not create or refresh the shared 30-day address cache.
      // The generated label lives only inside this card's existing 15-minute record.
      try { return label(await reverseName(env, p, language, {cacheWrite: false})); }
      catch { return ''; }
    };
    if (labels.kind === 'point') labels.name = await resolve(labels.point, labels.nativeTitle, labels.name);
    else {
      [labels.originName, labels.destinationName] = await Promise.all([
        resolve(labels.origin, labels.nativeOriginName, labels.originName),
        resolve(labels.destination, labels.nativeDestinationName, labels.destinationName)
      ]);
    }
    labels.labelLanguage = language;
  }
  if (JSON.stringify(value) !== before) await writeRecord(env, record);
}

async function setContext(env, record, slot = null) {
  await env.DB.prepare(`INSERT INTO group_route_context(chat_id,thread_id,user_id,token,slot,expires_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(chat_id,thread_id,user_id) DO UPDATE SET token=excluded.token,slot=excluded.slot,expires_at=excluded.expires_at`)
    .bind(record.chat_id, record.thread_id, record.user_id, record.token, slot, record.expires_at).run();
}

async function ownContext(env, message) {
  const context = await env.DB.prepare(`SELECT token,slot FROM group_route_context
    WHERE chat_id=? AND thread_id=? AND user_id=? AND expires_at>?`)
    .bind(message.chat.id, thread(message), message.from.id, now()).first();
  if (!context) return null;
  const record = await readRecord(env, context.token);
  if (!record || record.chat_id !== message.chat.id || record.thread_id !== thread(message) || record.user_id !== message.from.id) return null;
  return {record, slot: ['o', 'd'].includes(context.slot) ? context.slot : null};
}

function routeOf(value) {
  if (value.kind === 'route') return {...value};
  if (value.kind === 'point' && value.baseRoute) return {...value.baseRoute, language: value.language};
  return {kind: 'route', originName: '', destinationName: '', nativeOriginName: '', nativeDestinationName: '', language: value.language};
}
function freshGroupDraft(value) {
  const route = routeOf(value);
  return reusableDraft(route,route.draftUpdatedAt,now()) ? route :
    {kind:'route', originName:'', destinationName:'', nativeOriginName:'', nativeDestinationName:'', language:value.language};
}

const actionNames = Object.freeze({
  'ask:o': 'ask_o', 'ask:d': 'ask_d', 'p:o': 'put_o', 'p:d': 'put_d',
  'lang:menu': 'lang', 'lang:ru': 'ru', 'lang:uz': 'uz',
  'reset:ask': 'reset', 'reset:confirm': 'reset_confirm', 'map:o': 'map_o', 'map:d': 'map_d'
});

function card(env, record, mode = 'show', slot = null) {
  const value = record.value, lang = value.language, token = record.token;
  const button = (text, action) => actionButton(text, actionNames[action] || action, token);
  const route = routeOf(value), names = {o: route.originName || '', d: route.destinationName || ''};
  const options = {lang, route, names, env, button};
  if (mode === 'ask') return renderAsk({...options, slot});
  if (mode === 'welcome') return renderWelcome(options);
  if (mode === 'help') return renderHelp(options);
  if (mode === 'more') return renderMore(options);
  if (mode === 'invite') return renderInvite(options);
  if (mode === 'reset') return renderReset(options);
  if (mode === 'lang') return renderLanguage(options);
  if (mode === 'sources') return renderSources(options);
  if (mode === 'demo') return renderDemo(options);
  if (mode === 'chooser') return renderChooser(options);
  if (mode === 'mapsent') return renderMapSent(options);
  if (mode === 'privacy') return renderPrivacy(options);
  if (mode === 'share') return renderShare({...options,
    names: record.sharedSnapshot ? {o: record.sharedSnapshot.originName, d: record.sharedSnapshot.destinationName} : names,
    link: route.origin && route.destination && record.shareNonce && !record.shareRevoked ? `https://t.me/${botUsername(env)}?start=g_${token}_${record.shareNonce}` : undefined,
    ttlSeconds: GROUP_LINK_TTL});
  if (mode === 'pending' && value.kind === 'point') return renderPending({...options, point: value.point,
    display: value.name || choose(lang, 'Точка на карте', 'Xaritadagi nuqta'), source: value.source || ''});
  if (value.kind === 'address') return {
    text: choose(lang, '📍 <b>1YOL · Уточните адрес</b>\n', '📍 <b>1YOL · Manzilni aniqlashtiring</b>\n') + escapeTelegramHTML(value.address) +
      choose(lang, '\n\nЭто поиск, пока не готовый маршрут. Выберите точку на карте и пришлите её геолокацию или ссылку.',
        '\n\nBu qidiruv, hali tayyor yo‘nalish emas. Xaritada nuqtani tanlab, lokatsiyasi yoki havolasini yuboring.'),
    parse_mode: 'HTML', link_preview_options: {is_disabled: true},
    reply_markup: {inline_keyboard: [[urlButton(choose(lang, '🗺 Найти адрес на карте', '🗺 Manzilni xaritada topish'), addressSearchURL(value.address))],
      [button(choose(lang, '← Маршрут', '← Yo‘nalish'), 'show')]]}
  };
  return renderRoute(options);
}
async function editCard(env, record, tg, mode = 'show', slot = null) {
  if (!record.messageId) return;
  if (mode === 'share') { if (!await prepareShare(env, record)) mode = 'show'; }
  else if (['show', 'map', 'pending'].includes(mode)) await ensureLabels(env, record, mode);
  try { await tg(env, 'editMessageText', {chat_id: record.chat_id, message_id: record.messageId, ...card(env, record, mode, slot)}); }
  catch { console.warn('Group card edit not confirmed; no replacement message sent'); }
}

async function claimCommand(env, message) {
  const timestamp = now();
  const receipt = await env.DB.prepare('INSERT OR IGNORE INTO group_command_limits(scope,next_at) VALUES(?,?)').bind(`message:${message.chat.id}:${message.message_id}`, timestamp + 86400).run();
  if (!changes(receipt)) return false;
  try {
    const cooldown = await env.DB.prepare(`INSERT INTO group_command_limits(scope,next_at) VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET next_at=excluded.next_at WHERE group_command_limits.next_at<=?`)
      .bind(`chat:${message.chat.id}`, timestamp + 4, timestamp).run();
    return changes(cooldown) > 0 ? {timestamp} : false;
  } catch (error) {
    await env.DB.prepare('DELETE FROM group_command_limits WHERE scope=?').bind(`message:${message.chat.id}:${message.message_id}`).run();
    throw error;
  }
}

async function releaseClaim(env, message, claim) {
  await env.DB.prepare('DELETE FROM group_command_limits WHERE scope=?').bind(`message:${message.chat.id}:${message.message_id}`).run();
  await env.DB.prepare('DELETE FROM group_command_limits WHERE scope=? AND next_at=?').bind(`chat:${message.chat.id}`, claim.timestamp + 4).run();
}

async function claimOutbound(env, chatId) {
  const timestamp = now();
  const outbound = await env.DB.prepare(`INSERT INTO group_command_limits(scope,next_at) VALUES(?,?)
    ON CONFLICT(scope) DO UPDATE SET next_at=excluded.next_at WHERE group_command_limits.next_at<=?`)
    .bind(`send:${chatId}`, timestamp + 4, timestamp).run();
  return changes(outbound) > 0;
}

async function revokeContext(env, message, exceptToken = null) {
  await env.DB.prepare(`UPDATE group_route_links SET destination_json=json_remove(json_set(destination_json,'$.share_revoked',json('true'),
    '$.share_revision',COALESCE(json_extract(destination_json,'$.share_revision'),0)+1),'$.shared_snapshot','$.share_nonce')
    WHERE chat_id=? AND thread_id=? AND user_id=?${exceptToken ? ' AND token<>?' : ''}`)
    .bind(message.chat.id, thread(message), message.from.id, ...(exceptToken ? [exceptToken] : [])).run();
}

async function clearRoute(env, record) {
  record.value = {kind: 'empty', language: record.value.language};
  // Explicit reset is the only state replacement which deliberately removes both points and capabilities.
  await env.DB.prepare(`UPDATE group_route_links SET destination_json=json_set(?,
    '$.share_revoked',json('true'),'$.share_revision',COALESCE(json_extract(destination_json,'$.share_revision'),0)+1) WHERE token=?`)
    .bind(stateJSON(record), record.token).run();
  await refreshRecord(env, record);
}

async function prepareShare(env, record) {
  // Capture before any asynchronous address lookup. A concurrent revoke/new share invalidates this intent.
  const expectedRevision = record.shareRevision || 0;
  await ensureLabels(env, record, 'share');
  const route = validGroupDestination(routeOf(record.value));
  if (!route?.origin || !route?.destination) return false;
  const nonce = crypto.randomUUID().replace(/-/g, '').slice(0, 8), expires = now() + GROUP_LINK_TTL;
  const committed = await env.DB.prepare(`UPDATE group_route_links SET destination_json=json_set(destination_json,
    '$.share_revoked',json('false'),'$.share_nonce',?,'$.shared_snapshot',json(?),
    '$.share_revision',COALESCE(json_extract(destination_json,'$.share_revision'),0)+1),expires_at=?
    WHERE token=? AND COALESCE(json_extract(destination_json,'$.share_revision'),0)=?`)
    .bind(nonce, JSON.stringify(route), expires, record.token, expectedRevision).run();
  if (!changes(committed)) { await refreshRecord(env, record); return false; }
  // Revoke other cards only after successfully committing this explicit capability.
  await revokeContext(env, {chat: {id: record.chat_id}, message_thread_id: record.thread_id, from: {id: record.user_id}}, record.token);
  // Preserve any pending slot and do not select a different historical card as the current context.
  await env.DB.prepare(`UPDATE group_route_context SET expires_at=? WHERE chat_id=? AND thread_id=? AND user_id=? AND token=?`)
    .bind(expires, record.chat_id, record.thread_id, record.user_id, record.token).run();
  await refreshRecord(env, record);
  return record.shareNonce === nonce && record.shareRevoked === false;
}

function withPoint(record, destination, slot) {
  if (destination.kind === 'route') return {...destination, nativeOriginName: destination.nativeOriginName || '', nativeDestinationName: destination.nativeDestinationName || '', language: record.value.language};
  if (destination.kind !== 'point') return null;
  const route = freshGroupDraft(record.value);
  route[slot === 'o' ? 'origin' : 'destination'] = destination.point;
  const nativeName = destination.nativeTitle || '';
  // Preserve the other endpoint's per-language label inside the existing group card.
  route[slot === 'o' ? 'originName' : 'destinationName'] = labelInLanguage(nativeName, route.language);
  route[slot === 'o' ? 'nativeOriginName' : 'nativeDestinationName'] = nativeName;
  route.draftUpdatedAt = now();
  return route;
}

const groupAddressScope = (record, slot) =>
  ['group', record.chat_id, record.thread_id, record.user_id, record.token, record.shareRevision, slot];

async function suggestGroupAddress(env, context, message, lang, query, reply) {
  const {record, slot} = context;
  record.value.language = lang;
  if (!await writeRecord(env, record, true, slot)) return;
  const {candidates, available} = await searchAddresses(env, query, lang);
  const choices = await signAddressChoices(env.WEBHOOK_SECRET, candidates, groupAddressScope(record, slot));
  const active = await ownContext(env, message);
  if (active?.slot !== slot || active.record.token !== record.token || active.record.shareRevision !== record.shareRevision) return;
  const result = await reply(renderAddressChoices({lang, slot, choices, available, env,
    button:(text, code) => ({text, callback_data:`g:a:${record.token}:${code}`})}));
  if (positiveId(result?.message_id)) {
    record.messageId = result.message_id;
    await writeRecord(env, record, false, slot);
  }
}

export async function processGroupMessage(env, message, {tg, userLanguage}) {
  if (!['group', 'supergroup'].includes(message.chat?.type) || !Number.isSafeInteger(message.chat.id) || message.chat.id >= 0 ||
    !positiveId(message.message_id) || !positiveId(message.from?.id) || message.from.is_bot || message.sender_chat ||
    (message.message_thread_id !== undefined && !positiveId(message.message_thread_id))) return;
  const username = botUsername(env), text = messageText(message), command = groupCommand(message.text, username);
  // A command for another bot must never be reinterpreted as an automatic map input.
  if (!command && /^\//.test(text)) return;
  const native = !message.text ? telegramDestination(message) : null;
  const input = messageMapInput(message);
  const mapInput = !command && hasMapInput(input.text, input);
  let query = '', activeAddress = null;
  if (!command && !native && !mapInput) {
    const replied = message.reply_to_message;
    const shaped = !input.urls.length && addressQuery(text);
    const repliedHere = replied?.chat?.id === message.chat.id &&
      (replied.message_thread_id === undefined || replied.message_thread_id === thread(message));
    query = shaped || (!input.urls.length && repliedHere ? addressQuery(text, true) : '');
    if (!query) return;
    activeAddress = await ownContext(env, message);
    if (!activeAddress?.slot || (!shaped && replied.message_id !== activeAddress.record.messageId)) return;
  }
  const claim = await claimCommand(env, message);
  if (!claim) return;
  let attemptedSend = false;
  try {
    const context = activeAddress || await ownContext(env, message);
    const lang = context?.record.languageSet ? context.record.value.language : await userLanguage(env, message.from.id, message.from.language_code || '');
    const t = (ru, uz) => choose(lang, ru, uz);
    const send = async payload => {
      // Slow short-link expansion can complete out of order; limit actual posts as well as arrivals.
      if (!await claimOutbound(env, message.chat.id)) return null;
      attemptedSend = true;
      try { return await tg(env, 'sendMessage', payload); }
      catch { console.warn('Group response not confirmed; automatic repost suppressed'); return null; }
    };
    const reply = payload => send({chat_id: message.chat.id, ...(thread(message) ? {message_thread_id: thread(message)} : {}),
      disable_notification: true, ...payload});
    const postCard = async (record, mode = 'show', slot = null) => {
      if (mode === 'share') { if (!await prepareShare(env, record)) mode = 'show'; }
      else if (['show', 'map', 'pending'].includes(mode)) await ensureLabels(env, record, mode);
      const result = await reply(card(env, record, mode, slot));
      if (positiveId(result?.message_id)) { record.messageId = result.message_id; await writeRecord(env, record); }
    };
    if (command?.name === 'revoke') {
      await revokeContext(env, message);
      await reply({text: t('🚫 Общая ссылка отозвана. Ваш личный маршрут сохранён.', '🚫 Umumiy havola bekor qilindi. Shaxsiy yo‘nalishingiz saqlandi.')});
      return;
    }
    const supplied = command?.name === 'route' && (command.argument || message.reply_to_message);
    const destination = native || (mapInput ? await parseDestination(message) : supplied ? await groupDestination(message, command.argument) : null);
    if (context?.slot && destination?.kind === 'address') query = addressQuery(destination.address, true);
    if (query && context?.slot) {
      await suggestGroupAddress(env, context, message, lang, query, reply);
      return;
    }
    if ((native || mapInput || supplied) && !destination) {
      await reply({text: inputErrorCard(lang), parse_mode:'HTML', link_preview_options:{is_disabled:true}});
      return;
    }
    if (destination && context?.slot && destination.kind !== 'address') {
      const record = context.record;
      record.value = withPoint(record, destination, context.slot);
      record.value.language = lang;
      if (!await writeRecord(env, record, true)) return;
      await setContext(env, record, missingRouteSlot(record.value));
      // A newly received point gets a new card after that message, in the same topic.
      // Bind controls only after Telegram confirms the new message ID.
      await postCard(record);
      return;
    }
    let record = !destination && context ? context.record : null;
    if (command?.name === 'reset' && record) { await revokeContext(env, message, record.token); await clearRoute(env, record); await setContext(env, record); }
    let mode = destination?.kind === 'point' ? 'pending' : ['start', 'help', 'privacy', 'lang', 'sources', 'share', 'invite'].includes(command?.name)
      ? command.name === 'start' ? 'welcome' : command.name : 'show';
    if (!record) {
      const token = crypto.randomUUID().replace(/-/g, '');
      record = {token, chat_id: message.chat.id, thread_id: thread(message), user_id: message.from.id, created_at: now(), expires_at: now() + GROUP_LINK_TTL,
        value: {...(destination || {kind: 'empty'}), language: lang}, languageSet: context?.record.languageSet || false, messageId: null, shareRevoked: true, shareRevision: 0};
      if (destination?.kind === 'point' && context) {
        const base = freshGroupDraft(context.record.value);
        if (base.origin || base.destination) record.value.baseRoute = cardValue({...base, kind: 'route', language: lang});
      }
      await env.DB.prepare(`INSERT INTO group_route_links(token,chat_id,thread_id,user_id,destination_json,created_at,expires_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(token, record.chat_id, record.thread_id, record.user_id, JSON.stringify({...record.value, share_revoked: true, share_revision: 0}), record.created_at, record.expires_at).run();
    }
    record.value.language = lang;
    const pendingSlot = !destination && command?.name !== 'reset' ? context?.slot || null : null;
    await setContext(env, record, pendingSlot);
    await postCard(record, mode, pendingSlot);
  } catch (error) {
    if (!attemptedSend) { await releaseClaim(env, message, claim); throw error; }
    console.warn('Group post may have been delivered; automatic repost suppressed');
  }
}

export async function processGroupCallback(env, callback, {tg}) {
  if (typeof callback.id !== 'string' || !callback.id || callback.id.length > 256) return;
  try { await tg(env, 'answerCallbackQuery', {callback_query_id: callback.id}); } catch { return; }
  const match = /^g:(put_o|put_d|ask_o|ask_d|swap|reset|reset_confirm|revoke|show|more|invite|help|sources|map|map_o|map_d|chooser|lang|ru|uz|share|welcome|demo|a):([a-f0-9]{32})(?::([A-Za-z0-9_-]{27}))?$/.exec(typeof callback.data === 'string' ? callback.data : '');
  const message = callback.message, userId = callback.from?.id;
  if (!match || (match[1] === 'a') !== Boolean(match[3]) || !positiveId(userId) || callback.from.is_bot || callback.inline_message_id || message?.date === 0 ||
    !['group', 'supergroup'].includes(message?.chat?.type) || !Number.isSafeInteger(message.chat.id) || message.chat.id >= 0 ||
    !positiveId(message.message_id) || (message.message_thread_id !== undefined && !positiveId(message.message_thread_id))) return;
  const record = await readRecord(env, match[2]);
  if (!record || record.user_id !== userId || record.chat_id !== message.chat.id || record.thread_id !== thread(message) || record.messageId !== message.message_id) return;
  const receiptScope = `callback:${callback.id}`;
  const receipt = await env.DB.prepare('INSERT OR IGNORE INTO group_command_limits(scope,next_at) VALUES(?,?)').bind(receiptScope, now() + 86400).run();
  if (!changes(receipt)) return;
  let mutated = false;
  try {
    const action = match[1];
    if (action === 'a') {
      const current = await ownContext(env, {...message, from:callback.from});
      if (!current?.slot || current.record.token !== record.token || current.record.shareRevision !== record.shareRevision) return;
      const selected = await openAddressChoice(env.WEBHOOK_SECRET, match[3], groupAddressScope(record, current.slot));
      if (!selected) return;
      const name = addressChoiceLabel(message, callback.data);
      record.value = withPoint(record, {kind:'point', point:selected, name, nativeTitle:name}, current.slot);
      if (!await writeRecord(env, record, true, current.slot)) return;
      mutated = true;
      const updated = await env.DB.prepare(`UPDATE group_route_context SET slot=? WHERE chat_id=? AND thread_id=? AND user_id=?
        AND token=? AND slot=? AND expires_at>?`).bind(missingRouteSlot(record.value),record.chat_id,record.thread_id,record.user_id,
        record.token,current.slot,now()).run();
      if (changes(updated)) await editCard(env, record, tg);
      return;
    }
    if (action === 'revoke') {
      await revokeContext(env, {chat: message.chat, message_thread_id: message.message_thread_id, from: callback.from});
      mutated = true;
      try { await tg(env, 'editMessageText', {chat_id: record.chat_id, message_id: record.messageId,
        text: choose(record.value.language, '🚫 Ссылка отозвана. Ваш маршрут сохранён.', '🚫 Havola bekor qilindi. Yo‘nalishingiz saqlandi.'), reply_markup: {inline_keyboard: []}}); } catch {}
      return;
    }
    if (action === 'ru' || action === 'uz') { record.value.language = action; record.languageSet = true; await writeRecord(env, record); mutated = true; }
    else if (action === 'reset_confirm') {
      await revokeContext(env, {chat: message.chat, message_thread_id: message.message_thread_id, from: callback.from}, record.token);
      await clearRoute(env, record); mutated = true; await setContext(env, record);
    } else if (action === 'put_o' || action === 'put_d') {
      if (record.value.kind !== 'point') return;
      const value = record.value, isOrigin = action === 'put_o';
      const route = freshGroupDraft(value), otherPoint = route[isOrigin ? 'destination' : 'origin'];
      const reusableLabels = value.labelLanguage === value.language && (!otherPoint || route.labelLanguage === value.language);
      route[isOrigin ? 'origin' : 'destination'] = value.point;
      route[isOrigin ? 'originName' : 'destinationName'] = value.name;
      route[isOrigin ? 'nativeOriginName' : 'nativeDestinationName'] = value.nativeTitle || '';
      route.draftUpdatedAt = now();
      if (reusableLabels) route.labelLanguage = value.language;
      else delete route.labelLanguage;
      record.value = route;
      const written = await writeRecord(env, record, true); mutated = true;
      if (written) await setContext(env, record, missingRouteSlot(record.value));
    } else if (action === 'swap') {
      const route = routeOf(record.value);
      if (!route.origin || !route.destination) return;
      [route.origin, route.destination] = [route.destination, route.origin];
      [route.originName, route.destinationName] = [route.destinationName, route.originName];
      [route.nativeOriginName, route.nativeDestinationName] = [route.nativeDestinationName, route.nativeOriginName];
      record.value = route;
      const written = await writeRecord(env, record, true); mutated = true;
      if (written) await setContext(env, record);
    } else if (action === 'ask_o' || action === 'ask_d') {
      const slot = action === 'ask_o' ? 'o' : 'd';
      const draft = freshGroupDraft(record.value);
      record.value = draft.origin || draft.destination ? draft : {kind:'empty',language:record.value.language};
      const written = await writeRecord(env, record, true); mutated = true;
      if (!written) { await editCard(env, record, tg); return; }
      await setContext(env, record, slot);
      await editCard(env, record, tg, 'ask', slot);
      return;
    }
    if (['chooser', 'map', 'map_o', 'map_d'].includes(action)) {
      const route = routeOf(record.value);
      if ((action === 'chooser' || action === 'map') && route.origin && route.destination) {
        await editCard(env, record, tg, 'chooser');
        return;
      }
      const selected = action === 'map_o' ? route.origin : action === 'map_d' ? route.destination : route.origin || route.destination;
      if (!selected) {
        try { await tg(env, 'editMessageText', {chat_id: record.chat_id, message_id: record.messageId,
          text: choose(record.value.language, 'Сначала отправьте геолокацию.', 'Avval geolokatsiya yuboring.'), reply_markup: {inline_keyboard: []}}); } catch {}
        return;
      }
      if (!await claimOutbound(env, record.chat_id)) return;
      mutated = true;
      try { await tg(env, 'sendLocation', {chat_id: record.chat_id, ...(record.thread_id ? {message_thread_id: record.thread_id} : {}),
        latitude: selected.lat, longitude: selected.lon, disable_notification: true}); }
      catch { console.warn('Group location send not confirmed; automatic repost suppressed'); return; }
      await editCard(env, record, tg, 'mapsent');
      return;
    }
    await editCard(env, record, tg, ['more', 'invite', 'help', 'sources', 'lang', 'share', 'reset', 'welcome', 'demo'].includes(action) ? action : 'show');
  } catch (error) {
    if (!mutated) await env.DB.prepare('DELETE FROM group_command_limits WHERE scope=?').bind(receiptScope).run();
    throw error;
  }
}
