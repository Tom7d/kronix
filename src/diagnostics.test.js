const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { commands } = require('./deploy-commands');
const { getCommandCoverage, runSystemDiagnostics } = require('./diagnostics');

async function main() {
  const names = commands.map((command) => command.name || command.toJSON().name);
  const coverage = getCommandCoverage(names);
  assert.deepEqual(coverage.duplicates, []);
  assert.deepEqual(coverage.unhandled, []);
  assert.deepEqual(coverage.unregisteredHandlers, []);
  assert.ok(getCommandCoverage(['ajuda']).unhandled.includes('diagnostico'),
    'diagnostic identifies a slash command without a handler');

  const database = new Database(':memory:');
  database.exec(`
    CREATE TABLE guild_settings (
      guild_id TEXT PRIMARY KEY, admin_role_1 TEXT, admin_role_2 TEXT, admin_role_3 TEXT, moderation_roles_json TEXT,
      logs_channel_id TEXT, ranking_fixed INTEGER, ranking_channel_id TEXT,
      verification_role_id TEXT, verification_channel_id TEXT
    );
    CREATE TABLE ponto_settings (
      guild_id TEXT PRIMARY KEY, staff_roles_json TEXT, admin_roles_json TEXT, manual_roles_json TEXT,
      service_voice_channels_json TEXT, panel_channel_id TEXT, ranking_channel_id TEXT, report_channel_id TEXT
    );
    CREATE TABLE ponto_sessions (guild_id TEXT, ended_at INTEGER, started_at INTEGER);
    CREATE TABLE ponto_corrections (guild_id TEXT, status TEXT);
  `);
  database.prepare(`
    INSERT INTO guild_settings VALUES ('guild-1', 'missing-role', NULL, NULL, '["missing-mod-role"]', 'locked-logs', 0, NULL, NULL, NULL)
  `).run();
  database.prepare(`
    INSERT INTO ponto_settings VALUES ('guild-1', '["missing-staff"]', '[]', '[]', '["missing-voice"]', NULL, NULL, NULL)
  `).run();

  const botMember = {
    roles: { highest: { position: 10 } },
    permissions: { has: () => true },
  };
  const logChannel = {
    id: 'locked-logs',
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => false }),
    toString: () => '<#locked-logs>',
  };
  const guild = {
    id: 'guild-1',
    members: { me: botMember },
    roles: { cache: new Map(), fetch: async () => null },
    channels: { cache: new Map([[logChannel.id, logChannel]]), fetch: async () => null },
    commands: { fetch: async () => new Map() },
  };
  const publishedCommands = new Map(names.map((name) => [name, { name }]));
  const client = { application: { commands: { fetch: async () => publishedCommands } } };
  const pointSystem = {
    status: () => ({ heartbeatRunning: true, lastReconcile: Date.now() }),
  };
  const beforeChanges = database.totalChanges;
  const report = await runSystemDiagnostics({
    guild,
    client,
    database,
    pointSystem,
    handledCommandNames: names,
    logError: () => {},
  });
  const combined = report.map((item) => item.detail).join('\n');
  assert.ok(report.some((item) => item.label === 'Publicação no Discord' && item.level === 'ok'));
  assert.match(combined, /não existe/);
  assert.match(combined, /Faltam permissões/);
  assert.match(combined, /missing-mod-role/);
  assert.match(combined, /não existe ou não é uma call/);
  assert.equal(database.totalChanges, beforeChanges, 'diagnostic does not change configuration or session data');
  database.close();
  console.log('System diagnostics tests passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
