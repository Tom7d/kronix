const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { commands: localCommands } = require('./deploy-commands');

const REQUIRED_TEXT_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
];
const SERVICE_CHANNEL_TYPES = new Set([
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  // Keep old Discord-category configurations valid while servers migrate to individual voice calls.
  ChannelType.GuildCategory,
]);
const BASE_COMMAND_HANDLERS = new Set([
  'config', 'ajuda', 'diagnostico', 'meus-pontos', 'historico-pontos',
  'ranking', 'configverificacao', 'desverificar', 'painelverificacao',
  'setcargos', 'removecargo', 'setlogs', 'setlayout', 'addpontos', 'removepontos',
  'addpontosvoz', 'fixaranking', 'mute', 'desmute',
]);

function commandName(command) {
  return command.name || command.toJSON().name;
}

function getCommandCoverage(handledCommandNames) {
  const names = localCommands.map(commandName);
  const counts = new Map();
  for (const name of names) counts.set(name, (counts.get(name) || 0) + 1);
  const registered = new Set(names);
  const handled = new Set(handledCommandNames);
  return {
    duplicates: [...counts].filter(([, count]) => count > 1).map(([name]) => name),
    unhandled: names.filter((name) => !handled.has(name)),
    unregisteredHandlers: [...handled].filter((name) => !registered.has(name)),
    registered,
  };
}

