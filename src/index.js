require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const {
  AttachmentBuilder,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  Events,
  MessageFlags,
  Options,
  StringSelectMenuBuilder,
} = require('discord.js');
const {
  database,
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
  getRanking,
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
} = require('./database');
const {
  createPointSystem, nextLocalMidnight, reportBounds,
} = require('./ponto');
const { createCooldown } = require('./cooldown');
const { createErrorAlerts } = require('./error-alerts');
const { parseRewards, rewardChanges, upsertReward } = require('./pontos/rewards');
const { randomUUID } = require('node:crypto');
const { commands: pointCommands } = require('./ponto/commands');
const { createConfigPanel } = require('./config');
const { createAbsenceSystem } = require('./absence');
const { removeMuteFromMember: removeMuteFromMemberImpl } = require('./moderation/mute');
const { BASE_COMMAND_HANDLERS, runSystemDiagnostics } = require('./diagnostics');
const { syncCommandsIfChanged } = require('./deploy-commands');

const BRAND_WATERMARK = '🦊 TOM7D';
const HELP_CATEGORIES = [
  ['overview', '📚 Visão geral', 'Como navegar pelos comandos do bot'],
  ['points', '🏆 Pontos', 'Pontos, consultas e ranking'],
  ['hours', '⏱️ BP (bate-ponto)', 'Grupos, horas, rankings e ausências'],
  ['moderation', '🛡️ Moderação', 'Permissões, mutes e verificação'],
  ['settings', '⚙️ Configuração', 'Painel, aparência e diagnóstico'],
];

function helpPayload(guildId, category = 'overview') {
  const sections = {
    overview: {
      title: '📚 Ajuda do Kronix',
      description: 'Escolha uma categoria no menu para ver os comandos e como usá-los. As configurações e os registros são isolados por servidor.',
    },
    points: {
      title: '🏆 Pontos',
      description: [
        '`/ranking` mostra o ranking paginado; `periodo` alterna entre geral, semana e mês.',
        '`/meus-pontos` consulta sua pontuação; `/historico-pontos` mostra quem alterou seus pontos e quando.',
        '`/addpontos` e `/removepontos` alteram pontos; `/addpontosvoz` aplica a todos na call.',
        'Esses comandos exigem o cargo de controle geral ou o **cargo de controle de pontos**; o painel permite selecionar diretamente um destinatário, inclusive quem tem cargo de controle.',
        'Todo membro com pontos aparece no ranking, inclusive quem tem cargo de controle.',
        '`/ranking grupos:True` soma os pontos por grupo do BP.',
        'Os logs de pontos têm o botão **Desfazer** (cargos de controle; vale uma vez por alteração).',
        '`/config → Pontos → Recompensas`: cargo automático ao chegar em X pontos (sai se o saldo cair) e pontos por hora de BP.',
      ].join('\n'),
    },
    hours: {
      title: '⏱️ BP (bate-ponto)',
      description: [
        '**Como funciona:** cada pessoa fica em **um** grupo BP. Entrou numa call contabilizada, o BP abre sozinho; saiu, fecha.',
        'Se não abrir, use o botão **Abrir BP** do painel (basta estar no grupo e na call — não precisa de cargo).',
        '`/bp-painel` publica **uma mensagem só** com quem está em serviço + ranking (botões Semana/Mês/Geral).',
        '`/bp-horas`, `/bp-ranking`, `/bp-grupos`, `/bp-perfil` e `/bp-historico` consultam o BP. A semana vai de segunda a domingo.',
        '`/bp-config call` escolhe as calls que contam tempo; `/config → Sistema BP` cria grupos e atribui membros.',
        '`/bp-config relatorio` define o canal e a frequência do relatório automático (diário, semanal ou mensal, às 23h).',
        '`/bp-ausencia` registra férias/folga: a pessoa não aparece em `/bp-inativos` e a meta semanal é reduzida pelos dias ausentes.',
        '**Ausências pelo painel:** `/config → Ausências → Sistema de ausências` publica o botão; o membro preenche motivo, início e volta, os responsáveis aceitam/recusam e ele recebe a resposta por DM. Aceitas com datas reconhecidas entram no BP.',
        '`/bp-config meta` define a meta semanal: quem bater recebe uma DM de parabéns (uma vez por semana). Meta 0 desliga a meta e o aviso.',
        '`/config → Sistema BP → Avisos e regra AFK`: lembrete de meta (sábado), aviso de quase inativo e se tempo ensurdecido/sozinho na call conta.',
        'Trocar entre calls contabilizadas não corta o BP. O relatório compara cada pessoa com o período anterior (▲/▼).',
        '`/bp-resetar` zera **todas** as horas (dia, semana, mês e geral) — só o controle geral; exporte antes com `/bp-exportar` se quiser guardar.',
        '`/bp-ajustar` adiciona/remove horas com motivo; `/bp-ajustes` lista os últimos ajustes; `/bp-fechar` encerra um BP aberto.',
        'Se o bot reiniciar, o tempo em que ficou offline não é contado no BP.',
        'O **cargo de controle do BP** controla todo o BP e as ausências; o de pontos controla só pontos; o controle geral pode tudo.',
      ].join('\n'),
    },
    moderation: {
      title: '🛡️ Moderação e permissões',
      description: [
        '`/mute` e `/desmute` aplicam ou removem mutes temporários.',
        'O mute de voz só pode ser retirado com a pessoa em uma call: se ela estiver fora, o bot retira assim que ela entrar.',
        '`/configverificacao`, `/painelverificacao` e `/desverificar` administram verificação. Cargos de moderação podem usar mute/desmute e desverificar.',
        '`/setcargos` define os cargos de controle geral; `/config → Cargos de controle` define também os de pontos e do BP; `/diagnostico` mostra todos.',
        'Cargos de moderação são definidos em `/config` e não recebem acesso ao controle geral do bot.',
      ].join('\n'),
    },
    settings: {
      title: '⚙️ Configuração e ajuda técnica',
      description: [
        '`/config` separa Pontos, Sistema BP e Moderação; os cargos de moderação veem apenas as opções moderativas permitidas.',
        'No `/config` também ficam o histórico de pontos, o registro de ausências e o relatório automático do BP.',
        'Backups: 7 cópias recentes + 1 por dia durante 30 dias em `data/backups`; com `BACKUP_CHANNEL_ID` no `.env`, uma cópia diária vai para um canal privado.',
        '`/diagnostico` mostra o status do bot e os cargos de controle, e verifica comandos publicados, canais/cargos, permissões e sistema de horas.',
        'O layout geral altera cor, rodapé e identificação dos embeds. Prefixos por categoria são rótulos visuais nos embeds — não são prefixos para chamar comandos.',
        'Para aplicar atualizações dos slash commands, execute `npm.cmd run deploy` no Windows e reinicie o bot.',
      ].join('\n'),
    },
  };
  const section = sections[category] || sections.overview;
  const menu = new StringSelectMenuBuilder()
    .setCustomId('help:category')
    .setPlaceholder('Escolha uma categoria de ajuda')
    .addOptions(HELP_CATEGORIES.map(([value, label, description]) => ({
      value,
      label: label.slice(0, 100),
      description: description.slice(0, 100),
      default: value === category,
    })));
  return {
    embeds: [responseEmbed(guildId, section.title, section.description, '#3498db', [], 'configuracao')],
    components: [new ActionRowBuilder().addComponents(menu)],
    flags: MessageFlags.Ephemeral,
  };
}

function errorDetails(error) {
  if (error instanceof Error) return `${error.name}: ${error.message}\n${error.stack || ''}`;
  return String(error);
}

// Alertas de erro no Discord: defina ERROR_CHANNEL_ID (canal privado) no .env / painel da hospedagem.
const errorAlerts = createErrorAlerts({
  send: async (text) => {
    const channelId = process.env.ERROR_CHANNEL_ID;
    if (!channelId || !client?.isReady()) return;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (channel?.isTextBased()) await channel.send({ content: text, allowedMentions: { parse: [] } });
  },
});

function logError(context, error, details = '') {
  const suffix = details ? ` | ${details}` : '';
  console.error(`[${new Date().toISOString()}] [ERRO:${context}]${suffix}\n${errorDetails(error)}`);
  errorAlerts.report(context, error, details);
}

function logInfo(context, message) {
  console.log(`[${new Date().toISOString()}] [${context}] ${message}`);
}

function logPontoError(context, error) {
  console.error(`[${new Date().toISOString()}] [PONTO] [ERRO:${context}]\n${errorDetails(error)}`);
  errorAlerts.report(`BP: ${context}`, error);
}

function logPontoInfo(message) {
  console.log(`[${new Date().toISOString()}] [PONTO] ${message}`);
}

process.on('unhandledRejection', (reason) => {
  logError('unhandledRejection', reason);
});

process.on('uncaughtException', (error) => {
  logError('uncaughtException', error);
  shutdown('uncaughtException', 1).catch((shutdownError) => {
    logError('shutdown', shutdownError);
    process.exit(1);
  });
});

let expirationTimer;
let interactionCleanupTimer;
let backupTimer;
let shuttingDown = false;
let shutdownExitCode = 0;
let pointSystem;

async function shutdown(signal, exitCode = 0) {
  shutdownExitCode = Math.max(shutdownExitCode, exitCode);
  if (shuttingDown) return;
  shuttingDown = true;
  logInfo('shutdown', `Recebido ${signal}; encerrando com seguranca.`);
  clearInterval(expirationTimer);
  clearInterval(interactionCleanupTimer);
  clearInterval(backupTimer);
  for (const timer of rankingRefreshTimers.values()) clearTimeout(timer);
  try {
    pointSystem?.shutdown();
  } catch (error) {
    logPontoError('shutdown', error);
  }
  try {
    await backupDatabase();
  } catch (error) {
    logError('shutdown-backup', error);
  }
  client.destroy();
  database.close();
  process.exit(shutdownExitCode);
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

if (!process.env.DISCORD_TOKEN) throw new Error('DISCORD_TOKEN nao foi definido no .env');

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildVoiceStates],
  // Economia de RAM: o bot não usa emojis, figurinhas, convites, reações, eventos nem histórico de
  // mensagens. Membros, cargos, canais e estados de voz continuam completos (o BP e os mutes dependem deles).
  makeCache: Options.cacheWithLimits({
    ...Options.DefaultMakeCacheSettings,
    MessageManager: 10,
    ReactionManager: 0,
    ReactionUserManager: 0,
    GuildEmojiManager: 0,
    GuildStickerManager: 0,
    GuildScheduledEventManager: 0,
    GuildInviteManager: 0,
    GuildBanManager: 0,
    StageInstanceManager: 0,
    AutoModerationRuleManager: 0,
    PresenceManager: 0,
    ThreadMemberManager: 0,
  }),
  sweepers: {
    ...Options.DefaultSweeperSettings,
    messages: { interval: 3_600, lifetime: 1_800 },
  },
});
pointSystem = createPointSystem({
  client,
  database,
  log: {
    error: (message, error) => logPontoError(message, error || new Error(message)),
    info: logPontoInfo,
  },
  hooks: {
    // Cargos de controle geral também administram o BP.
    isExtraAdmin: (member, guildId) => isController(member, getSettings(guildId)),
    // Horas de BP viram pontos (se o servidor configurou "pontos por hora de BP").
    onSessionClosed: ({ guildId, userId, durationMs }) => {
      const rate = Number(getSettings(guildId).bp_points_per_hour) || 0;
      if (rate <= 0) return;
      const earned = addBpTimePoints(guildId, userId, durationMs, rate);
      if (!earned) return;
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return;
      scheduleFixedRankingRefresh(guild);
      queueRewardSync(guild, [userId]);
    },
  },
});
const pointCommandNames = new Set(pointCommands.map((command) => command.name));
const HANDLED_COMMAND_NAMES = new Set([...pointCommandNames, ...BASE_COMMAND_HANDLERS]);

client.on(Events.Error, (error) => logError('discord-client', error));
client.on(Events.Warn, (message) => logInfo('discord-warn', message));
client.on(Events.ShardError, (error, shardId) => logError('discord-shard', error, `shard=${shardId}`));

const rankingRefreshTimers = new Map();
const rankingPendingDescriptions = new Map();
const isOnCooldown = createCooldown();

