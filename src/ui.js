// 1YOL Telegram presentation. No HTML from external links, geocoders or users is trusted.
export const escapeTelegramHTML = value => String(value ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const tx=(lang,ru,uz)=>lang==='uz'?uz:ru;

export function addressCredits({geolith=false,geoapify=false}={}) {
  if (!geolith && !geoapify) return '';
  const osm='<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> (ODbL)';
  const text=geolith?`${osm}, Overture Maps Foundation`:osm;
  return `<i>${text}${geoapify?' · <a href="https://www.geoapify.com/">Powered by Geoapify</a>':''}</i>`;
}

export function routeCard({lang='ru',origin='',destination='',hasOrigin=false,hasDestination=false,geolith=false,geoapify=false}={}) {
  const o=hasOrigin?escapeTelegramHTML(origin):tx(lang,'Не указано','Tanlanmagan');
  const d=hasDestination?escapeTelegramHTML(destination):tx(lang,'Не указано','Tanlanmagan');
  const title=lang==='uz'?'🗺 <b>1YOL YO‘NALISHI</b>':'🗺 <b>МАРШРУТ 1YOL</b>';
  const a=tx(lang,'Откуда','Qayerdan');
  const b=tx(lang,'Сюда','Qayerga');
  const steps=hasOrigin&&hasDestination?'':
    '\n\n<i>'+tx(lang,hasOrigin?'Теперь отправьте геолокацию, ссылку, координаты или адрес для «Сюда».':'Теперь отправьте геолокацию, ссылку, координаты или адрес для «Откуда».',
      hasOrigin?'Endi «Qayerga» uchun geolokatsiya, havola, koordinatalar yoki manzilni yuboring.':'Endi «Qayerdan» uchun geolokatsiya, havola, koordinatalar yoki manzilni yuboring.')+'</i>';
  // Keep the route itself concise. Credits are available in the Sources screen.
  return `${title}\n\n🟢 <b>${a}:</b> ${o}\n🔴 <b>${b}:</b> ${d}${steps}`;
}

export function welcomeCard(lang='ru') {
  return lang==='uz'?
`🟡 <b>1YOL — barcha lokatsiyalar bir joyda</b>

📍 Telegram geolokatsiyasini, xaritadagi nuqta havolasini (masalan, Google Maps, Apple Maps yoki Yandex Xaritalardan) yoki koordinatalarni yuboring.

🚕 <b>Yaqiningizga taksi chaqiring:</b> uning lokatsiyasini jo‘nating va «Shu yerdan taksi chaqirish»ni tanlang.

🧭 Istalgan lokatsiya yoki yo‘nalishni qulay navigatorda oching.

<i>Qanday ishlashini ko‘rish uchun «Taksi chaqirish namunasi»ni bosing.</i>`:
`🟡 <b>1YOL — все локации в одном месте</b>

📍 Пришлите геолокацию Telegram, ссылку на метку (например, из Google Maps, Apple Maps или Яндекс Карт) или координаты.

🚕 <b>Закажите такси близкому:</b> отправьте его геолокацию и выберите «Заказать такси отсюда».

🧭 Открывайте точки и маршруты в удобном навигаторе.

<i>Нажмите «Пример заказа близкому», чтобы увидеть, как это работает.</i>`;
}

export function helpCard(lang='ru') {
  return lang==='uz'?
`❔ <b>1YOL • Yordam</b>

<b>Yaqiningiz uchun taksi:</b>
1. Yaqiningiz yuborgan lokatsiyani 1YOL’ga jo‘nating.
2. 🚕 «Shu yerdan taksi chaqirish»ni tanlang.
3. Yandex Go’da borish manzilini kiriting, chiqish nuqtasini tekshiring va zarur bo‘lsa boshqa odam uchun buyurtma bering.

<b>Navigator yoki yo‘nalish:</b> nuqtani navigatorda oching yoki «Qayerdan» / «Qayerga»ni tanlang. Bot ikkinchi nuqtani so‘raydi. Tayyor yo‘nalishdan keyingi yangi lokatsiya yangi safarni boshlaydi; eski ikkinchi nuqta qo‘shilmaydi. Tugallanmagan yo‘nalishni 15 daqiqa ichida davom ettirish mumkin.

<b>Xaritalar va koordinatalar.</b> Telegram geolokatsiyasini, Google Maps, Apple Maps, Yandex Xaritalar, OpenStreetMap, Waze yoki 2GIS’dan nuqta havolasini yuboring. Boshqa xaritalarning havolalari kenglik va uzunlikni ko‘rsatsa ham ishlaydi. Koordinatalarni xabarda ham yuborish mumkin, masalan <code>41.25, 69.5</code>.

<b>Bitta xabarda ikki nuqta.</b> Ikkita havola yoki koordinatani alohida qatorlarda yuboring. Birinchi qator — «Qayerdan», ikkinchisi — «Qayerga».

<b>Manzil qidiruvi.</b> Bot nuqtani so‘raganda manzilni shahar nomi bilan yozing va natijani tanlang. Guruhda kartochkaga javob bering yoki xabarni <code>Manzil:</code> so‘zi bilan boshlang.

<b>Guruhda:</b> har bir ishtirokchining har bir mavzuda alohida yo‘nalishi bor. Kartochkani faqat muallifi o‘zgartiradi. Bot lokatsiyani ko‘rmasa, o‘sha xabarga <code>/route@YOL1_BOT</code> deb javob bering.

<b>Buyruqlar:</b> /route · /share · /invite · /lang · /reset · /revoke · /privacy

<i>1YOL taksini o‘zi buyurtma qilmaydi. Buyurtma Yandex Go’da yakunlanadi; jo‘nash manzilini tasdiqlang.</i>`:
`❔ <b>1YOL • Помощь</b>

<b>Такси для близкого:</b>
1. Перешлите в 1YOL геолокацию человека.
2. 🚕 Нажмите «Заказать такси отсюда».
3. В Yandex Go укажите пункт назначения, проверьте адрес посадки и при необходимости оформите поездку для другого человека.

<b>Навигатор или маршрут:</b> откройте точку в навигаторе либо выберите «Откуда» или «Сюда». Бот попросит вторую точку. После готового маршрута новая локация начинает новую поездку без старого второго адреса. Недостроенный маршрут можно продолжить в течение 15 минут.

<b>Карты и координаты.</b> Пришлите геолокацию Telegram или ссылку на метку из Google Maps, Apple Maps, Яндекс Карт, OpenStreetMap, Waze или 2ГИС. Ссылки из других карт тоже подходят, если указывают широту и долготу. Координаты можно прислать обычным сообщением, например <code>41.25, 69.5</code>.

<b>Две точки в одном сообщении.</b> Пришлите две ссылки или пары координат по одной на строку. Первая строка задаёт «Откуда», вторая — «Сюда».

<b>Поиск адреса.</b> Когда бот попросит точку, напишите адрес с городом и выберите результат. В группе ответьте на карточку или начните сообщение с <code>Адрес:</code>.

<b>В группе:</b> у каждого участника свой маршрут в каждой теме. Менять карточку может её автор. Если бот не получил геолокацию, ответьте на неё командой <code>/route@YOL1_BOT</code>.

<b>Команды:</b> /route · /share · /invite · /lang · /reset · /revoke · /privacy

<i>1YOL не заказывает такси автоматически: заказ подтверждается в Yandex Go. Обязательно проверьте точку посадки.</i>`;
}

export function pendingCard(lang,display,source='',credits={}) {
  const location=escapeTelegramHTML(display);
  if (lang === 'uz') source=source.replace(/Яндекс Карты/g,'Yandex Xaritalar').replace(/Яндекс Навигатор/g,'Yandex Navigator')
    .replace(/2ГИС/g,'2GIS').replace(/координаты/g,'koordinatalar').replace(/\(цель\)/g,'(borish)').replace(/\(отправление\)/g,'(jo‘nash)');
  const from=source?' · '+escapeTelegramHTML(source):'';
  return lang==='uz'
    ?`📍 <b>1YOL · Lokatsiya olindi${from}</b>

<b>${location}</b>

🚕 Yaqiningiz uchun taksi kerakmi? «Shu yerdan taksi chaqirish»ni bosing.

<i>Yandex Go’da manzilni tekshirib, buyurtmani yakunlang.</i>`
    :`📍 <b>1YOL · Локация получена${from}</b>

<b>${location}</b>

🚕 Нужно такси для близкого? Нажмите «Заказать такси отсюда».

<i>Проверьте место посадки и завершите заказ в Yandex Go.</i>`;
}

export function shareCard(lang,names,link,{ttlSeconds=604800}={}) {
  const o=escapeTelegramHTML(names.o),d=escapeTelegramHTML(names.d);
  const l=escapeTelegramHTML(link);
  const duration=ttlSeconds===900?tx(lang,'Действует 15 минут.','15 daqiqa amal qiladi.'):tx(lang,'Действует 7 дней.','7 kun amal qiladi.');
  return lang==='uz'
    ?`🔗 <b>1YOL YO‘NALISHI HAVOLASI</b>\n\n🟢 <b>Qayerdan:</b> ${o}\n🔴 <b>Qayerga:</b> ${d}\n\n${l}\n\n<i>${duration} Havolani olgan har kim ikkala manzilni ko‘ra oladi. Yangi havola eskisini bekor qiladi.</i>`
    :`🔗 <b>ССЫЛКА НА МАРШРУТ 1YOL</b>\n\n🟢 <b>Откуда:</b> ${o}\n🔴 <b>Сюда:</b> ${d}\n\n${l}\n\n<i>${duration} Каждый, у кого есть ссылка, увидит обе точки. Новая ссылка заменяет старую.</i>`;
}

export function inputErrorCard(lang='ru') {
  return tx(lang,
    '⚠️ <b>Не удалось определить точку</b>\n\nПришлите геолокацию Telegram или координаты, например <code>41.25, 69.5</code>. Если отправляете ссылку, выберите на карте конкретную метку.',
    '⚠️ <b>Nuqtani aniqlab bo‘lmadi</b>\n\nTelegram geolokatsiyasini yoki koordinatalarni yuboring, masalan <code>41.25, 69.5</code>. Havola yuborsangiz, xaritada aniq nuqtani tanlang.');
}


export function sourcesCard(lang='ru',{geolith=false,geoapify=false}={}) {
  const credits=addressCredits({geolith,geoapify});
  if (lang==='uz') return `ℹ️ <b>1YOL · Manzil ma’lumotlari manbalari</b>\n\n${credits||'Hozircha tashqi geokoder sozlanmagan.'}\n\n<i>Manzil nomlari tashqi ma’lumotlardan olinishi mumkin. Yo‘nalish uchun asl GPS-koordinatalar ishlatiladi.</i>`;
  return `ℹ️ <b>1YOL · Источники адресов</b>\n\n${credits||'Внешние геокодеры не настроены.'}\n\n<i>Названия мест могут поступать от внешних поставщиков данных. Для маршрутов используются исходные GPS-координаты.</i>`;
}
