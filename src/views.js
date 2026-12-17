import { yandexRideUrl, googleRouteUrl } from './links.js';
import { navLandingURL } from './addresses.js';
import { routeCard, pendingCard, welcomeCard, helpCard, shareCard, sourcesCard, addressCredits } from './ui.js';

const tx = (lang, ru, uz) => lang === 'uz' ? uz : ru;
const callbackButton = (text, action) => ({text, callback_data: action});
const urlButton = (text, url) => ({text, url});
const view = (text, rows) => ({text, parse_mode:'HTML', reply_markup:{inline_keyboard:rows}, link_preview_options:{is_disabled:true}});
const title = (name, kind, lang) => name || tx(lang, kind === 'o' ? 'Точка отправления' : 'Точка назначения', kind === 'o' ? 'Jo‘nash nuqtasi' : 'Borish nuqtasi');

// Pure Telegram views shared by private and group controllers. The adapter binds
// canonical actions to each controller's own state without changing visible UI.
export function renderRoute({lang='ru', route={}, names={}, env={}, button=callbackButton}={}) {
  const t = (ru, uz) => tx(lang,ru,uz), r=route;
  if (!r.origin && !r.destination) return view(t(
    '🗺 <b>МАРШРУТ 1YOL</b>\n\nПока нет маршрута. Пришлите геолокацию, ссылку на метку или координаты.\n\n<i>Выберите, какую точку хотите добавить.</i>',
    '🗺 <b>1YOL YO‘NALISHI</b>\n\nHozircha yo‘nalish yo‘q. Geolokatsiya, xarita havolasi yoki koordinatalarni yuboring.\n\n<i>Qaysi nuqtani qo‘shamiz?</i>'), [
    [button(t('🟢 Откуда','🟢 Qayerdan'),'ask:o'),button(t('🔴 Сюда','🔴 Qayerga'),'ask:d')],
    [button(t('❔ Как пользоваться','❔ Qanday ishlaydi'),'help')]
  ]);
  const rows=[];
  if(!r.origin || !r.destination) rows.push([button(t('🟢 Откуда','🟢 Qayerdan'),'ask:o'),button(t('🔴 Сюда','🔴 Qayerga'),'ask:d')]);
  const taxiTitle = r.origin && r.destination ? t('🚕 Yandex Go — заказать такси','🚕 Yandex Go — taksi chaqirish')
    : r.origin ? t('🚕 Заказать такси отсюда','🚕 Shu yerdan taksi chaqirish') : t('🚖 Поехать сюда','🚖 Shu yerga borish');
  rows.push([urlButton(taxiTitle,yandexRideUrl(r,env.YANDEX_CLID||'',lang))]);
  if(env.PUBLIC_ORIGIN) {
    const nav=navLandingURL(env.PUBLIC_ORIGIN,r.destination?r.origin:null,r.destination||r.origin,lang);
    if(nav) rows.push([urlButton(t('🧭 По навигатору','🧭 Navigator orqali'),nav)]);
  }
  if(r.origin && r.destination) {
    rows.push([button(t('📤 Отправить маршрут','📤 Yo‘nalishni yuborish'),'share')]);
    rows.push([button(t('🔄 Поменять точки','🔄 Nuqtalarni almashtirish'),'swap')]);
  }
  rows.push([button(t('⋯ Ещё','⋯ Yana'),'more')]);
  return view(routeCard({lang,origin:title(names.o,'o',lang),destination:title(names.d,'d',lang),
    hasOrigin:!!r.origin,hasDestination:!!r.destination,
    geolith:!!env.GEOLITH_API_KEY,geoapify:!!env.GEOAPIFY_API_KEY}),rows);
}

export function renderPending({lang='ru',point,display='',source='',env={},button=callbackButton}={}) {
  const t = (ru,uz) => tx(lang,ru,uz);
  const rows=[
    [urlButton(t('🚕 Заказать такси отсюда','🚕 Shu yerdan taksi chaqirish'),yandexRideUrl({origin:point},env.YANDEX_CLID||'',lang))],
    [urlButton(t('🚖 Поехать сюда','🚖 Shu yerga borish'),yandexRideUrl({destination:point},env.YANDEX_CLID||'',lang))]
  ];
  if(env.PUBLIC_ORIGIN) rows.push([urlButton(t('🧭 По навигатору','🧭 Navigator orqali'),navLandingURL(env.PUBLIC_ORIGIN,null,point,lang))]);
  rows.push([button(t('🟢 Откуда','🟢 Qayerdan'),'p:o'),button(t('🔴 Сюда','🔴 Qayerga'),'p:d')]);
  return view(pendingCard(lang,display,source,{geolith:!!env.GEOLITH_API_KEY,geoapify:!!env.GEOAPIFY_API_KEY}),rows);
}