function adminRoles(settings) {
  return [settings.admin_role_1, settings.admin_role_2, settings.admin_role_3].filter(Boolean);
}

function jsonRoleList(value, context, guildId) {
  try {
    const roles = JSON.parse(value || '[]');
    return Array.isArray(roles) ? roles : [];
  } catch (error) {
    logError(context, error, `guild=${guildId}`);
    return [];
  }
}

function moderationRoles(settings) {
  return jsonRoleList(settings.moderation_roles_json, 'moderation-roles', settings.guild_id);
}

// Cargos que controlam só o sistema de pontos.
function pointsRoles(settings) {
  return jsonRoleList(settings.points_roles_json, 'points-roles', settings.guild_id);
}

function memberRoleIds(member) {
  if (member?.roles?.cache) return [...member.roles.cache.keys()];
  return Array.isArray(member?.roles) ? member.roles : [];
}

function isController(member, settings) {
  const roleIds = memberRoleIds(member);
  return adminRoles(settings).some((roleId) => roleIds.includes(roleId));
}

// Controle geral (ou dono/admin acima do bot) OU cargo de controle do sistema de pontos.
function canManagePoints(member, settings, guild) {
  if (canControlBot(member, settings, guild)) return true;
  const roleIds = memberRoleIds(member);
  return pointsRoles(settings).some((roleId) => roleIds.includes(roleId));
}

function isOwnerLevel(member, botMember) {
  return Boolean(member?.permissions?.has(PermissionFlagsBits.Administrator) && botMember);
}

function canControlBot(member, settings, guild) {
  return isController(member, settings) || isOwnerLevel(member, guild.members.me);
}

function canModerate(member, settings, guild) {
  const roleIds = member?.roles?.cache ? [...member.roles.cache.keys()] : [];
  return Boolean(member?.permissions?.has?.(PermissionFlagsBits.ManageGuild))
    || canControlBot(member, settings, guild)
    || moderationRoles(settings).some((roleId) => roleIds.includes(roleId));
}

function layoutEmbed(guildId, options, category = 'geral') {
  const settings = getSettings(guildId);
  const embed = new EmbedBuilder()
    .setColor(settings.embed_color || '#f1c40f')
    .setFooter({ text: `${settings.embed_footer || 'Kronix'} • ${BRAND_WATERMARK}` })
    .setTimestamp();
  const prefixKey = category === 'geral' ? 'embed_title_prefix' : `embed_prefix_${category}`;
  const prefix = settings[prefixKey] || settings.embed_title_prefix;
  if (prefix) embed.setAuthor({ name: prefix });
  return Object.entries(options).reduce((current, [key, value]) => value === undefined ? current : current[key](value), embed);
}

function responseEmbed(guildId, title, description, color = '#3498db', fields = [], category = 'geral') {
  return layoutEmbed(guildId, {
    setColor: color,
    setTitle: title,
    setDescription: description,
    addFields: fields,
  }, category);
}

function responsePayload(guildId, title, description, color = '#3498db', fields = [], ephemeral = false, category = 'geral') {
  return {
    embeds: [responseEmbed(guildId, title, description, color, fields, category)],
    ...(ephemeral ? { flags: MessageFlags.Ephemeral } : {}),
  };
}

function memberIsAdmin(member, settings) {
  return adminRoles(settings).some((roleId) => member.roles.cache.has(roleId));
}

function canSendEmbed(channel, guild) {
  const permissions = channel.permissionsFor(guild.members.me);
  return Boolean(permissions?.has([
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
  ]));
}

async function sendLog(guild, embed, components = []) {
  const settings = getSettings(guild.id);
  if (!settings.logs_channel_id) return;
  const channel = await guild.channels.fetch(settings.logs_channel_id).catch(() => null);
  if (channel?.isTextBased()) {
    const logEmbed = EmbedBuilder.from(embed);
    const logPrefix = settings.embed_prefix_logs || settings.embed_title_prefix;
    if (logPrefix) logEmbed.setAuthor({ name: logPrefix });
    await channel.send({ embeds: [logEmbed], components }).catch((error) => {
        logError('logs', error, `guild=${guild.id}`);
    });
  }
}

// Envia o log sem segurar a resposta da interação (o Discord exige resposta em até 3 s).
function queueLog(guild, embed, components = []) {
  sendLog(guild, embed, components).catch((error) => logError('logs', error, `guild=${guild.id}`));
}

// Botão "Desfazer" nos logs de pontos (só cargos de controle podem usar; funciona uma vez).
function undoPointsRow(batchId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`points-undo:${batchId}`).setLabel('Desfazer').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
  );
}

// ---- Cargos por pontos --------------------------------------------------------------------
// Fila por servidor: as trocas de cargo saem uma por vez (um /addpontosvoz com 50 pessoas
// não dispara 50 requisições simultâneas). Erros de permissão são registrados uma vez.
const rewardQueues = new Map();
function queueRewardSync(guild, userIds) {
  const rewards = parseRewards(getSettings(guild.id).point_rewards_json);
  if (!rewards.length || !userIds.length) return Promise.resolve();
  const previous = rewardQueues.get(guild.id) || Promise.resolve();
  const next = previous.then(async () => {
    for (const userId of [...new Set(userIds)]) await syncRewardRoles(guild, userId, rewards);
  }).catch((error) => logError('point-rewards', error, `guild=${guild.id}`));
  rewardQueues.set(guild.id, next);
  next.finally(() => { if (rewardQueues.get(guild.id) === next) rewardQueues.delete(guild.id); });
  return next;
}

async function syncRewardRoles(guild, userId, rewards = parseRewards(getSettings(guild.id).point_rewards_json)) {
  const member = guild.members.cache.get(userId);
  if (!member || member.user.bot) return;
  const points = getUser(guild.id, userId).points;
  const { add, remove } = rewardChanges(rewards, points, [...member.roles.cache.keys()]);
  const me = guild.members.me;
  const usable = (roleId) => {
    const role = guild.roles.cache.get(roleId);
    return role && !role.managed && me && role.position < me.roles.highest.position;
  };
  for (const roleId of add.filter(usable)) await member.roles.add(roleId, `Recompensa: ${points} pontos`);
  for (const roleId of remove.filter(usable)) await member.roles.remove(roleId, `Recompensa: saldo caiu para ${points} pontos`);
}

// Dois mutes ao mesmo tempo num servidor sem cargo de mute criavam DOIS cargos "Kronix Mute".
// Quem chega enquanto o cargo está sendo criado espera a mesma criação.
const muteRoleCreations = new Map();
function ensureMuteRole(guild, reason) {
  if (muteRoleCreations.has(guild.id)) return muteRoleCreations.get(guild.id);
  const creation = ensureMuteRoleNow(guild, reason)
    .finally(() => muteRoleCreations.delete(guild.id));
  muteRoleCreations.set(guild.id, creation);
  return creation;
}

async function ensureMuteRoleNow(guild, reason) {
  const settings = getSettings(guild.id);
  if (settings.mute_role_id) {
    const existingRole = guild.roles.cache.get(settings.mute_role_id) || await guild.roles.fetch(settings.mute_role_id).catch(() => null);
    if (existingRole) return existingRole;
    updateSettings(guild.id, { mute_role_id: null });
  }

  const existingRole = guild.roles.cache.find((role) => role.name === 'Kronix Mute');
  if (existingRole) {
    updateSettings(guild.id, { mute_role_id: existingRole.id });
    return existingRole;
  }

  const createdRole = await guild.roles.create({ name: 'Kronix Mute', reason: reason || 'Mute temporario do Kronix' });
  updateSettings(guild.id, { mute_role_id: createdRole.id });
  await applyMuteRolePermissions(guild, createdRole, reason || 'Configuracao do cargo de mute');
  return createdRole;
}

const MUTE_DENIED = [PermissionFlagsBits.SendMessages, PermissionFlagsBits.AddReactions];

async function applyMuteRolePermissions(guild, role, reason) {
  // Só edita os canais em que o bloqueio ainda não existe. Antes, toda inicialização enviava uma
  // requisição por canal de texto, o que enchia a fila do Discord e deixava o bot lento ao voltar.
  const textChannels = guild.channels.cache.filter((channel) => channel.isTextBased() && channel.permissionOverwrites
    && !channel.permissionOverwrites.cache.get(role.id)?.deny?.has(MUTE_DENIED));
  for (const channel of textChannels.values()) {
    try {
      await channel.permissionOverwrites.edit(role, { SendMessages: false, AddReactions: false }, { reason });
    } catch (error) {
      logError('mute-overwrite', error, `guild=${guild.id} channel=${channel.id}`);
    }
  }
}

function scheduleFixedRankingRefresh(guild) {
  const previousTimer = rankingRefreshTimers.get(guild.id);
  if (previousTimer) clearTimeout(previousTimer);
  const timer = setTimeout(() => {
    rankingRefreshTimers.delete(guild.id);
    runRankingOperation(guild, () => refreshFixedRanking(guild)).catch((error) => logError('ranking-refresh', error, `guild=${guild.id}`));
  }, 500);
  rankingRefreshTimers.set(guild.id, timer);
}

const rankingOperations = new Map();

function runRankingOperation(guild, operation) {
  const previous = rankingOperations.get(guild.id) || Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  rankingOperations.set(guild.id, current);
  return current.finally(() => {
    if (rankingOperations.get(guild.id) === current) rankingOperations.delete(guild.id);
  });
}

function configurationLog(guildId, title, description, fields = []) {
  return layoutEmbed(guildId, {
    setTitle: `⚙️ ${title}`,
    setDescription: description,
    addFields: fields,
  }, 'configuracao');
}

async function refreshFixedRanking(guild) {
  const settings = getSettings(guild.id);
  if (!settings.ranking_fixed || !settings.ranking_channel_id) return;
  const channel = await guild.channels.fetch(settings.ranking_channel_id).catch(() => null);
  if (!channel?.isTextBased()) return;

  if (!settings.ranking_message_id) {
    const created = await channel.send({ embeds: [await fixedRankingEmbed({ guildId: guild.id, guild, user: client.user })], components: [rankingButtons(0, 1, true)] }).catch(() => null);
    if (created) updateSettings(guild.id, { ranking_message_id: created.id });
    return;
  }

  const message = await channel.messages.fetch(settings.ranking_message_id).catch(() => null);
  if (!message) {
    const created = await channel.send({ embeds: [await fixedRankingEmbed({ guildId: guild.id, guild, user: client.user })], components: [rankingButtons(0, 1, true)] }).catch(() => null);
    if (created) updateSettings(guild.id, { ranking_message_id: created.id });
    return;
  }

  const fakeInteraction = { guildId: guild.id, guild, user: client.user };
  await message.edit({ embeds: [await fixedRankingEmbed(fakeInteraction)], components: [rankingButtons(0, 1, true)] }).catch(() => null);
}

async function recoverFixedRankingNow(guild) {
  const settings = getSettings(guild.id);
  if (!settings.ranking_fixed || !settings.ranking_channel_id) return false;
  const channel = await guild.channels.fetch(settings.ranking_channel_id).catch(() => null);
  if (!channel?.isTextBased()) {
    clearRankingFixed(guild.id);
    return false;
  }

  const existingMessageId = settings.ranking_message_id;
  if (existingMessageId) {
    const message = await channel.messages.fetch(existingMessageId).catch(() => null);
    if (message) {
      const payload = { embeds: [await fixedRankingEmbed({ guildId: guild.id, guild, user: client.user })], components: [rankingButtons(0, 1, true)] };
      await message.edit(payload).catch(() => null);
      return true;
    }
  }

  const created = await channel.send({ embeds: [await fixedRankingEmbed({ guildId: guild.id, guild, user: client.user })], components: [rankingButtons(0, 1, true)] }).catch(() => null);
  if (created) {
    updateSettings(guild.id, { ranking_message_id: created.id });
    return true;
  }
  return false;
}

function recoverFixedRanking(guild) {
  return runRankingOperation(guild, () => recoverFixedRankingNow(guild));
}

async function replyError(interaction, content) {
  const response = { ...responsePayload(interaction.guildId, '⚠️ Operacao nao concluida', content, '#e74c3c'), flags: MessageFlags.Ephemeral };
  if (interaction.deferred) return interaction.editReply(response);
  if (interaction.replied) return interaction.followUp(response);
  return interaction.reply(response);
}

