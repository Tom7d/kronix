const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const dataDirectory = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDirectory, { recursive: true });
const backupDirectory = path.join(dataDirectory, 'backups');
fs.mkdirSync(backupDirectory, { recursive: true });
const databasePath = process.env.DB_PATH || path.join(dataDirectory, 'bot.db');
fs.mkdirSync(path.dirname(databasePath), { recursive: true });

const database = new Database(databasePath);
database.pragma('journal_mode = WAL');
// Com WAL, NORMAL é seguro contra corrupção e evita esperar o disco a cada gravação.
// Em uma queda de energia, só as últimas gravações antes da queda podem ser perdidas.
database.pragma('synchronous = NORMAL');
// Se o banco estiver ocupado por um instante (ex.: backup), espera em vez de falhar na hora.
database.pragma('busy_timeout = 5000');
database.exec(`
  CREATE TABLE IF NOT EXISTS guild_settings (
    guild_id TEXT PRIMARY KEY,
    logs_channel_id TEXT,
    ranking_channel_id TEXT,
    ranking_message_id TEXT,
    ranking_fixed INTEGER NOT NULL DEFAULT 0,
    admin_role_1 TEXT,
    admin_role_2 TEXT,
    admin_role_3 TEXT,
    moderation_roles_json TEXT NOT NULL DEFAULT '[]',
    mute_role_id TEXT,
    verification_role_id TEXT,
    verification_channel_id TEXT,
    verification_message_id TEXT,
    verification_tag TEXT NOT NULL DEFAULT '<SKBR>',
    embed_color TEXT NOT NULL DEFAULT '#f1c40f',
    embed_title_prefix TEXT NOT NULL DEFAULT 'Kronix',
    embed_prefix_ranking TEXT NOT NULL DEFAULT 'Ranking',
    embed_prefix_pontos TEXT NOT NULL DEFAULT 'Pontos',
    embed_prefix_moderacao TEXT NOT NULL DEFAULT 'Moderacao',
    embed_prefix_verificacao TEXT NOT NULL DEFAULT 'Verificacao',
    embed_prefix_configuracao TEXT NOT NULL DEFAULT 'Configuracao',
    embed_prefix_logs TEXT NOT NULL DEFAULT 'Logs',
    embed_footer TEXT NOT NULL DEFAULT 'Kronix',
    ranking_description TEXT NOT NULL DEFAULT 'Aqui estao os melhores do servidor no momento!',
    config_panel_channel_id TEXT,
    config_panel_message_id TEXT
  );

  CREATE TABLE IF NOT EXISTS users (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    points INTEGER NOT NULL DEFAULT 0 CHECK(points >= 0),
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS active_mutes (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    mute_type TEXT NOT NULL CHECK(mute_type IN ('chat', 'voz', 'todos')),
    expires_at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    applied_by TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id, mute_type)
  );

  CREATE TABLE IF NOT EXISTS processed_interactions (
    interaction_id TEXT PRIMARY KEY,
    processed_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS verification_members (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    original_nickname TEXT,
    verified_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS moderation_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    mute_type TEXT,
    reason TEXT NOT NULL,
    duration_minutes INTEGER,
    applied_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    result TEXT NOT NULL DEFAULT 'success'
  );

  CREATE TABLE IF NOT EXISTS points_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    delta INTEGER NOT NULL,
    points_before INTEGER NOT NULL,
    points_after INTEGER NOT NULL,
    actor_id TEXT,
    source TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bp_points_carry (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    carry_ms REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS bot_meta (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_points_history_user ON points_history (guild_id, user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_points_history_period ON points_history (guild_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_users_ranking ON users (guild_id, points DESC, user_id ASC);
  CREATE INDEX IF NOT EXISTS idx_active_mutes_expiration ON active_mutes (expires_at);
  CREATE INDEX IF NOT EXISTS idx_active_mutes_user ON active_mutes (guild_id, user_id, expires_at);
  CREATE INDEX IF NOT EXISTS idx_processed_interactions_cleanup ON processed_interactions (processed_at);
  CREATE INDEX IF NOT EXISTS idx_moderation_actions_guild ON moderation_actions (guild_id, created_at DESC);
`);

try {
  database.exec("ALTER TABLE guild_settings ADD COLUMN ranking_description TEXT NOT NULL DEFAULT 'Aqui estao os melhores do servidor no momento!'");
} catch (error) {
  if (!error.message.includes('duplicate column name')) throw error;
}

