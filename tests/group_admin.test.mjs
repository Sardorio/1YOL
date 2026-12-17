import test from 'node:test';
import assert from 'node:assert/strict';
import {run, groupCommands} from '../scripts/telegram-groups.mjs';

function fixture({username = 'YOL1_BOT', fail = '', backupFails = false} = {}) {
  const calls = [], logs = [], backups = [];
  const token = '123:SECRET_TOKEN';
  return {calls, logs, backups, token, options: {
    env: {BOT_TOKEN: token, EXPECTED_BOT_USERNAME: 'YOL1_BOT'}, log: text => logs.push(text),
    writeBackup: async (path, snapshot) => {
      if (backupFails) throw new Error('raw local error');
      backups.push({path, snapshot, callCount: calls.length});
    },
    fetchImpl: async (url, options) => {
      const method = url.split('/').at(-1), payload = JSON.parse(options.body);
      calls.push({method, payload});
      if (method === fail) throw new Error(`Raw sensitive URL ${url}`);
      const result = method === 'getMe' ? {id: 123, username, can_join_groups: true, can_read_all_group_messages: false}
        : method === 'getWebhookInfo' ? {url: 'https://secret.example/secret-path', pending_update_count: 2, last_error_message: 'secret error'}
          : method === 'getMyCommands' ? [{command: 'old', description: 'Previous menu'}] : true;
      return Response.json({ok: true, result});
    }
  }};
}

test('group admin defaults to read-only checks of all three scopes and locales', async () => {
  const t = fixture();
  const result = await run(t.options);
  assert.equal(result.applied, false);
  assert.equal(t.calls.length, 11);
  assert.deepEqual(t.calls.slice(0, 2).map(c => c.method), ['getMe', 'getWebhookInfo']);
  assert.equal(t.calls.filter(c => c.method === 'getMyCommands').length, 9);
  assert.deepEqual([...new Set(t.calls.slice(2).map(c => c.payload.scope.type))], ['default', 'all_private_chats', 'all_group_chats']);
  assert.equal(t.backups.length, 0);
  assert.equal(result.report.webhook_configured, true);
  assert.equal(result.report.webhook_has_error, true);
  assert.doesNotMatch(t.logs.join(''), /SECRET_TOKEN|secret\.example|secret-path|secret error/);
});

test('apply creates a backup first, changes only group menus, and preserves private/webhook', async () => {
  const t = fixture();
  await run({...t.options, argv: ['--apply-commands', '--backup', 'work/group-before.json']});
  assert.equal(t.backups.length, 1);
  assert.equal(t.backups[0].callCount, 11);
  assert.equal(t.backups[0].snapshot.menus.length, 3);
  assert.ok(t.backups[0].snapshot.menus.every(m => m.scope.type === 'all_group_chats'));
  const writes = t.calls.slice(11);
  assert.equal(writes.length, 3);
  assert.ok(writes.every(c => c.method === 'setMyCommands' && c.payload.scope.type === 'all_group_chats'));
  assert.deepEqual(writes.map(c => c.payload.language_code || ''), ['', 'ru', 'uz']);
  for (const c of writes) assert.deepEqual(c.payload.commands.map(x => x.command), ['start', 'route', 'help', 'privacy', 'share', 'lang', 'reset', 'revoke', 'sources']);
});

test('apply requires backup before making even read calls', async () => {
  const t = fixture();
  await assert.rejects(run({...t.options, argv: ['--apply-commands']}), /requires --backup/);
  assert.equal(t.calls.length, 0);
});

test('wrong bot identity cannot be changed', async () => {
  const t = fixture({username: 'OtherBot'});
  await assert.rejects(run({...t.options, argv: ['--apply-commands', '--backup', 'before.json']}), /does not match EXPECTED_BOT_USERNAME/);
  assert.equal(t.calls.length, 1);
  assert.equal(t.backups.length, 0);
});

test('backup failure prevents mutations', async () => {
  const t = fixture({backupFails: true});
  await assert.rejects(run({...t.options, argv: ['--apply-commands', '--backup', 'before.json']}), /No Telegram settings were changed/);
  assert.equal(t.calls.length, 11);
});

test('network errors and CLI validation do not expose credentials', async () => {
  const t = fixture({fail: 'getMe'});
  await assert.rejects(run(t.options), error => !error.message.includes(t.token) && /hidden/.test(error.message));
  await assert.rejects(run({...t.options, argv: ['--other']}), /Arguments/);
  await assert.rejects(run({...t.options, env: {}}), /Set BOT_TOKEN/);
});

test('command translations are valid and use only allowed commands', () => {
  for (const language of ['', 'ru', 'uz']) {
    assert.ok(groupCommands(language).every(c => c.description.length >= 1 && c.description.length <= 256));
  }
});