async function requireController(interaction) {
  const settings = getSettings(interaction.guildId);
  const member = interaction.member?.roles?.cache
    ? interaction.member
    : await interaction.guild.members.fetch(interaction.user.id).catch(() => interaction.member);
  if (!canControlBot(member, settings, interaction.guild)) {
    logInfo('autorizacao', `Negado: user=${interaction.user.id} guild=${interaction.guildId} cargos=${member?.roles?.cache ? [...member.roles.cache.keys()].join(',') : 'indisponiveis'}`);
    await replyError(interaction, 'Voce nao possui um dos cargos de controle configurados.');
    return null;
  }
  return settings;
}

async function requirePointsManager(interaction) {
  const settings = getSettings(interaction.guildId);
  const member = interaction.member?.roles?.cache
    ? interaction.member
    : await interaction.guild.members.fetch(interaction.user.id).catch(() => interaction.member);
  if (!canManagePoints(member, settings, interaction.guild)) {
    logInfo('autorizacao-pontos', `Negado: user=${interaction.user.id} guild=${interaction.guildId}`);
    await replyError(interaction, 'Voce nao possui cargo de controle geral nem cargo de controle do sistema de pontos.');
    return null;
  }
  return settings;
}

async function requireModerator(interaction) {
  const settings = getSettings(interaction.guildId);
  const member = interaction.member?.roles?.cache
    ? interaction.member
    : await interaction.guild.members.fetch(interaction.user.id).catch(() => interaction.member);
  if (!canModerate(member, settings, interaction.guild)) {
    logInfo('autorizacao-moderacao', `Negado: user=${interaction.user.id} guild=${interaction.guildId}`);
    await replyError(interaction, 'Voce nao possui cargo de controle ou cargo de moderacao configurado.');
    return null;
  }
  return settings;
}

function rankingDescription(guildId, rows, start = 0) {
  if (!rows.length) return 'Nenhum usuario possui pontos ainda.';
  return rows.map((row, index) => `${start + index + 1}. <@${row.user_id}> - **${row.points} ponto(s)**`).join('\n');
}

const POINT_PERIODS = {
  geral: 'Geral',
  semana: 'Esta semana',
  mes: 'Este mês',
};

// Início da semana (segunda) ou do mês no fuso de São Paulo, em ms.
function pointPeriodStart(period, now = Date.now()) {
  const { start } = reportBounds(period === 'semana' ? 'week' : 'month', now);
  const [year, month, day] = start.split('-').map(Number);
  // Meio-dia do dia anterior → a próxima meia-noite local é o início do período.
  return nextLocalMidnight(Date.UTC(year, month - 1, day - 1, 15));
}

function activePointsRanking(guild, period = 'geral') {
  const rows = period === 'semana' || period === 'mes'
    ? getPeriodRanking(guild.id, pointPeriodStart(period))
    : getRanking(guild.id, countUsers(guild.id));
  // Todo membro com pontos aparece, inclusive quem tem cargo de controle (o painel /config
  // permite dar pontos a eles). Só ficam de fora quem saiu do servidor.
  return rows.filter((row) => guild.members.cache.has(row.user_id));
}

// Pontos somados por grupo BP (cada pessoa conta no grupo atual dela).
function pointsByGroupEmbed(guild, period = 'geral') {
  const groups = new Map();
  for (const row of activePointsRanking(guild, period)) {
    const member = guild.members.cache.get(row.user_id);
    const group = member && pointSystem.getMemberGroup(member);
    if (!group) continue;
    if (!groups.has(group.id)) groups.set(group.id, { group, total: 0, members: [] });
    const entry = groups.get(group.id);
    entry.total += row.points;
    entry.members.push(row);
  }
  const sorted = [...groups.values()].sort((a, b) => b.total - a.total);
  const medal = (index) => ['🥇', '🥈', '🥉'][index] || `${index + 1}.`;
  const fields = sorted.slice(0, 20).map(({ group, total, members }, index) => ({
    name: `${medal(index)} ${group.emoji || '👥'} ${group.name} · ${total} pts`.slice(0, 256),
    value: members.slice(0, 3).map((row, position) => `${medal(position)} <@${row.user_id}> — ${row.points} pts`).join('\n') || '—',
  }));
  return layoutEmbed(guild.id, {
    setTitle: `🏆 Pontos por grupo${period === 'geral' ? '' : ` — ${POINT_PERIODS[period]}`}`,
    setDescription: sorted.length
      ? 'Soma dos pontos dos membros de cada grupo do BP.'
      : 'Nenhum membro com pontos está em um grupo do BP.',
    addFields: fields,
  }, 'ranking');
}

async function rankingEmbed(interaction, page = 0, pageSize = 20, period = 'geral', ranking = activePointsRanking(interaction.guild, period)) {
  const rows = ranking.slice(page * pageSize, (page + 1) * pageSize);
  const total = ranking.length;
  const periodNote = period === 'geral'
    ? ''
    : `\n\n_Pontos ganhos ${period === 'semana' ? 'desde segunda-feira' : 'desde o dia 1º'} (saldo líquido)._`;
  return layoutEmbed(interaction.guildId, {
    setTitle: `🏆 Ranking de Pontos${period === 'geral' ? '' : ` — ${POINT_PERIODS[period]}`}`,
    setDescription: `${rankingDescription(interaction.guildId, rows, page * pageSize)}${periodNote}`,
    addFields: [{ name: 'Pagina', value: `${page + 1}/${Math.max(1, Math.ceil(total / pageSize))}`, inline: true }],
  }, 'ranking');
}

async function fixedRankingEmbed(interaction) {
  const ranking = activePointsRanking(interaction.guild);
  const topUsers = ranking.slice(0, 10);
  const totalUsers = ranking.length;
  const topThree = topUsers.slice(0, 3);
  const nextUsers = topUsers.slice(3, 10);
  const settings = getSettings(interaction.guildId);
  const podium = topThree.length
    ? topThree.map((row, index) => ({
      name: ['🥇 Primeiro Lugar', '🥈 Segundo Lugar', '🥉 Terceiro Lugar'][index],
      value: `<@${row.user_id}>\n**${row.points} pts**`,
      inline: true,
    }))
    : [{ name: 'Ranking vazio', value: 'Nenhum usuario possui pontos ainda.' }];
  const next = nextUsers.length
    ? nextUsers.map((row, index) => `${index + 4}º <@${row.user_id}> - **${row.points} pts**`).join('\n')
    : 'Nenhum outro usuario pontuado.';
  return layoutEmbed(interaction.guildId, {
    setTitle: '🏆 Ranking de Pontos',
    setDescription: settings.ranking_description || 'Aqui estao os melhores do servidor no momento!',
    addFields: [
      ...podium,
      { name: '📊 Proximos colocados', value: next },
      { name: 'Resumo', value: `Mostrando ${Math.min(10, totalUsers)} de ${totalUsers} membro(s) com pontos.`, inline: false },
    ],
  }, 'ranking');
}

function rankingButtons(page, totalPages, fixed = false, period = 'geral') {
  const buttons = [
    new ButtonBuilder().setCustomId(fixed ? 'fixed-my-rank' : 'my-rank').setLabel('Meu Rank').setStyle(ButtonStyle.Primary),
    ...(fixed ? [
      new ButtonBuilder().setCustomId('full-ranking').setLabel('Ranking Completo').setStyle(ButtonStyle.Secondary),
    ] : []),
  ];
  if (totalPages > 1) {
    buttons.push(
      new ButtonBuilder().setCustomId(`ranking-page:${Math.max(0, page - 1)}:${period}`).setLabel('Anterior').setStyle(ButtonStyle.Secondary).setDisabled(page <= 0),
      new ButtonBuilder().setCustomId(`ranking-page:${Math.min(totalPages - 1, page + 1)}:${period}`).setLabel('Proxima').setStyle(ButtonStyle.Secondary).setDisabled(page >= totalPages - 1),
    );
  }
  return new ActionRowBuilder().addComponents(buttons);
}

function verificationEmbed(guildId) {
  const settings = getSettings(guildId);
  return layoutEmbed(guildId, {
    setTitle: '✅ Verificação do servidor',
    setDescription: 'Clique no botão abaixo, escolha o nome que deseja usar no servidor e confirme sua verificação.',
    addFields: [
      { name: 'O que acontece?', value: `Você receberá o cargo <@&${settings.verification_role_id}> e ficará com o formato **${settings.verification_tag} SeuNome**.`, inline: false },
    ],
  }, 'verificacao');
}

function verificationButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('verification-open').setLabel('Verificar agora').setStyle(ButtonStyle.Success),
  );
}

function verificationModal() {
  const nameInput = new TextInputBuilder()
    .setCustomId('verification-name')
    .setLabel('Nome que voce quer usar')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('Exemplo: Diana')
    .setMinLength(2)
    .setMaxLength(24)
    .setRequired(true);
  return new ModalBuilder()
    .setCustomId('verification-modal')
    .setTitle('Verificacao do servidor')
    .addComponents(new ActionRowBuilder().addComponents(nameInput));
}