try {
  database.exec("ALTER TABLE guild_settings ADD COLUMN mute_role_id TEXT");
} catch (error) {
  if (!error.message.includes('duplicate column name')) throw error;
}

for (const column of [
  'config_panel_channel_id TEXT',
  'config_panel_message_id TEXT',
  "verification_role_id TEXT",
  "moderation_roles_json TEXT NOT NULL DEFAULT '[]'",
  "verification_channel_id TEXT",
  "verification_message_id TEXT",
  "verification_tag TEXT NOT NULL DEFAULT '<SKBR>'",
  "embed_prefix_ranking TEXT NOT NULL DEFAULT 'Ranking'",
  "embed_prefix_pontos TEXT NOT NULL DEFAULT 'Pontos'",
  "embed_prefix_moderacao TEXT NOT NULL DEFAULT 'Moderacao'",
  "embed_prefix_verificacao TEXT NOT NULL DEFAULT 'Verificacao'",
  "embed_prefix_configuracao TEXT NOT NULL DEFAULT 'Configuracao'",
  "embed_prefix_logs TEXT NOT NULL DEFAULT 'Logs'",
  "point_rewards_json TEXT NOT NULL DEFAULT '[]'",
  'bp_points_per_hour INTEGER NOT NULL DEFAULT 0',
  // Cargos que controlam somente o sistema de pontos (sem acesso ao controle geral).
  "points_roles_json TEXT NOT NULL DEFAULT '[]'",
]) {
  try {
    database.exec(`ALTER TABLE guild_settings ADD COLUMN ${column}`);
  } catch (error) {
    if (!error.message.includes('duplicate column name')) throw error;
  }
}

for (const column of ['batch_id TEXT', 'undone_at INTEGER']) {
  try {
    database.exec(`ALTER TABLE points_history ADD COLUMN ${column}`);
  } catch (error) {
    if (!error.message.includes('duplicate column name')) throw error;
  }
}
database.exec('CREATE INDEX IF NOT EXISTS idx_points_history_batch ON points_history (guild_id, batch_id)');

database.exec(`
  UPDATE guild_settings SET embed_title_prefix = 'Kronix'
  WHERE embed_title_prefix IS NULL OR embed_title_prefix = '';
  UPDATE guild_settings SET embed_prefix_ranking = 'Ranking'
  WHERE embed_prefix_ranking IS NULL OR embed_prefix_ranking = '';
  UPDATE guild_settings SET embed_prefix_pontos = 'Pontos'
  WHERE embed_prefix_pontos IS NULL OR embed_prefix_pontos = '';
  UPDATE guild_settings SET embed_prefix_moderacao = 'Moderacao'
  WHERE embed_prefix_moderacao IS NULL OR embed_prefix_moderacao = '';
  UPDATE guild_settings SET embed_prefix_verificacao = 'Verificacao'
  WHERE embed_prefix_verificacao IS NULL OR embed_prefix_verificacao = '';
  UPDATE guild_settings SET embed_prefix_configuracao = 'Configuracao'
  WHERE embed_prefix_configuracao IS NULL OR embed_prefix_configuracao = '';
  UPDATE guild_settings SET embed_prefix_logs = 'Logs'
  WHERE embed_prefix_logs IS NULL OR embed_prefix_logs = '';
`);