export function renderWelcome({lang='ru',button=callbackButton}={}) {
  const t=(ru,uz)=>tx(lang,ru,uz);
  return view(welcomeCard(lang),[
    [button(t('▶️ Пример заказа близкому','▶️ Yaqiningiz uchun taksi namunasi'),'demo')],
    [button(t('📍 Как отправить геолокацию','📍 Geolokatsiya yuborish'),'help')],
    [button(t('🗺 Мой маршрут','🗺 Mening yo‘nalishim'),'show')],
    [button(t('🌐 Язык','🌐 Til'),'lang:menu')]
  ]);
}

export function renderHelp({lang='ru',button=callbackButton}={}) {
  return view(helpCard(lang),[[button(tx(lang,'← Маршрут','← Yo‘nalish'),'show')]]);
}

export function renderMore({lang='ru',button=callbackButton}={}) {
  const t=(ru,uz)=>tx(lang,ru,uz);
  return view(t('⚙️ <b>1YOL · Дополнительно</b>\n\nВыберите действие:', '⚙️ <b>1YOL · Qo‘shimcha</b>\n\nAmalni tanlang:'),[
    [button(t('📍 Открыть геометку','📍 Joyni ochish'),'chooser')],
    [button(t('🌐 Язык','🌐 Til'),'lang:menu'),button(t('❔ Помощь','❔ Yordam'),'help')],
    [button(t('👥 Пригласить','👥 Taklif qilish'),'invite')],
    [button(t('ℹ️ Источники адресов','ℹ️ Manzil manbalari'),'sources')],
    [button(t('🗑 Очистить маршрут','🗑 Tozalash'),'reset:ask')],
    [button(t('← Назад к маршруту','← Yo‘nalishga qaytish'),'show')]
  ]);
}

export function renderInvite({lang='ru',env={},button=callbackButton}={}) {
  const t=(ru,uz)=>tx(lang,ru,uz);
  const username=/^[A-Za-z0-9_]{5,32}$/.test(env.BOT_USERNAME||'')?env.BOT_USERNAME:'YOL1_BOT';
  const link=`https://t.me/${username}?start=src_friend_${lang==='uz'?'uz':'ru'}`;
  const message=t('Мне прислали место — открываю его через 1YOL в Yandex Go или навигаторе. Попробуй: отправь боту геолокацию или ссылку Google Maps / Яндекс Карт.',
    'Menga lokatsiya yuborishsa, uni 1YOL orqali Yandex Go yoki navigatorda ochaman. Sinab ko‘ring: botga lokatsiya yoki Google Maps / Yandex Xaritalar havolasini yuboring.');
  const share=`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(message)}`;
  return view(t('👥 <b>Пригласить в 1YOL</b>\n\nОтправьте другу ссылку на бота или добавьте 1YOL в свою группу. Получатель сам выберет, пользоваться ли ботом.\n\nПриглашение не содержит ваших адресов и маршрута. В Telegram вы выберете, кому его отправить.\n\n<i>Если в группе бот не увидел локацию, ответьте на неё командой /route@YOL1_BOT.</i>',
    '👥 <b>1YOL’ga taklif qilish</b>\n\nDo‘stingizga bot havolasini yuboring yoki 1YOL’ni guruhingizga qo‘shing. Botdan foydalanishni oluvchi o‘zi tanlaydi.\n\nTaklifda manzillaringiz va yo‘nalishingiz yo‘q. Kimga yuborishni Telegram’da o‘zingiz tanlaysiz.\n\n<i>Guruhda bot lokatsiyani ko‘rmasa, o‘sha xabarga /route@YOL1_BOT deb javob bering.</i>'),[
    [urlButton(t('👥 Пригласить друга','👥 Do‘stni taklif qilish'),share)],
    [urlButton(t('➕ Добавить в группу','➕ Guruhga qo‘shish'),`https://t.me/${username}?startgroup=from_1yol`)],
    [button(t('← Назад','← Orqaga'),'more')]
  ]);
}