function cleanVerificationName(value) {
  return value.replace(/[\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
}

function verificationNickname(tag, name) {
  return `${tag} ${name}`.trim().slice(0, 32);
}

async function handleVerificationSubmit(interaction) {
  // Dar cargo + trocar apelido + log podem passar de 3 s com o Discord lento: confirma antes.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const settings = getSettings(interaction.guildId);
  if (!settings.verification_role_id) return replyError(interaction, 'A verificacao ainda nao foi configurada pelos administradores.');

  const role = interaction.guild.roles.cache.get(settings.verification_role_id)
    || await interaction.guild.roles.fetch(settings.verification_role_id).catch(() => null);
  if (!role) return replyError(interaction, 'O cargo de verificado nao existe mais. Avise um administrador.');
  if (role.position >= interaction.guild.members.me.roles.highest.position) return replyError(interaction, 'O cargo de verificado precisa ficar abaixo do cargo do bot.');
  if (!interaction.guild.members.me.permissions.has(PermissionFlagsBits.ManageRoles)) return replyError(interaction, 'O bot precisa da permissao de gerenciar cargos.');

  const name = cleanVerificationName(interaction.fields.getTextInputValue('verification-name'));
  if (name.length < 2) return replyError(interaction, 'Informe um nome com pelo menos 2 caracteres.');

  const member = interaction.member;
  if (member.user.bot) return replyError(interaction, 'Contas de bot nao podem concluir a verificacao.');
  if (member.roles.highest.position >= interaction.guild.members.me.roles.highest.position) {
    return replyError(interaction, 'O bot nao pode alterar o seu cargo por causa da hierarquia do servidor.');
  }

  if (!getVerificationMember(interaction.guildId, member.id)) {
    saveVerificationMember(interaction.guildId, member.id, member.nickname);
  }
  await member.roles.add(role, 'Membro concluiu a verificacao');

  const nickname = verificationNickname(settings.verification_tag || '<SKBR>', name);
  let nicknameUpdated = true;
  if (interaction.guild.members.me.permissions.has(PermissionFlagsBits.ManageNicknames)) {
    await member.setNickname(nickname, 'Nome escolhido na verificacao').catch(() => { nicknameUpdated = false; });
  } else {
    nicknameUpdated = false;
  }

  queueLog(interaction.guild, layoutEmbed(interaction.guildId, {
    setTitle: 'Membro verificado',
    setDescription: `${member} concluiu a verificacao do servidor.`,
    addFields: [
      { name: 'Nome escolhido', value: name, inline: true },
      { name: 'Cargo', value: `<@&${role.id}>`, inline: true },
      { name: 'Tag aplicada', value: nicknameUpdated ? settings.verification_tag : 'Nao aplicada', inline: true },
    ],
  }, 'verificacao'));

  return interaction.editReply(responsePayload(
    interaction.guildId,
    nicknameUpdated ? '✅ Verificacao concluida' : '✅ Cargo aplicado',
    nicknameUpdated ? `Seu nome agora aparece como **${nickname}**.` : 'O cargo foi aplicado, mas o bot nao conseguiu alterar seu apelido.',
    '#2ecc71',
    [],
    true,
    'verificacao',
  ));
}

async function publishVerificationPanel(guild, channel, previousSettings = getSettings(guild.id)) {
  const settings = getSettings(guild.id);
  if (!settings.verification_role_id) throw new Error('Configure primeiro o cargo de verificação.');
  if (!canSendEmbed(channel, guild)) throw new Error('O bot precisa de Ver canal, Enviar mensagens e Incorporar links nesse canal.');
  const oldChannel = previousSettings.verification_channel_id
    ? await guild.channels.fetch(previousSettings.verification_channel_id).catch(() => null)
    : null;
  const oldMessage = oldChannel?.isTextBased() && previousSettings.verification_message_id
    ? await oldChannel.messages.fetch(previousSettings.verification_message_id).catch(() => null)
    : null;
  const payload = { embeds: [verificationEmbed(guild.id)], components: [verificationButtons()] };
  const canEditOldMessage = oldMessage && oldChannel.id === channel.id && oldMessage.author?.id === client.user.id;
  const message = canEditOldMessage ? await oldMessage.edit(payload) : await channel.send(payload);
  if (oldMessage && !canEditOldMessage) await oldMessage.delete().catch(() => null);
  updateSettings(guild.id, { verification_channel_id: channel.id, verification_message_id: message.id });
  return message;
}

async function unverifyMember(guild, member, actor) {
  const verification = getVerificationMember(guild.id, member.id);
  if (!verification) throw new Error('Esse membro nao possui uma verificacao registrada.');
  const settings = getSettings(guild.id);
  const role = settings.verification_role_id
    ? guild.roles.cache.get(settings.verification_role_id)
      || await guild.roles.fetch(settings.verification_role_id).catch(() => null)
    : null;
  if (role && member.roles.cache.has(role.id)) await member.roles.remove(role, 'Membro desverificado');
  if (guild.members.me.permissions.has(PermissionFlagsBits.ManageNicknames)) {
    await member.setNickname(verification.original_nickname || null, 'Restauracao apos desverificacao')
      .catch((error) => logError('desverificacao-nickname', error, `guild=${guild.id} user=${member.id}`));
  }
  removeVerificationMember(guild.id, member.id);
  await sendLog(guild, configurationLog(guild.id, 'Membro desverificado', `${actor} removeu a verificacao de ${member}.`, [
    { name: 'Membro', value: `${member}`, inline: true },
    { name: 'Responsavel', value: `${actor}`, inline: true },
  ]));
}

async function recoverVerificationPanel(guild) {
  const settings = getSettings(guild.id);
  if (!settings.verification_role_id || !settings.verification_channel_id) return;
  const channel = await guild.channels.fetch(settings.verification_channel_id).catch(() => null);
  if (!channel?.isTextBased()) return;
  const message = settings.verification_message_id
    ? await channel.messages.fetch(settings.verification_message_id).catch(() => null)
    : null;
  const payload = { embeds: [verificationEmbed(guild.id)], components: [verificationButtons()] };
  if (message) {
    await message.edit(payload).catch(() => null);
    return;
  }
  const created = await channel.send(payload).catch(() => null);
  if (created) updateSettings(guild.id, { verification_message_id: created.id });
}

async function handleCommand(interaction) {
  const settings = getSettings(interaction.guildId);
  const { commandName } = interaction;

  if (commandName === 'ajuda') {
    return interaction.reply(helpPayload(interaction.guildId));
  }
  if (commandName === 'diagnostico') {
    if (!await requireController(interaction)) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const results = await runSystemDiagnostics({
      guild: interaction.guild,
      client,
      database,
      pointSystem,
      handledCommandNames: HANDLED_COMMAND_NAMES,
      logError: (error, context) => logError(context, error),
    });
    const counts = results.reduce((totals, result) => {
      totals[result.level] = (totals[result.level] || 0) + 1;
      return totals;
    }, {});
    const icon = { ok: '✅', info: 'ℹ️', warn: '⚠️', error: '❌' };
    const entries = results.map((result) => `${icon[result.level]} **${result.label}:** ${result.detail}`);
    const fullReport = entries.join('\n');
    const report = fullReport.length > 3800
      ? `${fullReport.slice(0, 3700)}\n\n… Relatório reduzido por limite de tamanho; consulte os logs para falhas técnicas.`
      : fullReport;
    const hasErrors = Boolean(counts.error);
    const hasWarnings = Boolean(counts.warn);
    const color = hasErrors ? '#e74c3c' : hasWarnings ? '#f1c40f' : '#2ecc71';
    const title = hasErrors ? 'Diagnóstico: problemas encontrados'
      : hasWarnings ? 'Diagnóstico: atenção necessária'
        : 'Diagnóstico: sem problemas encontrados';
    return interaction.editReply(responsePayload(interaction.guildId, `🩺 ${title}`,
      `${report}\n\n**Resumo:** ${counts.ok || 0} OK · ${counts.info || 0} informativo(s) · ${counts.warn || 0} aviso(s) · ${counts.error || 0} erro(s).`,
      color, [], false, 'configuracao'));
  }
  if (commandName === 'meus-pontos') {
    const user = getUser(interaction.guildId, interaction.user.id);
    return interaction.reply(responsePayload(interaction.guildId, '🏅 Meus pontos', `Voce possui **${user.points} ponto(s)**.`, '#f1c40f', [], true));
  }
  if (commandName === 'ranking') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const period = POINT_PERIODS[interaction.options.getString('periodo')] ? interaction.options.getString('periodo') : 'geral';
    if (interaction.options.getBoolean?.('grupos')) {
      return interaction.editReply({ embeds: [pointsByGroupEmbed(interaction.guild, period)] });
    }
    const ranking = activePointsRanking(interaction.guild, period);
    const totalPages = Math.max(1, Math.ceil(ranking.length / 20));
    return interaction.editReply({ embeds: [await rankingEmbed(interaction, 0, 20, period, ranking)], components: [rankingButtons(0, totalPages, false, period)] });
  }
  if (commandName === 'historico-pontos') {
    const target = interaction.options.getUser('usuario') || interaction.user;
    if (target.id !== interaction.user.id && !canManagePoints(interaction.member, settings, interaction.guild)) {
      return replyError(interaction, 'Somente cargos de controle (geral ou de pontos) podem ver o historico de outros membros.');
    }
    const history = getPointsHistory(interaction.guildId, target.id, 15);
    const lines = history.map((entry) => {
      const sign = entry.delta > 0 ? '+' : '−';
      const actor = entry.actor_id ? ` por <@${entry.actor_id}>` : '';
      return `<t:${Math.floor(entry.created_at / 1000)}:d> **${sign}${Math.abs(entry.delta)}** (${entry.points_before} → ${entry.points_after}) · ${entry.source}${actor}`;
    });
    return interaction.reply(responsePayload(interaction.guildId, `📜 Historico de pontos — ${target.username}`,
      lines.join('\n') || 'Nenhuma alteracao registrada. O historico comeca a partir desta atualizacao do bot.',
      '#3498db', [], true, 'pontos'));
  }
  if (commandName === 'configverificacao') {
    if (!isOwnerLevel(interaction.member, interaction.guild.members.me)) return replyError(interaction, 'Voce precisa ser administrador.');
    const role = interaction.options.getRole('cargo');
    const tag = interaction.options.getString('tag').replace(/[\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!tag) return replyError(interaction, 'A tag nao pode ficar vazia.');
    if (role.managed || role.position >= interaction.guild.members.me.roles.highest.position) return replyError(interaction, 'Escolha um cargo comum que esteja abaixo do cargo do bot.');
    if (!interaction.guild.members.me.permissions.has(PermissionFlagsBits.ManageRoles)) return replyError(interaction, 'O bot precisa da permissao de gerenciar cargos.');
    updateSettings(interaction.guildId, { verification_role_id: role.id, verification_tag: tag });
    queueLog(interaction.guild, configurationLog(interaction.guildId, 'Verificacao configurada', `${interaction.user} configurou o sistema de verificacao.`, [
      { name: 'Cargo', value: `<@&${role.id}>`, inline: true },
      { name: 'Tag', value: tag, inline: true },
      { name: 'Responsavel', value: `${interaction.user}`, inline: true },
    ]));
    return interaction.reply(responsePayload(interaction.guildId, '✅ Verificacao configurada', `Cargo: <@&${role.id}>\nTag: **${tag}**`, '#2ecc71', [], true, 'verificacao'));
  }
  if (commandName === 'desverificar') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const authorized = await requireModerator(interaction);
    if (!authorized) return;
    const member = interaction.options.getMember('usuario');
    if (!member) return replyError(interaction, 'Esse usuario nao esta mais no servidor.');
    try {
      await unverifyMember(interaction.guild, member, interaction.user);
    } catch (error) {
      return replyError(interaction, error.message);
    }
    return interaction.editReply(responsePayload(interaction.guildId, '✅ Membro desverificado', 'O cargo foi removido e o nome anterior foi restaurado.', '#2ecc71', [], false, 'verificacao'));
  }
  if (commandName === 'painelverificacao') {
    if (!isOwnerLevel(interaction.member, interaction.guild.members.me)) return replyError(interaction, 'Voce precisa ser administrador.');
    if (!settings.verification_role_id) return replyError(interaction, 'Configure primeiro o cargo com /config.');
    const channel = interaction.options.getChannel('canal');
    if (!canSendEmbed(channel, interaction.guild)) return replyError(interaction, 'O bot precisa de Ver canal, Enviar mensagens e Incorporar links nesse canal.');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await publishVerificationPanel(interaction.guild, channel);
    return interaction.editReply(responsePayload(interaction.guildId, '✅ Painel publicado', `O painel de verificacao esta em <#${channel.id}>.`, '#2ecc71', [], true, 'verificacao'));
  }
  if (commandName === 'setcargos') {
    if (!isOwnerLevel(interaction.member, interaction.guild.members.me)) return replyError(interaction, 'Voce precisa ser administrador.');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const roleIds = ['cargo1', 'cargo2', 'cargo3']
      .map((name) => interaction.options.getRole(name)?.id)
      .filter(Boolean);
    if (roleIds.length < 1 || new Set(roleIds).size !== roleIds.length) return replyError(interaction, 'Informe pelo menos um cargo e use cargos diferentes.');
    const botHighest = interaction.guild.members.me.roles.highest;
    if (roleIds.some((roleId) => interaction.guild.roles.cache.get(roleId).position >= botHighest.position)) return replyError(interaction, 'Os cargos de controle precisam estar abaixo do cargo do bot.');
    updateSettings(interaction.guildId, { admin_role_1: roleIds[0] || null, admin_role_2: roleIds[1] || null, admin_role_3: roleIds[2] || null });
    // O cache de membros já é mantido pelo intent GuildMembers; o ranking passa a esconder
    // quem tem cargo de controle (os pontos não são apagados).
    scheduleFixedRankingRefresh(interaction.guild);
    const roleFields = roleIds.map((roleId, index) => ({ name: `Cargo ${index + 1}`, value: `<@&${roleId}>`, inline: true }));
    await sendLog(interaction.guild, configurationLog(interaction.guildId, 'Cargos de controle configurados', `${interaction.user} definiu ${roleIds.length} cargo(s) que podem controlar o bot.`, [
      ...roleFields,
      { name: 'Responsavel', value: `${interaction.user}`, inline: true },
    ]));
    return interaction.editReply(responsePayload(interaction.guildId, '✅ Cargos configurados', `${roleIds.length} cargo(s) de controle foram configurados.`, '#2ecc71', [], true));
  }
  if (commandName === 'removecargo') {
    if (!isOwnerLevel(interaction.member, interaction.guild.members.me)) return replyError(interaction, 'Voce precisa ser administrador.');
    const option = interaction.options.getString('opcao');
    const values = option === 'todos' ? { admin_role_1: null, admin_role_2: null, admin_role_3: null } : { [`admin_role_${option}`]: null };
    updateSettings(interaction.guildId, values);
    queueLog(interaction.guild, configurationLog(interaction.guildId, 'Cargo de controle removido', `${interaction.user} removeu cargo(s) de controle do bot.`, [
      { name: 'Opcao', value: option === 'todos' ? 'Todos os cargos' : `Cargo ${option}`, inline: true },
      { name: 'Responsavel', value: `${interaction.user}`, inline: true },
    ]));
    return interaction.reply(responsePayload(interaction.guildId, '✅ Cargo(s) removido(s)', 'Os cargos selecionados deixaram de controlar o bot.', '#2ecc71', [], true));
  }
  if (commandName === 'setlogs') {
    const authorized = await requireController(interaction);
    if (!authorized) return;
    const channel = interaction.options.getChannel('canal');
    if (!canSendEmbed(channel, interaction.guild)) return replyError(interaction, 'O bot precisa de Ver canal, Enviar mensagens e Incorporar links nesse canal.');
    const key = 'logs_channel_id';
    const oldChannel = authorized[key];
    if (oldChannel && oldChannel !== channel.id) {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`confirm-config:${key}:${channel.id}`).setLabel('Confirmar troca').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('cancel-config').setLabel('Cancelar').setStyle(ButtonStyle.Secondary),
      );
      return interaction.reply({ ...responsePayload(interaction.guildId, '🔁 Confirmar troca de canal', `Ja existe um canal configurado. Deseja trocar para <#${channel.id}>?`, '#f1c40f'), components: [row], flags: MessageFlags.Ephemeral });
    }
    updateSettings(interaction.guildId, { [key]: channel.id });
    queueLog(interaction.guild, configurationLog(interaction.guildId, 'Canal de logs configurado', `${interaction.user} atualizou o canal unico de logs.`, [
      { name: 'Canal anterior', value: oldChannel ? `<#${oldChannel}>` : 'Nenhum', inline: true },
      { name: 'Novo canal', value: `<#${channel.id}>`, inline: true },
      { name: 'Responsavel', value: `${interaction.user}`, inline: true },
    ]));
    return interaction.reply(responsePayload(interaction.guildId, '⚙️ Canal de logs configurado', `O canal unico de logs agora e <#${channel.id}>.`, '#3498db', [
      { name: 'Responsavel', value: `${interaction.user}`, inline: true },
      { name: 'Canal', value: `<#${channel.id}>`, inline: true },
    ], true));
  }
  if (commandName === 'setlayout') {
    const authorized = await requireController(interaction);
    if (!authorized) return;
    const color = interaction.options.getString('cor');
    const category = interaction.options.getString('categoria') || 'geral';
    const prefix = interaction.options.getString('prefixo');
    const footer = interaction.options.getString('rodape');
    if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) return replyError(interaction, 'A cor precisa estar no formato hexadecimal, por exemplo #f1c40f.');
    const prefixKey = category === 'geral' ? 'embed_title_prefix' : `embed_prefix_${category}`;
    updateSettings(interaction.guildId, { embed_color: color || undefined, [prefixKey]: prefix ?? undefined, embed_footer: footer ?? undefined });
    queueLog(interaction.guild, configurationLog(interaction.guildId, 'Layout atualizado', `${interaction.user} personalizou o layout deste servidor.`, [
      { name: 'Cor', value: color || 'Sem alteracao', inline: true },
      { name: 'Categoria', value: category, inline: true },
      { name: 'Prefixo', value: prefix || 'Sem alteracao', inline: true },
      { name: 'Rodape', value: footer || 'Sem alteracao', inline: true },
      { name: 'Responsavel', value: `${interaction.user}`, inline: true },
    ]));
    return interaction.reply(responsePayload(interaction.guildId, '🎨 Layout atualizado', 'O visual das mensagens foi atualizado somente neste servidor.', '#9b59b6', [
      { name: 'Cor', value: color || 'Mantida', inline: true },
      { name: 'Categoria', value: category, inline: true },
      { name: 'Prefixo', value: prefix || 'Mantido', inline: true },
      { name: 'Rodape', value: footer || 'Mantido', inline: true },
    ], true, 'configuracao'));
  }
  if (['addpontos', 'removepontos', 'addpontosvoz'].includes(commandName)) return handlePoints(interaction, settings);
  if (commandName === 'fixaranking') return handleFixedRanking(interaction);
  if (commandName === 'mute') return handleMute(interaction);
  if (commandName === 'desmute') return handleUnmute(interaction);
  return replyError(interaction, `O comando /${commandName} ainda não possui uma ação disponível. Avise um administrador para sincronizar os comandos.`);
}