const settingsCache = new Map();
const statements = {
  ensureSettings: database.prepare(`
    INSERT INTO guild_settings (guild_id) VALUES (?)
    ON CONFLICT(guild_id) DO NOTHING
  `),
  getSettings: database.prepare('SELECT * FROM guild_settings WHERE guild_id = ?'),
  ensureUser: database.prepare(`
    INSERT INTO users (guild_id, user_id) VALUES (?, ?)
    ON CONFLICT(guild_id, user_id) DO NOTHING
  `),
  getUser: database.prepare('SELECT * FROM users WHERE guild_id = ? AND user_id = ?'),
  hasPoints: database.prepare('SELECT 1 FROM users WHERE guild_id = ? AND user_id = ? AND points > 0'),
  insertPointsHistory: database.prepare(`
    INSERT INTO points_history (guild_id, user_id, delta, points_before, points_after, actor_id, source, created_at, batch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  getBatch: database.prepare('SELECT * FROM points_history WHERE guild_id = ? AND batch_id = ? ORDER BY id'),
  markBatchUndone: database.prepare('UPDATE points_history SET undone_at = ? WHERE guild_id = ? AND batch_id = ? AND undone_at IS NULL'),
  getCarry: database.prepare('SELECT carry_ms FROM bp_points_carry WHERE guild_id = ? AND user_id = ?'),
  setCarry: database.prepare(`
    INSERT INTO bp_points_carry (guild_id, user_id, carry_ms) VALUES (?, ?, ?)
    ON CONFLICT(guild_id, user_id) DO UPDATE SET carry_ms = excluded.carry_ms
  `),
  getPointsHistory: database.prepare(`
    SELECT * FROM points_history WHERE guild_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
  `),
  getPeriodRanking: database.prepare(`
    SELECT user_id, SUM(delta) AS points FROM points_history
    WHERE guild_id = ? AND created_at >= ?
    GROUP BY user_id HAVING SUM(delta) > 0
    ORDER BY points DESC, user_id ASC
  `),
  getMeta: database.prepare('SELECT value FROM bot_meta WHERE key = ?'),
  setMeta: database.prepare(`
    INSERT INTO bot_meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `),
  updatePoints: database.prepare('UPDATE users SET points = ? WHERE guild_id = ? AND user_id = ?'),
  resetPoints: database.prepare('UPDATE users SET points = 0 WHERE guild_id = ? AND user_id = ?'),
  countUsers: database.prepare('SELECT COUNT(*) AS total FROM users WHERE guild_id = ? AND points > 0'),
  getExpiredMutes: database.prepare('SELECT * FROM active_mutes WHERE expires_at <= ?'),
  getActiveMutes: database.prepare('SELECT * FROM active_mutes WHERE guild_id = ? AND user_id = ?'),
  getGuildActiveMutes: database.prepare('SELECT * FROM active_mutes WHERE guild_id = ?'),
  getRanking: database.prepare(`
    SELECT user_id, points FROM users
    WHERE guild_id = ? AND points > 0
    ORDER BY points DESC, user_id ASC
    LIMIT ? OFFSET ?
  `),
  getUserRank: database.prepare(`
    SELECT rank FROM (
      SELECT user_id, ROW_NUMBER() OVER (ORDER BY points DESC, user_id ASC) AS rank
      FROM users WHERE guild_id = ? AND points > 0
    ) WHERE user_id = ?
  `),
  saveMute: database.prepare(`
    INSERT INTO active_mutes (guild_id, user_id, mute_type, expires_at, reason, applied_by)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, user_id, mute_type) DO UPDATE SET
      expires_at = excluded.expires_at,
      reason = excluded.reason,
      applied_by = excluded.applied_by
  `),
  removeMute: database.prepare('DELETE FROM active_mutes WHERE guild_id = ? AND user_id = ? AND mute_type = ?'),
  clearRankingFixed: database.prepare(`
    UPDATE guild_settings
    SET ranking_fixed = 0, ranking_channel_id = NULL, ranking_message_id = NULL
    WHERE guild_id = ?
  `),
  getVerificationMember: database.prepare('SELECT * FROM verification_members WHERE guild_id = ? AND user_id = ?'),
  saveVerificationMember: database.prepare(`
    INSERT INTO verification_members (guild_id, user_id, original_nickname, verified_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(guild_id, user_id) DO UPDATE SET verified_at = excluded.verified_at
  `),
  removeVerificationMember: database.prepare('DELETE FROM verification_members WHERE guild_id = ? AND user_id = ?'),
  saveModerationAction: database.prepare(`
    INSERT INTO moderation_actions (guild_id, user_id, action_type, mute_type, reason, duration_minutes, applied_by, created_at, result)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  claimInteraction: database.prepare(`
    INSERT INTO processed_interactions (interaction_id, processed_at)
    VALUES (?, ?)
    ON CONFLICT(interaction_id) DO NOTHING
  `),
  pruneProcessedInteractions: database.prepare('DELETE FROM processed_interactions WHERE processed_at < ?'),
};
const settingsUpdateStatements = new Map();

const settingsColumns = new Set([
  'logs_channel_id', 'ranking_channel_id', 'ranking_message_id', 'ranking_fixed',
  'admin_role_1', 'admin_role_2', 'admin_role_3', 'moderation_roles_json', 'mute_role_id',
  'verification_role_id', 'verification_channel_id', 'verification_message_id', 'verification_tag',
  'embed_color', 'embed_title_prefix', 'embed_prefix_ranking', 'embed_prefix_pontos',
  'embed_prefix_moderacao', 'embed_prefix_verificacao', 'embed_prefix_configuracao', 'embed_prefix_logs',
  'embed_footer', 'ranking_description', 'config_panel_channel_id', 'config_panel_message_id',
  'point_rewards_json', 'bp_points_per_hour', 'points_roles_json',
]);

function ensureGuild(guildId) {
  statements.ensureSettings.run(guildId);
  return getSettings(guildId);
}

function getSettings(guildId) {
  if (settingsCache.has(guildId)) return settingsCache.get(guildId);
  statements.ensureSettings.run(guildId);
  const settings = statements.getSettings.get(guildId);
  settingsCache.set(guildId, settings);
  return settings;
}

function updateSettings(guildId, values) {
  ensureGuild(guildId);
  const entries = Object.entries(values).filter(([, value]) => value !== undefined);
  if (entries.some(([key]) => !settingsColumns.has(key))) throw new Error('Configuracao invalida');
  if (entries.length === 0) return getSettings(guildId);
  const statementKey = entries.map(([key]) => key).join(',');
  if (!settingsUpdateStatements.has(statementKey)) {
    const assignments = entries.map(([key]) => `${key} = ?`).join(', ');
    settingsUpdateStatements.set(statementKey, database.prepare(`UPDATE guild_settings SET ${assignments} WHERE guild_id = ?`));
  }
  settingsUpdateStatements.get(statementKey).run(
    ...entries.map(([, value]) => value), guildId
  );
  const settings = statements.getSettings.get(guildId);
  settingsCache.set(guildId, settings);
  return settings;
}

function ensureUser(guildId, userId) {
  statements.ensureUser.run(guildId, userId);
}

function getUser(guildId, userId) {
  ensureUser(guildId, userId);
  return statements.getUser.get(guildId, userId);
}

// Consulta somente leitura (getUser cria a linha do usuário se não existir).
function hasPoints(guildId, userId) {
  return Boolean(statements.hasPoints.get(guildId, userId));
}

function changePoints(guildId, userId, amount, { actorId = null, source = 'desconhecido', batchId = null } = {}) {
  ensureUser(guildId, userId);
  const current = getUser(guildId, userId);
  const nextPoints = Math.max(0, current.points + amount);
  const changed = nextPoints - current.points;
  const apply = database.transaction(() => {
    statements.updatePoints.run(nextPoints, guildId, userId);
    // Guarda o valor efetivamente aplicado (na remoção o saldo nunca fica negativo).
    if (changed !== 0) {
      statements.insertPointsHistory.run(guildId, userId, changed, current.points, nextPoints, actorId, source, Date.now(), batchId);
    }
  });
  apply();
  return { before: current.points, after: nextPoints, changed };
}

// Desfaz um lote de alterações (ex.: um /addpontosvoz inteiro). Cada pessoa volta pelo valor que
// realmente mudou no lote. Só pode ser feito uma vez; retorna as alterações aplicadas.
function undoPointsBatch(guildId, batchId, actorId) {
  const run = database.transaction(() => {
    const rows = statements.getBatch.all(guildId, batchId);
    if (!rows.length) return { status: 'not_found', changes: [] };
    if (rows.some((row) => row.undone_at)) return { status: 'already_undone', changes: [] };
    const totals = new Map();
    for (const row of rows) totals.set(row.user_id, (totals.get(row.user_id) || 0) + row.delta);
    statements.markBatchUndone.run(Date.now(), guildId, batchId);
    const changes = [];
    for (const [userId, delta] of totals) {
      if (!delta) continue;
      changes.push({ userId, ...changePoints(guildId, userId, -delta, { actorId, source: 'desfazer' }) });
    }
    return { status: 'undone', changes };
  });
  return run();
}

// Converte tempo de BP em pontos, guardando a sobra (minutos que ainda não fecharam 1 ponto).
// Ex.: 10 pontos/hora → 6 minutos = 1 ponto; 4 minutos ficam guardados para a próxima sessão.
function addBpTimePoints(guildId, userId, durationMs, pointsPerHour) {
  const rate = Number(pointsPerHour) || 0;
  if (rate <= 0 || !(durationMs > 0)) return 0;
  const run = database.transaction(() => {
    const carry = (statements.getCarry.get(guildId, userId)?.carry_ms || 0) + durationMs;
    const msPerPoint = 3_600_000 / rate;
    const earned = Math.floor(carry / msPerPoint);
    statements.setCarry.run(guildId, userId, carry - earned * msPerPoint);
    if (earned > 0) changePoints(guildId, userId, earned, { source: 'BP (horas em call)' });
    return earned;
  });
  return run();
}

function getPointsHistory(guildId, userId, limit = 15) {
  return statements.getPointsHistory.all(guildId, userId, limit);
}

// Pontos líquidos ganhos desde `since` (ms). Considera só o que foi registrado no histórico.
function getPeriodRanking(guildId, since) {
  return statements.getPeriodRanking.all(guildId, since);
}

function getMeta(key) {
  return statements.getMeta.get(key)?.value ?? null;
}

function setMeta(key, value) {
  statements.setMeta.run(key, value == null ? null : String(value));
}

function resetPoints(guildId, userId) {
  ensureUser(guildId, userId);
  return statements.resetPoints.run(guildId, userId);
}

function getRanking(guildId, limit, offset = 0) {
  return statements.getRanking.all(guildId, limit, offset);
}

function getUserRank(guildId, userId) {
  return statements.getUserRank.get(guildId, userId)?.rank || null;
}

function countUsers(guildId) {
  return statements.countUsers.get(guildId).total;
}

function saveMute(guildId, userId, type, expiresAt, reason, appliedBy) {
  statements.saveMute.run(guildId, userId, type, expiresAt, reason, appliedBy);
}

function getExpiredMutes(now) {
  return statements.getExpiredMutes.all(now);
}

function getActiveMutes(guildId, userId) {
  return statements.getActiveMutes.all(guildId, userId);
}

function getGuildActiveMutes(guildId) {
  return statements.getGuildActiveMutes.all(guildId);
}

function removeMute(guildId, userId, type) {
  return statements.removeMute.run(guildId, userId, type);
}

function clearRankingFixed(guildId) {
  const result = statements.clearRankingFixed.run(guildId);
  settingsCache.delete(guildId);
  return result;
}

function getVerificationMember(guildId, userId) {
  return statements.getVerificationMember.get(guildId, userId);
}

function saveVerificationMember(guildId, userId, originalNickname) {
  statements.saveVerificationMember.run(guildId, userId, originalNickname, Date.now());
}

function removeVerificationMember(guildId, userId) {
  return statements.removeVerificationMember.run(guildId, userId);
}

function saveModerationAction(guildId, userId, actionType, muteType, reason, durationMinutes, appliedBy, result = 'success') {
  statements.saveModerationAction.run(guildId, userId, actionType, muteType, reason, durationMinutes, appliedBy, Date.now(), result);
}

const RECENT_BACKUPS = 7;
const DAILY_BACKUP_DAYS = 30;

// Mantém as 7 cópias mais recentes e a última cópia de cada um dos 30 dias mais recentes.
// Nomes no formato bot-AAAA-MM-DDTHH-MM-SS-mmmZ.db (ordem alfabética = ordem cronológica).
function backupsToDelete(names, { recent = RECENT_BACKUPS, dailyDays = DAILY_BACKUP_DAYS } = {}) {
  const sorted = names.filter((name) => /^bot-\d{4}-\d{2}-\d{2}T.*\.db$/.test(name)).sort().reverse();
  const keep = new Set(sorted.slice(0, recent));
  const days = new Set();
  for (const name of sorted) {
    const day = name.slice(4, 14);
    if (days.has(day)) continue;
    if (days.size >= dailyDays) break;
    days.add(day);
    keep.add(name);
  }
  return sorted.filter((name) => !keep.has(name));
}

async function backupDatabase() {
  const filename = path.join(backupDirectory, `bot-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  await database.backup(filename);
  for (const oldBackup of backupsToDelete(fs.readdirSync(backupDirectory))) {
    fs.rmSync(path.join(backupDirectory, oldBackup), { force: true });
  }
  return filename;
}

function claimInteraction(interactionId) {
  const result = statements.claimInteraction.run(interactionId, Date.now());
  return result.changes === 1;
}

function pruneProcessedInteractions(before) {
  return statements.pruneProcessedInteractions.run(before);
}

module.exports = {
  database,
  ensureGuild,
  getSettings,
  updateSettings,
  getUser,
  hasPoints,
  changePoints,
  getPointsHistory,
  getPeriodRanking,
  undoPointsBatch,
  addBpTimePoints,
  getMeta,
  setMeta,
  backupsToDelete,
  resetPoints,
  getRanking,
  getUserRank,
  countUsers,
  saveMute,
  getExpiredMutes,
  getActiveMutes,
  getGuildActiveMutes,
  removeMute,
  clearRankingFixed,
  getVerificationMember,
  saveVerificationMember,
  removeVerificationMember,
  saveModerationAction,
  backupDatabase,
  claimInteraction,
  pruneProcessedInteractions,
};