export function renderReset({lang='ru',button=callbackButton}={}) {
  const t=(ru,uz)=>tx(lang,ru,uz);
  return view(t('🗑 <b>Очистить маршрут?</b>\n\nТекущие точки будут удалены, ссылки для передачи маршрута — отозваны.',
    '🗑 <b>Yo‘nalish tozalansinmi?</b>\n\nJoriy nuqtalar o‘chiriladi, ulashish havolalari bekor qilinadi.'),[
    [button(t('Да, очистить','Ha, tozalash'),'reset:confirm'),button(t('Отмена','Bekor qilish'),'show')]
  ]);
}

export function renderLanguage({button=callbackButton}={}) {
  return view('🌐 <b>Tilni tanlang / Выберите язык</b>\n\n<i>Sozlamani keyin ham o‘zgartirishingiz mumkin. / Язык можно изменить в любой момент.</i>',
    [[button('🇺🇿 O‘zbekcha','lang:uz'),button('🇷🇺 Русский','lang:ru')]]);
}

export function renderSources({lang='ru',env={},button=callbackButton}={}) {
  return view(sourcesCard(lang,{geolith:!!env.GEOLITH_API_KEY,geoapify:!!env.GEOAPIFY_API_KEY}),
    [[button(tx(lang,'← Назад','← Orqaga'),'more')]]);
}