function changePointsForMembers(guildId, members, amount, operation, { allowControlRecipients = false, actorId = null, source = 'comando' } = {}) {
  const settings = getSettings(guildId);
  const eligible = [];
  const skipped = [];
  for (const member of members) {
    if (member.user.bot) {
      skipped.push({ member, reason: 'conta de bot' });
    } else if (!allowControlRecipients && memberIsAdmin(member, settings)) {
      skipped.push({ member, reason: 'cargo de controle' });
    } else {
      eligible.push(member);
    }
  }
  const changes = [];
  // Um lote por operação: o botão "Desfazer" do log reverte o lote inteiro.
  const batchId = randomUUID().slice(0, 18);
  const apply = database.transaction(() => {
    for (const member of eligible) {
      const result = changePoints(guildId, member.id, operation === 'remove' ? -amount : amount, { actorId, source, batchId });
      changes.push({ member, ...result });
    }
  });
  apply();
  const guild = client.guilds.cache.get(guildId);
  if (guild) queueRewardSync(guild, eligible.map((member) => member.id));
  return { recipients: eligible, skipped, changes, batchId };
}

async function handlePoints(interaction, settings) {
  const deferred = interaction.commandName === 'addpontosvoz';
  if (deferred) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!canManagePoints(interaction.member, settings, interaction.guild)) return replyError(interaction, 'Voce nao possui cargo de controle geral nem cargo de controle do sistema de pontos.');
  const amount = interaction.options.getInteger('quantidade');
  let recipients;
  let skipped = [];
  let changes = [];
  let batchId = null;
  if (interaction.commandName === 'addpontosvoz') {
    const channel = interaction.options.getChannel('canal');
    const result = changePointsForMembers(interaction.guildId, [...channel.members.values()], amount, 'add',
      { actorId: interaction.user.id, source: `/addpontosvoz #${channel.name}` });
    recipients = result.recipients;
    skipped = result.skipped;
    batchId = result.batchId;
  } else {
    const member = interaction.options.getMember('usuario');
    if (!member) return replyError(interaction, 'Esse usuario nao esta mais no servidor.');
    if (member.user.bot || memberIsAdmin(member, settings)) return replyError(interaction, 'Administradores e bots nao recebem pontos.');
    const result = changePointsForMembers(interaction.guildId, [member], amount,
      interaction.commandName === 'removepontos' ? 'remove' : 'add',
      { actorId: interaction.user.id, source: `/${interaction.commandName}` });
    recipients = result.recipients;
    changes = result.changes;
    batchId = result.batchId;
  }
  // Na remoção o saldo nunca fica negativo, então o valor real pode ser menor que o pedido.
  const actualRemoved = interaction.commandName === 'removepontos' && changes[0]
    ? Math.abs(changes[0].changed)
    : null;
  const amountText = actualRemoved !== null && actualRemoved !== amount
    ? `**${actualRemoved} ponto(s)** (pedido: ${amount}; o saldo era ${changes[0].before})`
    : `**${amount} ponto(s)**`;
  const title = recipients.length === 0
    ? 'Nenhum ponto alterado'
    : interaction.commandName === 'removepontos' ? 'Pontos removidos' : 'Pontos adicionados';
  const recipientMentions = recipients.map((member) => member.toString());
  let affectedUsers = recipientMentions.join(', ') || 'Nenhum usuario elegivel.';
  if (affectedUsers.length > 1024) {
    const visible = [];
    for (const mention of recipientMentions) {
      const omitted = recipientMentions.length - visible.length - 1;
      const suffix = omitted > 0 ? `, ... e mais ${omitted}` : '';
      if (`${visible.length ? `${visible.join(', ')}, ` : ''}${mention}${suffix}`.length > 1024) break;
      visible.push(mention);
    }
    affectedUsers = `${visible.join(', ')}${visible.length < recipientMentions.length ? `, ... e mais ${recipientMentions.length - visible.length}` : ''}`;
  }
  const embed = layoutEmbed(interaction.guildId, {
    setTitle: title,
    setDescription: recipients.length
      ? `${interaction.user} alterou ${amountText} para ${recipients.length} usuario(s).`
      : `${interaction.user} tentou alterar pontos, mas nenhum membro era elegível.`,
    addFields: [
      { name: 'Quantidade por usuario', value: actualRemoved !== null ? `${actualRemoved}` : `${amount}`, inline: true },
      { name: 'Usuarios afetados', value: affectedUsers },
      ...(skipped.length ? [{
        name: 'Não alterados',
        value: skipped.map(({ member, reason }) => `${member} — ${reason}`).join('\n').slice(0, 1024),
      }] : []),
      { name: 'Responsavel', value: `${interaction.user}`, inline: true },
      { name: 'Canal do comando', value: `${interaction.channel}`, inline: true },
    ],
  }, 'pontos');
  // Responde primeiro: o Discord dá só 3 segundos para responder e o log pode demorar.
  const response = deferred
    ? await interaction.editReply({ embeds: [embed] })
    : await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  if (recipients.length) scheduleFixedRankingRefresh(interaction.guild);
  queueLog(interaction.guild, embed, recipients.length && batchId ? [undoPointsRow(batchId)] : []);
  return response;
}

async function handleFixedRanking(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const settings = await requirePointsManager(interaction);
  if (!settings) return;
  if (interaction.options.getString('remover') === 'sim') {
    const channel = settings.ranking_channel_id ? await interaction.guild.channels.fetch(settings.ranking_channel_id).catch(() => null) : null;
    const message = channel?.isTextBased() && settings.ranking_message_id
      ? await channel.messages.fetch(settings.ranking_message_id).catch(() => null)
      : null;
    await message?.delete().catch(() => null);
    clearRankingFixed(interaction.guildId);
    return interaction.editReply(responsePayload(interaction.guildId, '🗑️ Ranking removido', 'A mensagem fixa do ranking de pontos foi removida.', '#e74c3c', [], true, 'ranking'));
  }
  const channel = interaction.options.getChannel('canal');
  if (!channel || !channel.isTextBased()) return replyError(interaction, 'Informe um canal de texto em /fixaranking.');
  if (!canSendEmbed(channel, interaction.guild)) return replyError(interaction, 'O bot precisa de Ver canal, Enviar mensagens e Incorporar links nesse canal.');
  const description = interaction.options.getString('descricao');
  const oldChannel = settings.ranking_channel_id;
  if (oldChannel && settings.ranking_message_id) {
    const sameChannel = oldChannel === channel.id;
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`confirm-ranking:${channel.id}`).setLabel(sameChannel ? 'Recriar ranking' : 'Confirmar troca').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('cancel-config').setLabel('Cancelar').setStyle(ButtonStyle.Secondary),
    );
    const descriptionText = sameChannel
      ? 'Ja existe um ranking fixo neste canal. Deseja recriar a mensagem?'
      : `Ja existe um ranking fixo em <#${oldChannel}>. Trocar para <#${channel.id}>?`;
    return interaction.editReply({ ...responsePayload(interaction.guildId, sameChannel ? '🔄 Recriar ranking' : '🔁 Trocar ranking de canal', descriptionText, '#f1c40f'), components: [row] });
  }
  rankingPendingDescriptions.set(`${interaction.guildId}:${channel.id}`, description);
  return runRankingOperation(interaction.guild, () => publishFixedRanking(interaction, channel, oldChannel, description));
}

