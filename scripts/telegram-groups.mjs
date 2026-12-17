import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const LANGUAGES = ['', 'ru', 'uz'];
const SCOPES = ['default', 'all_private_chats', 'all_group_chats'];

export function groupCommands(language = '') {
  const descriptions = language === 'uz'
    ? ['Guruhda boshlash', 'Guruhdagi yo‘nalishim', 'Guruhda foydalanish', 'Maxfiylik', 'Yo‘nalishni ulashish', 'Karta tili', 'Guruh yo‘nalishini tozalash', 'Guruh havolasini bekor qilish', 'Manzil manbalari']
    : language === 'ru'
      ? ['Начать в группе', 'Мой маршрут в этой группе', 'Помощь в группе', 'Конфиденциальность', 'Поделиться маршрутом', 'Язык карточки', 'Очистить групповой маршрут', 'Отозвать групповую ссылку', 'Источники адресов']
      : ['Начать / Boshlash', 'Маршрут / Yo‘nalish', 'Помощь / Yordam', 'Данные / Maxfiylik', 'Поделиться / Ulashish', 'Язык / Til', 'Очистить / Tozalash', 'Отозвать / Bekor qilish', 'Источники / Manbalar'];
  return ['start', 'route', 'help', 'privacy', 'share', 'lang', 'reset', 'revoke', 'sources'].map((command, index) => ({command, description: descriptions[index]}));
}

function options(argv) {
  let apply = false, backup;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply-commands') apply = true;
    else if (argv[i] === '--backup' && argv[i + 1] && !argv[i + 1].startsWith('--')) backup = argv[++i];
    else throw new Error('Arguments: [--apply-commands --backup <new-file.json>].');
  }
  if (apply && !backup) throw new Error('--apply-commands requires --backup <new-file.json>.');
  return {apply, backup};
}

async function defaultBackup(path, snapshot) {
  // Refuse overwrite: an existing rollback snapshot must remain intact.
  await writeFile(resolve(path), JSON.stringify(snapshot, null, 2) + '\n', {flag: 'wx', mode: 0o600});
}

export async function run({argv = [], env = process.env, fetchImpl = fetch,
  writeBackup = defaultBackup, log = console.log} = {}) {
  const {apply, backup} = options(argv);
  const token = env.BOT_TOKEN;
  if (!token || !/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error('Set BOT_TOKEN in the process environment.');
  async function api(method, params = {}) {
    let response, data;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(params), signal: AbortSignal.timeout(15000)
      });
      data = await response.json();
    } catch {
      // Network exceptions can contain a URL with BOT_TOKEN. Never rethrow them.
      throw new Error(`Telegram ${method} could not be read. Credentials and server details hidden.`);
    }
    if (!response.ok || data?.ok !== true) throw new Error(`Telegram ${method} failed. Server details hidden.`);
    return data.result;
  }
  const identity = await api('getMe');
  const expected = String(env.EXPECTED_BOT_USERNAME || '').trim().replace(/^@/, '').toLowerCase();
  if (apply && (!expected || identity?.username?.toLowerCase() !== expected)) {
    throw new Error('Refusing to change commands: bot identity does not match EXPECTED_BOT_USERNAME.');
  }
  const webhook = await api('getWebhookInfo');
  const menus = [];
  for (const type of SCOPES) {
    for (const language of LANGUAGES) {
      const params = {scope: {type}, ...(language ? {language_code: language} : {})};
      const commands = await api('getMyCommands', params);
      if (!Array.isArray(commands) || !commands.every(c => typeof c?.command === 'string' && typeof c?.description === 'string')) {
        throw new Error('Telegram returned an invalid command menu; no changes made.');
      }
      menus.push({scope: {type}, language_code: language, commands});
    }
  }
  const report = {
    bot: identity?.username || '(unknown)',
    can_join_groups: identity?.can_join_groups === true,
    privacy_mode: identity?.can_read_all_group_messages === true ? 'disabled (or broad message access)' : 'enabled / not reported as disabled',
    webhook_configured: Boolean(webhook?.url),
    pending_update_count: Number.isSafeInteger(webhook?.pending_update_count) ? webhook.pending_update_count : null,
    webhook_has_error: Boolean(webhook?.last_error_message),
    allowed_updates: Array.isArray(webhook?.allowed_updates) ? webhook.allowed_updates.filter(x => typeof x === 'string') : null,
    menus: menus.map(m => ({scope: m.scope.type, language: m.language_code || 'fallback', count: m.commands.length}))
  };
  // No webhook URL, raw Telegram errors, user data, or token in the report.
  log(JSON.stringify(report, null, 2));
  if (!apply) {
    log('Read-only check completed. Telegram settings were not changed.');
    return {report, applied: false};
  }
  const snapshot = {format: '1yol-group-commands-v1', captured_at: new Date().toISOString(),
    bot: {id: identity.id, username: identity.username},
    menus: menus.filter(m => m.scope.type === 'all_group_chats')};
  try { await writeBackup(backup, snapshot); }
  catch { throw new Error('Cannot create a new backup file. No Telegram settings were changed.'); }
  for (const language of LANGUAGES) {
    try {
      await api('setMyCommands', {scope: {type: 'all_group_chats'},
        ...(language ? {language_code: language} : {}), commands: groupCommands(language)});
    } catch {
      throw new Error('Group menu update failed. Some group menus may have changed; retain the backup for rollback.');
    }
  }
  log('Updated group menus only: fallback, RU, UZ. Private menus and webhook were not changed.');
  return {report, applied: true};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run({argv: process.argv.slice(2)}).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

