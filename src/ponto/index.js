const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const { commands } = require('./commands');
const { createCooldown } = require('../cooldown');
const { createDmQueue } = require('../dm-queue');

const TIME_ZONE = 'America/Sao_Paulo';
const BRAND_WATERMARK = '🦊 TOM7D';
const MIN_SESSION_MS = 60_000;
const HEARTBEAT_MS = 60_000;
const RECONCILE_MS = 5 * 60_000;
const REFRESH_DEBOUNCE_MS = 5_000;
const REFRESH_MAX_WAIT_MS = 15_000;
const MAX_DISCORD_EMBEDS = 10;
const MAX_MESSAGE_EMBED_CHARS = 5800; // Discord limita 6000 caracteres somando todos os embeds da mensagem
const STALE_SESSION_MS = 3 * HEARTBEAT_MS;
const ALONE_GRACE_MS = 10 * 60_000;
const AFK_MODES = {
  off: 'Desligada (conta tudo)',
  deaf: 'Ensurdecido não conta',
  alone: 'Sozinho na call (+10 min) não conta',
  both: 'Ensurdecido ou sozinho não contam',
};
// Frequências do relatório automático: período coberto e rótulo.
const REPORT_FREQUENCIES = {
  off: { label: 'Desligado' },
  daily: { label: 'Diário', period: 'today', title: 'Relatório diário BP', when: 'todo dia às 23h' },
  weekly: { label: 'Semanal', period: 'week', title: 'Relatório semanal BP', when: 'domingo às 23h' },
  monthly: { label: 'Mensal', period: 'month', title: 'Relatório mensal BP', when: 'último dia do mês às 23h' },
};
// Nome do comando de barra → nome interno usado pelos handlers abaixo.
// Só os comandos registrados são aceitos (os nomes antigos sem "bp-" não existem mais).
const COMMAND_ALIASES = new Map([
  ['bp-horas', 'horas'],
  ['bp-ranking', 'rankhoras'],
  ['bp-grupos', 'rankatividades'],
  ['bp-perfil', 'perfilhoras'],
  ['bp-historico', 'historicohoras'],
  ['bp-ausencia', 'ausencia'],
  ['bp-painel', 'fixarpainelhoras'],
  ['bp-config', 'confighoras'],
  ['bp-ajustar', 'ajustarhoras'],
  ['bp-ajustes', 'ajusteshoras'],
  ['bp-fechar', 'fecharhoras'],
  ['bp-inativos', 'inativoshoras'],
  ['bp-resetar', 'resetarhoras'],
  ['bp-exportar', 'exportarhoras'],
]);
const RECOGNIZED_COMMANDS = new Set(commands.map((command) => command.name));

// Criar um Intl.DateTimeFormat é caro; os formatadores são reaproveitados por fuso.
const dateFormatters = new Map();
const formatterFor = (kind, timeZone) => {
  const key = `${kind}|${timeZone}`;
  if (!dateFormatters.has(key)) {
    dateFormatters.set(key, kind === 'date'
      ? new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
      : new Intl.DateTimeFormat('en-US', {
        timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric',
        minute: 'numeric', second: 'numeric', hourCycle: 'h23',
      }));
  }
  return dateFormatters.get(key);
};

function localDateParts(timestamp, timeZone = TIME_ZONE) {
  const parts = formatterFor('date', timeZone).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day) };
}

function dateKey(timestamp = Date.now(), timeZone = TIME_ZONE) {
  const { year, month, day } = localDateParts(timestamp, timeZone);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function isValidDateKey(value) {
  const text = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

// A próxima meia-noite só depende do dia local: o resultado é memorizado por dia.
const midnightCache = new Map();
function nextLocalMidnight(timestamp, timeZone = TIME_ZONE) {
  const { year, month, day } = localDateParts(timestamp, timeZone);
  const cacheKey = `${timeZone}|${year}-${month}-${day}`;
  if (midnightCache.has(cacheKey)) return midnightCache.get(cacheKey);
  const nextDate = new Date(Date.UTC(year, month - 1, day + 1));
  const target = Date.UTC(nextDate.getUTCFullYear(), nextDate.getUTCMonth(), nextDate.getUTCDate());
  let guess = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = formatterFor('datetime', timeZone).formatToParts(new Date(guess));
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
    const localAsUtc = Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second);
    const delta = target - localAsUtc;
    guess += delta;
    if (!delta) break;
  }
  if (midnightCache.size > 1000) midnightCache.clear();
  midnightCache.set(cacheKey, guess);
  return guess;
}