export function routeShareURL(url,lang='ru',names={}) {
  const shorten=v=>String(v||'').replace(/[\r\n\t]+/g,' ').slice(0,75);
  const o=shorten(names.o),d=shorten(names.d);
  const text=lang==='uz'
    ? `🧭 1YOL — tayyor yo‘nalish\n🟢 Qayerdan: ${o}\n🔴 Qayerga: ${d}\n\nYo‘nalishni oching:`
    : `🧭 1YOL — готовый маршрут\n🟢 Откуда: ${o}\n🔴 Сюда: ${d}\n\nОткройте маршрут:`;
  return `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
}

export function renderShare({lang='ru',names={},link,shareHref,ttlSeconds=604800,button=callbackButton}={}) {
  const t=(ru,uz)=>tx(lang,ru,uz);
  if(!link) return view(t('📤 <b>Поделиться маршрутом</b>\n\nСначала добавьте обе точки: Откуда и Сюда.',
    '📤 <b>Yo‘nalishni ulashish</b>\n\nAvval Qayerdan va Qayerga manzillarini qo‘shing.'),[[button(t('← Мой маршрут','← Mening yo‘nalishim'),'show')]]);
  return view(shareCard(lang,names,link,{ttlSeconds}),[
    [urlButton(t('📤 Отправить маршрут другу','📤 Yo‘nalishni do‘stga yuborish'),shareHref||routeShareURL(link,lang,names))],
    [button(t('✖ Отозвать ссылку','✖ Havolani bekor qilish'),'revoke'),button(t('← Маршрут','← Yo‘nalish'),'show')]
  ]);
}

export function renderAsk({lang='ru',slot,button=callbackButton}={}) {
  return view(tx(lang,`📍 <b>${slot==='o'?'Указать «Откуда»':'Указать «Сюда»'}</b>\n\nПришлите геолокацию, ссылку, координаты или адрес с городом.`,
    `📍 <b>${slot==='o'?'Qayerdan':'Qayerga'}</b>\n\nGeolokatsiya, havola, koordinatalar yoki manzilni yuboring. Manzilga shahar nomini qo‘shing.`),
    [[button(tx(lang,'← Мой маршрут','← Mening yo‘nalishim'),'show')]]);
}

export function renderAddressChoices({lang='ru',slot,choices,available=true,env={},button=callbackButton}={}) {
  if (!available) return view(tx(lang,
    '📍 <b>Поиск адресов временно недоступен</b>\n\nПришлите геолокацию, координаты или ссылку на метку.',
    '📍 <b>Manzil qidiruvi vaqtincha ishlamayapti</b>\n\nGeolokatsiya, koordinatalar yoki xaritadagi nuqtaga havolani yuboring.'), []);
  if (!choices.length) return view(tx(lang,
    '📍 <b>Точный адрес не найден</b>\n\nУточните город и номер дома или пришлите геолокацию.',
    '📍 <b>Aniq manzil topilmadi</b>\n\nShahar va uy raqamini aniqlashtiring yoki geolokatsiya yuboring.'), []);
  const role=slot==='o'?tx(lang,'Откуда','Qayerdan'):tx(lang,'Сюда','Qayerga');
  const title=tx(lang,`Выберите адрес для «${role}»`,`«${role}» uchun manzilni tanlang`);
  const credits=addressCredits({geolith:!!env.GEOLITH_API_KEY,geoapify:!!env.GEOAPIFY_API_KEY});
  return view(`📍 <b>${title}</b>${credits?'\n\n'+credits:''}`,choices.map(choice=>[button(choice.label,choice.code)]));
}

export function renderChooser({lang='ru',button=callbackButton}={}) {
  return view(tx(lang,'Telegram открывает меню навигаторов для ОДНОЙ точки. Какую отправить?', 'Telegram navigatorlar menyusini faqat BITTA nuqta uchun ochadi. Qaysi nuqtani yuboramiz?'),
    [[button(tx(lang,'🟢 Отсюда','🟢 Qayerdan'),'map:o'),button(tx(lang,'🔴 Сюда','🔴 Qayerga'),'map:d')]]);
}

export function renderMapSent({lang='ru'}={}) {
  return view(tx(lang,'📍 <b>Геометка отправлена</b>\n\nНажмите на неё и выберите «Открыть с помощью…». В таком режиме передаётся только одна точка.',
    '📍 <b>Geolokatsiya yuborildi</b>\n\nUni bosib, «Boshqa ilovada ochish…» ni tanlang. Bu usulda faqat bitta nuqta uzatiladi.'),[]);
}

export function renderMapLink({lang='ru',route={},env={},button=callbackButton}={}) {
  const base=renderRoute({lang,route,env,button});
  return {...base,reply_markup:{inline_keyboard:[[urlButton('🗺 Google Maps',googleRouteUrl(route))],[button(tx(lang,'← Маршрут','← Yo‘nalish'),'show')]]}};
}

export function renderDemo({lang='ru',env={},button=callbackButton}={}) {
  const pickup={lat:41.31654,lon:69.24841},t=(ru,uz)=>tx(lang,ru,uz);
  const text=t('▶️ <b>1YOL · Такси для близкого</b>\n\nПредставьте: мама прислала вам 📍 геолокацию рядом с Ташкент-Сити Парком.\n\nКнопка «Заказать такси отсюда» передаст эту точку в Yandex Go как <b>место посадки</b>, а не назначения.\n\n<i>Это пример с приблизительной точкой. Ваш маршрут не изменяется. Заказ подтвердите в Yandex Go.</i>',
    '▶️ <b>1YOL · Yaqiningizga taksi</b>\n\nTasavvur qiling: onangiz sizga 📍 Toshkent Siti bog‘i atrofidagi lokatsiyani yubordi.\n\n«Shu yerdan taksi chaqirish» shu nuqtani <b>jo‘nash joyi</b> sifatida Yandex Go’ga uzatadi.\n\n<i>Bu namuna. Manzillar taxminiy, shaxsiy yo‘nalishingiz o‘zgarmaydi. Buyurtmani Yandex Go’da tasdiqlang.</i>');
  const rows=[
    [urlButton(t('🚕 Заказать такси отсюда','🚕 Shu yerdan taksi chaqirish'),yandexRideUrl({origin:pickup},env.YANDEX_CLID||'',lang))],
    [urlButton(t('🚖 Поехать сюда самому','🚖 O‘zim shu yerga borish'),yandexRideUrl({destination:pickup},env.YANDEX_CLID||'',lang))]
  ];
  if(env.PUBLIC_ORIGIN) rows.push([urlButton(t('🧭 По навигатору','🧭 Navigator orqali'),navLandingURL(env.PUBLIC_ORIGIN,null,pickup,lang))]);
  rows.push([button(t('← На главную','← Bosh sahifaga'),'welcome')]);
  return view(text,rows);
}

export function renderPrivacy({lang='ru',button=callbackButton}={}) {
  const text=tx(lang,
`🔐 <b>1YOL · Ваши данные</b>

<b>Маршруты.</b> Координаты и Telegram ID хранятся в Cloudflare D1. Маршрут удаляется после 7 дней бездействия; /reset очищает маршрут, /delete удаляет также языковые и рекламные настройки.

<b>Обмен.</b> Ссылка на маршрут действует 7 дней. Каждый обладатель ссылки увидит обе точки. /revoke отменяет её.\n\n<b>Аналитика.</b> Мы учитываем источник открытия бота, создание и получение маршрутов. В итоговых рекламных счётчиках нет координат. Учёт первого источника по Telegram ID хранится не дольше 30 дней.

<b>Группы.</b> Полученные геолокации, координаты и ссылки карт создают карточку, видимую группе. Менять её может автор. Маршруты разделены по участнику, группе и теме. Карточки доступны 15 минут; просроченные записи очищаются каждые 15 минут. Ссылка для передачи действует 15 минут с момента создания. Живая геолокация используется как снимок точки без отслеживания. Обычная переписка не сохраняется.

<b>Управление данными.</b> /reset очищает текущий маршрут. /revoke в группе отменяет ваши ссылки в этой группе и теме, а в личном чате — все ваши ссылки. /delete в личном чате удаляет ваши маршруты во всех чатах, языковые настройки и персональный источник рекламы. Уже отправленные сообщения и копии у получателей эти команды не удаляют.

<b>Внешние сервисы.</b> При открытии такси или навигатора координаты передаются выбранному сервису. Геокодеры получают координаты для определения адреса и текст адреса для поиска точки. Варианты поиска видны в текущем чате. В маршрут сохраняется выбранная точка. Результаты определения адресов в личном чате могут кэшироваться. Для групповых точек используется временная карточка.`,
`🔐 <b>1YOL · Maxfiylik</b>

<b>Yo‘nalishlar.</b> Koordinatalar va Telegram ID Cloudflare D1’da saqlanadi. 7 kun ishlatilmagan yo‘nalish o‘chiriladi. /reset yo‘nalishni, /delete esa til va reklama sozlamalarini ham o‘chiradi.

<b>Ulashish.</b> Havola 7 kun amal qiladi. Havolaga ega har kim ikkala nuqtani ko‘radi. /revoke havolani bekor qiladi.\n\n<b>Statistika.</b> Botga kirish manbasi va yo‘nalish amallari sanaladi. Reklama hisobotlarida GPS nuqtalari yo‘q. Telegram ID bilan birinchi manba 30 kundan oshmay saqlanadi.

<b>Guruhlar.</b> Botga kelgan lokatsiya, koordinata va xarita havolalari guruhga ko‘rinadigan kartochka yaratadi. Uni faqat muallifi o‘zgartiradi. Yo‘nalishlar ishtirokchi, guruh va mavzu bo‘yicha alohida. Kartochkalar 15 daqiqa ochiladi; eskirgan yozuvlar har 15 daqiqada tozalanadi. Ulashish havolasi yaratilganidan 15 daqiqa amal qiladi. Jonli lokatsiya kuzatuvsiz, bir martalik nuqta sifatida olinadi. Oddiy suhbatlar saqlanmaydi.

<b>Ma’lumotlarni boshqarish.</b> /reset joriy yo‘nalishni tozalaydi. Guruhdagi /revoke shu guruh va mavzudagi, shaxsiy chatdagi /revoke esa barcha ulashish havolalaringizni bekor qiladi. Shaxsiy chatdagi /delete barcha chatlardagi yo‘nalishlaringizni, til va shaxsiy reklama manbasini o‘chiradi. Avval yuborilgan xabarlar va oluvchilardagi nusxalar o‘chirilmaydi.

<b>Tashqi xizmatlar.</b> Taksi yoki navigator ochilganda koordinatalar tanlangan xizmatga uzatiladi. Manzilni aniqlash uchun geokoderlarga koordinatalar, nuqtani qidirish uchun esa yozilgan manzil yuboriladi. Qidiruv variantlari joriy chatda ko‘rinadi. Yo‘nalishga tanlangan nuqta saqlanadi. Shaxsiy chatda aniqlangan manzillar keshga saqlanishi mumkin. Guruh nuqtalari vaqtinchalik kartochkada saqlanadi.`);
  return view(text,[[button(tx(lang,'← К маршруту','← Yo‘nalishga'),'show')]]);
}