async function publishFixedRanking(interaction, channel, oldChannel, description) {
  const settings = getSettings(interaction.guildId);
  if (oldChannel && oldChannel !== channel.id && settings.ranking_message_id) {
    const previousChannel = await interaction.guild.channels.fetch(oldChannel).catch(() => null);
    const previousMessage = previousChannel?.isTextBased()
      ? await previousChannel.messages.fetch(settings.ranking_message_id).catch(() => null)
      : null;
    await previousMessage?.delete().catch(() => null);
  }
  updateSettings(interaction.guildId, { ranking_channel_id: channel.id, ranking_description: description || undefined });
  const message = oldChannel === channel.id && settings.ranking_message_id
    ? await channel.messages.fetch(settings.ranking_message_id).catch(() => null)
    : null;
  const embed = await fixedRankingEmbed(interaction);
  const payload = { embeds: [embed], components: [rankingButtons(0, 1, true)] };
  const editableMessage = message?.author?.id === client.user.id ? message : null;
  const result = editableMessage ? await editableMessage.edit(payload) : await channel.send(payload);
  if (message && !editableMessage) await message.delete().catch(() => null);
  updateSettings(interaction.guildId, { ranking_message_id: result.id, ranking_fixed: 1 });
  await sendLog(interaction.guild, configurationLog(interaction.guildId, 'Ranking fixo configurado', `${interaction.user} configurou o ranking fixo.`, [
    { name: 'Canal anterior', value: oldChannel ? `<#${oldChannel}>` : 'Nenhum', inline: true },
    { name: 'Novo canal', value: `<#${channel.id}>`, inline: true },
    { name: 'Mensagem fixa', value: `[${result.id}]`, inline: true },
  ]));
  const response = { ...responsePayload(interaction.guildId, '🏆 Ranking fixado', 'O ranking foi criado e esta pronto para atualizar automaticamente.', '#f1c40f'), flags: MessageFlags.Ephemeral };
  return interaction.editReply(response);
}

async function restoreGuildMutes(guild) {
  const settings = getSettings(guild.id);
  if (!guild || !guild.id) return;

  const muteRole = settings.mute_role_id
    ? guild.roles.cache.get(settings.mute_role_id) || await guild.roles.fetch(settings.mute_role_id).catch(() => null)
    : guild.roles.cache.find((role) => role.name === 'Kronix Mute');
  if (muteRole) await applyMuteRolePermissions(guild, muteRole, 'Inicializacao do bot');

  for (const mute of getGuildActiveMutes(guild.id)) {
    if (mute.expires_at <= Date.now()) continue;

    const member = guild.members.cache.get(mute.user_id) || await guild.members.fetch(mute.user_id).catch(() => null);
    if (!member) continue;

    const role = muteRole || await ensureMuteRole(guild, 'Mute temporario do Kronix');
    if (mute.mute_type === 'chat' || mute.mute_type === 'todos') {
      await member.roles.add(role).catch(() => null);
    }

    if (mute.mute_type === 'voz' || mute.mute_type === 'todos') {
      if (member.voice.channel) await member.voice.setMute(true, 'Mute temporario ativo').catch(() => null);
    }
  }
}

async function handleMute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const settings = await requireModerator(interaction);
  if (!settings) return;
  const member = interaction.options.getMember('usuario');
  if (!member) return replyError(interaction, 'Esse usuario nao esta mais no servidor.');
  const type = interaction.options.getString('tipo');
  const minutes = interaction.options.getInteger('minutos');
  const reason = interaction.options.getString('motivo');
  let expiresAt;
  try {
    ({ expiresAt } = await applyMuteMember(interaction.guild, member, type, minutes, reason, interaction.user));
  } catch (error) {
    return replyError(interaction, error.message);
  }
  return interaction.editReply({ ...responsePayload(interaction.guildId, '🔇 Mute aplicado', `${member} recebeu mute temporario.`, '#e67e22', [
    { name: 'Tipo', value: type, inline: true },
    { name: 'Duracao', value: `${minutes} minuto(s)`, inline: true },
    { name: 'Expira em', value: `<t:${Math.floor(expiresAt / 1000)}:F>`, inline: true },
    { name: 'Motivo', value: reason },
  ]) });
}

async function applyMuteMember(guild, member, type, minutes, reason, actor) {
  const guildId = guild.id;
  const appliedAt = Date.now();
  const expiresAt = appliedAt + minutes * 60_000;
  if ((type === 'chat' || type === 'todos')
    && !guild.members.me.permissions.has(PermissionFlagsBits.ManageRoles)) {
    throw new Error('O bot precisa da permissão de gerenciar cargos para aplicar mute temporario.');
  }
  if ((type === 'voz' || type === 'todos') && !guild.members.me.permissions.has(PermissionFlagsBits.MuteMembers)) {
    throw new Error('O bot precisa da permissao de silenciar membros para aplicar mute de voz.');
  }
  if ((type === 'chat' || type === 'todos') && !guild.members.me.permissions.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error('O bot precisa da permissao de gerenciar canais para aplicar mute de chat.');
  }
  if (!['chat', 'voz', 'todos'].includes(type)) throw new Error('Tipo de mute inválido.');
  if (member.user.bot || member.id === guild.members.me.id) throw new Error('Esse usuario nao pode receber mute.');
  if (member.roles.highest.position >= guild.members.me.roles.highest.position) {
    throw new Error('O bot nao pode aplicar mute nesse membro por causa da hierarquia.');
  }

  const muteRole = type === 'chat' || type === 'todos'
    ? await ensureMuteRole(guild, 'Mute temporario do Kronix')
    : null;
  let roleAdded = false;
  let voiceMuted = false;
  try {
    if ((type === 'voz' || type === 'todos') && member.voice.channel) {
      await member.voice.setMute(true, reason);
      voiceMuted = true;
    }
    if (type === 'chat' || type === 'todos') {
      await member.roles.add(muteRole, reason);
      roleAdded = true;
    }
  } catch (error) {
    if (voiceMuted) {
      try {
        await member.voice.setMute(false, 'Reversão após falha ao aplicar mute');
      } catch (rollbackError) {
        logError('mute-voice-rollback', rollbackError, `guild=${guildId} user=${member.id}`);
      }
    }
    if (roleAdded) {
      try {
        await member.roles.remove(muteRole, 'Reversão após falha ao aplicar mute');
      } catch (rollbackError) {
        logError('mute-role-rollback', rollbackError, `guild=${guildId} user=${member.id}`);
      }
    }
    throw new Error(`Não foi possível aplicar o mute: ${error.message}`);
  }
  if (type === 'voz' || type === 'todos') saveMute(guildId, member.id, 'voz', expiresAt, reason, actor.id);
  if (type === 'chat' || type === 'todos') saveMute(guildId, member.id, 'chat', expiresAt, reason, actor.id);
  saveModerationAction(guildId, member.id, 'mute_aplicado', type, reason, minutes, actor.id);
  await sendLog(guild, layoutEmbed(guildId, { setTitle: 'Mute temporario aplicado', setDescription: `${member} recebeu mute de **${type}** por **${minutes} minuto(s)**.`, addFields: [
    { name: 'Usuario', value: `${member}`, inline: true },
    { name: 'Tipo', value: type, inline: true },
    { name: 'Duracao', value: `${minutes} minuto(s)`, inline: true },
    { name: 'Aplicado em', value: `<t:${Math.floor(appliedAt / 1000)}:F>`, inline: true },
    { name: 'Expira em', value: `<t:${Math.floor(expiresAt / 1000)}:F>`, inline: true },
    { name: 'Motivo', value: reason },
    { name: 'Responsavel', value: `${actor}`, inline: true },
  ] }, 'moderacao'));
  return { expiresAt };
}

async function handleUnmute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const settings = await requireModerator(interaction);
  if (!settings) return;
  const member = interaction.options.getMember('usuario');
  if (!member) return replyError(interaction, 'Esse usuario nao esta mais no servidor.');
  const type = interaction.options.getString('tipo');
  const wasInVoice = Boolean(member.voice?.channel);
  try {
    await removeMuteFromMember(interaction.guild, member, type, interaction.user);
  } catch (error) {
    return replyError(interaction, error.message);
  }
  const pendingNote = !wasInVoice && type !== 'chat'
    ? '\nO membro não está em call: o mute de voz será retirado automaticamente quando ele entrar em uma.'
    : '';
  return interaction.editReply(responsePayload(interaction.guildId, '🔊 Mute removido', `${member} foi desmutado com sucesso.${pendingNote}`, '#2ecc71', [], false, 'moderacao'));
}

async function removeMuteFromMember(guild, member, type, actor) {
  return removeMuteFromMemberImpl({
    guild,
    member,
    type,
    actor,
    getSettings,
    getActiveMutes,
    removeMute,
    saveModerationAction,
    sendLog,
    layoutEmbed,
    logError,
    deferVoiceUnmute,
  });
}

// Desmute de voz que não pôde ser aplicado porque o membro estava fora da call.
// O registro vence na hora e o expireMutes tira o mute quando ele entrar em uma call.
const PENDING_VOICE_UNMUTE = '[desmute pendente]';
function deferVoiceUnmute(guildId, userId, mute) {
  const reason = String(mute.reason || '').startsWith(PENDING_VOICE_UNMUTE)
    ? mute.reason
    : `${PENDING_VOICE_UNMUTE} ${mute.reason || ''}`.trim();
  saveMute(guildId, userId, mute.mute_type, Date.now(), reason, mute.applied_by);
}

async function expireMutes() {
  for (const mute of getExpiredMutes(Date.now())) {
    const guild = client.guilds.cache.get(mute.guild_id);
    if (!guild) {
      removeMute(mute.guild_id, mute.user_id, mute.mute_type);
      continue;
    }
    const member = guild.members.cache.get(mute.user_id) || await guild.members.fetch(mute.user_id).catch(() => null);
    const settings = getSettings(guild.id);
    const role = settings.mute_role_id
      ? guild.roles.cache.get(settings.mute_role_id) || await guild.roles.fetch(settings.mute_role_id).catch(() => null)
      : guild.roles.cache.find((candidate) => candidate.name === 'Kronix Mute');
    let completed = true;
    const otherActiveMutes = getActiveMutes(mute.guild_id, mute.user_id).some((other) => (
      other.mute_type !== mute.mute_type
      && other.expires_at > Date.now()
      && ['chat', 'todos'].includes(other.mute_type) === ['chat', 'todos'].includes(mute.mute_type)
    ));
    if (member && role && (mute.mute_type === 'chat' || mute.mute_type === 'todos') && !otherActiveMutes) {
      try {
        await member.roles.remove(role, 'Mute temporario expirado');
      } catch (error) {
        completed = false;
        logError('mute-expirado-role', error, `guild=${mute.guild_id} user=${mute.user_id}`);
      }
    }
    const isVoiceMute = mute.mute_type === 'voz' || mute.mute_type === 'todos';
    // Fora da call o Discord não deixa retirar o mute de voz (e ele continua valendo).
    // Mantém o registro vencido; ele é concluído quando o membro entrar em uma call.
    if (member && isVoiceMute && !member.voice.channel) continue;
    if (member && isVoiceMute && member.voice.channel) {
      try {
        const activeVoiceMute = getActiveMutes(mute.guild_id, mute.user_id).some((other) => (
          other.mute_type !== mute.mute_type
          && other.expires_at > Date.now()
          && (other.mute_type === 'voz' || other.mute_type === 'todos')
        ));
        if (!activeVoiceMute) await member.voice.setMute(false, 'Mute temporario expirado');
      } catch (error) {
        completed = false;
        logError('mute-expirado', error, `guild=${mute.guild_id} user=${mute.user_id}`);
      }
    }
    if (!completed) continue;
    removeMute(mute.guild_id, mute.user_id, mute.mute_type);
    // Desmute manual pendente: a remoção já foi registrada e logada pelo /desmute.
    if (String(mute.reason || '').startsWith(PENDING_VOICE_UNMUTE)) continue;
    saveModerationAction(mute.guild_id, mute.user_id, 'mute_expirado', mute.mute_type, mute.reason, null, mute.applied_by);
    await sendLog(guild, layoutEmbed(guild.id, { setTitle: 'Mute temporario expirado', setDescription: `O mute de <@${mute.user_id}> expirou.`, addFields: [
      { name: 'Usuario', value: `<@${mute.user_id}>`, inline: true },
      { name: 'Tipo', value: mute.mute_type, inline: true },
      { name: 'Tempo restante', value: '00:00', inline: true },
      { name: 'Expirado em', value: `<t:${Math.floor(mute.expires_at / 1000)}:F>`, inline: true },
      { name: 'Motivo original', value: mute.reason },
    ] }, 'moderacao'));
  }
}