async function runSystemDiagnostics({
  guild,
  client,
  database,
  pointSystem,
  handledCommandNames,
  logError = () => {},
}) {
  const results = [];
  const add = (level, label, detail) => results.push({ level, label, detail });
  const botMember = guild.members.me;

  const coverage = getCommandCoverage(handledCommandNames);
  if (!coverage.duplicates.length && !coverage.unhandled.length && !coverage.unregisteredHandlers.length) {
    add('ok', 'Comandos locais', `${coverage.registered.size} comandos registrados têm um handler; sem nomes duplicados.`);
  } else {
    add('error', 'Comandos locais', [
      coverage.duplicates.length ? `Duplicados: ${coverage.duplicates.join(', ')}.` : '',
      coverage.unhandled.length ? `Sem handler: ${coverage.unhandled.join(', ')}.` : '',
      coverage.unregisteredHandlers.length ? `Handlers sem registro: ${coverage.unregisteredHandlers.join(', ')}.` : '',
    ].filter(Boolean).join(' '));
  }

  const liveNames = new Set();
  let liveFetchFailed = false;
  for (const [scope, manager] of [
    ['globais', client.application?.commands],
    ['deste servidor', guild.commands],
  ]) {
    if (!manager?.fetch) {
      liveFetchFailed = true;
      add('warn', `Comandos ${scope}`, 'Não foi possível consultar os comandos publicados. Confira o acesso à API do Discord.');
      continue;
    }
    try {
      const fetched = await manager.fetch();
      for (const command of fetched.values()) liveNames.add(command.name);
    } catch (error) {
      liveFetchFailed = true;
      logError(error, `diagnostics-command-fetch scope=${scope} guild=${guild.id}`);
      add('warn', `Comandos ${scope}`, `Falha ao consultar: ${String(error.message || error).slice(0, 180)}. Tente novamente.`);
    }
  }
  if (!liveFetchFailed) {
    const missing = [...coverage.registered].filter((name) => !liveNames.has(name));
    const obsolete = [...liveNames].filter((name) => !coverage.registered.has(name));
    if (!missing.length && !obsolete.length) {
      add('ok', 'Publicação no Discord', 'Os comandos publicados correspondem aos comandos desta versão.');
    } else {
      if (missing.length) add('warn', 'Publicação no Discord', `Não publicados: ${missing.join(', ')}. Execute \`npm.cmd run deploy\` no Windows ou \`npm run deploy\` nos demais sistemas.`);
      if (obsolete.length) add('warn', 'Comandos antigos publicados', `Ainda publicados: ${obsolete.join(', ')}. Execute o deploy para sincronizar a lista.`);
    }
  }

  try {
    const integrity = database.pragma('quick_check', { simple: true });
    if (integrity === 'ok') add('ok', 'Banco de dados', 'A verificação de integridade SQLite passou.');
    else add('error', 'Banco de dados', `SQLite reportou: ${String(integrity).slice(0, 300)}. Faça backup e verifique o arquivo do banco.`);
  } catch (error) {
    logError(error, `diagnostics-database guild=${guild.id}`);
    add('error', 'Banco de dados', `Não foi possível validar a integridade: ${String(error.message || error).slice(0, 180)}.`);
  }

  const settings = database.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guild.id) || {};
  const checkRole = async (id, label, botMustManage = false) => {
    if (!id) return;
    let role;
    let lookupFailed = false;
    try {
      role = guild.roles.cache.get(id) || await guild.roles.fetch(id);
    } catch (error) {
      lookupFailed = true;
      logError(error, `diagnostics-role-fetch guild=${guild.id} role=${id}`);
    }
    if (lookupFailed) add('warn', label, `Não foi possível consultar o cargo ${id}. Tente novamente.`);
    else if (!role) add('warn', label, `O cargo configurado (${id}) não existe. Atualize-o pelo /config.`);
    else if (botMustManage && role.managed) add('warn', label, `O cargo ${role.name} é gerenciado por integração; escolha um cargo comum.`);
    else if (botMustManage && botMember && role.position >= botMember.roles.highest.position) {
      add('warn', label, `O cargo ${role.name} está acima do cargo do bot. Reordene os cargos no Discord.`);
    }
  };
  const checkTextChannel = async (id, label) => {
    if (!id) return;
    let channel;
    try {
      channel = guild.channels.cache.get(id) || await guild.channels.fetch(id);
    } catch (error) {
      logError(error, `diagnostics-channel-fetch guild=${guild.id} channel=${id}`);
    }
    if (!channel?.isTextBased?.()) {
      add('warn', label, `O canal configurado (${id}) não existe ou não é de texto. Escolha outro pelo /config.`);
      return;
    }
    if (!botMember) {
      add('warn', label, `Não foi possível consultar as permissões no canal ${channel}.`);
      return;
    }
    try {
      const permissions = channel.permissionsFor(botMember);
      const missing = REQUIRED_TEXT_PERMISSIONS.filter((permission) => !permissions?.has(permission));
      if (missing.length) {
        add('warn', label, `Faltam permissões para enviar mensagens/incorporar links em ${channel}. Ajuste as permissões do canal.`);
      } else add('ok', label, `Canal ${channel} acessível para mensagens e embeds.`);
    } catch (error) {
      logError(error, `diagnostics-channel-permissions guild=${guild.id} channel=${id}`);
      add('warn', label, `Não foi possível verificar as permissões em ${channel}. Confira a configuração do canal.`);
    }
  };

  const generalRoles = [settings.admin_role_1, settings.admin_role_2, settings.admin_role_3].filter(Boolean);
  // Visão geral (antes ficava em /status e /vercargos).
  const parseList = (value) => {
    try {
      const parsed = JSON.parse(value || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const mentions = (ids, empty) => ids.map((id) => `<@&${id}>`).join(', ') || empty;
  add('info', 'Bot', `Online em ${client.guilds?.cache?.size ?? '?'} servidor(es).`);
  add('info', 'Cargos de controle', [
    `🔐 Geral: ${mentions(generalRoles, 'nenhum')}`,
    `🏆 Pontos: ${mentions(parseList(settings.points_roles_json), 'só o geral')}`,
    `⏱️ BP: ${mentions(typeof pointSystem.getAdminRoleIds === 'function' ? pointSystem.getAdminRoleIds(guild.id) : [], 'só o geral')}`,
    `🛡️ Moderação: ${mentions(parseList(settings.moderation_roles_json), 'só o geral')}`,
  ].join(' · '));
  if (!generalRoles.length) add('warn', 'Cargos de controle', 'Nenhum cargo foi configurado. Defina-os com /setcargos ou em /config.');
  for (const id of generalRoles) await checkRole(id, 'Cargo de controle');
  const moderationRoles = parseList(settings.moderation_roles_json);
  for (const id of moderationRoles) await checkRole(id, 'Cargo de moderação');
  await checkTextChannel(settings.logs_channel_id, 'Canal de logs');
  if (settings.ranking_fixed && settings.ranking_channel_id) {
    await checkTextChannel(settings.ranking_channel_id, 'Ranking fixo de pontos');
  } else if (settings.ranking_fixed) {
    add('warn', 'Ranking fixo de pontos', 'Está marcado como ativo, mas não tem canal. Reconfigure-o com /fixaranking.');
  } else add('info', 'Ranking fixo de pontos', 'Não publicado. Configure-o com /fixaranking se quiser mantê-lo atualizado.');
  if (settings.verification_role_id) await checkRole(settings.verification_role_id, 'Cargo de verificação', true);
  else add('info', 'Verificação', 'Não configurada neste servidor.');
  if (settings.verification_channel_id) await checkTextChannel(settings.verification_channel_id, 'Painel de verificação');
  if (settings.verification_role_id && !settings.verification_channel_id) {
    add('warn', 'Painel de verificação', 'O cargo está configurado, mas o canal do painel não. Publique-o em /config.');
  }
  if (settings.verification_role_id && botMember) {
    const missingPermissions = [
      [PermissionFlagsBits.ManageRoles, 'Gerenciar cargos'],
      [PermissionFlagsBits.ManageNicknames, 'Gerenciar apelidos'],
    ].filter(([permission]) => !botMember.permissions.has(permission)).map(([, label]) => label);
    if (missingPermissions.length) add('warn', 'Verificação', `Falta ao bot: ${missingPermissions.join(' e ')}. Corrija as permissões no servidor.`);
  }
  if (settings.mute_role_id) await checkRole(settings.mute_role_id, 'Cargo de mute', true);
  if (botMember) {
    const missingMutePermissions = [
      [PermissionFlagsBits.ManageRoles, 'Gerenciar cargos'],
      [PermissionFlagsBits.ManageChannels, 'Gerenciar canais'],
      [PermissionFlagsBits.MuteMembers, 'Silenciar membros'],
    ].filter(([permission]) => !botMember.permissions.has(permission)).map(([, label]) => label);
    if (missingMutePermissions.length) add('warn', 'Moderação', `Alguns mutes podem falhar; falta ao bot: ${missingMutePermissions.join(', ')}.`);
  }

  try {
    const hours = database.prepare('SELECT * FROM ponto_settings WHERE guild_id = ?').get(guild.id);
    if (!hours) {
      add('warn', 'Configuração de horas', 'Ainda não há configurações de horas neste servidor. Abra /config para iniciar.');
    } else {
      const parseIds = (field) => {
        const value = JSON.parse(hours[field] || '[]');
        if (!Array.isArray(value)) throw new TypeError(`${field} precisa ser uma lista`);
        return value;
      };
      const staffRoles = parseIds('staff_roles_json');
      const adminRoles = parseIds('admin_roles_json');
      const manualRoles = parseIds('manual_roles_json');
      const voiceChannels = parseIds('service_voice_channels_json');
      const roleEntries = [...staffRoles, ...adminRoles, ...manualRoles];
      const invalidRoles = roleEntries.filter((role) => typeof role !== 'string'
        && (!role || typeof role.id !== 'string' || !role.name));
      if (invalidRoles.length) add('warn', 'Grupos do BP', `${invalidRoles.length} entrada(s) de cargo estão incompletas. Revise em /config → Sistema BP.`);
      const allHoursRoles = roleEntries
        .map((role) => typeof role === 'string' ? role : role?.id)
        .filter(Boolean);
      for (const id of allHoursRoles) await checkRole(id, 'Cargo do sistema de horas');
      if (!staffRoles.length) add('warn', 'Grupos do BP', 'Nenhum cargo de grupo foi configurado. Crie grupos em /config → Sistema BP → Criar categorias BP.');
      const staffRoleIds = new Set(staffRoles.map((role) => typeof role === 'string' ? role : role?.id).filter(Boolean));
      const unauthorizedManualRoles = manualRoles
        .map((role) => typeof role === 'string' ? role : role?.id)
        .filter((id) => id && !staffRoleIds.has(id));
      if (unauthorizedManualRoles.length) {
        add('warn', 'BP manual', `${unauthorizedManualRoles.length} cargo(s) autorizado(s) não estão cadastrados como grupo; revise em /config → Sistema BP.`);
      }
      if (!voiceChannels.length) add('warn', 'Calls do BP', 'Nenhuma call de voz foi configurada. Ajuste-as em /config → Sistema BP → Calls que contabilizam BP.');
      for (const entry of voiceChannels) {
        const id = typeof entry === 'string' ? entry : entry?.id;
        if (!id) {
          add('warn', 'Call do BP', 'Uma entrada de call está sem ID. Revise /bp-config call.');
          continue;
        }
        let channel;
        try {
          channel = guild.channels.cache.get(id) || await guild.channels.fetch(id);
        } catch (error) {
          logError(error, `diagnostics-voice-channel-fetch guild=${guild.id} channel=${id}`);
        }
        if (!channel || !SERVICE_CHANNEL_TYPES.has(channel.type)) {
          add('warn', 'Call do BP', `O canal/categoria ${id} não existe ou não é uma call/categoria válida. Atualize /bp-config call.`);
        } else if (botMember) {
          try {
            if (!channel.permissionsFor(botMember)?.has(PermissionFlagsBits.ViewChannel)) {
              add('warn', 'Call contabilizada', `O bot não pode ver ${channel}. Conceda Ver canal para contabilizar as sessões.`);
            }
          } catch (error) {
            logError(error, `diagnostics-voice-permissions guild=${guild.id} channel=${id}`);
            add('warn', 'Call contabilizada', `Não foi possível verificar as permissões em ${channel}.`);
          }
        }
      }
      for (const setting of ['panel_channel_id', 'ranking_channel_id', 'report_channel_id']) {
        if (hours[setting]) await checkTextChannel(hours[setting], `Horas · ${setting.replace('_channel_id', '')}`);
      }
    }
  } catch (error) {
    logError(error, `diagnostics-hours-settings guild=${guild.id}`);
    add('error', 'Configuração de horas', `Não foi possível ler as configurações: ${String(error.message || error).slice(0, 180)}.`);
  }

  const pointStatus = pointSystem.status();
  if (!pointStatus.heartbeatRunning) add('error', 'Atualização de horas', 'A rotina de atualização automática não está ativa. Reinicie o bot e confira os erros de inicialização.');
  else add('ok', 'Atualização de horas', `Rotina ativa; ${database.prepare('SELECT COUNT(*) AS count FROM ponto_sessions WHERE guild_id = ? AND ended_at IS NULL').get(guild.id).count} ponto(s) aberto(s) neste servidor.`);
  if (!pointStatus.lastReconcile || Date.now() - pointStatus.lastReconcile > 10 * 60_000) {
    add('warn', 'Reconciliação de horas', 'A reconciliação não foi executada recentemente. Confira os logs e reinicie o bot se necessário.');
  } else add('ok', 'Reconciliação de horas', 'A reconciliação de sessões está atualizada.');
  const invalidSessions = database.prepare(`
    SELECT COUNT(*) AS count FROM ponto_sessions
    WHERE guild_id = ? AND (started_at <= 0 OR (ended_at IS NOT NULL AND ended_at < started_at))
  `).get(guild.id).count;
  if (invalidSessions) add('error', 'Sessões de horas', `${invalidSessions} registro(s) de sessão têm datas inválidas. Faça backup antes de corrigir os dados.`);

  return results;
}

module.exports = { BASE_COMMAND_HANDLERS, getCommandCoverage, runSystemDiagnostics };