function formatDuration(milliseconds) {
  const minutes = Math.max(0, Math.floor(Number(milliseconds || 0) / 60_000));
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

function parseIdList(value) {
  return [...new Set(String(value || '').split(',').map((part) => part.trim()).filter(Boolean))];
}

function csvEscape(value) {
  let text = String(value ?? '');
  // Evita que textos como "=HYPERLINK(...)" virem fórmulas ao abrir o CSV no Excel/Sheets.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function embedLength(embed) {
  const data = embed.data || embed;
  return (data.title?.length || 0)
    + (data.description?.length || 0)
    + (data.footer?.text?.length || 0)
    + (data.author?.name?.length || 0)
    + (data.fields || []).reduce((total, field) => total + field.name.length + field.value.length, 0);
}

function packEmbedsIntoMessages(embeds, maxChars = MAX_MESSAGE_EMBED_CHARS) {
  const messages = [];
  let current = [];
  let currentChars = 0;
  for (const embed of embeds) {
    const length = embedLength(embed);
    if (current.length && (current.length >= MAX_DISCORD_EMBEDS || currentChars + length > maxChars)) {
      messages.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(embed);
    currentChars += length;
  }
  if (current.length) messages.push(current);
  return messages;
}

function reportBounds(period, now = Date.now()) {
  const current = dateKey(now);
  const [year, month, day] = current.split('-').map(Number);
  let start;
  if (period === 'today') start = new Date(Date.UTC(year, month - 1, day));
  else if (period === 'month') start = new Date(Date.UTC(year, month - 1, 1));
  else if (period === 'all') return { start: '0000-01-01', end: current };
  else if (period === '15days') start = new Date(Date.UTC(year, month - 1, day - 14));
  else {
    const date = new Date(Date.UTC(year, month - 1, day));
    start = new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * 86_400_000);
  }
  return {
    start: `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, '0')}-${String(start.getUTCDate()).padStart(2, '0')}`,
    end: current,
  };
}

function addDaysToKey(key, days) {
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

// Dia da semana (0 = domingo) e hora no fuso informado.
function localWeekdayHour(timestamp, timeZone = TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', hour: 'numeric', hourCycle: 'h23',
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return {
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(values.weekday),
    hour: Number(values.hour),
  };
}

function unionDuration(intervals) {
  if (!intervals.length) return 0;
  const sorted = intervals
    .map(([start, end]) => [Number(start), Number(end)])
    .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((a, b) => a[0] - b[0]);
  if (!sorted.length) return 0;
  let [start, end] = sorted[0];
  let total = 0;
  for (const [nextStart, nextEnd] of sorted.slice(1)) {
    if (nextStart <= end) end = Math.max(end, nextEnd);
    else {
      total += end - start;
      [start, end] = [nextStart, nextEnd];
    }
  }
  return total + end - start;
}

function createPointSystem({ client, database, log = console, hooks = {}, timing = {} } = {}) {
  // Tempos do painel (os testes usam valores curtos).
  const refreshDebounceMs = timing.refreshDebounceMs ?? REFRESH_DEBOUNCE_MS;
  const refreshMaxWaitMs = timing.refreshMaxWaitMs ?? REFRESH_MAX_WAIT_MS;
  if (!client || !database || typeof database.prepare !== 'function') {
    throw new TypeError('createPointSystem requires a Discord client and a better-sqlite3 connection');
  }

  const logger = {
    error(error, context) {
      if (log && typeof log.error === 'function') log.error(`[PONTO] ${context}`, error);
      else if (typeof log === 'function') log(`[PONTO] ${context}`, error);
    },
    info(message) {
      if (log && typeof log.info === 'function') log.info(`[PONTO] ${message}`);
      else if (log && typeof log.log === 'function') log.log(`[PONTO] ${message}`);
    },
  };

  database.exec(`
    DROP INDEX IF EXISTS ponto_one_open_session;
    CREATE TABLE IF NOT EXISTS ponto_settings (
      guild_id TEXT PRIMARY KEY,
      panel_channel_id TEXT,
      panel_message_id TEXT,
      ranking_channel_id TEXT,
      ranking_message_id TEXT,
      report_channel_id TEXT,
      staff_roles_json TEXT NOT NULL DEFAULT '[]',
      staff_categories_json TEXT NOT NULL DEFAULT '[]',
      admin_roles_json TEXT NOT NULL DEFAULT '[]',
      manual_roles_json TEXT NOT NULL DEFAULT '[]',
      service_voice_channels_json TEXT NOT NULL DEFAULT '[]',
      weekly_goal_minutes INTEGER NOT NULL DEFAULT 0,
      inactive_hours INTEGER NOT NULL DEFAULT 168,
      panel_title TEXT NOT NULL DEFAULT 'Painel de BP',
      panel_description TEXT NOT NULL DEFAULT 'Use os botões para abrir ou fechar seu bate-ponto.',
      ranking_period TEXT NOT NULL DEFAULT 'week',
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ponto_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('voice', 'manual')),
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      last_seen INTEGER,
      local_date TEXT NOT NULL,
      activity TEXT,
      group_role_id TEXT,
      started_by TEXT,
      ended_by TEXT,
      end_reason TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ponto_one_open_voice_session
      ON ponto_sessions(guild_id, user_id) WHERE ended_at IS NULL AND source = 'voice';
    CREATE UNIQUE INDEX IF NOT EXISTS ponto_one_open_manual_session
      ON ponto_sessions(guild_id, user_id) WHERE ended_at IS NULL AND source = 'manual';
    CREATE INDEX IF NOT EXISTS ponto_sessions_report ON ponto_sessions(guild_id, local_date, user_id);
    CREATE INDEX IF NOT EXISTS ponto_sessions_open ON ponto_sessions(guild_id, started_at) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS ponto_sessions_member ON ponto_sessions(guild_id, user_id, local_date);
    CREATE TABLE IF NOT EXISTS ponto_member_heartbeat (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      last_seen INTEGER NOT NULL,
      voice_channel_id TEXT,
      PRIMARY KEY(guild_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS ponto_voice_suppressions (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      suppressed_at INTEGER NOT NULL,
      actor_id TEXT NOT NULL,
      PRIMARY KEY(guild_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS ponto_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      local_date TEXT NOT NULL,
      amount_ms INTEGER NOT NULL,
      kind TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ponto_adjustments_report ON ponto_adjustments(guild_id, local_date, user_id);
    -- Pedidos de correção (sistema desativado): a tabela fica só para não perder dados antigos.
    CREATE TABLE IF NOT EXISTS ponto_corrections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      requester_id TEXT NOT NULL,
      local_date TEXT NOT NULL,
      amount_ms INTEGER NOT NULL CHECK(amount_ms <> 0 AND amount_ms >= -43200000 AND amount_ms <= 43200000),
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
      reviewer_id TEXT,
      review_reason TEXT,
      created_at INTEGER NOT NULL,
      reviewed_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ponto_one_pending_correction
      ON ponto_corrections(guild_id, user_id) WHERE status = 'pending';
    CREATE TABLE IF NOT EXISTS ponto_absences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ponto_reset_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      reset_at INTEGER NOT NULL,
      actor_id TEXT NOT NULL,
      archived_ranking_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);

  const addColumnIfMissing = (table, name, declaration) => {
    const columns = database.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((column) => column.name === name)) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${declaration}`);
    }
  };
  addColumnIfMissing('ponto_settings', 'staff_roles_json', "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing('ponto_settings', 'staff_categories_json', "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing('ponto_settings', 'admin_roles_json', "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing('ponto_settings', 'manual_roles_json', "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing('ponto_settings', 'service_voice_channels_json', "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing('ponto_settings', 'weekly_goal_minutes', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing('ponto_settings', 'inactive_hours', 'INTEGER NOT NULL DEFAULT 168');
  addColumnIfMissing('ponto_settings', 'panel_title', "TEXT NOT NULL DEFAULT 'Painel de BP'");
  addColumnIfMissing('ponto_settings', 'panel_description', "TEXT NOT NULL DEFAULT 'Use os botões para abrir ou fechar seu bate-ponto.'");
  addColumnIfMissing('ponto_settings', 'ranking_period', "TEXT NOT NULL DEFAULT 'week'");
  addColumnIfMissing('ponto_sessions', 'last_seen', 'INTEGER');
  addColumnIfMissing('ponto_settings', 'auto_report_enabled', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing('ponto_settings', 'last_auto_report_week', 'TEXT');
  addColumnIfMissing('ponto_settings', 'auto_report_frequency', "TEXT NOT NULL DEFAULT 'weekly'");
  // Quem tinha desligado o relatório automático (versão anterior) continua desligado.
  database.prepare(`
    UPDATE ponto_settings SET auto_report_frequency = 'off'
    WHERE auto_report_enabled = 0 AND auto_report_frequency = 'weekly'
  `).run();
  database.exec('CREATE INDEX IF NOT EXISTS ponto_absences_member ON ponto_absences(guild_id, user_id, start_date, end_date)');
  addColumnIfMissing('ponto_settings', 'afk_mode', "TEXT NOT NULL DEFAULT 'off'");
  addColumnIfMissing('ponto_settings', 'notify_goal_done', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing('ponto_settings', 'notify_goal_reminder', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing('ponto_settings', 'notify_inactivity', 'INTEGER NOT NULL DEFAULT 0');
  // Outros avisos por DM (lembrete de meta, inatividade): um por pessoa por "chave" (semana/período).
  database.exec(`
    CREATE TABLE IF NOT EXISTS ponto_notices (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      notice_key TEXT NOT NULL,
      notified_at INTEGER NOT NULL,
      PRIMARY KEY(guild_id, user_id, kind, notice_key)
    )
  `);
  // Avisos de meta semanal concluída: um por pessoa por semana (a linha é gravada antes da DM).
  database.exec(`
    CREATE TABLE IF NOT EXISTS ponto_goal_notifications (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      week_start TEXT NOT NULL,
      notified_at INTEGER NOT NULL,
      PRIMARY KEY(guild_id, user_id, week_start)
    )
  `);
  database.prepare("UPDATE ponto_settings SET panel_title = 'Painel de BP' WHERE panel_title = 'Ponto da equipe'").run();
  database.prepare("UPDATE ponto_settings SET panel_description = 'Use os botões para abrir ou fechar seu bate-ponto.' WHERE panel_description = 'Use os botões para iniciar ou encerrar seu ponto.'").run();

  const q = {
    settings: database.prepare('SELECT * FROM ponto_settings WHERE guild_id = ?'),
    insertSettings: database.prepare('INSERT OR IGNORE INTO ponto_settings(guild_id, updated_at) VALUES (?, ?)'),
    insertSession: database.prepare(`
      INSERT INTO ponto_sessions
        (guild_id,user_id,source,started_at,last_seen,local_date,activity,group_role_id,started_by,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)
    `),
    sessionById: database.prepare('SELECT * FROM ponto_sessions WHERE id = ?'),
    claimGoalNotification: database.prepare(`
      INSERT INTO ponto_goal_notifications(guild_id, user_id, week_start, notified_at) VALUES(?,?,?,?)
      ON CONFLICT(guild_id, user_id, week_start) DO NOTHING
    `),
    deleteGuildGoalNotifications: database.prepare('DELETE FROM ponto_goal_notifications WHERE guild_id = ?'),
    claimNotice: database.prepare(`
      INSERT INTO ponto_notices(guild_id, user_id, kind, notice_key, notified_at) VALUES(?,?,?,?,?)
      ON CONFLICT(guild_id, user_id, kind, notice_key) DO NOTHING
    `),
    pruneNotices: database.prepare('DELETE FROM ponto_notices WHERE notified_at < ?'),
    resetHistory: database.prepare('SELECT * FROM ponto_reset_history WHERE guild_id = ? ORDER BY reset_at DESC LIMIT ?'),
    goalNotified: database.prepare('SELECT 1 FROM ponto_goal_notifications WHERE guild_id = ? AND user_id = ? AND week_start = ?'),
    deleteGuildSessions: database.prepare('DELETE FROM ponto_sessions WHERE guild_id = ?'),
    deleteGuildAdjustments: database.prepare('DELETE FROM ponto_adjustments WHERE guild_id = ?'),
    userSessionsByDate: database.prepare(`
      SELECT * FROM ponto_sessions WHERE guild_id = ? AND user_id = ? AND local_date >= ? AND local_date <= ? ORDER BY local_date,started_at
    `),
    userAdjustmentsByDate: database.prepare(`
      SELECT local_date,amount_ms FROM ponto_adjustments WHERE guild_id = ? AND user_id = ? AND local_date >= ? AND local_date <= ?
    `),
    openSession: database.prepare(`SELECT * FROM ponto_sessions WHERE guild_id = ? AND user_id = ? AND source = ? AND ended_at IS NULL`),
    anyOpenSession: database.prepare(`SELECT * FROM ponto_sessions WHERE guild_id = ? AND user_id = ? AND ended_at IS NULL ORDER BY started_at LIMIT 1`),
    openSessions: database.prepare('SELECT * FROM ponto_sessions WHERE guild_id = ? AND ended_at IS NULL ORDER BY started_at'),
    openSessionsForUser: database.prepare('SELECT * FROM ponto_sessions WHERE guild_id = ? AND user_id = ? AND ended_at IS NULL ORDER BY started_at'),
    sessionsByDate: database.prepare(`
      SELECT * FROM ponto_sessions WHERE guild_id = ? AND local_date >= ? AND local_date <= ? ORDER BY local_date,user_id,started_at
    `),
    memberSessions: database.prepare(`
      SELECT * FROM ponto_sessions WHERE guild_id = ? AND user_id = ? AND local_date >= ? AND local_date <= ? ORDER BY started_at DESC LIMIT ?
    `),
    updateSeen: database.prepare(`
      UPDATE ponto_sessions SET last_seen = ? WHERE guild_id = ? AND user_id = ? AND ended_at IS NULL
    `),
    closeSession: database.prepare(`
      UPDATE ponto_sessions SET ended_at = ?, ended_by = ?, end_reason = ?
      WHERE id = ? AND ended_at IS NULL
    `),
    deleteSession: database.prepare('DELETE FROM ponto_sessions WHERE id = ?'),
    heartbeat: database.prepare(`
      INSERT INTO ponto_member_heartbeat(guild_id,user_id,last_seen,voice_channel_id) VALUES(?,?,?,?)
      ON CONFLICT(guild_id,user_id) DO UPDATE SET last_seen=excluded.last_seen, voice_channel_id=excluded.voice_channel_id
    `),
    heartbeatForMember: database.prepare('SELECT * FROM ponto_member_heartbeat WHERE guild_id = ? AND user_id = ?'),
    deleteHeartbeat: database.prepare('DELETE FROM ponto_member_heartbeat WHERE guild_id = ? AND user_id = ?'),
    heartbeatsForChannel: database.prepare('SELECT user_id FROM ponto_member_heartbeat WHERE guild_id = ? AND voice_channel_id = ?'),
    heartbeatsForCategory: database.prepare('SELECT user_id,voice_channel_id FROM ponto_member_heartbeat WHERE guild_id = ?'),
    voiceSuppression: database.prepare('SELECT * FROM ponto_voice_suppressions WHERE guild_id = ? AND user_id = ?'),
    suppressVoice: database.prepare(`
      INSERT INTO ponto_voice_suppressions(guild_id,user_id,suppressed_at,actor_id) VALUES(?,?,?,?)
      ON CONFLICT(guild_id,user_id) DO UPDATE SET suppressed_at=excluded.suppressed_at,actor_id=excluded.actor_id
    `),
    clearVoiceSuppression: database.prepare('DELETE FROM ponto_voice_suppressions WHERE guild_id = ? AND user_id = ?'),
    adjustments: database.prepare(`
      SELECT user_id,local_date,amount_ms,kind,reason,actor_id,created_at
      FROM ponto_adjustments WHERE guild_id = ? AND local_date >= ? AND local_date <= ? ORDER BY local_date,user_id,created_at
    `),
    insertAdjustment: database.prepare(`
      INSERT INTO ponto_adjustments(guild_id,user_id,local_date,amount_ms,kind,reason,actor_id,created_at)
      VALUES(?,?,?,?,?,?,?,?)
    `),
    insertAbsence: database.prepare(`
      INSERT INTO ponto_absences(guild_id,user_id,start_date,end_date,reason,actor_id,created_at) VALUES(?,?,?,?,?,?,?)
    `),
    absences: database.prepare('SELECT * FROM ponto_absences WHERE guild_id = ? AND user_id = ? ORDER BY start_date DESC LIMIT 10'),
    absencesOverlapping: database.prepare(`
      SELECT * FROM ponto_absences WHERE guild_id = ? AND user_id = ? AND start_date <= ? AND end_date >= ? ORDER BY start_date
    `),
    guildAbsencesOn: database.prepare(`
      SELECT user_id, MAX(end_date) AS end_date FROM ponto_absences
      WHERE guild_id = ? AND start_date <= ? AND end_date >= ? GROUP BY user_id
    `),
    latestReset: database.prepare('SELECT MAX(reset_at) AS reset_at FROM ponto_reset_history WHERE guild_id = ?'),
    insertReset: database.prepare(`
      INSERT INTO ponto_reset_history(guild_id,reset_at,actor_id,archived_ranking_json,created_at) VALUES(?,?,?,?,?)
    `),
    lastActivity: database.prepare(`
      SELECT user_id,MAX(COALESCE(ended_at,last_seen,started_at)) AS last_at
      FROM ponto_sessions WHERE guild_id = ? GROUP BY user_id ORDER BY last_at
    `),
    adjustmentsForExport: database.prepare('SELECT * FROM ponto_adjustments WHERE guild_id = ? AND local_date >= ? AND local_date <= ? ORDER BY local_date,user_id'),
    absencesForExport: database.prepare('SELECT * FROM ponto_absences WHERE guild_id = ? AND start_date <= ? AND end_date >= ? ORDER BY start_date,user_id'),
  };
  database.prepare(`
    DELETE FROM ponto_sessions
    WHERE ended_at IS NOT NULL AND ended_at - started_at < ?
  `).run(MIN_SESSION_MS);

  const settingUpdateStatements = new Map();
  const pendingPanelCleanup = new Map();
  const isOnCooldown = createCooldown();
  const dmQueue = createDmQueue({
    database,
    resolveUser: (userId) => client.users.fetch(userId),
    onError: (error, context) => {
      // 50007 = a pessoa não aceita DMs do bot; não é falha do bot.
      if (error && error.code === 50007) logger.info(`DM fechada (${context})`);
      else logger.error(error, `DM ${context}`);
    },
  });
  const refreshQueue = new Map();
  const timers = new Set();
  let heartbeatTimer;
  let reconcileTimer;
  let lastReconcile = 0;

  // Cache de configurações válido só durante um bloco síncrono (ex.: a rodada do heartbeat),
  // para não reler o banco várias vezes por pessoa. Qualquer gravação invalida o cache.
  let scopedSettings = null;
  const withSettingsCache = (fn) => {
    const outer = scopedSettings;
    scopedSettings = outer || new Map();
    try {
      return fn();
    } finally {
      scopedSettings = outer;
    }
  };
  const ensureSettings = (guildId) => {
    if (scopedSettings && scopedSettings.has(guildId)) return scopedSettings.get(guildId);
    // Lê primeiro; só grava quando o servidor ainda não tem linha (evita uma escrita a cada chamada).
    const existing = q.settings.get(guildId);
    if (existing && scopedSettings) scopedSettings.set(guildId, existing);
    if (existing) return existing;
    q.insertSettings.run(guildId, Date.now());
    return q.settings.get(guildId);
  };

  const readJson = (settings, field) => {
    try {
      const value = JSON.parse(settings[field] || '[]');
      return Array.isArray(value) ? value : [];
    } catch (error) {
      logger.error(error, `invalid ${field} in guild ${settings.guild_id}`);
      return [];
    }
  };

  const staffRoles = (guildId) => readJson(ensureSettings(guildId), 'staff_roles_json')
    .filter((role) => role && role.id && role.name)
    .sort((a, b) => Number(a.priority) - Number(b.priority) || String(a.id).localeCompare(String(b.id)));
  const staffCategories = (guildId) => {
    const settings = ensureSettings(guildId);
    const custom = readJson(settings, 'staff_categories_json')
      .filter((category) => category && category.id && category.name)
      .map((category) => ({
        ...category,
        emoji: category.emoji || '👥',
        priority: Number(category.priority) || 1,
        member_ids: Array.isArray(category.member_ids) ? [...new Set(category.member_ids.filter(Boolean))] : [],
      }));
    const legacy = staffRoles(guildId).map((role) => ({
      ...role,
      role_id: role.id,
      member_ids: [],
      legacy: true,
    }));
    return [...custom, ...legacy]
      .sort((a, b) => Number(a.priority) - Number(b.priority) || String(a.name).localeCompare(String(b.name)));
  };
  const adminRoleIds = (guildId) => readJson(ensureSettings(guildId), 'admin_roles_json')
    .map((role) => typeof role === 'string' ? role : role.id).filter(Boolean);
  const serviceVoiceChannels = (guildId) => readJson(ensureSettings(guildId), 'service_voice_channels_json');
  const serviceVoiceConfig = (guildId, channelOrId) => {
    const channelId = typeof channelOrId === 'string' ? channelOrId : channelOrId && channelOrId.id;
    if (!channelId) return null;
    const guild = client.guilds.cache.get(guildId);
    const channel = typeof channelOrId === 'object'
      ? channelOrId
      : guild && guild.channels.cache.get(channelId);
    const entries = serviceEntries(guildId);
    const direct = entries.find((item) => item && item.type !== 'category' && item.id === channelId);
    if (direct) return direct;
    if (!channel || !channel.parentId) return null;
    const category = entries.find((item) => item && item.type === 'category' && item.id === channel.parentId);
    if (!category || (category.exceptions || []).includes(channelId)) return null;
    return category;
  };
  // Índices internos memorizados pelo conteúdo bruto do JSON: são refeitos automaticamente
  // quando a configuração muda (inclusive escrita direta no banco). Somente leitura;
  // as funções exportadas continuam devolvendo cópias novas, que podem ser alteradas.
  const categoryIndexMemo = new Map();
  const categoryIndex = (guildId) => {
    const settings = ensureSettings(guildId);
    const key = `${settings.staff_roles_json}\u0000${settings.staff_categories_json}`;
    const cached = categoryIndexMemo.get(guildId);
    if (cached && cached.key === key) return cached;
    const categories = staffCategories(guildId);
    const byMember = new Map();
    for (const category of categories) {
      if (category.legacy) continue;
      for (const memberId of category.member_ids) if (!byMember.has(memberId)) byMember.set(memberId, category);
    }
    const legacy = categories.filter((category) => category.legacy && category.role_id);
    const index = { key, categories, byMember, legacy };
    categoryIndexMemo.set(guildId, index);
    return index;
  };
  const serviceEntriesMemo = new Map();
  const serviceEntries = (guildId) => {
    const raw = ensureSettings(guildId).service_voice_channels_json;
    const cached = serviceEntriesMemo.get(guildId);
    if (cached && cached.raw === raw) return cached.entries;
    const entries = serviceVoiceChannels(guildId)
      .map((item) => typeof item === 'string' ? { id: item, activity: null } : item)
      .filter(Boolean);
    serviceEntriesMemo.set(guildId, { raw, entries });
    return entries;
  };
  const activeRoleConfig = (guildId) => categoryIndex(guildId).categories;

  const setJsonSettings = (guildId, values) => {
    const settings = ensureSettings(guildId);
    const allowed = new Set([
      'staff_roles_json', 'staff_categories_json', 'admin_roles_json', 'manual_roles_json', 'service_voice_channels_json',
      'weekly_goal_minutes', 'inactive_hours', 'panel_channel_id', 'panel_message_id',
      'ranking_channel_id', 'ranking_message_id', 'report_channel_id', 'panel_title',
      'panel_description', 'ranking_period', 'auto_report_enabled', 'last_auto_report_week', 'auto_report_frequency',
      'afk_mode', 'notify_goal_done', 'notify_goal_reminder', 'notify_inactivity',
    ]);
    if (values.afk_mode !== undefined && !AFK_MODES[values.afk_mode]) throw new Error('Regra AFK inválida.');
    // Mantém as duas colunas do relatório automático coerentes.
    if (values.auto_report_frequency !== undefined) {
      if (!REPORT_FREQUENCIES[values.auto_report_frequency]) throw new Error('Frequência de relatório inválida.');
      values = { ...values, auto_report_enabled: values.auto_report_frequency === 'off' ? 0 : 1 };
    } else if (values.auto_report_enabled !== undefined) {
      values = { ...values, auto_report_frequency: Number(values.auto_report_enabled) ? 'weekly' : 'off' };
    }
    // Trocou o canal do painel: a mensagem antiga é apagada no próximo refresh
    // (antes ela ficava abandonada no canal anterior, com botões que não atualizavam).
    if (values.panel_channel_id !== undefined && values.panel_channel_id !== settings.panel_channel_id
      && settings.panel_message_id && values.panel_message_id === undefined) {
      if (settings.panel_channel_id) {
        pendingPanelCleanup.set(guildId, { channelId: settings.panel_channel_id, messageId: settings.panel_message_id });
      }
      values = { ...values, panel_message_id: null };
    }
    const entries = Object.entries(values);
    if (!entries.length) return settings;
    if (scopedSettings) scopedSettings.delete(guildId);
    for (const [field] of entries) {
      if (!allowed.has(field)) throw new Error(`Unsupported point setting: ${field}`);
    }
    const transaction = database.transaction(() => {
      for (const [field, value] of entries) {
        const encoded = field.endsWith('_json') ? JSON.stringify(value) : value;
        if (!settingUpdateStatements.has(field)) {
          settingUpdateStatements.set(field, database.prepare(`UPDATE ponto_settings SET ${field} = ?, updated_at = ? WHERE guild_id = ?`));
        }
        settingUpdateStatements.get(field).run(encoded, Date.now(), guildId);
      }
    });
    transaction();
    return q.settings.get(settings.guild_id);
  };
  const setJsonSetting = (guildId, field, value) => setJsonSettings(guildId, { [field]: value });

  const roleIds = (member) => {
    if (!member || !member.roles) return [];
    if (member.roles.cache && typeof member.roles.cache.keys === 'function') return [...member.roles.cache.keys()];
    if (Array.isArray(member.roles)) return member.roles.map((role) => role.id || role);
    return [];
  };
  const hasAdminPermission = (interaction) => Boolean(
    interaction.memberPermissions
      && typeof interaction.memberPermissions.has === 'function'
      && (interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)
        || interaction.memberPermissions.has(PermissionFlagsBits.Administrator)),
  );
  const isAdmin = (member, guildId) => {
    if (member && member.permissions && member.permissions.has && member.permissions.has('Administrator')) return true;
    // Cargos de controle geral do bot também administram o BP (definido por quem cria o sistema).
    if (typeof hooks.isExtraAdmin === 'function' && hooks.isExtraAdmin(member, guildId)) return true;
    return roleIds(member).some((id) => adminRoleIds(guildId).includes(id));
  };
  const isStaff = (member, guildId) => {
    return Boolean(groupingRole(member, guildId));
  };
  const groupingRole = (member, guildId) => {
    if (!member) return null;
    // Categoria nova (membro atribuído) tem prioridade; senão, a primeira categoria antiga por cargo.
    const index = categoryIndex(guildId);
    const assigned = index.byMember.get(member.id);
    if (assigned) return assigned;
    if (!index.legacy.length) return null;
    const cache = member.roles && member.roles.cache;
    if (cache && typeof cache.has === 'function') {
      return index.legacy.find((category) => cache.has(category.role_id)) || null;
    }
    const memberRoleIds = roleIds(member);
    return index.legacy.find((category) => memberRoleIds.includes(category.role_id)) || null;
  };
  const isServiceVoice = (guildId, channelOrId) => Boolean(serviceVoiceConfig(guildId, channelOrId));
  const dateFor = (timestamp) => dateKey(timestamp, TIME_ZONE);

  const startSession = (guildId, userId, source, options = {}) => {
    const at = Number(options.at || Date.now());
    if (q.anyOpenSession.get(guildId, userId)) return null;
    const result = q.insertSession.run(
      guildId, userId, source, at, source === 'voice' ? at : null, dateFor(at),
      options.activity || null, options.groupRoleId || null, options.startedBy || userId, Date.now(),
    );
    return q.sessionById.get(result.lastInsertRowid);
  };

  // Avisa quem usa o BP (ex.: conversão de horas em pontos) que um trecho de sessão foi fechado.
  // Erros do gancho nunca atrapalham o BP.
  const sessionClosed = (guildId, userId, startedAt, endedAt) => {
    if (typeof hooks.onSessionClosed !== 'function' || endedAt - startedAt < MIN_SESSION_MS) return;
    try {
      hooks.onSessionClosed({ guildId, userId, durationMs: endedAt - startedAt });
    } catch (error) {
      logger.error(error, 'onSessionClosed hook');
    }
  };

  const splitSession = (guildId, session, boundary) => {
    q.closeSession.run(boundary, null, 'midnight_split', session.id);
    if (boundary - session.started_at < MIN_SESSION_MS) q.deleteSession.run(session.id);
    else sessionClosed(guildId, session.user_id, session.started_at, boundary);
    startSession(guildId, session.user_id, session.source, {
      at: boundary, activity: session.activity, groupRoleId: session.group_role_id, startedBy: session.started_by,
    });
  };

  // userId opcional: ao fechar a sessão de uma pessoa, só as sessões dela precisam ser conferidas
  // (antes conferia o servidor inteiro a cada saída de call).
  const splitOpenSessionsAtMidnight = (guildId, now = Date.now(), userId = null) => {
    const transaction = database.transaction(() => {
      const open = userId ? q.openSessionsForUser.all(guildId, userId) : q.openSessions.all(guildId);
      for (let session of open) {
        // Sessão que o bot deixou de acompanhar (bot offline): nunca estica além do último
        // momento em que o membro foi visto. Antes ela era dividida até "agora" e contava
        // as horas offline (ex.: 19:35 → 00:00 com o bot desligado).
        const stale = session.last_seen && now - session.last_seen > STALE_SESSION_MS;
        const limit = stale ? session.last_seen : now;
        let boundary = nextLocalMidnight(session.started_at);
        while (boundary <= limit && session) {
          splitSession(guildId, session, boundary);
          session = q.openSession.get(guildId, session.user_id, session.source);
          if (session) boundary = nextLocalMidnight(session.started_at);
        }
        if (stale && session) {
          if (limit - session.started_at < MIN_SESSION_MS) q.deleteSession.run(session.id);
          else {
            q.closeSession.run(limit, null, 'offline_gap', session.id);
            sessionClosed(guildId, session.user_id, session.started_at, limit);
          }
        }
      }
    });
    transaction();
  };

  const closeSession = (guildId, userId, source, { at = Date.now(), actorId = userId, reason = 'manual_close' } = {}) => {
    splitOpenSessionsAtMidnight(guildId, at, userId);
    const session = q.openSession.get(guildId, userId, source);
    if (!session) return null;
    if (at - session.started_at < MIN_SESSION_MS) {
      q.deleteSession.run(session.id);
      return { ...session, ended_at: at, discarded: true };
    }
    q.closeSession.run(at, actorId, reason, session.id);
    sessionClosed(guildId, userId, session.started_at, at);
    return q.sessionById.get(session.id);
  };
  // Fecha uma sessão que o bot deixou de acompanhar (bot offline/reiniciando) no último momento
  // em que o membro foi visto. Retorna a sessão fechada ou null.
  const closeStaleSession = (guildId, userId, now) => {
    const open = q.anyOpenSession.get(guildId, userId);
    if (!open || !open.last_seen || now - open.last_seen <= STALE_SESSION_MS) return null;
    closeSession(guildId, userId, open.source, { at: open.last_seen, actorId: null, reason: 'offline_gap' });
    return open;
  };

  const intervalTotals = (guildId, start, end, now = Date.now(), generalResetAt = null) => {
    splitOpenSessionsAtMidnight(guildId, now);
    const sessions = q.sessionsByDate.all(guildId, start, end);
    const byUserDate = new Map();
    const sessionCounts = new Map();
    for (const session of sessions) {
      if (generalResetAt && (session.ended_at || now) <= generalResetAt) continue;
      const effectiveStart = generalResetAt ? Math.max(session.started_at, generalResetAt) : session.started_at;
      const effectiveEnd = Math.max(effectiveStart, session.ended_at || now);
      if (effectiveEnd - effectiveStart < MIN_SESSION_MS) continue;
      const key = `${session.user_id}\n${session.local_date}`;
      if (!byUserDate.has(key)) byUserDate.set(key, { userId: session.user_id, intervals: [] });
      byUserDate.get(key).intervals.push([effectiveStart, effectiveEnd]);
      sessionCounts.set(session.user_id, (sessionCounts.get(session.user_id) || 0) + 1);
    }
    const totals = new Map();
    for (const { userId, intervals } of byUserDate.values()) {
      totals.set(userId, (totals.get(userId) || 0) + unionDuration(intervals));
    }
    for (const adjustment of q.adjustmentsForExport.all(guildId, start, end)) {
      if (generalResetAt && adjustment.created_at < generalResetAt) continue;
      totals.set(adjustment.user_id, (totals.get(adjustment.user_id) || 0) + adjustment.amount_ms);
    }
    return [...totals.entries()]
      .map(([userId, totalMs]) => ({ userId, totalMs: Math.max(0, totalMs), sessionCount: sessionCounts.get(userId) || 0 }))
      .sort((a, b) => b.totalMs - a.totalMs || a.userId.localeCompare(b.userId));
  };

  // Total por dia de um único membro (mesmas regras do intervalTotals por dia), com uma consulta só.
  const userDailyTotals = (guildId, userId, start, end, now = Date.now()) => {
    const intervalsByDate = new Map();
    for (const session of q.userSessionsByDate.all(guildId, userId, start, end)) {
      const sessionEnd = Math.max(session.started_at, session.ended_at || now);
      if (sessionEnd - session.started_at < MIN_SESSION_MS) continue;
      if (!intervalsByDate.has(session.local_date)) intervalsByDate.set(session.local_date, []);
      intervalsByDate.get(session.local_date).push([session.started_at, sessionEnd]);
    }
    const totals = new Map();
    for (const [date, intervals] of intervalsByDate) totals.set(date, unionDuration(intervals));
    for (const adjustment of q.userAdjustmentsByDate.all(guildId, userId, start, end)) {
      totals.set(adjustment.local_date, (totals.get(adjustment.local_date) || 0) + adjustment.amount_ms);
    }
    for (const [date, total] of totals) totals.set(date, Math.max(0, total));
    return totals;
  };

  // Quantos dias do intervalo [start, end] estão cobertos por ausências registradas.
  const absentDaysInRange = (guildId, userId, start, end) => {
    const days = new Set();
    for (const absence of q.absencesOverlapping.all(guildId, userId, end, start)) {
      let cursor = absence.start_date > start ? absence.start_date : start;
      const last = absence.end_date < end ? absence.end_date : end;
      while (cursor <= last) {
        days.add(cursor);
        cursor = addDaysToKey(cursor, 1);
      }
    }
    return days.size;
  };
  // Membros ausentes em uma data: Map userId → último dia da ausência.
  const absentMembersOn = (guildId, date) => new Map(
    q.guildAbsencesOn.all(guildId, date, date).map((row) => [row.user_id, row.end_date]),
  );
  // Meta semanal proporcional aos dias sem ausência (segunda a domingo).
  const weeklyGoalFor = (guildId, userId, now = Date.now()) => {
    const goalMs = Number(ensureSettings(guildId).weekly_goal_minutes) * 60_000;
    if (goalMs <= 0) return { goalMs: 0, absentDays: 0 };
    const weekStart = reportBounds('week', now).start;
    const absentDays = absentDaysInRange(guildId, userId, weekStart, addDaysToKey(weekStart, 6));
    return { goalMs: Math.round(goalMs * (7 - absentDays) / 7), absentDays };
  };

  // Membros da equipe BP sem atividade recente, separando quem está com ausência registrada hoje.
  // Usado pelo /bp-inativos e pelo /config.
  const inactiveMembers = (guild, now = Date.now()) => {
    const guildId = guild.id;
    const cutoff = now - Number(ensureSettings(guildId).inactive_hours || 168) * 3_600_000;
    const latest = new Map(q.lastActivity.all(guildId).map((row) => [row.user_id, row.last_at]));
    const absent = absentMembersOn(guildId, dateFor(now));
    const inactive = [];
    const onLeave = [];
    for (const member of guild.members.cache.values()) {
      // isStaff cobre categorias novas (membros atribuídos) e as antigas (por cargo).
      if (member.user.bot || !isStaff(member, guildId)) continue;
      const lastAt = latest.get(member.id) || null;
      if (lastAt && lastAt >= cutoff) continue;
      if (absent.has(member.id)) onLeave.push({ member, until: absent.get(member.id) });
      else inactive.push({ member, lastAt });
    }
    inactive.sort((a, b) => (a.lastAt || 0) - (b.lastAt || 0));
    return { inactive, onLeave };
  };
  const inactiveReportText = (guild, { maxInactive = 40, maxOnLeave = 15 } = {}) => {
    const { inactive, onLeave } = inactiveMembers(guild);
    const lines = inactive.slice(0, maxInactive).map(({ member, lastAt }) => (
      `${member.displayName} — ${lastAt ? new Date(lastAt).toLocaleDateString('pt-BR', { timeZone: TIME_ZONE }) : 'sem registro'}`
    ));
    if (!lines.length) lines.push('Nenhum membro inativo.');
    if (inactive.length > maxInactive) lines.push(`… e mais ${inactive.length - maxInactive}.`);
    if (onLeave.length) {
      lines.push('', `**🏖️ Em ausência (${onLeave.length})**`,
        ...onLeave.slice(0, maxOnLeave).map(({ member, until }) => `${member.displayName} — ausente até ${until}`));
      if (onLeave.length > maxOnLeave) lines.push(`… e mais ${onLeave.length - maxOnLeave}.`);
    }
    return lines.join('\n');
  };
  // Avisa por DM quem concluiu a meta semanal. Só funciona com meta configurada (meta 0 = desligado),
  // uma vez por pessoa por semana, respeitando a meta reduzida por ausências.
  const checkWeeklyGoals = async (guild, now = Date.now()) => {
    const settings = ensureSettings(guild.id);
    const goalMinutes = Number(settings.weekly_goal_minutes) || 0;
    if (goalMinutes <= 0 || !Number(settings.notify_goal_done ?? 1)) return [];
    const week = reportBounds('week', now);
    const notified = [];
    for (const { userId, totalMs } of intervalTotals(guild.id, week.start, week.end, now)) {
      if (totalMs < MIN_SESSION_MS) continue;
      if (q.goalNotified.get(guild.id, userId, week.start)) continue;
      const { goalMs } = weeklyGoalFor(guild.id, userId, now);
      if (goalMs <= 0 || totalMs < goalMs) continue;
      const member = guild.members.cache.get(userId);
      if (!member || member.user.bot || !isStaff(member, guild.id)) continue;
      // Grava antes de enviar: se a DM falhar (DM fechada), não tenta de novo a cada minuto.
      if (!q.claimGoalNotification.run(guild.id, userId, week.start, now).changes) continue;
      notified.push(userId);
      const embed = new EmbedBuilder()
        .setColor(0x2ecc71)
        .setTitle('🎯 Meta semanal concluída!')
        .setDescription(`Parabéns! Você bateu a meta de BP da semana em **${guild.name || 'servidor'}**.`)
        .addFields(
          { name: 'Suas horas na semana', value: formatDuration(totalMs), inline: true },
          { name: 'Meta', value: formatDuration(goalMs), inline: true },
        )
        .setFooter({ text: `Semana de ${week.start} • ${BRAND_WATERMARK}` })
        .setTimestamp(now);
      dmQueue.send(member, { embeds: [embed] }, `meta concluída ${userId}`);
    }
    return notified;
  };

  // Lembrete de meta: sábado a partir das 12h, para quem ainda não bateu a meta da semana.
  const checkGoalReminders = async (guild, now = Date.now()) => {
    const settings = ensureSettings(guild.id);
    if (!(Number(settings.weekly_goal_minutes) > 0) || !Number(settings.notify_goal_reminder)) return [];
    const { weekday, hour } = localWeekdayHour(now);
    if (weekday !== 6 || hour < 12) return [];
    const week = reportBounds('week', now);
    const totals = new Map(intervalTotals(guild.id, week.start, week.end, now).map((row) => [row.userId, row.totalMs]));
    const reminded = [];
    for (const member of guild.members.cache.values()) {
      if (member.user.bot || !isStaff(member, guild.id)) continue;
      const { goalMs } = weeklyGoalFor(guild.id, member.id, now);
      const done = totals.get(member.id) || 0;
      if (goalMs <= 0 || done >= goalMs) continue;
      if (!q.claimNotice.run(guild.id, member.id, 'goal_reminder', week.start, now).changes) continue;
      reminded.push(member.id);
      dmQueue.send(member, {
        embeds: [new EmbedBuilder()
          .setColor(0xf1c40f)
          .setTitle('⏳ Lembrete da meta semanal')
          .setDescription(`Faltam **${formatDuration(goalMs - done)}** para você bater a meta de BP em **${guild.name || 'servidor'}** (a semana fecha domingo à noite).`)
          .addFields(
            { name: 'Feito', value: formatDuration(done), inline: true },
            { name: 'Meta', value: formatDuration(goalMs), inline: true },
          )
          .setFooter({ text: BRAND_WATERMARK })
          .setTimestamp(now)],
      }, `lembrete de meta ${member.id}`);
    }
    return reminded;
  };

  // Aviso de inatividade: 2 dias antes de virar inativo (ou na metade do prazo, se ele for curto).
  // Um aviso por "período sem atividade"; quem está ausente não recebe.
  const checkInactivityWarnings = async (guild, now = Date.now()) => {
    const settings = ensureSettings(guild.id);
    if (!Number(settings.notify_inactivity)) return [];
    const limitMs = Number(settings.inactive_hours || 168) * 3_600_000;
    const warnBeforeMs = Math.min(48 * 3_600_000, limitMs / 2);
    const latest = new Map(q.lastActivity.all(guild.id).map((row) => [row.user_id, row.last_at]));
    const absent = absentMembersOn(guild.id, dateFor(now));
    const warned = [];
    for (const member of guild.members.cache.values()) {
      if (member.user.bot || !isStaff(member, guild.id) || absent.has(member.id)) continue;
      if (q.anyOpenSession.get(guild.id, member.id)) continue;
      const lastAt = latest.get(member.id);
      if (!lastAt) continue;
      const idleMs = now - lastAt;
      if (idleMs < limitMs - warnBeforeMs || idleMs >= limitMs) continue;
      if (!q.claimNotice.run(guild.id, member.id, 'inactivity', String(lastAt), now).changes) continue;
      warned.push(member.id);
      dmQueue.send(member, {
        embeds: [new EmbedBuilder()
          .setColor(0xe67e22)
          .setTitle('💤 Você está quase inativo no BP')
          .setDescription(`Seu último BP em **${guild.name || 'servidor'}** foi <t:${Math.floor(lastAt / 1000)}:R>. Entre em uma call contabilizada para não ficar inativo. Se estiver de folga, peça para registrarem sua ausência.`)
          .setFooter({ text: BRAND_WATERMARK })
          .setTimestamp(now)],
      }, `aviso de inatividade ${member.id}`);
    }
    return warned;
  };

  // Roda os avisos da rotina: meta concluída a cada minuto; lembrete e inatividade no máximo 1x por hora.
  const lastHourlyNotices = new Map();
  const runNotices = async (guild, now = Date.now()) => {
    await checkWeeklyGoals(guild, now);
    const last = lastHourlyNotices.get(guild.id) || 0;
    if (now - last < 60 * 60_000) return;
    lastHourlyNotices.set(guild.id, now);
    await checkGoalReminders(guild, now);
    await checkInactivityWarnings(guild, now);
    q.pruneNotices.run(now - 120 * 86_400_000);
  };

  // Tira todos os membros de todos os grupos BP. Grupos antigos baseados em cargo viram grupos
  // normais (mesmo nome/emoji/ordem), também sem membros, para tudo funcionar de um jeito só:
  // cada pessoa é adicionada a exatamente um grupo pelo /config.
  const resetGroupMembers = (guildId) => {
    const settings = ensureSettings(guildId);
    const custom = readJson(settings, 'staff_categories_json')
      .filter((category) => category && category.id && category.name)
      .map((category) => ({ ...category, member_ids: [] }));
    const usedIds = new Set(custom.map((category) => category.id));
    const converted = readJson(settings, 'staff_roles_json')
      .filter((role) => role && role.id && role.name)
      .map((role) => {
        let id = `bp-legacy-${role.id}`;
        while (usedIds.has(id)) id = `${id}-x`;
        usedIds.add(id);
        return { id, name: role.name, emoji: role.emoji || '👥', priority: Number(role.priority) || 1, member_ids: [] };
      });
    setJsonSettings(guildId, {
      staff_categories_json: [...custom, ...converted]
        .sort((a, b) => Number(a.priority) - Number(b.priority) || String(a.name).localeCompare(String(b.name))),
      staff_roles_json: [],
    });
    return { groups: custom.length + converted.length, converted: converted.length };
  };

  const registerAbsence = (guildId, userId, start, end, reason, actorId) => {
    if (!isValidDateKey(start) || !isValidDateKey(end) || start > end) throw new Error('Informe datas válidas em YYYY-MM-DD, com início antes do fim.');
    if (!String(reason || '').trim()) throw new Error('Informe o motivo da ausência.');
    q.insertAbsence.run(guildId, userId, start, end, String(reason).trim().slice(0, 300), actorId, Date.now());
  };

  const latestGeneralReset = (guildId) => q.latestReset.get(guildId).reset_at || null;
  const rankingRows = (guildId, period, now = Date.now()) => {
    const bounds = reportBounds(period, now);
    const guild = client.guilds.cache.get(guildId);
    const totals = intervalTotals(guildId, bounds.start, bounds.end, now, period === 'all' ? latestGeneralReset(guildId) : null);
    if (!guild) return totals;
    return totals.filter((row) => {
      const member = guild.members.cache.get(row.userId);
      return member && !member.user.bot && isStaff(member, guildId);
    });
  };

  const groupRankingRows = (guildId, period, now = Date.now()) => {
    // Uma pessoa = um grupo: todo o tempo do período vai para o grupo ATUAL do membro.
    // (Antes cada sessão contava no grupo da época, e quem trocou de grupo aparecia em vários.)
    // Os totais são os mesmos do ranking geral, então grupos e geral sempre batem.
    const bounds = reportBounds(period, now);
    const generalResetAt = period === 'all' ? latestGeneralReset(guildId) : null;
    const guild = client.guilds.cache.get(guildId);
    const configuredRoles = staffCategories(guildId);
    const groups = new Map(configuredRoles.map((role) => [role.id, new Map()]));
    for (const { userId, totalMs } of intervalTotals(guildId, bounds.start, bounds.end, now, generalResetAt)) {
      const member = guild?.members.cache.get(userId);
      if (!member || member.user.bot) continue;
      const role = groupingRole(member, guildId);
      const members = role && groups.get(role.id);
      if (members) members.set(userId, totalMs);
    }

    return configuredRoles.map((role) => {
      const members = groups.get(role.id);
      const rows = [...members.entries()]
        .map(([userId, totalMs]) => ({ userId, totalMs: Math.max(0, totalMs) }))
        .filter((row) => row.totalMs > 0)
        .sort((a, b) => b.totalMs - a.totalMs || a.userId.localeCompare(b.userId));
      return {
        id: role.id,
        name: role.name,
        emoji: role.emoji || '👥',
        totalMs: rows.reduce((total, row) => total + row.totalMs, 0),
        memberCount: rows.length,
        rows,
        leaders: rows.slice(0, 3),
      };
    }).sort((a, b) => {
      const firstRole = configuredRoles.find((role) => role.id === a.id);
      const secondRole = configuredRoles.find((role) => role.id === b.id);
      return Number(firstRole.priority) - Number(secondRole.priority) || a.name.localeCompare(b.name);
    });
  };

  const reply = async (interaction, payload) => {
    if (interaction.deferred && !interaction.replied && typeof interaction.editReply === 'function') {
      const { ephemeral, ...editPayload } = payload;
      return interaction.editReply(editPayload);
    }
    if (interaction.deferred || interaction.replied) return interaction.followUp(payload);
    return interaction.reply(payload);
  };
  const deferIfPossible = async (interaction) => {
    if (interaction.deferred || interaction.replied || typeof interaction.deferReply !== 'function') return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  };
  const refreshInBackground = (guild, context) => {
    scheduleRefresh(guild).catch((error) => logger.error(error, context));
  };
  const replyLong = async (interaction, content) => {
    const lines = String(content).split('\n');
    const pages = [];
    let page = '';
    for (const line of lines) {
      const next = page ? `${page}\n${line}` : line;
      if (next.length > 1900 && page) {
        pages.push(page);
        page = line;
      } else {
        page = next;
      }
      if (page.length > 1900) {
        pages.push(page.slice(0, 1900));
        page = page.slice(1900);
      }
    }
    if (page || !pages.length) pages.push(page);
    await reply(interaction, { content: pages[0], ephemeral: true });
    for (const part of pages.slice(1)) await interaction.followUp({ content: part, ephemeral: true });
  };
  const requireGuild = async (interaction) => {
    if (interaction.guild) return true;
    await reply(interaction, { content: 'Este comando só pode ser usado em um servidor.', ephemeral: true });
    return false;
  };
  const authorize = async (interaction, adminOnly = false) => {
    const owner = interaction.guild && interaction.guild.ownerId === interaction.user.id;
    if (hasAdminPermission(interaction) || owner || (adminOnly
      ? isAdmin(interaction.member, interaction.guildId)
      : isStaff(interaction.member, interaction.guildId))) return true;
    await reply(interaction, {
      content: adminOnly ? 'Ação exclusiva para administradores do ponto.' : 'Ação exclusiva para a equipe configurada.',
      ephemeral: true,
    });
    return false;
  };
  // Ações só do controle geral do bot (ou dono/admin do servidor): o cargo do BP não basta.
  const authorizeGeneralControl = async (interaction, message) => {
    if (hasAdminPermission(interaction)
      || interaction.guild?.ownerId === interaction.user.id
      || (typeof hooks.isExtraAdmin === 'function' && hooks.isExtraAdmin(interaction.member, interaction.guildId))) return true;
    await reply(interaction, { content: message, ephemeral: true });
    return false;
  };

  const getTextChannel = async (guild, channelId) => {
    if (!channelId) return null;
    const channel = guild.channels.cache.get(channelId)
      || await guild.channels.fetch(channelId);
    return channel && channel.isTextBased() ? channel : null;
  };

  const displayName = async (guild, userId) => {
    const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch((error) => {
      logger.error(error, `fetch member ${userId}`);
      return null;
    });
    return member ? member.displayName || member.user.username : `<@${userId}>`;
  };

  // Totais de hoje de todos os membros em uma passada (antes era uma consulta por membro no painel).
  const todayTotalsByUser = (guildId, now = Date.now()) => {
    const today = dateFor(now);
    const intervalsByUser = new Map();
    for (const session of q.sessionsByDate.all(guildId, today, today)) {
      const end = session.ended_at || now;
      if (end - session.started_at < MIN_SESSION_MS) continue;
      if (!intervalsByUser.has(session.user_id)) intervalsByUser.set(session.user_id, []);
      intervalsByUser.get(session.user_id).push([session.started_at, end]);
    }
    const totals = new Map();
    for (const [userId, intervals] of intervalsByUser) totals.set(userId, unionDuration(intervals));
    for (const adjustment of q.adjustmentsForExport.all(guildId, today, today)) {
      totals.set(adjustment.user_id, (totals.get(adjustment.user_id) || 0) + adjustment.amount_ms);
    }
    for (const [userId, total] of totals) totals.set(userId, Math.max(0, total));
    return totals;
  };

  const currentRoster = (guild) => {
    const guildId = guild.id;
    const open = q.openSessions.all(guildId);
    const byUser = new Map();
    for (const session of open) {
      const member = guild.members.cache.get(session.user_id);
      if (!member || member.user.bot) continue;
      const role = groupingRole(member, guildId);
      if (!role) continue;
      const previous = byUser.get(member.id);
      if (!previous || session.started_at < previous.started_at) byUser.set(member.id, { member, role, session });
    }
    return [...byUser.values()];
  };

  const chunk = (items, size) => {
    const result = [];
    for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
    return result;
  };

  const PERIOD_LABELS = { today: 'Hoje', week: 'Semana', month: 'Mês', all: 'Geral', '15days': 'Últimos 15 dias' };
  const medal = (index) => ['🥇', '🥈', '🥉'][index] || `${index + 1}.`;

  // Ranking por grupo em um embed, limitado a `maxChars` para caber junto do painel.
  const rankingEmbed = (guild, period = 'week', maxChars = 2400) => {
    const groups = groupRankingRows(guild.id, period);
    const overallLeaders = rankingRows(guild.id, period).slice(0, 3);
    const embed = new EmbedBuilder().setColor(0xf1c40f)
      .setTitle(`🏆 Ranking BP — ${PERIOD_LABELS[period] || 'Semana'}`)
      .setFooter({ text: `Semana: segunda a domingo • ${BRAND_WATERMARK}` })
      .setTimestamp();
    if (overallLeaders.length) {
      embed.addFields({
        name: 'Geral · top 3',
        value: overallLeaders.map((row, index) => `${medal(index)} <@${row.userId}> — ${formatDuration(row.totalMs)}`).join('\n'),
      });
    }
    if (!groups.length) {
      embed.addFields({ name: 'Grupos BP', value: 'Crie grupos em /config → Sistema BP → Criar categorias BP e atribua os membros.' });
      return embed;
    }
    // Disputa entre grupos: soma das horas de cada grupo no período.
    const groupsByTotal = groups.filter((group) => group.totalMs > 0).sort((a, b) => b.totalMs - a.totalMs);
    if (groupsByTotal.length >= 2) {
      embed.addFields({
        name: 'Grupos · total',
        value: groupsByTotal.slice(0, 3).map((group, index) => `${medal(index)} ${group.emoji} ${group.name} — ${formatDuration(group.totalMs)}`).join('\n'),
      });
    }
    let omitted = 0;
    for (const group of groups) {
      const field = {
        name: `${group.emoji} ${group.name} · ${formatDuration(group.totalMs)} · ${group.memberCount} membro(s)`.slice(0, 256),
        value: group.leaders.map((row, index) => `${medal(index)} <@${row.userId}> — ${formatDuration(row.totalMs)}`).join('\n')
          || 'Ainda sem horas neste período.',
      };
      if ((embed.data.fields || []).length >= 24 || embedLength(embed) + field.name.length + field.value.length > maxChars - 80) {
        omitted += 1;
        continue;
      }
      embed.addFields(field);
    }
    if (omitted) embed.addFields({ name: 'Mais grupos', value: `+${omitted} grupo(s). Use /bp-grupos para ver todos.` });
    return embed;
  };

  const periodButtons = (period) => new ActionRowBuilder().addComponents(
    ...['week', 'month', 'all'].map((value) => new ButtonBuilder()
      .setCustomId(`ponto:rank:${value}`)
      .setLabel(PERIOD_LABELS[value])
      .setStyle(period === value ? ButtonStyle.Primary : ButtonStyle.Secondary)),
  );

  // Painel único do BP: quem está em serviço agora + ranking do período escolhido + botões.
  const panelPayload = async (guild, period = ensureSettings(guild.id).ranking_period || 'week') => {
    const settings = ensureSettings(guild.id);
    const ranking = rankingEmbed(guild, period);
    // O limite de 6000 caracteres vale para a mensagem inteira: o ranking ocupa parte dele.
    const rosterBudget = MAX_MESSAGE_EMBED_CHARS - embedLength(ranking);
    const roster = currentRoster(guild);
    const roles = activeRoleConfig(guild.id);
    const todayTotals = todayTotalsByUser(guild.id);
    const header = new EmbedBuilder()
      .setColor(0x3498db)
      .setTitle(settings.panel_title)
      .setDescription(settings.panel_description)
      .addFields({ name: 'Em serviço agora', value: String(roster.length), inline: true })
      .setFooter({ text: `Entrou numa call contabilizada, o BP abre sozinho • ${BRAND_WATERMARK}` })
      .setTimestamp();
    const embeds = [header];
    let activeEmbed = header;
    let fieldCount = 1;
    let embedCharacters = embedLength(header);
    let messageCharacters = embedCharacters;
    let omittedMembers = 0;
    let truncated = false;
    for (const role of roles) {
      if (truncated) {
        omittedMembers += roster.filter((entry) => entry.role.id === role.id).length;
        continue;
      }
      const entries = roster.filter((entry) => entry.role.id === role.id)
        .sort((a, b) => a.session.started_at - b.session.started_at);
      const lines = [];
      for (const { member, session } of entries) {
        const localStart = new Date(session.started_at).toLocaleString('pt-BR', {
          timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
        });
        const todayHours = todayTotals.get(member.id) || 0;
        lines.push(`• ${member.displayName} — desde ${localStart} (<t:${Math.floor(session.started_at / 1000)}:R>) · hoje ${formatDuration(todayHours)}`);
      }
      const lineChunks = lines.length ? chunk(lines, 4) : [null];
      for (let index = 0; index < lineChunks.length; index += 1) {
        const name = `${role.emoji || '👥'} ${role.name}${index ? ' (continuação)' : ''}`;
        const value = (lineChunks[index] ? lineChunks[index].join('\n') : 'Ninguém em serviço.').slice(0, 1024);
        const fieldLength = name.length + value.length;
        const needsNewEmbed = fieldCount >= 25 || embedCharacters + fieldLength > rosterBudget;
        const continuationTitle = `${settings.panel_title} — continuação`;
        const extraChars = needsNewEmbed ? continuationTitle.length + BRAND_WATERMARK.length : 0;
        // Reserva espaço para o aviso final de membros omitidos; o último embed é do ranking.
        if (messageCharacters + extraChars + fieldLength > rosterBudget - 120
          || (needsNewEmbed && embeds.length >= MAX_DISCORD_EMBEDS - 1)) {
          truncated = true;
          for (let rest = index; rest < lineChunks.length; rest += 1) omittedMembers += lineChunks[rest] ? lineChunks[rest].length : 0;
          break;
        }
        if (needsNewEmbed) {
          activeEmbed = new EmbedBuilder()
            .setColor(0x3498db)
            .setTitle(continuationTitle)
            .setFooter({ text: BRAND_WATERMARK });
          embeds.push(activeEmbed);
          fieldCount = 0;
          embedCharacters = extraChars;
          messageCharacters += extraChars;
        }
        activeEmbed.addFields({ name, value });
        fieldCount += 1;
        embedCharacters += fieldLength;
        messageCharacters += fieldLength;
      }
    }
    if (omittedMembers) {
      const target = activeEmbed.data.fields && activeEmbed.data.fields.length >= 25 ? header : activeEmbed;
      target.addFields({
        name: 'Lista resumida',
        value: `… e mais ${omittedMembers} membro(s) em serviço não listados por limite do Discord. Use /bp-tabela para ver todos.`,
      });
    }
    embeds.push(ranking);
    const actions = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ponto:open').setLabel('Abrir BP').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('ponto:close').setLabel('Fechar BP').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('ponto:refresh').setLabel('Atualizar').setStyle(ButtonStyle.Secondary),
    );
    return { embeds, components: [actions, periodButtons(period)] };
  };

  const editFixed = async (guild, channelField, messageField, payload, kind) => {
    const settings = ensureSettings(guild.id);
    const channel = await getTextChannel(guild, settings[channelField]);
    if (!channel) return;
    const messageId = settings[messageField];
    if (messageId) {
      const message = await channel.messages.fetch(messageId).catch((error) => {
        if (error.code !== 10008) logger.error(error, `fetch fixed ${kind} message`);
        return null;
      });
      if (message) {
        await message.edit(payload);
        return;
      }
    }
    const message = await channel.send(payload);
    setJsonSetting(guild.id, messageField, message.id);
  };

  // O ranking fixo separado foi unido ao painel. Servidores que tinham as duas mensagens:
  // a do ranking é apagada e, se não havia painel, ele passa a ser publicado no canal do ranking.
  const migrateSeparateRanking = async (guild) => {
    const settings = ensureSettings(guild.id);
    if (!settings.ranking_channel_id && !settings.ranking_message_id) return;
    const sameMessage = settings.panel_message_id && settings.panel_message_id === settings.ranking_message_id;
    if (settings.ranking_message_id && !sameMessage) {
      const channel = await getTextChannel(guild, settings.ranking_channel_id).catch(() => null);
      const message = channel && await channel.messages.fetch(settings.ranking_message_id).catch(() => null);
      if (message) await message.delete().catch((error) => logger.error(error, 'delete legacy BP ranking message'));
    }
    const values = { ranking_channel_id: null, ranking_message_id: null };
    if (!settings.panel_channel_id && settings.ranking_channel_id) values.panel_channel_id = settings.ranking_channel_id;
    setJsonSettings(guild.id, values);
  };

  const doRefresh = async (guild) => {
    await migrateSeparateRanking(guild);
    const oldPanel = pendingPanelCleanup.get(guild.id);
    if (oldPanel) {
      pendingPanelCleanup.delete(guild.id);
      const channel = await getTextChannel(guild, oldPanel.channelId).catch(() => null);
      const message = channel && await channel.messages.fetch(oldPanel.messageId).catch(() => null);
      if (message) await message.delete().catch((error) => logger.error(error, 'delete previous BP panel'));
    }
    const settings = ensureSettings(guild.id);
    if (settings.panel_channel_id) {
      await editFixed(guild, 'panel_channel_id', 'panel_message_id', await panelPayload(guild), 'panel');
    }
  };

  // Junta vários pedidos de atualização do painel em um só (espera 5 s sem novos pedidos).
  // Com muita gente entrando/saindo de call, os pedidos não param de chegar: por isso a espera
  // total é limitada (REFRESH_MAX_WAIT_MS) — antes o painel podia nunca atualizar num servidor cheio.
  // As atualizações de um servidor rodam uma por vez: duas ao mesmo tempo podiam publicar o
  // painel em dobro ou deixar um painel antigo por cima do novo.
  const refreshRunning = new Map();
  const scheduleRefresh = (guild) => new Promise((resolve, reject) => {
    let state = refreshQueue.get(guild.id);
    if (state) {
      clearTimeout(state.timer);
      timers.delete(state.timer);
    } else {
      state = { waiters: [], timer: null, firstAt: Date.now() };
      refreshQueue.set(guild.id, state);
    }
    state.waiters.push({ resolve, reject });
    const delay = Math.max(0, Math.min(refreshDebounceMs, state.firstAt + refreshMaxWaitMs - Date.now()));
    state.timer = setTimeout(() => {
      timers.delete(state.timer);
      if (refreshQueue.get(guild.id) === state) refreshQueue.delete(guild.id);
      const previous = refreshRunning.get(guild.id) || Promise.resolve();
      const run = previous.catch(() => {}).then(() => doRefresh(guild));
      refreshRunning.set(guild.id, run);
      run.then(
        () => state.waiters.forEach((waiter) => waiter.resolve()),
        (error) => state.waiters.forEach((waiter) => waiter.reject(error)),
      ).finally(() => {
        if (refreshRunning.get(guild.id) === run) refreshRunning.delete(guild.id);
      });
    }, delay);
    timers.add(state.timer);
  });

  const currentVoiceMembers = async (guild) => {
    const map = new Map();
    for (const state of guild.voiceStates.cache.values()) {
      if (!state.channelId) continue;
      const userId = state.id || (state.member && state.member.id);
      if (!userId) continue;
      let member = state.member || guild.members.cache.get(userId);
      if (!member) {
        member = await guild.members.fetch(userId).catch((error) => {
          logger.error(error, `fetch voiced member ${userId} for reconciliation`);
          return null;
        });
      }
      if (member && !member.user.bot) {
        map.set(userId, {
          id: userId,
          channelId: state.channelId,
          channel: state.channel,
          member,
        });
      }
    }
    return map;
  };

  // ---- Regra AFK (opcional) --------------------------------------------------------------
  // afk_mode: off | deaf (ensurdecido não conta) | alone (sozinho na call > 10 min não conta) | both.
  const aloneSince = new Map();
  const afkMode = (guildId) => {
    const mode = ensureSettings(guildId).afk_mode || 'off';
    return AFK_MODES[mode] ? mode : 'off';
  };
  const voiceStateOf = (member) => member && member.voice;
  const humansIn = (channel) => {
    if (!channel || !channel.members) return 0;
    let count = 0;
    for (const other of channel.members.values()) if (!(other.user && other.user.bot)) count += 1;
    return count;
  };
  // Retorna { reason, since } quando o membro está AFK pela regra do servidor; senão null.
  const afkStatus = (member, guildId, now = Date.now()) => {
    const mode = afkMode(guildId);
    const key = `${guildId}:${member.id}`;
    const voice = voiceStateOf(member);
    if (mode === 'off' || !voice || !voice.channelId) {
      aloneSince.delete(key);
      return null;
    }
    if ((mode === 'deaf' || mode === 'both') && (voice.selfDeaf || voice.serverDeaf)) {
      return { reason: 'afk_deaf', since: now };
    }
    if (mode === 'alone' || mode === 'both') {
      const channel = voice.channel || (member.guild && member.guild.channels.cache.get(voice.channelId));
      if (channel && humansIn(channel) <= 1) {
        if (!aloneSince.has(key)) aloneSince.set(key, now);
        const since = aloneSince.get(key);
        if (now - since >= ALONE_GRACE_MS) return { reason: 'afk_alone', since };
        return null;
      }
      aloneSince.delete(key);
    }
    return null;
  };

  const processVoiceTransition = (member, channelId, now, clearSuppression = true) => {
    if (!member || !member.guild || member.user.bot) return;
    const guildId = member.guild.id;
    if (clearSuppression) q.clearVoiceSuppression.run(guildId, member.id);
    const service = isServiceVoice(guildId, channelId);
    if (channelId) q.heartbeat.run(guildId, member.id, now, channelId);
    else q.heartbeat.run(guildId, member.id, now, null);
    const activeRoles = activeRoleConfig(guildId);
    const staffRole = activeRoles.length >= 1 && isStaff(member, guildId);
    // Evento logo após o bot religar: não conta o tempo em que o bot não acompanhou o membro.
    closeStaleSession(guildId, member.id, now);
    const open = q.anyOpenSession.get(guildId, member.id);
    const channelConfig = serviceVoiceConfig(guildId, channelId);
    const activity = channelConfig && channelConfig.activity
      ? channelConfig.activity
      : member.voice.channel && member.voice.channel.name;
    const group = groupingRole(member, guildId);
    const afk = service && staffRole ? afkStatus(member, guildId, now) : null;
    const stillEligible = service && staffRole && !afk;
    // Trocar entre calls contabilizadas NÃO corta a sessão; só a troca de grupo divide.
    const needsGroupSplit = open && stillEligible && open.group_role_id !== (group && group.id);
    if (open && (!stillEligible || needsGroupSplit)) {
      let reason = 'category_changed';
      if (afk) reason = afk.reason;
      else if (!stillEligible) reason = service ? 'staff_role_removed' : 'voice_leave';
      closeSession(guildId, member.id, open.source, {
        at: afk ? Math.max(open.started_at, Math.min(now, afk.since)) : now,
        reason,
      });
    }
    if (stillEligible && !q.anyOpenSession.get(guildId, member.id)
      && !q.voiceSuppression.get(guildId, member.id)) {
      startSession(guildId, member.id, 'voice', {
        at: now, activity,
        groupRoleId: group && group.id, startedBy: member.id,
      });
    }
  };

  let globalRunActive = false;
  let pendingReconcile = false;
  const heartbeatAndReconcile = async (now = Date.now(), reconcile = false, targetGuildId = null) => {
    // Rotina global (todos os servidores): nunca roda duas ao mesmo tempo. Se a anterior ainda
    // estiver rodando, esta é pulada; uma reconciliação pedida nesse meio tempo fica guardada.
    if (!targetGuildId) {
      if (globalRunActive) {
        if (reconcile) pendingReconcile = true;
        return;
      }
      globalRunActive = true;
      if (pendingReconcile) {
        reconcile = true;
        pendingReconcile = false;
      }
    }
    try {
      await runHeartbeat(now, reconcile, targetGuildId);
    } finally {
      if (!targetGuildId) globalRunActive = false;
    }
  };
  const runHeartbeat = async (now, reconcile, targetGuildId) => {
    for (const guild of client.guilds.cache.values()) {
      if (targetGuildId && guild.id !== targetGuildId) continue;
      try {
        const current = await currentVoiceMembers(guild);
        const hasGroups = activeRoleConfig(guild.id).length >= 1;
        // Quem está em call contabilizada, num grupo e não está AFK: deve ter o BP aberto.
        const currentServiceStaff = new Set();
        // Todas as gravações da rodada numa transação só (antes: ~2 gravações separadas por
        // pessoa em call, cada uma esperando o disco).
        withSettingsCache(() => database.transaction(() => {
        for (const [userId, state] of current) {
          q.heartbeat.run(guild.id, userId, now, state.channelId);
          if (!hasGroups || !isServiceVoice(guild.id, state.channel || state.channelId) || !isStaff(state.member, guild.id)) continue;
          const afk = afkStatus(state.member, guild.id, now);
          if (afk) {
            const open = q.anyOpenSession.get(guild.id, userId);
            if (open) {
              closeSession(guild.id, userId, open.source, {
                at: Math.max(open.started_at, Math.min(now, afk.since)), actorId: null, reason: afk.reason,
              });
            }
            continue;
          }
          currentServiceStaff.add(userId);
          // Se o bot ficou sem ver o membro por vários minutos (bot offline/reiniciando),
          // não sabemos se ele continuou na call: fecha no último momento visto e reabre agora.
          const stale = closeStaleSession(guild.id, userId, now);
          if (stale) {
            startSession(guild.id, userId, stale.source, {
              at: now,
              activity: stale.activity,
              groupRoleId: (groupingRole(state.member, guild.id) || {}).id,
              startedBy: stale.started_by || userId,
            });
          }
          // Está em call contabilizada, num grupo, e sem BP aberto (ex.: evento de voz perdido):
          // abre agora, sem esperar a reconciliação de 5 minutos. Respeita quem fechou o BP de propósito.
          if (!q.anyOpenSession.get(guild.id, userId) && !q.voiceSuppression.get(guild.id, userId)) {
            startSession(guild.id, userId, 'voice', {
              at: now,
              activity: (serviceVoiceConfig(guild.id, state.channel || state.channelId) || {}).activity
                || (state.channel && state.channel.name),
              groupRoleId: (groupingRole(state.member, guild.id) || {}).id,
              startedBy: userId,
            });
          }
          q.updateSeen.run(now, guild.id, userId);
        }
        })());
        splitOpenSessionsAtMidnight(guild.id, now);
        if (!targetGuildId) {
          await maybePublishScheduledReport(guild, now);
          await runNotices(guild, now);
        }
        if (reconcile) {
          // A abertura de BP de quem está em serviço já foi feita no laço acima.
          for (const session of q.openSessions.all(guild.id)) {
            const member = guild.members.cache.get(session.user_id);
            // Membro fora do cache: não dá para saber a categoria; o último loop decide se fecha.
            if (!member) continue;
            const group = groupingRole(member, guild.id);
            const groupId = (group && group.id) || null;
            if ((session.group_role_id || null) === groupId) continue;
            closeSession(guild.id, session.user_id, session.source, {
              at: now,
              actorId: null,
              reason: 'category_changed',
            });
            if (groupId && currentServiceStaff.has(session.user_id)) {
              startSession(guild.id, session.user_id, session.source, {
                at: now,
                activity: session.activity,
                groupRoleId: groupId,
                startedBy: session.started_by || session.user_id,
              });
            }
          }
          for (const session of q.openSessions.all(guild.id)) {
            if (currentServiceStaff.has(session.user_id)) continue;
            const heartbeat = q.heartbeatForMember.get(guild.id, session.user_id);
            closeSession(guild.id, session.user_id, session.source, {
              at: Math.max(session.started_at, session.last_seen || (heartbeat && heartbeat.last_seen) || session.started_at),
              actorId: null,
              reason: 'heartbeat_reconcile',
            });
          }
          // Chamadas de um servidor específico (comandos/config) esperam o resultado;
          // a rotina global não espera, para um servidor não atrasar os outros.
          if (targetGuildId) await scheduleRefresh(guild);
          else refreshInBackground(guild, `refresh after reconcile guild ${guild.id}`);
        } else if (ensureSettings(guild.id).panel_channel_id && q.openSessions.all(guild.id).length) {
          refreshInBackground(guild, `refresh after heartbeat guild ${guild.id}`);
        }
      } catch (error) {
        logger.error(error, `heartbeat/reconcile guild ${guild.id}`);
      }
    }
  };

  const settingValue = (guildId, field) => ensureSettings(guildId)[field];

  const recordAdjustment = (guildId, userId, date, amountMs, kind, reason, actorId, now = Date.now()) => {
    q.insertAdjustment.run(guildId, userId, date, amountMs, kind, reason, actorId, now);
  };

  const getTopGeneral = (guildId, now = Date.now()) => rankingRows(guildId, 'all', now);
  const createHoursReport = async (guild, period = 'week', now = Date.now()) => {
    ensureSettings(guild.id);
    const groups = groupRankingRows(guild.id, period, now);
    const bounds = reportBounds(period, now);
    const title = { today: 'Relatório diário BP', week: 'Relatório semanal BP', month: 'Relatório mensal BP' }[period] || 'Relatório BP';
    const activeGroups = groups.filter((group) => group.rows.length);
    const embeds = [];
    const newEmbed = () => {
      const embed = new EmbedBuilder().setColor(0x3498db)
        .setTitle(embeds.length ? `${title} · continuação ${embeds.length + 1}` : title)
        .setDescription(`${bounds.start === bounds.end ? bounds.start : `${bounds.start} a ${bounds.end}`} · tabela por grupo, com até 10 membros por grupo.`)
        .setFooter({ text: BRAND_WATERMARK })
        .setTimestamp();
      embeds.push(embed);
      return embed;
    };
    let embed = newEmbed();
    if (!activeGroups.length) {
      embed.addFields({ name: 'Atividade', value: 'Sem horas registradas neste período.' });
    }
    // Comparação com o período anterior completo (dia/semana/mês anterior).
    const previousEnd = addDaysToKey(bounds.start, -1);
    const previousStart = period === 'all'
      ? null
      : reportBounds(period, Date.parse(`${previousEnd}T15:00:00Z`)).start;
    const previousTotals = previousStart
      ? new Map(intervalTotals(guild.id, previousStart, previousEnd, now).map((row) => [row.userId, row.totalMs]))
      : null;
    const trend = (userId, totalMs) => {
      if (!previousTotals) return '';
      const before = previousTotals.get(userId) || 0;
      if (!before) return ' · 🆕';
      const diff = totalMs - before;
      if (Math.abs(diff) < 60_000) return ' · ＝';
      return ` · ${diff > 0 ? '▲' : '▼'}${formatDuration(Math.abs(diff))}`;
    };
    for (const group of activeGroups) {
      const lines = [
        `**# · Membro · Horas${previousTotals ? ' · vs. anterior' : ''}**`,
        ...group.rows.slice(0, 10).map((row, memberIndex) => `${memberIndex + 1} · <@${row.userId}> · ${formatDuration(row.totalMs)}${trend(row.userId, row.totalMs)}`),
      ];
      if (group.rows.length > 10) lines.push(`… e mais ${group.rows.length - 10} membro(s)`);
      const field = {
        name: `${group.emoji} ${group.name} · ${formatDuration(group.totalMs)} total`.slice(0, 256),
        value: lines.join('\n').slice(0, 1024),
      };
      const fieldLength = field.name.length + field.value.length;
      if ((embed.data.fields || []).length >= 25 || embedLength(embed) + fieldLength > MAX_MESSAGE_EMBED_CHARS) {
        embed = newEmbed();
      }
      embed.addFields(field);
    }
    // Cada mensagem respeita o limite do Discord (10 embeds e 6000 caracteres somados).
    const messages = packEmbedsIntoMessages(embeds).map((messageEmbeds) => ({ embeds: messageEmbeds }));
    return { embeds: messages[0].embeds, messages };
  };
  const sendReport = async (channel, report) => {
    for (const message of report.messages || [{ embeds: report.embeds }]) await channel.send(message);
  };
  const publishHoursReport = async (guild, period = 'week', now = Date.now()) => {
    const settings = ensureSettings(guild.id);
    const channel = await getTextChannel(guild, settings.report_channel_id);
    if (!channel) throw new Error('Canal de relatórios de horas não configurado ou indisponível.');
    const report = await createHoursReport(guild, period, now);
    await sendReport(channel, report);
    return report;
  };
  const reportFrequency = (settings) => {
    const frequency = settings.auto_report_frequency || (Number(settings.auto_report_enabled ?? 1) ? 'weekly' : 'off');
    return REPORT_FREQUENCIES[frequency] ? frequency : 'weekly';
  };
  // Relatório automático às 23h (São Paulo): todo dia, todo domingo ou no último dia do mês,
  // conforme a frequência. O período é marcado antes do envio para nunca duplicar.
  const maybePublishScheduledReport = async (guild, now = Date.now()) => {
    const settings = ensureSettings(guild.id);
    const frequency = reportFrequency(settings);
    if (!settings.report_channel_id || frequency === 'off') return false;
    const { weekday, hour } = localWeekdayHour(now);
    if (hour < 23) return false;
    const today = dateFor(now);
    if (frequency === 'weekly' && weekday !== 0) return false;
    if (frequency === 'monthly' && addDaysToKey(today, 1).slice(0, 7) === today.slice(0, 7)) return false;
    const { period } = REPORT_FREQUENCIES[frequency];
    const key = `${frequency}:${reportBounds(period, now).start}`;
    if (settings.last_auto_report_week === key) return false;
    setJsonSetting(guild.id, 'last_auto_report_week', key);
    try {
      await publishHoursReport(guild, period, now);
      logger.info(`relatório automático (${frequency}) publicado no servidor ${guild.id} (${key})`);
      return true;
    } catch (error) {
      logger.error(error, `relatório automático no servidor ${guild.id}`);
      return false;
    }
  };
  const maybePublishWeeklyReport = maybePublishScheduledReport;

  // Zera TODAS as horas do servidor (hoje, semana, mês e geral): apaga sessões e ajustes.
  // Antes, guarda uma foto dos rankings no histórico de resets.
  // Quem está em serviço continua com o BP aberto, contando a partir de agora.
  // Ausências e configurações são preservadas.
  const resetGeneral = (guildId, actorId, now = Date.now()) => {
    const snapshot = {
      week: rankingRows(guildId, 'week', now),
      month: rankingRows(guildId, 'month', now),
      all: rankingRows(guildId, 'all', now),
    };
    const transaction = database.transaction(() => {
      const open = q.openSessions.all(guildId);
      q.deleteGuildSessions.run(guildId);
      q.deleteGuildAdjustments.run(guildId);
      q.deleteGuildGoalNotifications.run(guildId);
      for (const session of open) {
        startSession(guildId, session.user_id, session.source, {
          at: now,
          activity: session.activity,
          groupRoleId: session.group_role_id,
          startedBy: session.started_by,
        });
      }
      q.insertReset.run(guildId, now, actorId, JSON.stringify(snapshot), now);
    });
    transaction();
    return snapshot;
  };
  // Arquivos CSV do BP (sessões, ajustes e ausências). Usado pelo /bp-exportar e pelo /config.
  const buildExportFiles = (guildId, start, end) => {
    splitOpenSessionsAtMidnight(guildId);
    const csvFor = (header, rows) => [header.join(','), ...rows.map((row) => row.map(csvEscape).join(','))].join('\r\n');
    return [
      ['sessoes', csvFor(
        ['usuario_id', 'origem', 'data', 'inicio_ms', 'fim_ms', 'ultimo_visto_ms', 'atividade', 'cargo_id', 'motivo_fim'],
        q.sessionsByDate.all(guildId, start, end).map((row) => [row.user_id, row.source, row.local_date, row.started_at, row.ended_at || '', row.last_seen || '', row.activity, row.group_role_id, row.end_reason]),
      )],
      ['ajustes', csvFor(
        ['usuario_id', 'data', 'minutos', 'tipo', 'motivo', 'autor_id', 'criado_ms'],
        q.adjustmentsForExport.all(guildId, start, end).map((row) => [row.user_id, row.local_date, row.amount_ms / 60_000, row.kind, row.reason, row.actor_id, row.created_at]),
      )],
      ['ausencias', csvFor(
        ['usuario_id', 'inicio', 'fim', 'motivo', 'autor_id', 'criado_ms'],
        q.absencesForExport.all(guildId, end, start).map((row) => [row.user_id, row.start_date, row.end_date, row.reason, row.actor_id, row.created_at]),
      )],
    ].map(([name, csv]) => new AttachmentBuilder(Buffer.from(csv, 'utf8'), { name: `ponto-${name}-${start}-${end}.csv` }));
  };

  const closeMemberSessions = async (guild, member, actorId, reason) => {
    const closed = ['voice', 'manual']
      .map((source) => closeSession(guild.id, member.id, source, { actorId, reason: reason || 'forced_close' }))
      .filter(Boolean);
    const voiceState = guild.voiceStates.cache.get(member.id);
    const channelId = voiceState ? voiceState.channelId : member.voice && member.voice.channelId;
    if (isServiceVoice(guild.id, channelId)) q.suppressVoice.run(guild.id, member.id, Date.now(), actorId);
    await scheduleRefresh(guild);
    return closed;
  };

  const handleButton = async (interaction) => {
    if (!interaction.guild || !interaction.member) return;
    const id = interaction.customId;
    if (id === 'ponto:open') {
      const guildId = interaction.guildId;
      const member = interaction.member;
      const channelId = member.voice && member.voice.channelId;
      // Regra simples: estar em um grupo BP + estar em uma call contabilizada. Não exige cargo.
      if (!isStaff(member, guildId)) {
        await reply(interaction, { content: 'Você ainda não está em nenhum grupo do BP. Peça para um administrador te adicionar.', ephemeral: true });
        return;
      }
      if (!isServiceVoice(guildId, channelId)) {
        await reply(interaction, { content: 'Entre em uma call que contabiliza BP para abrir o seu BP.', ephemeral: true });
        return;
      }
      const afk = afkStatus(member, guildId);
      if (afk) {
        await reply(interaction, {
          content: afk.reason === 'afk_deaf'
            ? 'Você está ensurdecido: pela regra deste servidor, esse tempo não conta. Tire o ensurdecer para o BP voltar.'
            : 'Você está sozinho na call há mais de 10 minutos: pela regra deste servidor, esse tempo não conta.',
          ephemeral: true,
        });
        return;
      }
      // Quem fechou o BP de propósito volta a ser contabilizado automaticamente.
      q.clearVoiceSuppression.run(guildId, interaction.user.id);
      const opened = startSession(guildId, interaction.user.id, 'manual', {
        groupRoleId: (groupingRole(member, guildId) || {}).id,
        activity: (serviceVoiceConfig(guildId, channelId) || {}).activity
          || member.voice.channel && member.voice.channel.name,
      });
      await reply(interaction, { content: opened ? '✅ BP aberto. Ele fecha sozinho quando você sair da call.' : 'Seu BP já está aberto.', ephemeral: true });
      refreshInBackground(interaction.guild, 'refresh after manual open');
      return;
    }
    if (id === 'ponto:close') {
      if (!await authorize(interaction)) return;
      const open = q.anyOpenSession.get(interaction.guildId, interaction.user.id);
      const closed = open
        ? closeSession(interaction.guildId, interaction.user.id, open.source, { reason: 'button_close' })
        : null;
      if (isServiceVoice(interaction.guildId, interaction.member.voice && interaction.member.voice.channelId)) {
        q.suppressVoice.run(interaction.guildId, interaction.user.id, Date.now(), interaction.user.id);
      }
      await reply(interaction, {
        content: closed && !closed.discarded
          ? `BP fechado: ${formatDuration(closed.ended_at - closed.started_at)}.`
          : closed ? 'BP com menos de um minuto descartado.' : 'Você não possui BP aberto.',
        ephemeral: true,
      });
      await scheduleRefresh(interaction.guild);
      return;
    }
    if (id === 'ponto:refresh') {
      if (isOnCooldown(`refresh:${interaction.guildId}`, 10_000)) {
        await reply(interaction, { content: 'O painel já está sendo atualizado; aguarde alguns segundos.', ephemeral: true });
        return;
      }
      // Responde antes: a atualização tem debounce de 5s e o Discord exige resposta em até 3s.
      await reply(interaction, { content: 'Atualização do painel BP solicitada; ela aparece em alguns segundos.', ephemeral: true });
      refreshInBackground(interaction.guild, 'refresh button');
      return;
    }
    if (id.startsWith('ponto:rank:')) {
      const period = id.slice('ponto:rank:'.length);
      if (!['week', 'month', 'all'].includes(period)) return;
      if (isOnCooldown(`rank:${interaction.user.id}`, 2_000)) {
        await reply(interaction, { content: 'Aguarde um instante antes de trocar o período de novo.', ephemeral: true });
        return;
      }
      setJsonSetting(interaction.guildId, 'ranking_period', period);
      await interaction.update(await panelPayload(interaction.guild, period));
      return;
    }
    if (id.startsWith('ponto:rank-page:')) {
      const [, , period, pageText] = id.split(':');
      const page = Number(pageText);
      if (!['today', 'week', 'month', 'all', '15days'].includes(period)
        || !Number.isInteger(page) || page < 0) return;
      const payload = await rankCommandPayload(interaction.guild, period, page);
      await interaction.update(payload);
      return;
    }
    if (id.startsWith('ponto:rank-activities-page:')) {
      const [, , period, pageText] = id.split(':');
      const page = Number(pageText);
      if (!['today', 'week', 'month', 'all', '15days'].includes(period)
        || !Number.isInteger(page) || page < 0) return;
      await interaction.update(await rankActivityPayload(interaction.guild, period, page));
      return;
    }
    if (id.startsWith('ponto:rank-activities:')) {
      const [, , period, pageText] = id.split(':');
      const page = Number(pageText);
      if (!['today', 'week', 'month', 'all', '15days'].includes(period)
        || !Number.isInteger(page) || page < 0) return;
      await interaction.update(await rankActivityPayload(interaction.guild, period, page));
      return;
    }
    if (id.startsWith('ponto:rank-summary:')) {
      const period = id.slice('ponto:rank-summary:'.length);
      if (!['today', 'week', 'month', 'all', '15days'].includes(period)) return;
      await interaction.update(await rankCommandPayload(interaction.guild, period));
      return;
    }
    if (id.startsWith('ponto:correction:')) {
      // Botões de mensagens antigas: o sistema de pedidos de correção foi removido.
      await reply(interaction, {
        content: 'Os pedidos de correção foram desativados. Quem administra o BP ajusta as horas em `/bp-ajustar` ou `/config → Sistema BP → Ajustar horas`.',
        ephemeral: true,
      });
      return;
    }
    if (id === 'ponto:reset-confirm') {
      if (!await authorizeGeneralControl(interaction, 'Somente o controle geral do bot pode zerar as horas do BP.')) return;
      resetGeneral(interaction.guildId, interaction.user.id);
      await interaction.update({
        content: '✅ Todas as horas do BP foram zeradas (hoje, semana, mês e geral). Quem está em call continua contando a partir de agora. Grupos, calls e ausências foram mantidos.',
        components: [],
      });
      await scheduleRefresh(interaction.guild);
    }
  };

  const interactionOption = (interaction, method, name, required = false) => {
    const value = interaction.options[method](name);
    if (required && value == null) throw new Error(`Missing required option: ${name}`);
    return value;
  };

  const rankCommandPayload = async (guild, period, page = 0) => {
    const allRows = rankingRows(guild.id, period);
    const pageSize = 15;
    const totalPages = Math.max(1, Math.ceil(allRows.length / pageSize));
    const currentPage = Math.min(page, totalPages - 1);
    const rows = allRows.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
    const lines = [];
    for (let index = 0; index < rows.length; index += 1) {
      const position = currentPage * pageSize + index + 1;
      const medal = position <= 3 ? ['🥇', '🥈', '🥉'][position - 1] : `**${position}.**`;
      lines.push(`${medal} <@${rows[index].userId}> — ${formatDuration(rows[index].totalMs)}`);
    }
    const periodLabel = {
      today: 'Hoje',
      week: 'Esta semana',
      month: 'Este mês',
      all: 'Geral',
      '15days': 'Últimos 15 dias',
    }[period];
    const content = [
      `🏆 **Ranking BP — ${periodLabel}**`,
      `Exibindo ${allRows.length ? currentPage * pageSize + 1 : 0}–${Math.min((currentPage + 1) * pageSize, allRows.length)} de ${allRows.length} membro(s)`,
      '',
      lines.join('\n') || 'Ainda não há horas registradas.',
    ].join('\n');
    const buttons = [
      new ButtonBuilder()
        .setCustomId(`ponto:rank-activities:${period}:0`)
        .setLabel('Por grupo BP').setStyle(ButtonStyle.Primary),
    ];
    if (totalPages > 1) {
      buttons.unshift(
        new ButtonBuilder()
        .setCustomId(`ponto:rank-page:${period}:${Math.max(0, currentPage - 1)}`)
        .setLabel('Anterior').setStyle(ButtonStyle.Secondary).setDisabled(currentPage === 0),
        new ButtonBuilder()
        .setCustomId(`ponto:rank-page:${period}:${Math.min(totalPages - 1, currentPage + 1)}`)
        .setLabel(`Próxima (${currentPage + 1}/${totalPages})`).setStyle(ButtonStyle.Primary)
        .setDisabled(currentPage >= totalPages - 1),
      );
    }
    const components = [new ActionRowBuilder().addComponents(buttons)];
    return { content, components };
  };

  const rankActivityPayload = async (guild, period, page = 0) => {
    const groups = groupRankingRows(guild.id, period);
    const pageSize = 8;
    const totalPages = Math.max(1, Math.ceil(groups.length / pageSize));
    const currentPage = Math.min(Math.max(0, page), totalPages - 1);
    const embed = new EmbedBuilder().setColor(0x3498db)
      .setTitle(`Grupos do BP — ${period === 'all' ? 'Geral' : period === 'month' ? 'Este mês' : period === 'today' ? 'Hoje' : period === '15days' ? 'Últimos 15 dias' : 'Esta semana'}`)
      .setDescription('As categorias agrupam membros atribuídos a cada grupo BP. As calls apenas contam o tempo; cada grupo mostra o total e os 3 membros com mais horas.')
      .setFooter({ text: `Página ${currentPage + 1}/${totalPages} • ${BRAND_WATERMARK}` })
      .setTimestamp();
    for (const group of groups.slice(currentPage * pageSize, (currentPage + 1) * pageSize)) {
      const leaders = [];
      for (const [index, row] of group.leaders.entries()) {
        leaders.push(`${['🥇', '🥈', '🥉'][index]} <@${row.userId}> — ${formatDuration(row.totalMs)}`);
      }
      embed.addFields({
        name: `${group.emoji} ${group.name} · ${formatDuration(group.totalMs)} · ${group.memberCount} membro(s)`,
        value: leaders.join('\n') || 'Ainda sem horas registradas neste grupo.',
      });
    }
    if (!groups.length) embed.addFields({
      name: 'Sem grupos BP',
      value: 'Crie categorias em /config → Sistema BP → Criar categorias BP e atribua membros na opção seguinte.',
    });
    const buttons = [];
    if (totalPages > 1) {
      buttons.push(
        new ButtonBuilder()
          .setCustomId(`ponto:rank-activities-page:${period}:${Math.max(0, currentPage - 1)}`)
          .setLabel('Anterior').setStyle(ButtonStyle.Secondary).setDisabled(currentPage === 0),
        new ButtonBuilder()
          .setCustomId(`ponto:rank-activities-page:${period}:${Math.min(totalPages - 1, currentPage + 1)}`)
          .setLabel('Próxima').setStyle(ButtonStyle.Primary).setDisabled(currentPage >= totalPages - 1),
      );
    }
    buttons.push(new ButtonBuilder()
      .setCustomId(`ponto:rank-summary:${period}`)
      .setLabel('Ranking geral').setStyle(ButtonStyle.Secondary));
    return {
      content: ' ',
      embeds: [embed],
      components: [new ActionRowBuilder().addComponents(buttons)],
    };
  };

  const handleReadCommand = async (interaction, command) => {
    const guildId = interaction.guildId;
    const now = Date.now();
    const target = interaction.options.getUser('usuario') || interaction.user;
    if (target.id !== interaction.user.id && !await authorize(interaction)) return true;
    if (command === 'horas') {
      const period = interaction.options.getString('periodo') || '15days';
      const bounds = reportBounds(period, now);
      if (period === '15days') {
        splitOpenSessionsAtMidnight(guildId, now);
        const [year, month, day] = bounds.start.split('-').map(Number);
        const dayCursor = new Date(Date.UTC(year, month - 1, day));
        const daily = [];
        let totalMs = 0;
        const perDay = userDailyTotals(guildId, target.id, bounds.start, bounds.end, now);
        while (dateKey(dayCursor.getTime() + 12 * 60 * 60 * 1000) <= bounds.end) {
          const date = `${dayCursor.getUTCFullYear()}-${String(dayCursor.getUTCMonth() + 1).padStart(2, '0')}-${String(dayCursor.getUTCDate()).padStart(2, '0')}`;
          const value = perDay.get(date) || 0;
          totalMs += value;
          if (value) {
            const label = new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric' })
              .format(new Date(`${date}T12:00:00-03:00`));
            daily.push(`**${label}**: ${(value / 3_600_000).toFixed(2)} horas`);
          }
          dayCursor.setUTCDate(dayCursor.getUTCDate() + 1);
        }
        const week = reportBounds('week', now);
        const weeklyMs = intervalTotals(guildId, week.start, week.end, now)
          .find((entry) => entry.userId === target.id)?.totalMs || 0;
        const configuredGoal = Number(ensureSettings(guildId).weekly_goal_minutes) * 60_000;
        const { goalMs, absentDays } = weeklyGoalFor(guildId, target.id, now);
        const open = q.anyOpenSession.get(guildId, target.id);
        const absenceNote = absentDays ? ` · ${absentDays} dia(s) de ausência descontado(s)` : '';
        let progress = 'Meta semanal desativada.';
        if (configuredGoal > 0 && goalMs <= 0) progress = 'Meta semanal dispensada: ausência registrada a semana toda.';
        else if (goalMs > 0) {
          progress = `Meta semanal: ${formatDuration(weeklyMs)} / ${formatDuration(goalMs)} (${Math.min(100, Math.floor(weeklyMs * 100 / goalMs))}%)${absenceNote}.`;
        }
        await reply(interaction, {
          content: [
            `✅ Seu BP nos últimos 15 dias (${(totalMs / 3_600_000).toFixed(2)} horas):`,
            ...daily,
            open ? `BP aberto desde ${new Date(open.started_at).toLocaleString('pt-BR', { timeZone: TIME_ZONE })}.` : 'BP fechado.',
            progress,
          ].join('\n'),
          ephemeral: true,
        });
        return true;
      }
      const row = intervalTotals(guildId, bounds.start, bounds.end, now)
        .find((entry) => entry.userId === target.id);
      await reply(interaction, { content: `**${target.username}**: ${formatDuration(row ? row.totalMs : 0)} (${bounds.start} a ${bounds.end}).`, ephemeral: true });
      return true;
    }
    if (command === 'rankatividades') {
      const period = interaction.options.getString('periodo') || 'week';
      await reply(interaction, { ...await rankActivityPayload(interaction.guild, period), ephemeral: true });
      return true;
    }
    if (command === 'rankhoras') {
      const period = interaction.options.getString('periodo') || 'week';
      await reply(interaction, { ...await rankCommandPayload(interaction.guild, period), ephemeral: true });
      return true;
    }
    if (command === 'perfilhoras') {
      const rows = rankingRows(guildId, 'all', now);
      const rank = rows.findIndex((entry) => entry.userId === target.id) + 1;
      const hours = rows.find((entry) => entry.userId === target.id);
      const open = ['manual', 'voice'].map((source) => q.openSession.get(guildId, target.id, source)).filter(Boolean);
      const absences = q.absences.all(guildId, target.id);
      const currentAbsenceEnd = absentMembersOn(guildId, dateFor(now)).get(target.id);
      await reply(interaction, {
        content: [
          `**Perfil BP de ${target.username}**`,
          `Tempo no ranking geral do BP: ${formatDuration(hours ? hours.totalMs : 0)}.`,
          rank ? `Posição: **${rank}º** de ${rows.length}.` : 'Ainda sem posição no ranking.',
          `Sessões abertas: ${open.length}.`,
          `Ausências registradas: ${absences.length}.`,
          ...(currentAbsenceEnd ? [`🏖️ Ausente até ${currentAbsenceEnd}.`] : []),
        ].join('\n'),
        ephemeral: true,
      });
      return true;
    }
    if (command === 'historicohoras') {
      const rows = q.memberSessions.all(guildId, target.id, '0000-01-01', dateFor(now), 15);
      const history = rows.map((session) => {
        const end = session.ended_at || now;
        return `${session.local_date} · ${session.source === 'voice' ? 'Voz' : 'Manual'} · ${formatDuration(end - session.started_at)}${session.end_reason ? ` · ${session.end_reason}` : ''}`;
      });
      const adjustments = database.prepare(`
        SELECT local_date,amount_ms,kind,reason FROM ponto_adjustments
        WHERE guild_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 10
      `).all(guildId, target.id);
      for (const adjustment of adjustments) {
        history.push(`${adjustment.local_date} · ajuste ${adjustment.kind} · ${adjustment.amount_ms > 0 ? '+' : '−'}${formatDuration(Math.abs(adjustment.amount_ms))} · ${adjustment.reason}`);
      }
      await reply(interaction, { content: history.join('\n') || 'Nenhum registro encontrado.', ephemeral: true });
      return true;
    }
    if (command === 'confighoras' && interaction.options.getSubcommand() === 'ver') {
      if (!await authorize(interaction, true)) return true;
      const settings = ensureSettings(guildId);
      const categories = staffCategories(guildId);
      const categorySummary = categories.map((category, index) => (
        `${index + 1}. ${category.emoji} **${category.name}** — ${category.legacy
          ? `<@&${category.role_id}>`
          : `${category.member_ids.length} membro(s) atribuído(s)`}`
      )).join('\n');
      await reply(interaction, {
        content: [
          `**Configuração do bate-ponto (BP)**`,
          `Categorias BP (${categories.length}):\n${categorySummary || 'Nenhuma'}`,
          `Calls que contabilizam BP: ${serviceVoiceChannels(guildId).map((item) => {
            const config = typeof item === 'string' ? { id: item, activity: null } : item;
            const exceptions = config.type === 'category' && config.exceptions && config.exceptions.length
              ? ` (exceções: ${config.exceptions.map((id) => `<#${id}>`).join(', ')})`
              : '';
            return `${config.type === 'category' ? 'Categoria ' : ''}<#${config.id}>${config.activity ? ` (${config.activity})` : ''}${exceptions}`;
          }).join(', ') || 'Nenhum'}`,
          `Cargos administrativos: ${adminRoleIds(guildId).map((id) => `<@&${id}>`).join(', ') || 'Nenhum'}`,
          'Abrir BP manualmente: qualquer membro de um grupo, estando numa call contabilizada.',
          `Meta semanal: ${settings.weekly_goal_minutes} minutos.`,
          `Painel (em serviço + ranking): ${settings.panel_channel_id ? `<#${settings.panel_channel_id}>` : 'não configurado'}.`,
          `Canal de relatórios: ${settings.report_channel_id ? `<#${settings.report_channel_id}>` : 'não configurado'}.`,
          `Relatório automático: ${REPORT_FREQUENCIES[reportFrequency(settings)].label}.`,
        ].join('\n'),
        ephemeral: true,
      });
      return true;
    }
    return false;
  };

  const handleCommand = async (interaction) => {
    try {
      if (!interaction || !interaction.isChatInputCommand || !interaction.isChatInputCommand()) return false;
      const requestedCommand = interaction.commandName;
      if (!RECOGNIZED_COMMANDS.has(requestedCommand)) return false;
      const command = COMMAND_ALIASES.get(requestedCommand) || requestedCommand;
      if (!await requireGuild(interaction)) return true;
      // Vários comandos esperam a reconciliação/atualização do painel (debounce de 5s);
      // adiar a resposta evita o limite de 3s do Discord. Todas as respostas do BP são efêmeras.
      await deferIfPossible(interaction);
      const guildId = interaction.guildId;
      ensureSettings(guildId);
      if (['horas', 'rankhoras', 'rankatividades', 'perfilhoras', 'historicohoras'].includes(command)
        || (command === 'confighoras' && interaction.options.getSubcommand() === 'ver')) {
        const handled = await handleReadCommand(interaction, command);
        if (handled) return true;
      }

      if (command === 'confighoras') {
        const subcommand = interaction.options.getSubcommand();
        if (subcommand === 'relatorio') {
          const automatic = interaction.options.getString('automatico');
          if (interaction.options.getChannel('canal') || automatic) {
            if (!await authorize(interaction, true)) return true;
            const values = {};
            if (interaction.options.getChannel('canal')) values.report_channel_id = interaction.options.getChannel('canal').id;
            if (automatic) {
              // 'sim'/'nao' são aceitos por compatibilidade com a versão anterior do comando.
              values.auto_report_frequency = {
                nao: 'off', off: 'off', sim: 'weekly', semanal: 'weekly', diario: 'daily', mensal: 'monthly',
              }[automatic] || 'weekly';
            }
            setJsonSettings(guildId, values);
            const updated = ensureSettings(guildId);
            const frequency = REPORT_FREQUENCIES[reportFrequency(updated)];
            await reply(interaction, {
              content: [
                values.report_channel_id ? 'Canal de relatórios configurado.' : 'Configuração do relatório salva.',
                frequency.period
                  ? `Relatório automático: **${frequency.label.toLowerCase()}** (${frequency.when}, horário de Brasília).`
                  : 'Relatório automático: **desligado**.',
              ].join('\n'),
              ephemeral: true,
            });
            return true;
          }
          if (!await authorize(interaction, true)) return true;
          const report = await createHoursReport(interaction.guild);
          const channel = await getTextChannel(interaction.guild, settingValue(guildId, 'report_channel_id'));
          if (channel) {
            await sendReport(channel, report);
            await reply(interaction, { content: 'Relatório semanal publicado como tabela por categoria.', ephemeral: true });
            return true;
          }
          for (const message of report.messages) await reply(interaction, { ...message, ephemeral: true });
          return true;
        }
        if (!await authorize(interaction, true)) return true;
        if (subcommand === 'call') {
          const action = interaction.options.getString('acao');
          const channel = interaction.options.getChannel('canal');
          const channels = serviceVoiceChannels(guildId)
            .map((item) => typeof item === 'string' ? { id: item, activity: null } : item)
            .filter((item) => item?.id)
            .reduce((items, item) => {
              const duplicateIndex = items.findIndex((current) => current.id === item.id);
              if (duplicateIndex < 0) items.push(item);
              else items[duplicateIndex] = item;
              return items;
            }, []);
          let callNotice = '';
          if (action === 'listar') {
            const lines = channels.map((item) => {
              const label = item.type === 'category' ? 'Categoria antiga' : 'Call';
              return `${label}: <#${item.id}>`;
            });
            await replyLong(interaction, `Calls que contabilizam BP (${channels.length}):\n${lines.join('\n') || 'Nenhuma'}`);
            return true;
          }
          if (!channel) throw new Error('Selecione uma call de voz para adicionar ou remover.');
          if (action === 'adicionar') {
            if (![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)) {
              throw new Error('Selecione uma call de voz ou palco; categorias de membros são configuradas em /config → Sistema BP.');
            }
            const existingIndex = channels.findIndex((item) => item.id === channel.id);
            const alreadyCovered = existingIndex < 0
              && channels.some((item) => {
                if (item.type !== 'category' || channel.parentId !== item.id) return false;
                return !(item.exceptions || []).includes(channel.id);
              });
            if (alreadyCovered) {
              callNotice = `A call <#${channel.id}> já é contabilizada por uma configuração antiga de categoria. Remova a categoria antiga se quiser cadastrar calls individualmente.`;
            } else {
              const entry = { id: channel.id };
              if (existingIndex === -1) channels.push(entry);
              else channels[existingIndex] = entry;
              callNotice = `Call <#${channel.id}> salva para contabilizar horas do BP.`;
            }
          }
          if (action === 'remover') {
            const index = channels.findIndex((item) => item.id === channel.id);
            if (index === -1) throw new Error('Essa call ou categoria não está cadastrada.');
            channels.splice(index, 1);
            for (const entry of channels) {
              if (entry.type === 'category' && entry.exceptions) {
                entry.exceptions = entry.exceptions.filter((id) => id !== channel.id);
              }
              callNotice = `Call/categoria <#${channel.id}> removida.`;
            }
          }
          if (action === 'excecoes') {
            const category = channels.find((item) => item.id === channel.id && item.type === 'category');
            if (!category) throw new Error('A call selecionada não é uma categoria de serviço cadastrada.');
            const exceptionIds = parseIdList(interaction.options.getString('excecoes'));
            for (const exceptionId of exceptionIds) {
              const exceptionChannel = interaction.guild.channels.cache.get(exceptionId);
              if (!exceptionChannel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(exceptionChannel.type)
                || exceptionChannel.parentId !== category.id) {
                throw new Error(`O canal ${exceptionId} não é uma call de voz/palco dentro dessa categoria.`);
              }
            }
            category.exceptions = exceptionIds;
            callNotice = `${exceptionIds.length} call(s) excluída(s) da categoria <#${channel.id}>.`;
          }
          setJsonSetting(guildId, 'service_voice_channels_json', channels);
          if (subcommand === 'call' && action !== 'listar') {
            try {
              await heartbeatAndReconcile(Date.now(), true, guildId);
            } catch (error) {
              logger.error(error, `reconcile after saving ${subcommand} settings`);
              callNotice = `${callNotice ? `${callNotice}\n` : ''}A configuração foi salva, mas a reconciliação automática falhou. Consulte os logs e execute /diagnostico.`;
            }
          }
          await reply(interaction, {
            content: callNotice || 'Configuração de horas salva.',
            ephemeral: true,
          });
          return true;
        } else if (subcommand === 'manual' || subcommand === 'cargo') {
          // Removidos: o BP manual não exige mais cargo, e grupos são montados com membros pelo /config.
          await reply(interaction, {
            content: subcommand === 'manual'
              ? 'Não é mais preciso liberar cargos: qualquer membro de um grupo BP pode abrir o BP estando numa call contabilizada.'
              : 'Os grupos agora são montados escolhendo os membros em /config → Sistema BP → Atribuir membros.',
            ephemeral: true,
          });
          return true;
        } else if (subcommand === 'meta') {
          setJsonSetting(guildId, 'weekly_goal_minutes', interaction.options.getInteger('minutos'));
        } else if (subcommand === 'visual') {
          setJsonSettings(guildId, {
            panel_title: interaction.options.getString('titulo'),
            panel_description: interaction.options.getString('descricao'),
          });
        }
        let response = 'Configuração de horas salva.';
        try {
          await scheduleRefresh(interaction.guild);
        } catch (error) {
          logger.error(error, `refresh after saving ${subcommand} settings`);
          response = 'A configuração foi salva, mas não foi possível atualizar o painel automaticamente. Consulte os logs e execute /diagnostico.';
        }
        await reply(interaction, { content: response, ephemeral: true });
        return true;
      }

      if (command === 'fixarpainelhoras') {
        if (!await authorize(interaction, true)) return true;
        const channel = interaction.options.getChannel('canal');
        const remove = interaction.options.getString('remover') === 'sim';
        const channelField = 'panel_channel_id';
        const messageField = 'panel_message_id';
        const settings = ensureSettings(guildId);
        if (remove) {
          const oldChannel = await getTextChannel(interaction.guild, settings[channelField]);
          if (oldChannel && settings[messageField]) {
            const message = await oldChannel.messages.fetch(settings[messageField]).catch((error) => {
              if (error.code !== 10008) logger.error(error, `fetch fixed message for removal`);
              return null;
            });
            if (message) await message.delete();
          }
          setJsonSettings(guildId, { [channelField]: null, [messageField]: null });
          await reply(interaction, { content: 'Painel fixo removido.', ephemeral: true });
          return true;
        }
        if (!channel) throw new Error('Selecione um canal ou use remover: Sim.');
        setJsonSetting(guildId, channelField, channel.id);
        let response = 'Canal do painel salvo; mensagem publicada.';
        try {
          await scheduleRefresh(interaction.guild);
        } catch (error) {
          logger.error(error, `refresh after saving ${command}`);
          response = 'O canal foi salvo, mas a mensagem não pôde ser atualizada. Confira as permissões no canal e execute /diagnostico.';
        }
        await reply(interaction, { content: response, ephemeral: true });
        return true;
      }

      if (command === 'ajusteshoras') {
        if (!await authorize(interaction, true)) return true;
        const recentAdjustments = database.prepare(`
          SELECT * FROM ponto_adjustments WHERE guild_id = ? ORDER BY created_at DESC LIMIT 10
        `).all(guildId);
        const lines = recentAdjustments.map((row) =>
          `<@${row.user_id}> · ${row.amount_ms >= 0 ? '+' : '−'}${formatDuration(Math.abs(row.amount_ms))} · ${row.local_date} · ${row.reason} · por <@${row.actor_id}>`);
        await reply(interaction, {
          content: lines.length ? `**Últimos ajustes de horas**\n${lines.join('\n')}` : 'Não há ajustes recentes.',
          allowedMentions: { parse: [] },
          ephemeral: true,
        });
        return true;
      }

      if (command === 'fecharhoras') {
        const target = interaction.options.getUser('usuario');
        if (target && target.id !== interaction.user.id) {
          if (!await authorize(interaction, true)) return true;
          const reason = interaction.options.getString('motivo') || 'fechamento administrativo';
          const closed = ['voice', 'manual']
            .map((source) => closeSession(guildId, target.id, source, {
              actorId: interaction.user.id,
              reason: 'forced_close',
            }))
            .filter(Boolean);
          const voiceState = interaction.guild.voiceStates.cache.get(target.id);
          const member = interaction.guild.members.cache.get(target.id);
          const channelId = voiceState ? voiceState.channelId : member && member.voice && member.voice.channelId;
          if (isServiceVoice(guildId, channelId)) {
            q.suppressVoice.run(guildId, target.id, Date.now(), interaction.user.id);
          }
          logger.info(`forced close for ${target.id} by ${interaction.user.id}: ${reason}`);
          await reply(interaction, {
            content: closed.length
              ? `BP de ${target} encerrado (${closed.length} sessão(ões)); motivo: ${reason}.`
              : `${target} não possui BP aberto.`,
            ephemeral: true,
          });
        } else {
          if (!await authorize(interaction)) return true;
          const open = q.anyOpenSession.get(guildId, interaction.user.id);
          const closed = open
            ? closeSession(guildId, interaction.user.id, open.source, { reason: 'manual_close' })
            : null;
          if (isServiceVoice(guildId, interaction.member.voice && interaction.member.voice.channelId)) {
            q.suppressVoice.run(guildId, interaction.user.id, Date.now(), interaction.user.id);
          }
          await reply(interaction, {
            content: closed && !closed.discarded
              ? `BP fechado: ${formatDuration(closed.ended_at - closed.started_at)}.`
              : closed ? 'BP inferior a um minuto descartado.' : 'Você não tem BP manual aberto.',
            ephemeral: true,
          });
        }
        await scheduleRefresh(interaction.guild);
        return true;
      }

      if (command === 'ausencia') {
        if (!await authorize(interaction)) return true;
        const target = interaction.options.getUser('usuario') || interaction.user;
        if (target.id !== interaction.user.id && !await authorize(interaction, true)) return true;
        const start = interaction.options.getString('inicio');
        const end = interaction.options.getString('fim');
        registerAbsence(guildId, target.id, start, end, interaction.options.getString('motivo'), interaction.user.id);
        await reply(interaction, { content: `Ausência registrada: ${start} a ${end}.`, ephemeral: true });
        return true;
      }

      if (command === 'ajustarhoras') {
        if (!await authorize(interaction, true)) return true;
        const target = interaction.options.getUser('usuario');
        const minutes = interaction.options.getInteger('minutos');
        if (!minutes) throw new Error('O ajuste não pode ser zero.');
        recordAdjustment(guildId, target.id, dateFor(Date.now()), minutes * 60_000, 'admin_adjustment',
          interaction.options.getString('motivo'), interaction.user.id);
        await reply(interaction, { content: `Ajuste de ${minutes} minuto(s) registrado para ${target}.`, ephemeral: true });
        await scheduleRefresh(interaction.guild);
        return true;
      }

      if (command === 'inativoshoras') {
        if (!await authorize(interaction, true)) return true;
        await replyLong(interaction, inactiveReportText(interaction.guild));
        return true;
      }

      if (command === 'resetarhoras') {
        if (!await authorizeGeneralControl(interaction, 'Somente o controle geral do bot pode zerar as horas do BP.')) return true;
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('ponto:reset-confirm').setLabel('Zerar todas as horas').setStyle(ButtonStyle.Danger),
        );
        await reply(interaction, {
          content: '⚠️ Isso **zera todas as horas do BP** (hoje, semana, mês e geral) e não pode ser desfeito. Se quiser guardar os dados, use `/bp-exportar` antes. Grupos, calls e ausências são mantidos.',
          components: [row], ephemeral: true,
        });
        return true;
      }

      if (command === 'exportarhoras') {
        if (!await authorize(interaction, true)) return true;
        const start = interaction.options.getString('inicio') || '0000-01-01';
        const end = interaction.options.getString('fim') || dateFor(Date.now());
        if (!isValidDateKey(start) || !isValidDateKey(end) || start > end) throw new Error('Informe datas válidas em YYYY-MM-DD.');
        await reply(interaction, {
          content: `Exportação de ${start} a ${end}.`,
          files: buildExportFiles(guildId, start, end),
          ephemeral: true,
        });
        return true;
      }
      return false;
    } catch (error) {
      logger.error(error, `command ${interaction && interaction.commandName}`);
      if (interaction && interaction.isRepliable && interaction.isRepliable()) {
        await reply(interaction, { content: `Erro no sistema de BP: ${error.message}`, ephemeral: true })
          .catch((replyError) => logger.error(replyError, 'send command error response'));
      }
      return true;
    }
  };

  const onVoiceStateUpdate = async (oldState, newState) => {
    try {
      if (!oldState || !newState) return;
      const sameChannel = (oldState.channelId || null) === (newState.channelId || null);
      const guild = newState.guild || oldState.guild;
      if (sameChannel) {
        // Mesma call: só interessa se mudou o "ensurdecido" e a regra AFK considera isso.
        const deafChanged = Boolean(oldState.selfDeaf || oldState.serverDeaf) !== Boolean(newState.selfDeaf || newState.serverDeaf);
        const mode = guild ? afkMode(guild.id) : 'off';
        if (!deafChanged || !(mode === 'deaf' || mode === 'both') || !newState.channelId) return;
        const deafMember = newState.member;
        if (!deafMember || deafMember.user.bot) return;
        processVoiceTransition(deafMember, newState.channelId, Date.now(), false);
        await scheduleRefresh(deafMember.guild);
        return;
      }
      let member = newState.member || oldState.member;
      if (!member && newState.id && guild) {
        member = await guild.members.fetch(newState.id).catch((error) => {
          logger.error(error, `fetch transitioned voice member ${newState.id}`);
          return null;
        });
      }
      if (!member || member.user.bot) return;
      processVoiceTransition(member, newState.channelId, Date.now());
      await scheduleRefresh(member.guild);
    } catch (error) {
      logger.error(error, 'voice channel membership transition');
    }
  };

  const onMemberUpdate = async (oldMember, newMember) => {
    try {
      if (!oldMember || !newMember || !newMember.guild || newMember.user.bot) return;
      const configuredRoles = staffRoles(newMember.guild.id).map((role) => role.id);
      const oldRoleIds = new Set(roleIds(oldMember));
      const newRoleIds = new Set(roleIds(newMember));
      if (!configuredRoles.some((id) => oldRoleIds.has(id) !== newRoleIds.has(id))) return;
      processVoiceTransition(newMember, newMember.voice && newMember.voice.channelId, Date.now(), false);
      await scheduleRefresh(newMember.guild);
    } catch (error) {
      logger.error(error, 'staff role membership update');
    }
  };

  const onMemberRemove = async (member) => {
    try {
      if (!member || !member.guild) return;
      const guildId = member.guild.id;
      const heartbeat = q.heartbeatForMember.get(guildId, member.id);
      for (const session of q.openSessions.all(guildId).filter((entry) => entry.user_id === member.id)) {
        closeSession(guildId, member.id, session.source, {
          at: Math.max(session.started_at, session.last_seen || (heartbeat && heartbeat.last_seen) || session.started_at),
          actorId: null,
          reason: 'member_left',
        });
      }
      q.deleteHeartbeat.run(guildId, member.id);
      q.clearVoiceSuppression.run(guildId, member.id);
      await scheduleRefresh(member.guild);
    } catch (error) {
      logger.error(error, 'member removal point cleanup');
    }
  };

  const onChannelUpdate = async (oldChannel, newChannel) => {
    try {
      if (!oldChannel || !newChannel || !newChannel.guild
        || oldChannel.parentId === newChannel.parentId
        || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(newChannel.type)) return;
      const guildId = newChannel.guild.id;
      const configured = serviceVoiceChannels(guildId)
        .map((item) => typeof item === 'string' ? { id: item, activity: null } : item);
      let exceptionsChanged = false;
      for (const item of configured) {
        if (item.type !== 'category' || !item.exceptions || item.id === newChannel.parentId) continue;
        const remaining = item.exceptions.filter((id) => id !== newChannel.id);
        if (remaining.length !== item.exceptions.length) {
          item.exceptions = remaining;
          exceptionsChanged = true;
        }
      }
      if (exceptionsChanged) setJsonSetting(guildId, 'service_voice_channels_json', configured);
      for (const member of newChannel.members.values()) {
        processVoiceTransition(member, newChannel.id, Date.now());
      }
      await scheduleRefresh(newChannel.guild);
    } catch (error) {
      logger.error(error, 'service voice channel category update');
    }
  };

  const onChannelDelete = async (channel) => {
    try {
      if (!channel || !channel.guild) return;
      const guildId = channel.guild.id;
      const channels = serviceVoiceChannels(guildId)
        .map((item) => typeof item === 'string' ? { id: item, activity: null } : item);
      const remaining = channels.filter((item) => item.id !== channel.id);
      let removedException = false;
      for (const item of remaining) {
        if (item.type === 'category' && item.exceptions) {
          const exceptionCount = item.exceptions.length;
          item.exceptions = item.exceptions.filter((id) => id !== channel.id);
          removedException ||= item.exceptions.length !== exceptionCount;
        }
      }
      if (remaining.length !== channels.length || removedException) {
        setJsonSetting(guildId, 'service_voice_channels_json', remaining);
      }

      const affected = channel.type === ChannelType.GuildCategory
        ? q.heartbeatsForCategory.all(guildId)
          .filter((heartbeat) => {
            const child = channel.guild.channels.cache.get(heartbeat.voice_channel_id);
            return child && child.parentId === channel.id;
          })
          .map((heartbeat) => heartbeat.user_id)
        : q.heartbeatsForChannel.all(guildId, channel.id).map((heartbeat) => heartbeat.user_id);
      for (const userId of new Set(affected)) {
        const member = channel.guild.members.cache.get(userId);
        if (member) processVoiceTransition(member, null, Date.now());
      }
      await scheduleRefresh(channel.guild);
    } catch (error) {
      logger.error(error, 'service voice channel deletion');
    }
  };

  // membersLoaded: o index.js já baixou a lista de membros de todos os servidores antes de chamar
  // (baixar de novo aqui dobrava o tempo de inicialização). Sem a opção, baixa aqui mesmo.
  const onReady = async ({ membersLoaded = false } = {}) => {
    try {
      if (!membersLoaded) {
        for (const guild of client.guilds.cache.values()) {
          await guild.members.fetch().catch((error) => logger.error(error, `fetch guild members for startup ${guild.id}`));
        }
      }
      const now = Date.now();
      await heartbeatAndReconcile(now, true);
      lastReconcile = now;
      // DMs que ficaram na fila antes de reiniciar (meta batida, lembretes, inatividade).
      const resumedDms = dmQueue.resume();
      if (resumedDms) logger.info(`${resumedDms} DM(s) pendentes retomadas após reinício`);
      if (!heartbeatTimer) {
        heartbeatTimer = setInterval(() => {
          heartbeatAndReconcile(Date.now(), false).catch((error) => logger.error(error, 'minute heartbeat'));
        }, HEARTBEAT_MS);
        timers.add(heartbeatTimer);
        if (heartbeatTimer.unref) heartbeatTimer.unref();
      }
      if (!reconcileTimer) {
        reconcileTimer = setInterval(() => {
          const timestamp = Date.now();
          heartbeatAndReconcile(timestamp, true).then(() => { lastReconcile = timestamp; })
            .catch((error) => logger.error(error, 'five-minute reconciliation'));
        }, RECONCILE_MS);
        timers.add(reconcileTimer);
        if (reconcileTimer.unref) reconcileTimer.unref();
      }
    } catch (error) {
      logger.error(error, 'ready point reconciliation');
    }
  };

  const handleInteraction = async (interaction) => {
    try {
      if (interaction && interaction.isButton && interaction.isButton()
        && interaction.customId && interaction.customId.startsWith('ponto:')) {
        await handleButton(interaction);
        return true;
      }
      return await handleCommand(interaction);
    } catch (error) {
      logger.error(error, 'interaction handler');
      if (interaction && interaction.isRepliable && interaction.isRepliable()) {
        await reply(interaction, { content: `Erro no sistema de BP: ${error.message}`, ephemeral: true })
          .catch((replyError) => logger.error(replyError, 'send interaction error response'));
      }
      return true;
    }
  };

  const shutdown = () => {
    for (const timer of timers) clearInterval(timer);
    for (const state of refreshQueue.values()) {
      clearTimeout(state.timer);
      state.waiters.forEach(({ resolve }) => resolve());
    }
    timers.clear();
    refreshQueue.clear();
    heartbeatTimer = null;
    reconcileTimer = null;
  };

  const status = () => ({
    timezone: TIME_ZONE,
    guildsConfigured: database.prepare('SELECT COUNT(*) AS count FROM ponto_settings').get().count,
    openSessions: database.prepare('SELECT COUNT(*) AS count FROM ponto_sessions WHERE ended_at IS NULL').get().count,
    heartbeatRunning: Boolean(heartbeatTimer),
    lastReconcile,
  });

  return {
    onVoiceStateUpdate,
    onMemberUpdate,
    onMemberRemove,
    onChannelUpdate,
    onChannelDelete,
    onReady,
    handleInteraction,
    handleCommand,
    shutdown,
    status,
    getSettings: ensureSettings,
    setSetting: setJsonSetting,
    setSettings: setJsonSettings,
    getStaffRoles: staffRoles,
    getStaffCategories: staffCategories,
    getServiceVoiceChannels: serviceVoiceChannels,
    getAdminRoleIds: adminRoleIds,
    getServiceVoiceConfig: serviceVoiceConfig,
    isServiceVoice,
    refresh: scheduleRefresh,
    reconcile: (guild) => heartbeatAndReconcile(Date.now(), true, guild.id),
    // Usado nos testes para simular a rotina em um horário específico.
    heartbeat: (guild, now = Date.now(), reconcile = false) => heartbeatAndReconcile(now, reconcile, guild.id),
    recordAdjustment,
    closeMemberSessions,
    resetGeneral,
    isValidDateKey,
    dateFor,
    buildExportFiles,
    maybePublishWeeklyReport,
    getRanking: (guildId, period = 'week', now = Date.now()) => rankingRows(guildId, period, now),
    getInactiveMembers: inactiveMembers,
    inactiveReportText,
    registerAbsence,
    resetGroupMembers,
    checkWeeklyGoals,
    checkGoalReminders,
    checkInactivityWarnings,
    getResetHistory: (guildId, limit = 5) => q.resetHistory.all(guildId, limit),
    getMemberGroup: (member) => (member && member.guild ? groupingRole(member, member.guild.id) : null),
    afkModes: AFK_MODES,
    reportFrequencies: REPORT_FREQUENCIES,
    getTopGeneral,
    getGroupRanking: groupRankingRows,
    publishHoursReport,
    createHoursReport,
  };
}

module.exports = {
  COMMAND_ALIASES,
  createPointSystem,
  csvEscape,
  dateKey,
  embedLength,
  packEmbedsIntoMessages,
  formatDuration,
  isValidDateKey,
  localDateParts,
  nextLocalMidnight,
  parseIdList,
  reportBounds,
  unionDuration,
};