// Envia uma cópia do banco por dia para um canal PRIVADO (BACKUP_CHANNEL_ID no .env),
// para os dados sobreviverem se a hospedagem perder o disco. O arquivo contém os dados de todos os servidores.
const MAX_BACKUP_UPLOAD_BYTES = 8 * 1024 * 1024;
async function uploadDailyBackup(filename) {
  const channelId = process.env.BACKUP_CHANNEL_ID;
  if (!channelId || !client.isReady()) return false;
  const today = new Date().toISOString().slice(0, 10);
  if (getMeta('last_backup_upload') === today) return false;
  const { size } = fs.statSync(filename);
  if (size > MAX_BACKUP_UPLOAD_BYTES) {
    logInfo('backup', `Backup com ${(size / 1024 / 1024).toFixed(1)} MB excede o limite de envio; copie data/backups manualmente.`);
    return false;
  }
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) {
    logInfo('backup', `BACKUP_CHANNEL_ID=${channelId} nao e um canal de texto acessivel pelo bot.`);
    return false;
  }
  await channel.send({
    content: `🗄️ Backup diário do banco (${today}). Guarde este canal privado.`,
    files: [new AttachmentBuilder(filename, { name: path.basename(filename) })],
  });
  setMeta('last_backup_upload', today);
  logInfo('backup', `Backup diário enviado para o canal ${channelId}`);
  return true;
}

async function runBackup() {
  const backup = await backupDatabase();
  logInfo('backup', `Backup criado em ${backup}`);
  await uploadDailyBackup(backup).catch((error) => logError('backup-upload', error));
  return backup;
}

let expirationRunning = false;
async function runMuteExpiration() {
  if (expirationRunning) return;
  expirationRunning = true;
  try {
    await expireMutes();
  } finally {
    expirationRunning = false;
  }
}

const absenceSystem = createAbsenceSystem({
  client,
  database,
  pointSystem,
  baseEmbed: (guildId) => layoutEmbed(guildId, {}, 'geral'),
  // Controle geral, dono/admin acima do bot e controle do BP podem aceitar/recusar ausências.
  isManager: (member, guild) => {
    if (canControlBot(member, getSettings(guild.id), guild)) return true;
    const roleIds = memberRoleIds(member);
    return pointSystem.getAdminRoleIds(guild.id).some((roleId) => roleIds.includes(roleId));
  },
  sendLog,
  log: { error: (context, error) => logError('ausencia', error, context) },
});

const configPanel = createConfigPanel({
  client,
  database,
  getSettings,
  updateSettings,
  pointSystem,
  log: { error: logError },
  callbacks: {
    absence: {
      getConfig: absenceSystem.getConfig,
      saveConfig: absenceSystem.saveConfig,
      publishPanel: absenceSystem.publishPanel,
    },
    logChange: async (guild, actor, name, before, after) => {
      await sendLog(guild, configurationLog(guild.id, 'Configuração atualizada', `${actor} alterou **${name}**.`, [
        { name: 'Antes', value: String(before || 'não configurado').slice(0, 1024) },
        { name: 'Depois', value: String(after || 'não configurado').slice(0, 1024) },
        { name: 'Responsável', value: `${actor}`, inline: true },
      ]));
    },
    configureRanking: async ({ guild, channel, description, actor }) => {
      const settings = getSettings(guild.id);
      const rankInteraction = {
        guildId: guild.id,
        guild,
        user: actor,
        editReply: async () => {},
      };
      await runRankingOperation(guild, () => publishFixedRanking(
        rankInteraction, channel, settings.ranking_channel_id, description,
      ));
    },
    removeRanking: async (guild, actor) => {
      const settings = getSettings(guild.id);
      const channel = settings.ranking_channel_id
        ? await guild.channels.fetch(settings.ranking_channel_id).catch(() => null)
        : null;
      const message = channel?.isTextBased() && settings.ranking_message_id
        ? await channel.messages.fetch(settings.ranking_message_id).catch(() => null)
        : null;
      await message?.delete().catch((error) => logError('config-remove-ranking', error, `guild=${guild.id}`));
      clearRankingFixed(guild.id);
      await sendLog(guild, configurationLog(guild.id, 'Ranking fixo removido', `${actor} removeu o ranking fixo.`));
    },
    publishVerification: async (guild, channel, actor, previousSettings) => {
      const message = await publishVerificationPanel(guild, channel, previousSettings);
      await sendLog(guild, configurationLog(guild.id, 'Painel de verificação publicado', `${actor} publicou o painel em ${channel}.`, [
        { name: 'Canal', value: `${channel}`, inline: true },
        { name: 'Mensagem', value: message.id, inline: true },
      ]));
    },
    applyPoints: async (guild, members, amount, operation, actor, options = {}) => {
      const { recipients, skipped, batchId } = changePointsForMembers(guild.id, members, amount, operation,
        { ...options, actorId: actor?.id || null, source: 'painel /config' });
      const embed = layoutEmbed(guild.id, {
        setTitle: recipients.length
          ? operation === 'remove' ? 'Pontos removidos' : 'Pontos adicionados'
          : 'Nenhum ponto alterado',
        setDescription: recipients.length
          ? `${actor} alterou **${amount} ponto(s)** para ${recipients.length} usuário(s) pelo painel mestre.`
          : `${actor} tentou alterar pontos pelo painel mestre, mas nenhum membro selecionado era elegível.`,
        addFields: [
          { name: 'Operação', value: operation === 'remove' ? 'Remover' : 'Adicionar', inline: true },
          { name: 'Quantidade', value: `${amount}`, inline: true },
          { name: 'Membros', value: recipients.map((member) => `${member}`).join(', ').slice(0, 1024) || 'Nenhum usuário elegível.' },
          ...(skipped.length ? [{
            name: 'Não alterados',
            value: skipped.map(({ member, reason }) => `${member} — ${reason}`).join('\n').slice(0, 1024),
          }] : []),
          { name: 'Responsável', value: `${actor}`, inline: true },
        ],
      }, 'pontos');
      await sendLog(guild, embed, recipients.length ? [undoPointsRow(batchId)] : []);
      if (recipients.length) scheduleFixedRankingRefresh(guild);
      return { recipients, skipped };
    },
    muteMember: applyMuteMember,
    unmuteMember: removeMuteFromMember,
    unverifyMember,
    publishHoursReport: (guild, period) => pointSystem.publishHoursReport(guild, period),
    getPointsHistory,
    // Recompensas mudaram: confere os cargos de todos que têm pontos no servidor.
    syncAllRewards: (guild) => queueRewardSync(guild, getRanking(guild.id, countUsers(guild.id)).map((row) => row.user_id)),
    // Recompensa removida: tira o cargo de quem o recebeu por pontos.
    removeRewardRole: async (guild, roleId) => {
      const role = guild.roles.cache.get(roleId);
      const me = guild.members.me;
      if (!role || role.managed || !me || role.position >= me.roles.highest.position) return;
      for (const member of [...role.members.values()]) {
        await member.roles.remove(role, 'Recompensa de pontos removida').catch((error) => logError('point-rewards-remove', error, `guild=${guild.id}`));
      }
    },
  },
});

// Os handlers do BP não são aguardados: eles registram a sessão na hora, mas depois esperam a
// atualização do painel (5 s ou mais). Antes, o mute de voz só era reaplicado depois dessa espera.
function runPontoHandler(context, promise) {
  Promise.resolve(promise).catch((error) => logPontoError(context, error));
}

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  runPontoHandler('voice-state', pointSystem.onVoiceStateUpdate(oldState, newState));
  if (!newState.channel) return;
  const activeMutes = getActiveMutes(newState.guild.id, newState.id);
  const now = Date.now();
  const activeVoiceMutes = activeMutes.filter((mute) => mute.expires_at > now && (mute.mute_type === 'voz' || mute.mute_type === 'todos'));
  // Só chama a API se ainda não estiver mutado (evita uma requisição a cada mudança de estado de voz).
  if (activeVoiceMutes.length && !newState.serverMute) {
    await newState.setMute(true, 'Mute temporario ativo').catch(() => null);
  } else if (!activeVoiceMutes.length && activeMutes.some((mute) => mute.expires_at <= now && (mute.mute_type === 'voz' || mute.mute_type === 'todos'))) {
    // Entrou numa call com desmute pendente/mute vencido: conclui agora em vez de esperar o próximo ciclo.
    runMuteExpiration().catch((error) => logError('mute-expiration', error));
  }
});

client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
  runPontoHandler('member-update', pointSystem.onMemberUpdate(oldMember, newMember));
  const settings = getSettings(newMember.guild.id);
  // Ganhar ou perder cargo de controle muda quem aparece no ranking; os pontos são preservados.
  const controlRoleChanged = adminRoles(settings).some((roleId) => oldMember.roles.cache.has(roleId) !== newMember.roles.cache.has(roleId));
  if (!controlRoleChanged) return;
  scheduleFixedRankingRefresh(newMember.guild);
});

client.on(Events.GuildMemberRemove, async (member) => {
  runPontoHandler('member-remove', pointSystem.onMemberRemove(member));
  // Só quem tem pontos aparece no ranking; evita reeditar a mensagem fixa a cada saída.
  if (hasPoints(member.guild.id, member.id)) scheduleFixedRankingRefresh(member.guild);
});

client.on(Events.ChannelUpdate, async (oldChannel, newChannel) => {
  try {
    await pointSystem.onChannelUpdate(oldChannel, newChannel);
  } catch (error) {
    logPontoError('channel-update', error);
  }
});

client.on(Events.ChannelDelete, async (channel) => {
  try {
    await pointSystem.onChannelDelete(channel);
  } catch (error) {
    logPontoError('channel-delete', error);
  }
});

client.on(Events.GuildCreate, async (guild) => {
  try {
    await restoreGuildMutes(guild);
    await recoverFixedRanking(guild);
    await recoverVerificationPanel(guild);
  } catch (error) {
     logError('guild-create', error, `guild=${guild.id}`);
  }
});

client.on(Events.GuildMemberAdd, async (member) => {
  const settings = getSettings(member.guild.id);
  const muteRole = settings.mute_role_id ? member.guild.roles.cache.get(settings.mute_role_id) || await member.guild.roles.fetch(settings.mute_role_id).catch(() => null) : null;
  const activeMutes = getActiveMutes(member.guild.id, member.id);
  const now = Date.now();

  for (const mute of activeMutes) {
    if (mute.expires_at <= now) continue;

    if (mute.mute_type === 'chat' || mute.mute_type === 'todos') {
      const role = muteRole || await ensureMuteRole(member.guild, 'Reaplicacao do mute ativo');
      await member.roles.add(role).catch((error) => logError('mute-reapply-role', error, `guild=${member.guild.id} user=${member.id}`));
    }

    if ((mute.mute_type === 'voz' || mute.mute_type === 'todos') && member.voice.channel) {
      await member.voice.setMute(true, 'Mute temporario ativo').catch(() => null);
    }
  }
  if (hasPoints(member.guild.id, member.id)) scheduleFixedRankingRefresh(member.guild);
});

client.on(Events.ChannelCreate, async (channel) => {
  if (!channel.guild || !channel.isTextBased() || !channel.permissionOverwrites) return;
  try {
    const settings = getSettings(channel.guild.id);
    const role = settings.mute_role_id
      ? channel.guild.roles.cache.get(settings.mute_role_id) || await channel.guild.roles.fetch(settings.mute_role_id).catch(() => null)
      : channel.guild.roles.cache.find((candidate) => candidate.name === 'Kronix Mute');
    if (role) {
      await channel.permissionOverwrites.edit(role, { SendMessages: false, AddReactions: false }, { reason: 'Configuracao do cargo de mute' });
    }
  } catch (error) {
    logError('mute-channel-create', error, `guild=${channel.guild.id} channel=${channel.id}`);
  }
});

// Comandos de barra que mudam configurações mostradas no painel fixo de /config.
const SETTINGS_COMMANDS = new Set([
  'bp-config', 'bp-painel', 'fixaranking', 'painelverificacao', 'configverificacao', 'removecargo',
]);
const pendingConfigPanelRefresh = new Map();
// Atualiza o painel fixo de configurações alguns segundos depois (várias mudanças seguidas = 1 edição).
function scheduleConfigPanelRefresh(guild) {
  if (!guild || pendingConfigPanelRefresh.has(guild.id)) return;
  pendingConfigPanelRefresh.set(guild.id, setTimeout(() => {
    pendingConfigPanelRefresh.delete(guild.id);
    configPanel.refreshFixedConfigPanel(guild)
      .catch((error) => logError('config-panel-refresh', error, `guild=${guild.id}`));
  }, 3000));
}

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isChatInputCommand?.() && interaction.guild
    && (SETTINGS_COMMANDS.has(interaction.commandName) || interaction.commandName.startsWith('set'))) {
    scheduleConfigPanelRefresh(interaction.guild);
  }
  if (!interaction.guildId) {
    if (interaction.isRepliable()) await interaction.reply({ content: 'Este bot funciona apenas dentro de servidores.', flags: MessageFlags.Ephemeral }).catch(() => null);
    return;
  }
  if (!claimInteraction(interaction.id)) return;
  if (typeof interaction.customId === 'string' && interaction.customId.startsWith('absence:')) {
    await absenceSystem.handleInteraction(interaction);
    return;
  }
  const isConfigInteraction = (interaction.isChatInputCommand() && interaction.commandName === 'config')
    || (typeof interaction.customId === 'string' && interaction.customId.startsWith('config:'));
  if (isConfigInteraction) {
    await configPanel.handleInteraction(interaction);
    return;
  }
  const isPointCommand = interaction.isChatInputCommand()
    && pointCommandNames.has(interaction.commandName);
  const isPointComponent = typeof interaction.customId === 'string'
    && interaction.customId.startsWith('ponto:');
  if (isPointCommand || isPointComponent) {
    try {
      if (isPointCommand) await pointSystem.handleCommand(interaction);
      else await pointSystem.handleInteraction(interaction);
    } catch (error) {
      logPontoError('interaction', error);
    }
    return;
  }
  try {
    if (interaction.isChatInputCommand()) await handleCommand(interaction);
    if (interaction.isStringSelectMenu() && interaction.customId === 'help:category') {
      const category = interaction.values[0];
      if (!HELP_CATEGORIES.some(([id]) => id === category)) return replyError(interaction, 'Categoria de ajuda inválida. Execute /ajuda novamente.');
      return interaction.update(helpPayload(interaction.guildId, category));
    }
    if (interaction.isButton()) {
      if (interaction.customId.startsWith('points-undo:')) {
        const settings = getSettings(interaction.guildId);
        if (!canManagePoints(interaction.member, settings, interaction.guild)) return replyError(interaction, 'Somente cargos de controle (geral ou de pontos) podem desfazer alterações de pontos.');
        const batchId = interaction.customId.slice('points-undo:'.length);
        const result = undoPointsBatch(interaction.guildId, batchId, interaction.user.id);
        if (result.status !== 'undone') {
          return replyError(interaction, result.status === 'already_undone'
            ? 'Essa alteração já foi desfeita.'
            : 'Não encontrei essa alteração no histórico (pode ser anterior à ativação do histórico).');
        }
        const original = interaction.message?.embeds?.[0];
        const embed = original ? EmbedBuilder.from(original) : new EmbedBuilder();
        embed.setColor('#95a5a6').addFields({
          name: '↩️ Desfeito',
          value: `Por ${interaction.user} · ${result.changes.length} membro(s) ajustado(s).`,
        });
        await interaction.update({ embeds: [embed], components: [] });
        scheduleFixedRankingRefresh(interaction.guild);
        queueRewardSync(interaction.guild, result.changes.map((change) => change.userId));
        return;
      }
      if (interaction.customId === 'full-ranking') {
        const ranking = activePointsRanking(interaction.guild);
        const totalPages = Math.max(1, Math.ceil(ranking.length / 20));
        return interaction.reply({ flags: MessageFlags.Ephemeral, embeds: [await rankingEmbed(interaction, 0, 20, 'geral', ranking)], components: [rankingButtons(0, totalPages)] });
      }
      if (interaction.customId === 'my-rank' || interaction.customId === 'fixed-my-rank') {
        const rank = activePointsRanking(interaction.guild).findIndex((user) => user.user_id === interaction.user.id) + 1;
        const points = getUser(interaction.guildId, interaction.user.id).points;
        return interaction.reply(responsePayload(interaction.guildId, '🏅 Meu Rank', rank > 0 ? `Voce esta em **${rank}º lugar**.` : 'Voce ainda nao possui pontos.', '#3498db', rank > 0 ? [{ name: 'Pontos', value: `${points}`, inline: true }] : [], true, 'ranking'));
      }
      if (interaction.customId.startsWith('ranking-page:')) {
        const [, pageText, periodText] = interaction.customId.split(':');
        const period = POINT_PERIODS[periodText] ? periodText : 'geral';
        if (isOnCooldown(`ranking-page:${interaction.user.id}`, 1_500)) return interaction.deferUpdate();
        await interaction.deferUpdate();
        const ranking = activePointsRanking(interaction.guild, period);
        const totalPages = Math.max(1, Math.ceil(ranking.length / 20));
        const page = Math.min(Math.max(0, Number.parseInt(pageText, 10) || 0), totalPages - 1);
        return interaction.editReply({ embeds: [await rankingEmbed(interaction, page, 20, period, ranking)], components: [rankingButtons(page, totalPages, false, period)] });
      }
      if (interaction.customId === 'verification-open') {
        const settings = getSettings(interaction.guildId);
        if (!settings.verification_role_id) return replyError(interaction, 'A verificacao ainda nao foi configurada pelos administradores.');
        return interaction.showModal(verificationModal());
      }
      if (interaction.customId === 'refresh-fixed' || interaction.customId === 'remove-fixed') {
        const settings = getSettings(interaction.guildId);
        if (!canManagePoints(interaction.member, settings, interaction.guild)) return replyError(interaction, 'Voce nao possui permissao para controlar o ranking.');
        if (interaction.customId === 'remove-fixed') {
          const channel = settings.ranking_channel_id ? await interaction.guild.channels.fetch(settings.ranking_channel_id).catch(() => null) : null;
          const message = channel?.isTextBased() && settings.ranking_message_id
            ? await channel.messages.fetch(settings.ranking_message_id).catch(() => null)
            : null;
          await message?.delete().catch(() => null);
          clearRankingFixed(interaction.guildId);
          return interaction.update({ ...responsePayload(interaction.guildId, '🗑️ Ranking removido', 'A mensagem fixa do ranking foi removida.', '#e74c3c', [], false, 'ranking'), components: [] });
        }
        // Atualizar o ranking pode levar mais de 3 s (busca e edição da mensagem): confirma antes.
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await runRankingOperation(interaction.guild, () => refreshFixedRanking(interaction.guild));
        return interaction.editReply(responsePayload(interaction.guildId, '✅ Ranking atualizado', 'O ranking fixo foi atualizado manualmente.', '#2ecc71', [], true, 'ranking'));
      }
      if (interaction.customId.startsWith('confirm-ranking:')) {
        const settings = getSettings(interaction.guildId);
        if (!canManagePoints(interaction.member, settings, interaction.guild)) return replyError(interaction, 'Voce nao possui permissao para controlar o ranking.');
        await interaction.deferUpdate();
        const channelId = interaction.customId.slice('confirm-ranking:'.length);
        const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
        if (!channel?.isTextBased()) return replyError(interaction, 'O canal escolhido nao esta disponivel.');
        await interaction.editReply({ ...responsePayload(interaction.guildId, '🔄 Atualizando ranking', 'Trocando o canal e recriando a mensagem fixa...', '#f1c40f'), components: [] });
        const description = rankingPendingDescriptions.get(`${interaction.guildId}:${channelId}`);
        rankingPendingDescriptions.delete(`${interaction.guildId}:${channelId}`);
        await runRankingOperation(interaction.guild, () => publishFixedRanking(interaction, channel, settings.ranking_channel_id, description));
        return;
      }
      if (interaction.customId === 'cancel-config') return interaction.update({ ...responsePayload(interaction.guildId, '❎ Troca cancelada', 'Nenhuma configuracao foi alterada.', '#95a5a6'), components: [] });
      if (interaction.customId.startsWith('confirm-config:')) {
        const [, key, channelId] = interaction.customId.split(':');
        const settings = getSettings(interaction.guildId);
        if (!canControlBot(interaction.member, settings, interaction.guild)) return replyError(interaction, 'Voce nao possui permissao para controlar o bot.');
        const oldChannel = settings[key];
        updateSettings(interaction.guildId, { [key]: channelId });
        if (key === 'logs_channel_id') {
          queueLog(interaction.guild, configurationLog(interaction.guildId, 'Canal de logs configurado', `${interaction.user} atualizou o canal unico de logs.`, [
            { name: 'Canal anterior', value: oldChannel ? `<#${oldChannel}>` : 'Nenhum', inline: true },
            { name: 'Novo canal', value: `<#${channelId}>`, inline: true },
            { name: 'Responsavel', value: `${interaction.user}`, inline: true },
          ]));
        }
        return interaction.update({ ...responsePayload(interaction.guildId, '✅ Canal trocado', 'A nova configuracao de canal foi salva.', '#2ecc71'), components: [] });
      }
    }
    if (interaction.isModalSubmit() && interaction.customId === 'verification-modal') {
      await handleVerificationSubmit(interaction);
    }
  } catch (error) {
    logError('interaction', error, `name=${interaction.commandName || interaction.customId || 'interaction'} guild=${interaction.guildId || 'direct-message'}`);
    if (interaction.isRepliable()) {
      const response = { ...responsePayload(interaction.guildId, '⚠️ Operacao nao concluida', 'Verifique as permissoes do bot e o canal configurado.', '#e74c3c'), flags: MessageFlags.Ephemeral };
      if (interaction.deferred) await interaction.editReply(response).catch(() => null);
      else if (!interaction.replied) await interaction.reply(response).catch(() => null);
    }
  }
});

client.once(Events.ClientReady, async (readyClient) => {
  logInfo('ready', `Online como ${readyClient.user.tag}`);
  const startedAt = Date.now();
  // 0) Comandos de barra: registra sozinho quando a lista mudou (substitui o "npm run deploy").
  // Roda em paralelo; se falhar, o bot segue funcionando e o erro aparece nos logs/alertas.
  syncCommandsIfChanged({ getMeta, setMeta, clientId: readyClient.application.id })
    .then((result) => logInfo('commands', {
      deployed: `Comandos de barra registrados (${process.env.DISCORD_GUILD_ID ? 'só no servidor de teste' : 'globais'}).`,
      unchanged: 'Comandos de barra já estavam atualizados.',
      disabled: 'Registro automático de comandos desligado (AUTO_DEPLOY_COMMANDS=false).',
    }[result]))
    .catch((error) => logError('commands-deploy', error));
  const guilds = [...readyClient.guilds.cache.values()];
  // 1) Cache de membros de todos os servidores em paralelo (o BP e os cargos dependem dele).
  await Promise.all(guilds.map((guild) => guild.members.fetch()
    .catch((error) => logError('members-cache', error, `guild=${guild.id}`))));
  // 2) BP primeiro: reabre/fecha as sessões de quem está em call o quanto antes.
  try {
    await pointSystem.onReady({ membersLoaded: true });
  } catch (error) {
    logPontoError('ready', error);
  }
  // 3) Mutes, ranking fixo e painéis.
  for (const guild of guilds) {
    try {
      await restoreGuildMutes(guild);
      await recoverFixedRanking(guild);
      await recoverVerificationPanel(guild);
      await absenceSystem.recoverPanel(guild);
    } catch (error) {
      logError('startup', error, `guild=${guild.id}`);
    }
  }
  logInfo('ready', `Inicializacao concluida em ${((Date.now() - startedAt) / 1000).toFixed(1)}s (${guilds.length} servidor(es)).`);
  // 4) Backup por último: o envio do arquivo para o canal não atrasa mais o resto.
  try {
    await runBackup();
  } catch (error) {
    logError('backup', error);
  }
});
expirationTimer = setInterval(() => runMuteExpiration().catch((error) => logError('mute-expiration', error)), 5_000);
interactionCleanupTimer = setInterval(() => pruneProcessedInteractions(Date.now() - 30 * 24 * 60 * 60 * 1000), 60 * 60 * 1000);
backupTimer = setInterval(() => runBackup()
  .catch((error) => logError('backup', error)), 6 * 60 * 60 * 1000);
client.login(process.env.DISCORD_TOKEN).catch((error) => {
  logError('login', error);
  process.exitCode = 1;
});
