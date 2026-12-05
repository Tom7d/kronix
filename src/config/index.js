const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  CheckboxBuilder,
  CheckboxGroupBuilder,
  EmbedBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const { createHash, randomUUID } = require('node:crypto');
const { parseRewards, upsertReward } = require('../pontos/rewards');

const SESSION_TTL_MS = 15 * 60_000;
const MAX_COMPONENT_OPTIONS = 25;
const MAX_MESSAGE_CHARS = 1900;
const REPORT_FREQUENCY_LABELS = {
  off: '⏸️ desligado',
  daily: '📅 diário (23h)',
  weekly: '📅 semanal (domingo 23h)',
  monthly: '📅 mensal (último dia, 23h)',
};
function reportFrequencyOf(hours) {
  const frequency = hours.auto_report_frequency || (Number(hours.auto_report_enabled ?? 1) ? 'weekly' : 'off');
  return REPORT_FREQUENCY_LABELS[frequency] ? frequency : 'weekly';
}

// Lê listas JSON salvas nas configurações sem derrubar o painel se o valor estiver corrompido.
function safeJsonList(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Junta linhas até o limite de uma mensagem do Discord, avisando quantas ficaram de fora.
function fitLines(lines, empty, maxChars = MAX_MESSAGE_CHARS) {
  if (!lines.length) return empty;
  const kept = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 1 > maxChars - 40) break;
    kept.push(line);
    length += line.length + 1;
  }
  const omitted = lines.length - kept.length;
  return omitted ? `${kept.join('\n')}\n… e mais ${omitted}.` : kept.join('\n');
}
const MODERATION_SECTIONS = new Set(['mute', 'unmute', 'unverify']);

const SECTIONS = [
  ['controls', '🔐 Cargos de controle (geral, pontos e BP)'],
  ['moderation-roles', '🛡️ Cargos de moderação'],
  ['logs', '📜 Canal de logs'],
  ['ranking', '🏆 Ranking fixo de pontos'],
  ['layout', '🎨 Layout geral'],
  ['prefix-one', '🎨 Prefixos por categoria · Parte 1'],
  ['prefix-two', '🎨 Prefixos por categoria · Parte 2'],
  ['verification', '✅ Verificação'],
  ['points', '➕ Adicionar/remover pontos'],
  ['voice-points', '🎙️ Pontos por call'],
  ['points-history', '📜 Histórico de pontos'],
  ['point-rewards', '🎖️ Recompensas (cargos e pontos por hora de BP)'],
  ['mute', '🔇 Aplicar mute'],
  ['unmute', '🔊 Remover mute'],
  ['unverify', '❎ Desverificar membro'],
  ['calls-add', '⏱️ Calls que contabilizam BP'],
  ['staff', '🗂️ Criar categorias BP'],
  ['staff-members', '👥 Atribuir membros às categorias BP'],
  ['goal-visual', '🎯 Meta e visual do BP'],
  ['hour-channels', '📌 Canais do BP'],
  ['highlight', '🏅 Destaque da semana'],
  ['hour-adjust', '🛠️ Ajustar horas'],
  ['hour-close', '⏹️ Fechar BP de membro'],
  ['export', '📤 Exportar CSV do BP'],
  ['inactive', '💤 Ver membros BP inativos'],
  ['absence-system', '🏖️ Sistema de ausências (painel e responsáveis)'],
  ['absence', '🏖️ Registrar ausência manual'],
  ['notices', '🔔 Avisos por DM e regra AFK'],
  ['reset-history', '📚 Histórico de resets do BP (controle geral)'],
  ['reset', '⚠️ Zerar todas as horas do BP (controle geral)'],
  ['equivalents', '📋 Ver comandos equivalentes'],
];

const SECTION_DESCRIPTIONS = {
  controls: 'Três cargos: controle geral (tudo), controle do sistema de pontos e controle do sistema BP.',
  'moderation-roles': 'Define cargos que podem aplicar/remover mute e desverificar membros, sem acesso ao controle geral.',
  logs: 'Define o canal que recebe registros de ações e alterações.',
  ranking: 'Publica ou remove a mensagem fixa do ranking de pontos.',
  layout: 'Ajusta cor, rodapé e prefixo padrão dos embeds deste servidor.',
  'prefix-one': 'Personaliza como categorias de mensagens identificam seus embeds.',
  'prefix-two': 'Personaliza os prefixos de verificação, configuração e logs.',
  verification: 'Define o cargo verificado, a tag de apelido e o painel de entrada.',
  points: 'Adiciona ou remove pontos de membros selecionados.',
  'voice-points': 'Adiciona pontos aos membros que estão em uma call.',
  'points-history': 'Mostra quem alterou os pontos de um membro, quando e por onde.',
  'point-rewards': 'Cargo ao chegar em X pontos e quantos pontos cada hora de BP vale.',
  notices: 'DMs de meta batida, lembrete de meta e inatividade; e se tempo AFK conta no BP.',
  'reset-history': 'Só controle geral. Mostra como estavam os rankings antes de cada "zerar horas".',
  absence: 'Registra férias/folga: o membro não conta como inativo e a meta semanal é reduzida.',
  'absence-system': 'Painel onde o membro pede ausência, canal dos responsáveis (aceitar/recusar) e quem pode analisar.',
  mute: 'Aplica mute temporário. Exige cargo de controle e permissões do bot.',
  unmute: 'Remove um mute ativo. Exige cargo de controle.',
  unverify: 'Remove a verificação de um membro. Exige cargo de controle.',
  'calls-add': 'Marca as calls que contam horas BP; desmarque uma call para parar de contabilizar. As marcadas já aparecem selecionadas.',
  'calls-edit': 'Função antiga de atividades, mantida para configurações já existentes.',
  'calls-exceptions': 'Exceções de calls em categorias antigas, mantidas para compatibilidade.',
  staff: 'Cria, edita ou remove grupos BP, ou zera os membros de todos os grupos.',
  'staff-members': 'Escolhe os membros de cada grupo BP. Cada pessoa fica em um único grupo.',
  'goal-visual': 'Meta semanal (quem bate recebe uma DM; 0 desliga) e texto do painel.',
  'hour-channels': 'Painel do BP (em serviço + ranking), canal de relatórios e frequência do relatório automático.',
  highlight: 'Mostra o membro com mais horas registradas na semana.',
  'hour-adjust': 'Adiciona ou remove minutos do BP de um membro, com motivo.',
  'hour-close': 'Encerra uma sessão BP que ficou aberta indevidamente.',
  export: 'Baixa sessões, ajustes e ausências BP em arquivos CSV.',
  inactive: 'Lista membros BP sem atividade recente.',
  reset: 'Só controle geral. Zera todas as horas (hoje, semana, mês e geral); grupos, calls e ausências ficam.',
  equivalents: 'Mostra comandos de texto equivalentes às telas de configuração.',
};

const CATEGORIES = [
  {
    id: 'server',
    label: '⚙️ Servidor e aparência',
    description: 'Layout geral, prefixos por categoria e identidade visual.',
    sections: ['layout', 'prefix-one', 'prefix-two'],
  },
  {
    id: 'points',
    label: '🏆 Sistema de pontos',
    description: 'Pontos normais do servidor: pontuação por call e ranking de pontos.',
    sections: ['ranking', 'points', 'voice-points', 'points-history', 'point-rewards'],
  },
  {
    id: 'hours',
    label: '⏱️ Sistema BP (bate-ponto)',
    description: 'Configurações exclusivas do BP: calls, grupos de membros, horas, painel e avisos.',
    sections: [
      'calls-add',
      'staff', 'staff-members',
      'goal-visual', 'hour-channels', 'highlight', 'hour-adjust',
      'hour-close', 'export', 'inactive', 'notices', 'reset-history', 'reset',
    ],
  },
  {
    id: 'absence',
    label: '🏖️ Ausências',
    description: 'Sistema de ausências de uso geral: painel de pedidos, responsáveis e registro manual.',
    sections: ['absence-system', 'absence'],
  },
  {
    id: 'moderation',
    label: '🔨 Moderação e controle do bot',
    description: 'Cargos de controle geral e de moderação, logs e ações moderativas; grupos/categorias de membros ficam no Sistema BP.',
    sections: ['controls', 'moderation-roles', 'logs', 'mute', 'unmute', 'unverify'],
  },
  {
    id: 'verification',
    label: '✅ Verificação',
    description: 'Configurar verificação e gerenciar membros.',
    sections: ['verification'],
  },
];

// Cargos de controle por sistema: cada um libera só as telas do próprio sistema.
// O controle geral continua liberando tudo. Zerar horas e o histórico de resets ficam só com o
// controle geral (quem controla o BP é definido em "Cargos de controle", também só do geral).
// O cargo do BP também administra as Ausências (como antes, ele sempre pôde aceitar/recusar).
const GENERAL_ONLY_SECTIONS = new Set(['reset', 'reset-history']);
const POINTS_SECTIONS = new Set(CATEGORIES.find((category) => category.id === 'points').sections);
const HOURS_ADMIN_SECTIONS = new Set(CATEGORIES
  .filter((category) => category.id === 'hours' || category.id === 'absence')
  .flatMap((category) => category.sections)
  .filter((section) => !GENERAL_ONLY_SECTIONS.has(section)));

const PREFIX_FIELDS = [
  ['embed_prefix_ranking', 'Ranking'],
  ['embed_prefix_pontos', 'Pontos'],
  ['embed_prefix_moderacao', 'Moderação'],
  ['embed_prefix_verificacao', 'Verificação'],
  ['embed_prefix_configuracao', 'Configuração'],
  ['embed_prefix_logs', 'Logs'],
];

const LAYOUT_PALETTE = [
  ['🟨 Dourado', '#f1c40f'],
  ['🟦 Azul', '#3498db'],
  ['🟩 Verde', '#2ecc71'],
  ['🟪 Roxo', '#9b59b6'],
  ['🟥 Vermelho', '#e74c3c'],
  ['🟧 Laranja', '#e67e22'],
  ['🔷 Turquesa', '#1abc9c'],
  ['⬜ Cinza', '#95a5a6'],
];

// Telas cujo formulário já vem preenchido com a configuração atual. Se outra pessoa salvar a
// mesma tela enquanto este formulário está aberto, salvar por cima desfaria a mudança dela.
const CONFLICT_CHECK_SECTIONS = new Set([
  'controls', 'moderation-roles', 'logs', 'layout', 'prefix-one', 'prefix-two', 'verification',
  'calls-add', 'calls-exceptions', 'staff-members', 'goal-visual', 'hour-channels',
  'point-rewards', 'notices', 'absence-system',
]);

// Resumo curto (6 caracteres) dos valores pré-preenchidos do formulário.
function modalFingerprint(modal) {
  const values = modal.toJSON().components.map(({ component = {} }) => [
    component.custom_id,
    component.value ?? null,
    (component.default_values || []).map((item) => item.id).sort(),
    (component.options || []).filter((option) => option.default).map((option) => option.value).sort(),
    component.default ?? null,
  ]);
  return createHash('sha1').update(JSON.stringify(values)).digest('hex').slice(0, 6);
}

function isExpired(interaction, issuedAt) {
  const timestamp = Number(issuedAt)
    || (interaction.message && interaction.message.createdTimestamp)
    || Date.now();
  return Date.now() - timestamp > SESSION_TTL_MS;
}

function textLabel(customId, label, value, options = {}) {
  const input = new TextInputBuilder()
    .setCustomId(customId)
    .setStyle(options.style || TextInputStyle.Short)
    .setRequired(Boolean(options.required))
    .setMaxLength(options.maxLength || 1000);
  if (options.minLength) input.setMinLength(options.minLength);
  if (value !== undefined && value !== null && String(value).length) input.setValue(String(value));
  const result = new LabelBuilder().setLabel(label).setTextInputComponent(input);
  if (options.description) result.setDescription(options.description);
  return result;
}

function roleLabel(customId, label, defaultIds = [], min = 0, max = 25, description) {
  const component = new LabelBuilder().setLabel(label).setRoleSelectMenuComponent(
    new RoleSelectMenuBuilder().setCustomId(customId)
      .setMinValues(min).setMaxValues(max).setRequired(min > 0)
      .setPlaceholder(label)
      .setDefaultRoles(defaultIds),
  );
  if (description) component.setDescription(description);
  return component;
}

function channelLabel(customId, label, defaultIds = [], types = [], min = 0, max = 1, description) {
  const select = new ChannelSelectMenuBuilder().setCustomId(customId)
    .setMinValues(min).setMaxValues(max).setRequired(min > 0)
    .setPlaceholder(label);
  if (types.length) select.setChannelTypes(...types);
  if (defaultIds.length) select.setDefaultChannels(defaultIds);
  const component = new LabelBuilder().setLabel(label).setChannelSelectMenuComponent(select);
  if (description) component.setDescription(description);
  return component;
}

function userLabel(customId, label, min = 1, max = 1, defaultIds = [], description) {
  const select = new UserSelectMenuBuilder().setCustomId(customId)
    .setMinValues(min).setMaxValues(max).setRequired(min > 0)
    .setPlaceholder(label);
  if (defaultIds.length) select.setDefaultUsers(defaultIds);
  const component = new LabelBuilder().setLabel(label).setUserSelectMenuComponent(select);
  if (description) component.setDescription(description);
  return component;
}

function stringLabel(customId, label, options, current, min = 1, max = 1) {
  const select = new StringSelectMenuBuilder().setCustomId(customId)
    .setMinValues(min).setMaxValues(max).setRequired(min > 0)
    .setPlaceholder(label)
    .addOptions(options.map(([name, value]) => ({ label: name, value, default: value === current })));
  return new LabelBuilder().setLabel(label).setStringSelectMenuComponent(select);
}

function checkboxGroupLabel(customId, label, options, checked = []) {
  const select = new CheckboxGroupBuilder().setCustomId(customId)
    .setRequired(false)
    .setOptions(options.map(([name, value]) => ({ label: name, value, default: checked.includes(value) })));
  return new LabelBuilder().setLabel(label).setCheckboxGroupComponent(select);
}

function createConfigPanel({ client, database, getSettings, updateSettings, pointSystem, callbacks = {}, log = console }) {
  if (!client || !database || typeof getSettings !== 'function' || typeof updateSettings !== 'function' || !pointSystem) {
    throw new TypeError('createConfigPanel requires client, database, settings access, and pointSystem');
  }

  const reportError = (error, context) => {
    if (log && typeof log.error === 'function') log.error(`[CONFIG] ${context}`, error);
  };

  const canUse = async (interaction) => {
    const guild = interaction.guild;
    if (!guild || !interaction.user) return false;
    if (guild.ownerId === interaction.user.id) return true;
    const member = interaction.member && interaction.member.roles && interaction.member.roles.highest
      ? interaction.member
      : await guild.members.fetch(interaction.user.id);
    const settings = settingsFor(guild.id);
    const controlRoles = [settings.admin_role_1, settings.admin_role_2, settings.admin_role_3].filter(Boolean);
    if (member.roles?.cache && controlRoles.some((roleId) => member.roles.cache.has(roleId))) return true;
    const moderationRoles = safeJsonList(settings.moderation_roles_json);
    if (member.roles?.cache && moderationRoles.some((roleId) => member.roles.cache.has(roleId))) return false;
    const botMember = guild.members.me || await guild.members.fetch(client.user.id);
    return Boolean(member.roles.highest && botMember.roles.highest
      && member.roles.highest.position > botMember.roles.highest.position);
  };

  const canManageHours = (interaction) => {
    if (interaction.guild?.ownerId === interaction.user?.id) return true;
    if (interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild)
      || interaction.memberPermissions?.has?.(PermissionFlagsBits.Administrator)) return true;
    const member = interaction.member;
    const roleIds = member?.roles?.cache ? [...member.roles.cache.keys()] : [];
    return pointSystem.getAdminRoleIds(interaction.guildId).some((roleId) => roleIds.includes(roleId));
  };
  const canManageModeration = (interaction) => {
    if (interaction.guild?.ownerId === interaction.user?.id
      || interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild)
      || interaction.memberPermissions?.has?.(PermissionFlagsBits.Administrator)) return true;
    const memberRoleIds = interaction.member?.roles?.cache
      ? [...interaction.member.roles.cache.keys()]
      : [];
    const settings = settingsFor(interaction.guildId);
    const configuredRoles = safeJsonList(settings.moderation_roles_json);
    const controlRoles = [settings.admin_role_1, settings.admin_role_2, settings.admin_role_3].filter(Boolean);
    return [...configuredRoles, ...controlRoles].some((roleId) => memberRoleIds.includes(roleId));
  };
  // Cargo de controle do sistema de pontos: só as telas de pontos/ranking.
  const canManagePoints = (interaction) => {
    if (interaction.guild?.ownerId === interaction.user?.id) return true;
    const memberRoleIds = interaction.member?.roles?.cache
      ? [...interaction.member.roles.cache.keys()]
      : [];
    const settings = settingsFor(interaction.guildId);
    const controlRoles = [settings.admin_role_1, settings.admin_role_2, settings.admin_role_3].filter(Boolean);
    return [...safeJsonList(settings.points_roles_json), ...controlRoles].some((roleId) => memberRoleIds.includes(roleId));
  };
  const canOpenPanel = async (interaction) => await canUse(interaction)
    || canManageHours(interaction) || canManageModeration(interaction) || canManagePoints(interaction);

  // O painel mostra todas as categorias; o acesso é conferido ao entrar em cada uma.
  // Controle geral entra em tudo; cargo de pontos só em Pontos; cargo do BP só no BP.
  const canAccessCategory = async (interaction, categoryId) => {
    if (await canUse(interaction)) return true;
    if (categoryId === 'points') return canManagePoints(interaction);
    if (categoryId === 'hours' || categoryId === 'absence') return canManageHours(interaction);
    if (categoryId === 'moderation') return canManageModeration(interaction);
    return false;
  };
  const deniedCategoryPayload = async (interaction, categoryId) => {
    const category = CATEGORIES.find((item) => item.id === categoryId);
    const allowed = [];
    for (const item of CATEGORIES) {
      if (await canAccessCategory(interaction, item.id)) allowed.push(item.label);
    }
    return {
      content: [
        `🔒 Você não tem permissão para acessar **${category?.label || 'esta categoria'}**.`,
        allowed.length ? `Seu cargo libera: ${allowed.join(', ')}.` : 'Seu cargo não libera nenhuma categoria do painel.',
        '-# Cargo de pontos → Sistema de pontos · Cargo do BP → Sistema BP e Ausências · Controle geral → tudo.',
      ].join('\n'),
      flags: MessageFlags.Ephemeral,
    };
  };

  const canUseHoursSection = async (interaction, section) => (
    await canUse(interaction)
      || (HOURS_ADMIN_SECTIONS.has(section) && canManageHours(interaction))
      || (POINTS_SECTIONS.has(section) && canManagePoints(interaction))
  );

  const settingsFor = (guildId) => getSettings(guildId);
  const hoursSettingsFor = (guildId) => pointSystem.getSettings(guildId);
  const configuredCalls = (guildId) => pointSystem.getServiceVoiceChannels(guildId)
    .map((item) => typeof item === 'string' ? { id: item, activity: null } : item)
    .filter((item) => item?.id)
    .reduce((items, item) => {
      const previousIndex = items.findIndex((current) => current.id === item.id);
      if (previousIndex === -1) items.push(item);
      else items[previousIndex] = item;
      return items;
    }, []);
  const configuredStaff = (guildId) => (pointSystem.getStaffCategories || pointSystem.getStaffRoles)(guildId);
  const managedStaffCategories = (guildId) => {
    const raw = pointSystem.getSettings(guildId).staff_categories_json || '[]';
    try {
      const categories = JSON.parse(raw);
      if (!Array.isArray(categories)) throw new Error('staff_categories_json precisa ser uma lista.');
      return categories;
    } catch (error) {
      reportError(error, `read BP categories for guild ${guildId}`);
      throw new Error('A configuração de categorias BP está inválida. Verifique os dados antes de editar para evitar perda de categorias.');
    }
  };

  const panelSummary = (guild) => {
    const settings = settingsFor(guild.id);
    const hours = hoursSettingsFor(guild.id);
    const calls = configuredCalls(guild.id);
    const callCount = calls.filter((entry) => entry.type !== 'category').length;
    const categoryCount = calls.filter((entry) => entry.type === 'category').length;
    const mentions = (ids) => ids.map((id) => `<@&${id}>`).join(', ');
    const absence = callbacks.absence?.getConfig ? callbacks.absence.getConfig(guild.id) : null;
    const lines = [
      `🔐 Controle geral: ${mentions([settings.admin_role_1, settings.admin_role_2, settings.admin_role_3].filter(Boolean)) || '❌ não configurado'}`,
      `🏆 Controle de pontos: ${mentions(safeJsonList(settings.points_roles_json)) || '— só o controle geral'}`,
      `⏱️ Controle do BP: ${mentions(pointSystem.getAdminRoleIds(guild.id)) || '— só o controle geral'}`,
      `🛡️ Cargos de moderação: ${safeJsonList(settings.moderation_roles_json).map((id) => `<@&${id}>`).join(', ') || '❌ usam os cargos de controle'}`,
      `📜 Logs: ${settings.logs_channel_id ? `<#${settings.logs_channel_id}>` : '❌ não configurado'}`,
      `🏆 Ranking de pontos: ${settings.ranking_fixed ? `✅ <#${settings.ranking_channel_id}>` : '❌ não publicado'}`,
      `🎨 Layout: ${settings.embed_color || '❌'} · rodapé: ${settings.embed_footer || '❌'} · prefixo: ${settings.embed_title_prefix || '❌'}`,
      `✅ Verificação: ${settings.verification_role_id ? `cargo <@&${settings.verification_role_id}>` : '❌ cargo'} · ${settings.verification_channel_id ? `<#${settings.verification_channel_id}>` : '❌ painel'}`,
      `⏱️ BP: ${callCount} calls${categoryCount ? ` + ${categoryCount} categorias antigas` : ''} · ${configuredStaff(guild.id).length} grupos de membros`,
      `🎯 Meta semanal: ${hours.weekly_goal_minutes} min · painel BP (em serviço + ranking): ${hours.panel_channel_id ? `<#${hours.panel_channel_id}>` : '❌'}`,
      `📨 Relatórios: ${hours.report_channel_id ? `<#${hours.report_channel_id}>` : '❌ não configurado'}${hours.report_channel_id
        ? ` · automático: ${REPORT_FREQUENCY_LABELS[reportFrequencyOf(hours)]}`
        : ''}`,
      ...(absence ? [`🏖️ Ausências: ${absence.panel_channel_id ? `painel <#${absence.panel_channel_id}>` : '❌ painel'} · ${absence.review_channel_id ? `análise <#${absence.review_channel_id}>` : '❌ canal dos responsáveis'}`] : []),
    ];
    const embed = new EmbedBuilder()
      .setColor(settings.embed_color || '#f1c40f')
      .setAuthor({ name: settings.embed_prefix_configuracao || settings.embed_title_prefix || 'Kronix' })
      .setTitle('Configurações do Kronix')
      .setDescription(lines.join('\n'))
      .setFooter({ text: `${settings.embed_footer || 'Kronix'} • 🦊 TOM7D` })
      .setTimestamp();
    return embed;
  };

  const withStatus = (embed, status) => {
    if (status) embed.setDescription(`${status}\n\n${embed.data.description}`);
    return embed;
  };

  const welcomePayload = (guild) => ({
    embeds: [panelSummary(guild)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('config:open').setLabel('⚙️ Abrir configurações').setStyle(ButtonStyle.Primary),
    )],
    flags: MessageFlags.Ephemeral,
  });

  const categoriesPayload = (guild, issuedAt = Date.now(), status = '') => ({
    embeds: [withStatus(panelSummary(guild), status)],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`config:categories:${issuedAt}`)
          .setPlaceholder('Escolha uma categoria')
          .addOptions(CATEGORIES.map(({ id, label, description }) => ({
            label: label.slice(0, 100), value: id, description: description.slice(0, 100),
          }))),
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`config:equivalents:${issuedAt}`).setLabel('📋 Comandos equivalentes').setStyle(ButtonStyle.Secondary),
      ),
    ],
    flags: MessageFlags.Ephemeral,
  });

  const categoryPayload = (guild, categoryId, issuedAt = Date.now(), status = '') => {
    const category = CATEGORIES.find((item) => item.id === categoryId);
    if (!category) throw new Error(`Categoria de configuração inválida: ${categoryId}`);
    const sectionIds = new Set(category.sections);
    const options = SECTIONS
      .filter(([id]) => sectionIds.has(id))
    .map(([value, label]) => ({
      label: label.slice(0, 100),
      value,
      description: (SECTION_DESCRIPTIONS[value] || '').slice(0, 100),
    }));
    return {
      embeds: [withStatus(panelSummary(guild), `${category.label}\n${category.description}${status ? `\n\n${status}` : ''}`)],
      components: [
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`config:section:${categoryId}:${issuedAt}`)
            .setPlaceholder(`Configurações: ${category.label.replace(/^[^\s]+\s/, '')}`)
            .addOptions(options),
        ),
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`config:home:${issuedAt}`).setLabel('⬅️ Voltar às categorias').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`config:equivalents:${issuedAt}`).setLabel('📋 Comandos equivalentes').setStyle(ButtonStyle.Secondary),
        ),
      ],
      flags: MessageFlags.Ephemeral,
    };
  };

  const openPanel = async (interaction, status = '') => {
    const timestamp = Date.now();
    const payload = categoriesPayload(interaction.guild, timestamp, status);
    if (interaction.deferred || interaction.replied) return interaction.followUp(payload);
    return interaction.reply(payload);
  };

  const openCategory = async (interaction, categoryId, status = '') => {
    const payload = categoryPayload(interaction.guild, categoryId, Date.now(), status);
    if (interaction.deferred || interaction.replied) return interaction.followUp(payload);
    return interaction.reply(payload);
  };

  const makeModal = (section, guild, extra = {}) => {
    const settings = settingsFor(guild.id);
    const hours = hoursSettingsFor(guild.id);
    const controls = [settings.admin_role_1, settings.admin_role_2, settings.admin_role_3].filter(Boolean);
    const calls = configuredCalls(guild.id);
    const fields = [];
    let title = SECTIONS.find(([id]) => id === section)?.[1] || 'Configurações';
    const add = (...items) => fields.push(...items);

    if (section === 'controls') add(
      roleLabel('roles', 'Controle geral do bot (1 a 3)', controls, 1, 3,
        'Controlam tudo: configurações, pontos, BP e moderação.'),
      roleLabel('points-roles', 'Controle do sistema de pontos', safeJsonList(settings.points_roles_json)
        .slice(0, MAX_COMPONENT_OPTIONS), 0, MAX_COMPONENT_OPTIONS,
        'Dão/removem pontos, ranking, recompensas e histórico. Vazio = só o geral.'),
      roleLabel('bp-roles', 'Controle do sistema BP', pointSystem.getAdminRoleIds(guild.id)
        .slice(0, MAX_COMPONENT_OPTIONS), 0, MAX_COMPONENT_OPTIONS,
        'Configuram e administram o BP e as ausências. Vazio = só o geral.'),
    );
    else if (section === 'moderation-roles') add(roleLabel(
      'roles', 'Cargos autorizados para moderação',
      safeJsonList(settings.moderation_roles_json), 0, 25,
      'Aplicam/removem mute e desverificam. Cargos de controle geral também têm acesso.',
    ));
    else if (section === 'logs') add(channelLabel(
      'channel', 'Canal de logs', settings.logs_channel_id ? [settings.logs_channel_id] : [], [ChannelType.GuildText], 1, 1,
      'O bot publicará aqui os registros de alterações e ações importantes.',
    ));
    else if (section === 'ranking') add(
      channelLabel('channel', 'Canal do ranking fixo', settings.ranking_channel_id ? [settings.ranking_channel_id] : [], [ChannelType.GuildText], 0),
      textLabel('description', 'Descrição do ranking', settings.ranking_description, { maxLength: 300 }),
      stringLabel('action', 'Ação', [['Publicar/atualizar', 'publish'], ['Remover', 'remove'], ['Nada', 'none']], 'none'),
    );
    else if (section === 'layout') add(
      textLabel('color', 'Cor hexadecimal (#RRGGBB)', settings.embed_color, { maxLength: 7, description: 'Cor principal das mensagens e embeds deste servidor.' }),
      stringLabel('palette', 'Paleta de cores (opcional)', LAYOUT_PALETTE, settings.embed_color, 0, 1),
      textLabel('footer', 'Rodapé', settings.embed_footer, { maxLength: 100, description: 'Texto curto que aparece no fim dos embeds.' }),
      textLabel('prefix', 'Prefixo geral', settings.embed_title_prefix, { maxLength: 80, description: 'Identificação padrão. Categorias sem prefixo próprio usam este valor.' }),
    );
    else if (section === 'prefix-one' || section === 'prefix-two') {
      const entries = section === 'prefix-one' ? PREFIX_FIELDS.slice(0, 3) : PREFIX_FIELDS.slice(3);
      add(...entries.map(([key, name]) => textLabel(key, `Prefixo: ${name}`, settings[key], {
        maxLength: 80,
        description: `Identifica os embeds de ${name.toLowerCase()}. Deixe vazio para usar o prefixo geral.`,
      })));
    } else if (section === 'verification') add(
      roleLabel('role', 'Cargo de verificado', settings.verification_role_id ? [settings.verification_role_id] : [], 1, 1),
      textLabel('tag', 'Tag aplicada ao apelido', settings.verification_tag, { maxLength: 20, minLength: 1, required: true }),
      channelLabel('channel', 'Canal do painel', settings.verification_channel_id ? [settings.verification_channel_id] : [], [ChannelType.GuildText], 0),
      new LabelBuilder().setLabel('Publicar/atualizar o painel agora')
        .setCheckboxComponent(new CheckboxBuilder().setCustomId('publish').setDefault(false)),
    );
    else if (section === 'points') add(
      userLabel('users', 'Membros (até 25)', 1, 25, [], 'O painel aplica a alteração aos membros escolhidos e mostra quem recebeu ou foi ignorado.'),
      stringLabel('action', 'Ação', [['Adicionar', 'add'], ['Remover', 'remove']], 'add'),
      textLabel('amount', 'Quantidade inteira de pontos', undefined, { required: true, maxLength: 9 }),
    );
    else if (section === 'voice-points') add(
      channelLabel('channel', 'Call de voz', [], [ChannelType.GuildVoice], 1),
      textLabel('amount', 'Quantidade inteira de pontos', undefined, { required: true, maxLength: 9 }),
    );
    else if (section === 'mute') add(
      userLabel('user', 'Membro', 1, 1),
      stringLabel('type', 'Tipo de mute', [['Chat', 'chat'], ['Voz', 'voz'], ['Todos', 'todos']], 'chat'),
      textLabel('minutes', 'Duração em minutos', undefined, { required: true, maxLength: 9 }),
      textLabel('reason', 'Motivo', undefined, { required: true, maxLength: 500 }),
    );
    else if (section === 'unmute') add(
      userLabel('user', 'Membro', 1, 1),
      stringLabel('type', 'Tipo de mute', [['Chat', 'chat'], ['Voz', 'voz'], ['Todos', 'todos']], 'todos'),
    );
    else if (section === 'unverify') add(
      userLabel('user', 'Membro', 1, 1),
      new LabelBuilder().setLabel('Confirmar desverificação')
        .setCheckboxComponent(new CheckboxBuilder().setCustomId('confirm').setDefault(false)),
    );
    else if (section === 'calls-add') {
      const currentCalls = calls
        .filter((entry) => entry.type !== 'category')
        .map((entry) => guild.channels.cache.get(entry.id))
        .filter((channel) => channel
          && [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type))
        .slice(0, MAX_COMPONENT_OPTIONS)
        .map((channel) => channel.id);
      add(channelLabel('channels', 'Calls contabilizadas (até 25)', currentCalls, [
        ChannelType.GuildVoice, ChannelType.GuildStageVoice,
      ], 0, MAX_COMPONENT_OPTIONS, 'Calls cadastradas vêm marcadas. Desmarque para remover; categorias antigas são preservadas.'));
    }
    else if (section === 'calls-edit') add(
      textLabel('activity', 'Nome da atividade (vazio usa nome da call)', extra.activity || '', { maxLength: 80 }),
    );
    else if (section === 'calls-exceptions') {
      const category = calls.find((entry) => entry.id === extra.categoryId && entry.type === 'category');
      if (!category) throw new Error('A categoria de serviço selecionada não existe mais.');
      add(channelLabel('exceptions', 'Calls que não contam (até 25)', category.exceptions || [], [
        ChannelType.GuildVoice, ChannelType.GuildStageVoice,
      ], 0, 25));
    } else if (section === 'staff') {
      const categories = managedStaffCategories(guild.id);
      const categoryOptions = categories.length
        ? categories.slice(0, MAX_COMPONENT_OPTIONS).map((category) => [`${category.emoji || '👥'} ${category.name}`.slice(0, 100), category.id])
        : [['Nenhuma categoria criada', 'none']];
      add(
        stringLabel('action', 'Ação', [
          ['Criar', 'create'], ['Editar', 'edit'], ['Remover', 'remove'],
          ['Zerar membros de TODOS os grupos', 'clear-members'],
        ], 'create'),
        stringLabel('category', 'Categoria para editar/remover', categoryOptions, categories[0]?.id, 0, 1),
        textLabel('name', 'Nome da categoria BP', undefined, { maxLength: 80, description: 'Nome exibido no painel e nos rankings de horas.' }),
        textLabel('emoji', 'Emoji da categoria', undefined, { maxLength: 32, description: 'Ícone exibido ao lado do nome.' }),
        textLabel('priority', 'Ordem no BP', undefined, { maxLength: 4, description: 'Número de 1 a 1000; menor número aparece primeiro.' }),
      );
    } else if (section === 'staff-members') {
      const categories = managedStaffCategories(guild.id);
      // A categoria é escolhida ANTES de abrir o formulário (extra.channelId), porque o formulário
      // do Discord não atualiza a lista de membros quando outra categoria é selecionada.
      const chosen = categories.find((category) => category.id === extra.channelId) || categories[0];
      const categoryOptions = chosen
        ? [[`${chosen.emoji || '👥'} ${chosen.name}`.slice(0, 100), chosen.id]]
        : [['Crie uma categoria primeiro', 'none']];
      extra.channelId = chosen?.id || '';
      title = `Membros · ${chosen?.name || 'categoria BP'}`;
      add(
        stringLabel('category', 'Categoria BP', categoryOptions, chosen?.id),
        userLabel('members', 'Membros que pertencem à categoria (até 25)', 0, 25, (chosen?.member_ids || []).slice(0, MAX_COMPONENT_OPTIONS),
          'Membros marcados aqui saem de qualquer outra categoria BP.'),
      );
    }
    else if (section === 'goal-visual') add(
      textLabel('goal', 'Meta semanal em horas (0 desativa)', (hours.weekly_goal_minutes / 60).toFixed(2), { maxLength: 10, description: 'Em horas, ex.: 25. Quem bater a meta recebe uma DM (uma vez por semana). 0 desliga.' }),
      textLabel('title', 'Título do painel BP', hours.panel_title, { maxLength: 256, description: 'Título mostrado no painel fixo de bate-ponto.' }),
      textLabel('description', 'Descrição do painel BP', hours.panel_description, { style: TextInputStyle.Paragraph, maxLength: 4000, description: 'Explique como abrir/fechar o BP e as regras da equipe.' }),
    );
    else if (section === 'hour-channels') add(
      channelLabel('panel', 'Canal do painel do BP', hours.panel_channel_id ? [hours.panel_channel_id] : [], [ChannelType.GuildText], 0, 1, 'Uma mensagem só: quem está em serviço agora + ranking (Semana/Mês/Geral) + botões.'),
      channelLabel('report', 'Canal de relatórios', hours.report_channel_id ? [hours.report_channel_id] : [], [ChannelType.GuildText], 0, 1, 'Recebe os relatórios de horas (manual ou automático).'),
      stringLabel('auto-report', 'Relatório automático (às 23h)', [
        ['Diário — todo dia', 'daily'],
        ['Semanal — domingo', 'weekly'],
        ['Mensal — último dia do mês', 'monthly'],
        ['Desligado', 'off'],
      ], reportFrequencyOf(hours)),
      checkboxGroupLabel('publish', 'Publicar agora', [
        ['Publicar/atualizar o painel', 'panel'],
        ['Publicar um relatório agora', 'report'],
      ]),
    );
    else if (section === 'point-rewards') {
      const rewards = parseRewards(settings.point_rewards_json);
      const summary = rewards.length
        ? rewards.map((reward) => `${reward.points} pts → @${guild.roles.cache.get(reward.roleId)?.name || reward.roleId}`).join(' · ')
        : 'nenhum cargo configurado';
      add(
        roleLabel('role', 'Cargo de recompensa (opcional)', [], 0, 1, `Atuais: ${summary}`.slice(0, 100)),
        textLabel('points', 'Pontos para ganhar o cargo', undefined, { maxLength: 9, description: 'Ex.: 500. Quem tiver esse saldo recebe o cargo; se cair abaixo, perde.' }),
        stringLabel('action', 'O que fazer com o cargo escolhido', [
          ['Nada (só salvar os pontos por hora)', 'none'],
          ['Adicionar/editar recompensa', 'upsert'],
          ['Remover recompensa', 'remove'],
        ], 'none'),
        textLabel('per-hour', 'Pontos por hora de BP (0 desliga)', String(Number(settings.bp_points_per_hour) || 0), {
          maxLength: 6, description: 'Cada hora em call contabilizada vira esses pontos (proporcional aos minutos).',
        }),
      );
    } else if (section === 'notices') {
      const checked = [
        Number(hours.notify_goal_done ?? 1) ? 'goal_done' : null,
        Number(hours.notify_goal_reminder) ? 'goal_reminder' : null,
        Number(hours.notify_inactivity) ? 'inactivity' : null,
      ].filter(Boolean);
      add(
        checkboxGroupLabel('notices', 'Avisos por DM', [
          ['Meta semanal batida (parabéns)', 'goal_done'],
          ['Lembrete de meta (sábado, 12h)', 'goal_reminder'],
          ['Quase inativo (2 dias antes)', 'inactivity'],
        ], checked),
        stringLabel('afk', 'Tempo AFK conta no BP?', Object.entries(pointSystem.afkModes || {
          off: 'Desligada (conta tudo)',
        }).map(([value, label]) => [label, value]), hours.afk_mode || 'off'),
      );
    }
    else if (section === 'points-history') add(
      userLabel('user', 'Membro', 1, 1, [], 'Mostra as 15 alterações de pontos mais recentes desse membro.'),
    );
    else if (section === 'absence-system') {
      const absence = callbacks.absence?.getConfig ? callbacks.absence.getConfig(guild.id) : {};
      add(
        channelLabel('panel', 'Canal do painel de ausência', absence.panel_channel_id ? [absence.panel_channel_id] : [], [ChannelType.GuildText], 0, 1,
          'Onde fica a mensagem com o botão para o membro pedir ausência.'),
        channelLabel('review', 'Canal dos responsáveis', absence.review_channel_id ? [absence.review_channel_id] : [], [ChannelType.GuildText], 0, 1,
          'Recebe os pedidos com os botões Aceitar/Recusar. Deixe privado.'),
        channelLabel('approved', 'Canal de ausências aceitas (opcional)', absence.approved_channel_id ? [absence.approved_channel_id] : [], [ChannelType.GuildText], 0, 1,
          'Se escolher, as ausências aceitas são anunciadas aqui para a equipe.'),
        roleLabel('roles', 'Quem pode aceitar/recusar (opcional)', (absence.reviewer_roles || []).slice(0, MAX_COMPONENT_OPTIONS), 0, MAX_COMPONENT_OPTIONS,
          'Além do controle geral e do controle do BP, que sempre podem.'),
        new LabelBuilder().setLabel('Publicar/atualizar o painel agora')
          .setCheckboxComponent(new CheckboxBuilder().setCustomId('publish').setDefault(!absence.panel_message_id)),
      );
    }
    else if (section === 'absence') add(
      userLabel('user', 'Membro ausente', 1, 1),
      textLabel('start', 'Início (AAAA-MM-DD)', pointSystem.dateFor(Date.now()), { required: true, maxLength: 10 }),
      textLabel('end', 'Fim (AAAA-MM-DD)', undefined, { required: true, maxLength: 10, description: 'Último dia da ausência (inclusive).' }),
      textLabel('reason', 'Motivo', undefined, { required: true, maxLength: 300 }),
    );
    else if (section === 'hour-adjust') add(
      userLabel('user', 'Membro', 1, 1),
      textLabel('minutes', 'Minutos (negativo remove)', undefined, { required: true, maxLength: 9, description: 'Exemplos: 60 adiciona uma hora; -30 remove 30 minutos.' }),
      textLabel('reason', 'Motivo', undefined, { required: true, maxLength: 300, description: 'Fica registrado no histórico. Somente cargos administradores de horas.' }),
    );
    else if (section === 'hour-close') add(
      userLabel('user', 'Membro', 1, 1),
      textLabel('reason', 'Motivo', undefined, { maxLength: 300 }),
    );
    else if (section === 'export') add(
      textLabel('start', 'Data inicial (YYYY-MM-DD; vazio = início)', '0000-01-01', { maxLength: 10 }),
      textLabel('end', 'Data final YYYY-MM-DD (vazio: hoje)', undefined, { maxLength: 10 }),
    );
    else if (section === 'reset') add(
      textLabel('confirm', 'Digite RESETAR para confirmar', undefined, { required: true, maxLength: 10 }),
    );
    else throw new Error(`A seção ${section} não abre um formulário.`);

    const baseId = `config:modal:${section}:${extra.issuedAt || Date.now()}:${extra.categoryId || ''}:${extra.channelId || ''}`;
    const modal = new ModalBuilder()
      .setCustomId(baseId)
      .setTitle(title.slice(0, 45))
      .addLabelComponents(...fields);
    // Marca do estado mostrado no formulário: ao salvar, confere se outra pessoa mudou algo antes.
    const stamp = CONFLICT_CHECK_SECTIONS.has(section) ? `:${modalFingerprint(modal)}` : '';
    modal.setCustomId(`${baseId}${baseId.length + stamp.length <= 100 ? stamp : ''}`);
    return modal;
  };

  const verifyTextChannel = (channel, guild) => {
    if (!channel || !channel.isTextBased()) throw new Error('Selecione um canal de texto válido.');
    const permissions = channel.permissionsFor(guild.members.me);
    if (!permissions || !permissions.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ])) throw new Error(`O bot precisa de Ver canal, Enviar mensagens e Incorporar links em #${channel.name}.`);
  };

  const logChange = async (interaction, name, before, after) => {
    if (callbacks.logChange) {
      await callbacks.logChange(interaction.guild, interaction.user, name, before, after);
      return;
    }
    const channelId = settingsFor(interaction.guildId).logs_channel_id;
    if (!channelId) return;
    const channel = interaction.guild.channels.cache.get(channelId)
      || await interaction.guild.channels.fetch(channelId);
    if (channel && channel.isTextBased()) {
      await channel.send({ content: `⚙️ ${interaction.user} alterou **${name}**.\nAntes: ${before || 'não configurado'}\nDepois: ${after || 'não configurado'}` });
    }
  };

  const logChangeSafely = async (interaction, name, before, after, warnings) => {
    try {
      await logChange(interaction, name, before, after);
    } catch (error) {
      reportError(error, `log configuration change ${name}`);
      warnings.push(`A alteração foi salva, mas não foi possível registrar "${name}" no canal de logs.`);
    }
  };

  // O discord.js devolve null (não uma lista vazia) quando um campo opcional fica sem seleção.
  const selectedIds = (collection) => (collection ? [...collection.values()].map((item) => item.id) : []);
  const selectedUserIds = (interaction, customId) => selectedIds(interaction.fields.getSelectedUsers(customId));
  const singleChannel = (interaction, customId) => {
    const selected = interaction.fields.getSelectedChannels(customId);
    return selected?.values().next().value || null;
  };
  const singleRole = (interaction, customId) => {
    const selected = interaction.fields.getSelectedRoles(customId);
    return selected?.values().next().value || null;
  };
  const singleUserId = (interaction, customId) => selectedUserIds(interaction, customId)[0];
  const choice = (interaction, customId) => interaction.fields.getStringSelectValues(customId)[0];
  const text = (interaction, customId) => interaction.fields.getTextInputValue(customId);
  const validateNumber = (value, { min, max, integer = true, label }) => {
    const parsed = Number(value);
    if (!value.trim() || !Number.isFinite(parsed) || (integer && !Number.isInteger(parsed)) || parsed < min || parsed > max) {
      throw new Error(`${label} deve ser ${integer ? 'um número inteiro' : 'um número'} entre ${min} e ${max}.`);
    }
    return parsed;
  };
  // Para ações de moderação (mute, desmute, desverificar): alvo precisa estar abaixo de quem age.
  // O dono do servidor não tem essa restrição.
  const assertTargetBelowActor = async (interaction, userId) => {
    const target = await interaction.guild.members.fetch(userId);
    if (target.user.bot || target.id === client.user.id) throw new Error('A ação não pode atingir um bot.');
    if (interaction.guild.ownerId === interaction.user.id) return target;
    const actor = interaction.member && interaction.member.roles && interaction.member.roles.highest
      ? interaction.member
      : await interaction.guild.members.fetch(interaction.user.id);
    if (target.roles.highest.position >= actor.roles.highest.position) {
      throw new Error('A ação não pode atingir um membro com cargo igual/superior ao seu.');
    }
    return target;
  };
  // Pontos não são moderação: qualquer membro (exceto bots) pode receber, sem checar hierarquia.
  const assertPointsTarget = async (interaction, userId) => {
    const target = await interaction.guild.members.fetch(userId).catch(() => null);
    if (!target) throw new Error('Esse membro não está mais no servidor.');
    if (target.user.bot) throw new Error('Bots não recebem pontos.');
    return target;
  };
  const assertHoursTarget = async (interaction, userId) => {
    const target = await interaction.guild.members.fetch(userId);
    if (target.user.bot || target.id === client.user.id) {
      throw new Error('A operação de horas não pode ser aplicada a bots.');
    }
    return target;
  };
  const setPointSetting = (guildId, field, value) => pointSystem.setSetting(guildId, field, value);
  const setPointSettings = (guildId, values) => pointSystem.setSettings(guildId, values);

  const serviceCallSelectPayload = (guild, section, page = 0, categoryId = 'hours', issuedAt = Date.now()) => {
    const calls = configuredCalls(guild.id);
    if (section === 'calls-remove') {
      if (!calls.length) return {
        content: 'Não há calls ou categorias cadastradas para remover.',
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`config:home:${issuedAt}`).setLabel('⬅️ Voltar às categorias').setStyle(ButtonStyle.Secondary),
        )],
        flags: MessageFlags.Ephemeral,
      };
      const pages = Math.ceil(calls.length / MAX_COMPONENT_OPTIONS);
      const currentPage = Math.max(0, Math.min(pages - 1, page));
      const current = calls.slice(currentPage * MAX_COMPONENT_OPTIONS, (currentPage + 1) * MAX_COMPONENT_OPTIONS);
      const select = new StringSelectMenuBuilder()
        .setCustomId(`config:remove-calls:${currentPage}:${issuedAt}:${categoryId}`)
        .setPlaceholder('Selecione calls/categorias para remover')
        .setMinValues(1).setMaxValues(Math.max(1, current.length))
        .addOptions(current.map((item) => ({
          label: `${item.type === 'category' ? 'Categoria' : 'Call'} · ${guild.channels.cache.get(item.id)?.name || item.id}`.slice(0, 100),
          value: item.id,
          description: item.activity || 'Sem atividade personalizada',
        })));
      const rows = [new ActionRowBuilder().addComponents(select)];
      if (pages > 1) rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`config:calls-page:remove:${Math.max(0, currentPage - 1)}:${categoryId}:${issuedAt}`).setLabel('Anterior').setStyle(ButtonStyle.Secondary).setDisabled(currentPage === 0),
        new ButtonBuilder().setCustomId(`config:calls-page:remove:${Math.min(pages - 1, currentPage + 1)}:${categoryId}:${issuedAt}`).setLabel('Próxima').setStyle(ButtonStyle.Secondary).setDisabled(currentPage >= pages - 1),
      ));
      rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`config:home:${issuedAt}`).setLabel('⬅️ Voltar às categorias').setStyle(ButtonStyle.Secondary),
      ));
      return { content: `Calls/categorias cadastradas: ${calls.length}.`, components: rows, flags: MessageFlags.Ephemeral };
    }
    const candidates = section === 'calls-exceptions'
      ? calls.filter((item) => item.type === 'category')
      : calls;
    const current = candidates.slice(page * MAX_COMPONENT_OPTIONS, (page + 1) * MAX_COMPONENT_OPTIONS);
    if (!current.length) return { content: 'Não há chamadas cadastradas nesta seção.', components: [], flags: MessageFlags.Ephemeral };
    const select = new StringSelectMenuBuilder()
      .setCustomId(`config:choose-call:${section}:${page}:${issuedAt}:${categoryId}`)
      .setPlaceholder(section === 'calls-exceptions' ? 'Escolha uma categoria' : 'Escolha uma call/categoria')
      .addOptions(current.map((item) => ({
        label: `${item.type === 'category' ? 'Categoria' : 'Call'} · ${guild.channels.cache.get(item.id)?.name || item.id}`.slice(0, 100),
        value: item.id,
        description: item.activity || 'Sem atividade personalizada',
      })));
    const rows = [new ActionRowBuilder().addComponents(select)];
    const pages = Math.max(1, Math.ceil(candidates.length / MAX_COMPONENT_OPTIONS));
    if (pages > 1) rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`config:calls-page:${section}:${Math.max(0, page - 1)}:${categoryId}:${issuedAt}`).setLabel('Anterior').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
      new ButtonBuilder().setCustomId(`config:calls-page:${section}:${Math.min(pages - 1, page + 1)}:${categoryId}:${issuedAt}`).setLabel('Próxima').setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1),
    ));
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`config:home:${issuedAt}`).setLabel('⬅️ Voltar às categorias').setStyle(ButtonStyle.Secondary),
    ));
    return { content: `Calls/categorias cadastradas: ${candidates.length}.`, components: rows, flags: MessageFlags.Ephemeral };
  };

  const equivalents = (guild) => {
    const settings = settingsFor(guild.id);
    const hours = hoursSettingsFor(guild.id);
    const commands = [
      `/setcargos cargo1:${settings.admin_role_1 ? `<@&${settings.admin_role_1}>` : '(vazio)'} cargo2:${settings.admin_role_2 ? `<@&${settings.admin_role_2}>` : '(vazio)'} cargo3:${settings.admin_role_3 ? `<@&${settings.admin_role_3}>` : '(vazio)'}`,
      `/setlogs canal:${settings.logs_channel_id ? `<#${settings.logs_channel_id}>` : '(vazio)'}`,
      `/fixaranking canal:${settings.ranking_channel_id ? `<#${settings.ranking_channel_id}>` : '(vazio)'} descricao:${settings.ranking_description || '(padrão)'}`,
      `/setlayout cor:${settings.embed_color} categoria:geral prefixo:${settings.embed_title_prefix} rodape:${settings.embed_footer}`,
      ...PREFIX_FIELDS.map(([key]) => `/setlayout categoria:${key.replace('embed_prefix_', '')} prefixo:${settings[key] || '(herdado)'}`),
      `/configverificacao cargo:${settings.verification_role_id ? `<@&${settings.verification_role_id}>` : '(vazio)'} tag:${settings.verification_tag}`,
      `/bp-config call acao:listar`,
      ...configuredStaff(guild.id).map((category) => `/config → Sistema BP → grupo ${category.name}: atribua os membros em "Atribuir membros".`),
      `/bp-config meta minutos:${hours.weekly_goal_minutes}`,
      `/bp-config visual titulo:${hours.panel_title} descricao:(ver painel)`,
      `/bp-config relatorio canal:${hours.report_channel_id ? `<#${hours.report_channel_id}>` : '(vazio)'} automatico:${{ off: 'Desligado', daily: 'Diário', weekly: 'Semanal', monthly: 'Mensal' }[reportFrequencyOf(hours)]}`,
      '/bp-ausencia inicio:AAAA-MM-DD fim:AAAA-MM-DD motivo:... usuario:@membro',
      '/ranking periodo:semana · /historico-pontos usuario:@membro',
      `/bp-painel canal:${hours.panel_channel_id ? `<#${hours.panel_channel_id}>` : '(vazio)'} (em serviço + ranking numa mensagem só)`,
      ...configuredCalls(guild.id).filter((item) => item.type !== 'category')
        .map((item) => `/bp-config call acao:adicionar canal:<#${item.id}>`),
      ...(configuredCalls(guild.id).some((item) => item.type === 'category')
        ? ['/config → BP → Remover calls para limpar categorias de voz antigas.'] : []),
      '/bp-ajustar /bp-ajustes /bp-fechar /bp-inativos /bp-exportar /bp-resetar — ações administrativas do BP.',
      '/diagnostico — mostra cargos de controle, status e o que falta configurar.',
    ];
    return commands;
  };

  const respondWithEquivalents = async (interaction) => {
    const lines = equivalents(interaction.guild);
    const pages = [];
    let part = '';
    for (const line of lines) {
      if (part && `${part}\n${line}`.length > 1800) {
        pages.push(part);
        part = line;
      } else part = part ? `${part}\n${line}` : line;
    }
    if (part) pages.push(part);
    const first = await interaction.reply({
      content: `Comandos equivalentes · página 1/${pages.length}\n\`\`\`\n${pages[0]}\n\`\`\``,
      flags: MessageFlags.Ephemeral,
    });
    for (const [index, page] of pages.slice(1).entries()) {
      await interaction.followUp({
        content: `Comandos equivalentes · página ${index + 2}/${pages.length}\n\`\`\`\n${page}\n\`\`\``,
        flags: MessageFlags.Ephemeral,
      });
    }
    return first;
  };

  const publishFixedConfigPanel = async (interaction, channel) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!channel || channel.type !== ChannelType.GuildText) throw new Error('Selecione um canal de texto para publicar o painel.');
    verifyTextChannel(channel, interaction.guild);
    const settings = settingsFor(interaction.guildId);
    const oldChannel = settings.config_panel_channel_id
      ? interaction.guild.channels.cache.get(settings.config_panel_channel_id)
        || await interaction.guild.channels.fetch(settings.config_panel_channel_id).catch(() => null)
      : null;
    const oldMessage = oldChannel && settings.config_panel_message_id
      ? await oldChannel.messages.fetch(settings.config_panel_message_id).catch(() => null)
      : null;
    const payload = welcomePayload(interaction.guild);
    delete payload.flags;
    let message;
    if (oldMessage && oldChannel.id === channel.id && oldMessage.author?.id === client.user.id) {
      message = await oldMessage.edit(payload);
    } else {
      message = await channel.send(payload);
      if (oldMessage) await oldMessage.delete().catch((error) => reportError(error, 'remove previous panel'));
    }
    updateSettings(interaction.guildId, {
      config_panel_channel_id: channel.id,
      config_panel_message_id: message.id,
    });
    const warnings = [];
    await logChangeSafely(interaction, 'painel mestre', oldChannel ? `<#${oldChannel.id}>` : 'não publicado', `<#${channel.id}>`, warnings);
    return interaction.editReply({
      content: `✅ Painel de configurações publicado em <#${channel.id}>.${warnings.length ? `\n⚠️ ${warnings.join('\n⚠️ ')}` : ''}`,
    });
  };

  // Atualiza (edita) o painel fixo de configurações já publicado, para ele refletir mudanças
  // sem precisar publicar de novo. Se a mensagem sumiu, não recria: só ignora.
  const refreshFixedConfigPanel = async (guild) => {
    const settings = settingsFor(guild.id);
    if (!settings.config_panel_channel_id || !settings.config_panel_message_id) return false;
    const channel = guild.channels.cache.get(settings.config_panel_channel_id)
      || await guild.channels.fetch(settings.config_panel_channel_id).catch(() => null);
    if (!channel || !channel.isTextBased?.()) return false;
    const message = await channel.messages.fetch(settings.config_panel_message_id).catch(() => null);
    if (!message || message.author?.id !== client.user.id) return false;
    const payload = welcomePayload(guild);
    delete payload.flags;
    await message.edit(payload);
    return true;
  };
  const refreshFixedConfigPanelSafely = (guild) => {
    Promise.resolve()
      .then(() => refreshFixedConfigPanel(guild))
      .catch((error) => reportError(error, 'refresh fixed config panel'));
  };

  const layoutPreviewPayload = (guild, status = '') => {
    const settings = settingsFor(guild.id);
    const color = /^#[0-9a-fA-F]{6}$/.test(settings.embed_color) ? settings.embed_color : '#3498db';
    const preview = new EmbedBuilder()
      .setColor(Number.parseInt(color.slice(1), 16))
      .setTitle(`${settings.embed_title_prefix || 'Seu servidor'} · Prévia do layout`)
      .setDescription('Este é um exemplo de como o estilo geral ficará nas mensagens do bot.')
      .addFields({ name: 'Exemplo de informação', value: 'O conteúdo da mensagem aparece aqui, usando a cor escolhida.' })
      .setFooter({ text: settings.embed_footer || 'Rodapé não configurado' });
    if (status) preview.addFields({ name: 'Status', value: status });
    const issuedAt = Date.now();
    return {
      embeds: [preview],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`config:layout-edit:${issuedAt}`).setLabel('🎨 Editar layout').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`config:layout-back:${issuedAt}`).setLabel('⬅️ Voltar').setStyle(ButtonStyle.Secondary),
      )],
      flags: MessageFlags.Ephemeral,
    };
  };

  const showSection = async (interaction, section, issuedAt, categoryId) => {
    if (section === 'layout') return interaction.reply(layoutPreviewPayload(interaction.guild));
    if (section === 'calls-remove' || section === 'calls-edit' || section === 'calls-exceptions') {
      return interaction.reply(serviceCallSelectPayload(interaction.guild, section, 0, categoryId, issuedAt));
    }
    if (section === 'highlight') {
      // Destaque da SEMANA (antes usava o ranking geral de todos os tempos).
      const weekly = pointSystem.getRanking
        ? pointSystem.getRanking(interaction.guildId, 'week')
        : pointSystem.getTopGeneral(interaction.guildId);
      const top = weekly[0];
      const content = top
        ? `🏅 Destaque da semana: <@${top.userId}> — ${Math.floor(top.totalMs / 3_600_000)}h ${String(Math.floor(top.totalMs / 60_000) % 60).padStart(2, '0')}m.`
        : 'Ainda não há horas registradas nesta semana.';
      return interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    if (section === 'inactive') {
      // Mesma regra do /bp-inativos (inclui categorias novas e separa quem está ausente),
      // limitada ao tamanho de uma mensagem do Discord.
      const content = pointSystem.inactiveReportText
        ? pointSystem.inactiveReportText(interaction.guild, { maxInactive: 35, maxOnLeave: 10 })
        : 'Use /bp-inativos.';
      return interaction.reply({ content: content.slice(0, MAX_MESSAGE_CHARS), flags: MessageFlags.Ephemeral });
    }
    if (section === 'equivalents') return respondWithEquivalents(interaction);
    if (section === 'reset-history') {
      const resets = pointSystem.getResetHistory ? pointSystem.getResetHistory(interaction.guildId, 5) : [];
      const hoursText = (ms) => `${Math.floor(ms / 3_600_000)}h ${String(Math.floor(ms / 60_000) % 60).padStart(2, '0')}m`;
      const lines = [];
      for (const reset of resets) {
        let snapshot;
        try {
          snapshot = JSON.parse(reset.archived_ranking_json);
        } catch {
          snapshot = [];
        }
        // Resets antigos guardavam só o ranking geral (lista); os novos guardam semana/mês/geral.
        const general = Array.isArray(snapshot) ? snapshot : (snapshot.all || []);
        const top = general.slice(0, 3).map((row, index) => `${['🥇', '🥈', '🥉'][index]} <@${row.userId}> ${hoursText(row.totalMs)}`).join(' · ');
        lines.push(`**<t:${Math.floor(reset.reset_at / 1000)}:f>** por <@${reset.actor_id}>\n${top || 'Sem horas registradas.'}`);
      }
      return interaction.reply({
        content: `📚 **Últimos resets do BP** (ranking geral antes de zerar)\n\n${fitLines(lines, 'Nenhum reset feito ainda.')}`,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    }
    if (section === 'staff-members') {
      const categories = managedStaffCategories(interaction.guildId);
      if (categories.length > 1) {
        const select = new StringSelectMenuBuilder()
          .setCustomId(`config:choose-staff:${issuedAt}:${categoryId}`)
          .setPlaceholder('Escolha a categoria BP para editar os membros')
          .addOptions(categories.slice(0, MAX_COMPONENT_OPTIONS).map((category) => ({
            label: `${category.emoji || '👥'} ${category.name}`.slice(0, 100),
            value: category.id,
            description: `${(category.member_ids || []).length} membro(s) atribuído(s)`,
          })));
        return interaction.reply({
          content: 'Escolha a categoria; o formulário abre com os membros atuais dela.',
          components: [new ActionRowBuilder().addComponents(select)],
          flags: MessageFlags.Ephemeral,
        });
      }
    }
    return interaction.showModal(makeModal(section, interaction.guild, { issuedAt, categoryId }));
  };

  const handleModal = async (interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const [, , section, issuedAt, categoryId, channelId, stamp] = interaction.customId.split(':');
    if (isExpired(interaction, issuedAt)) {
      return interaction.editReply({ content: 'Esta configuração expirou. Abra de novo com /config.' });
    }
    if (stamp && CONFLICT_CHECK_SECTIONS.has(section)) {
      let current = null;
      try {
        current = modalFingerprint(makeModal(section, interaction.guild, { issuedAt, categoryId, channelId }));
      } catch {
        current = null; // a tela não pode mais ser montada (ex.: categoria removida): a validação abaixo explica
      }
      if (current && current !== stamp) {
        return interaction.editReply({
          content: '⚠️ Outra pessoa alterou esta configuração enquanto você estava com o formulário aberto. '
            + '**Nada foi salvo**, para não desfazer a mudança dela. Abra a tela de novo para ver os valores atuais.',
        });
      }
    }
    if (!await canUseHoursSection(interaction, section)
      && !(MODERATION_SECTIONS.has(section) && canManageModeration(interaction))) {
      return interaction.editReply({ content: 'Esta ação exige o cargo de controle geral ou o cargo de controle do sistema correspondente (pontos, BP ou moderação).' });
    }
    const guild = interaction.guild;
    const settings = settingsFor(guild.id);
    const changes = [];
    const warnings = [];
    let resultDetails = '';

    if (section === 'controls') {
      const roles = selectedIds(interaction.fields.getSelectedRoles('roles'));
      if (roles.length < 1 || roles.length > 3) throw new Error('Selecione de 1 a 3 cargos de controle.');
      const botPosition = guild.members.me.roles.highest.position;
      const roleObjects = roles.map((id) => guild.roles.cache.get(id)).filter(Boolean);
      if (roleObjects.length !== roles.length || roleObjects.some((role) => role.position >= botPosition || role.managed)) {
        throw new Error('Todos os cargos de controle precisam estar abaixo do cargo do bot.');
      }
      const before = [settings.admin_role_1, settings.admin_role_2, settings.admin_role_3].filter(Boolean).map((id) => `<@&${id}>`).join(', ') || 'vazio';
      const mentionList = (ids) => ids.map((id) => `<@&${id}>`).join(', ') || 'nenhum (só o controle geral)';
      const pointsRoles = selectedIds(interaction.fields.getSelectedRoles('points-roles'));
      const bpRoles = selectedIds(interaction.fields.getSelectedRoles('bp-roles'));
      const pointsBefore = safeJsonList(settings.points_roles_json);
      const bpBefore = pointSystem.getAdminRoleIds(guild.id);
      updateSettings(guild.id, {
        admin_role_1: roles[0] || null,
        admin_role_2: roles[1] || null,
        admin_role_3: roles[2] || null,
        points_roles_json: JSON.stringify(pointsRoles),
      });
      pointSystem.setSetting(guild.id, 'admin_roles_json', bpRoles);
      changes.push(['cargos de controle geral', before, roles.map((id) => `<@&${id}>`).join(', ')]);
      if (pointsBefore.join() !== pointsRoles.join()) {
        changes.push(['cargos de controle de pontos', mentionList(pointsBefore), mentionList(pointsRoles)]);
      }
      if (bpBefore.join() !== bpRoles.join()) {
        changes.push(['cargos de controle do BP', mentionList(bpBefore), mentionList(bpRoles)]);
      }
    } else if (section === 'absence-system') {
      if (!callbacks.absence) throw new Error('O sistema de ausência não está disponível.');
      const panel = singleChannel(interaction, 'panel');
      const review = singleChannel(interaction, 'review');
      const approved = singleChannel(interaction, 'approved');
      const roles = selectedIds(interaction.fields.getSelectedRoles('roles'));
      const publish = interaction.fields.getCheckbox('publish');
      for (const channel of [panel, review, approved].filter(Boolean)) verifyTextChannel(channel, guild);
      const current = callbacks.absence.getConfig(guild.id);
      if (!review && !current.review_channel_id) throw new Error('Escolha o canal dos responsáveis: é para lá que os pedidos vão.');
      if (publish && !panel && !current.panel_channel_id) throw new Error('Escolha o canal do painel para publicar.');
      callbacks.absence.saveConfig(guild.id, {
        ...(review ? { review_channel_id: review.id } : {}),
        // Canal opcional: desmarcar remove o anúncio das ausências aceitas.
        approved_channel_id: approved ? approved.id : null,
        reviewer_roles: roles,
        ...(panel ? { panel_channel_id: panel.id } : {}),
      });
      const after = callbacks.absence.getConfig(guild.id);
      if (publish) {
        const target = panel || guild.channels.cache.get(after.panel_channel_id)
          || await guild.channels.fetch(after.panel_channel_id).catch(() => null);
        await callbacks.absence.publishPanel(guild, target);
      }
      changes.push(['sistema de ausências',
        `painel ${current.panel_channel_id ? `<#${current.panel_channel_id}>` : '—'} · análise ${current.review_channel_id ? `<#${current.review_channel_id}>` : '—'}`,
        `painel ${after.panel_channel_id ? `<#${after.panel_channel_id}>` : '—'} · análise <#${after.review_channel_id}>`]);
      resultDetails = [
        publish ? `📝 Painel publicado em <#${after.panel_channel_id}>.` : '📝 Painel não foi republicado.',
        `📥 Pedidos chegam em <#${after.review_channel_id}>.`,
        after.approved_channel_id ? `📣 Ausências aceitas são anunciadas em <#${after.approved_channel_id}>.` : '📣 Ausências aceitas não são anunciadas.',
        `👥 Podem analisar: controle geral, controle do BP${roles.length ? `, ${roles.map((id) => `<@&${id}>`).join(', ')}` : ''}.`,
      ].join('\n');
    } else if (section === 'moderation-roles') {
      const roles = selectedIds(interaction.fields.getSelectedRoles('roles'));
      const before = safeJsonList(settings.moderation_roles_json);
      updateSettings(guild.id, { moderation_roles_json: JSON.stringify(roles) });
      changes.push(['cargos de moderação', `${before.length} cargo(s)`, `${roles.length} cargo(s)`]);
    } else if (section === 'logs') {
      const channel = singleChannel(interaction, 'channel');
      verifyTextChannel(channel, guild);
      const before = settings.logs_channel_id ? `<#${settings.logs_channel_id}>` : 'vazio';
      updateSettings(guild.id, { logs_channel_id: channel.id });
      changes.push(['canal de logs', before, `<#${channel.id}>`]);
    } else if (section === 'ranking') {
      const channel = singleChannel(interaction, 'channel');
      const description = text(interaction, 'description');
      const action = choice(interaction, 'action');
      if (action === 'publish') {
        verifyTextChannel(channel, guild);
        if (callbacks.configureRanking) await callbacks.configureRanking({ guild, channel, description, actor: interaction.user });
        else throw new Error('Publicação do ranking não está disponível.');
      } else if (action === 'remove') {
        if (callbacks.removeRanking) await callbacks.removeRanking(guild, interaction.user);
        else updateSettings(guild.id, { ranking_fixed: 0, ranking_channel_id: null, ranking_message_id: null });
      }
      if (description.trim()) updateSettings(guild.id, { ranking_description: description });
      changes.push(['ranking fixo', settings.ranking_fixed ? `<#${settings.ranking_channel_id}>` : 'não publicado', action === 'remove' ? 'removido' : action === 'publish' ? `<#${channel.id}>` : 'mantido']);
    } else if (section === 'layout') {
      const customColor = text(interaction, 'color').trim();
      const paletteColor = choice(interaction, 'palette');
      const color = customColor || paletteColor || settings.embed_color;
      if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error('Cor inválida. Escolha uma cor da paleta ou use o formato #RRGGBB, por exemplo #f1c40f.');
      const footer = text(interaction, 'footer');
      const prefix = text(interaction, 'prefix');
      updateSettings(guild.id, { embed_color: color, embed_footer: footer, embed_title_prefix: prefix });
      changes.push(['layout geral', `${settings.embed_color} · ${settings.embed_title_prefix} · ${settings.embed_footer}`, `${color} · ${prefix} · ${footer}`]);
    } else if (section === 'prefix-one' || section === 'prefix-two') {
      const fields = section === 'prefix-one' ? PREFIX_FIELDS.slice(0, 3) : PREFIX_FIELDS.slice(3);
      const values = Object.fromEntries(fields.map(([key]) => [key, text(interaction, key)]));
      updateSettings(guild.id, values);
      for (const [key, name] of fields) changes.push([`prefixo ${name}`, settings[key] || 'herdado', values[key] || 'vazio']);
    } else if (section === 'verification') {
      const role = singleRole(interaction, 'role');
      const tag = text(interaction, 'tag').replace(/[\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!tag || tag.length > 20) throw new Error('A tag precisa ter de 1 a 20 caracteres.');
      if (role.managed || role.position >= guild.members.me.roles.highest.position) throw new Error('O cargo verificado precisa ser um cargo comum abaixo do cargo do bot.');
      if (!guild.members.me.permissions.has(PermissionFlagsBits.ManageRoles)) throw new Error('O bot precisa da permissão Gerenciar cargos.');
      const channel = singleChannel(interaction, 'channel');
      if (interaction.fields.getCheckbox('publish') && channel) verifyTextChannel(channel, guild);
      if (interaction.fields.getCheckbox('publish') && !channel) {
        throw new Error('Selecione o canal para publicar o painel de verificação.');
      }
      updateSettings(guild.id, {
        verification_role_id: role.id,
        verification_tag: tag,
        ...(channel ? { verification_channel_id: channel.id } : {}),
      });
      if (interaction.fields.getCheckbox('publish')) {
        if (!callbacks.publishVerification) throw new Error('Publicação de verificação não está disponível.');
        await callbacks.publishVerification(guild, channel, interaction.user, settings);
      }
      changes.push(['verificação', `${settings.verification_role_id || 'sem cargo'} · ${settings.verification_tag}`, `<@&${role.id}> · ${tag}`]);
    } else if (section === 'points') {
      const userIds = selectedUserIds(interaction, 'users');
      const operation = choice(interaction, 'action');
      const amount = validateNumber(text(interaction, 'amount'), { min: 1, max: 1_000_000, label: 'Quantidade' });
      const members = [];
      for (const userId of userIds) members.push(await assertPointsTarget(interaction, userId));
      if (!callbacks.applyPoints) throw new Error('A operação de pontos não está disponível.');
      const result = await callbacks.applyPoints(guild, members, amount, operation, interaction.user, {
        allowControlRecipients: true,
      });
      const recipients = result?.recipients || members;
      const skipped = result?.skipped || [];
      const recipientText = recipients.map((member) => `<@${member.id}>`).join(', ') || 'nenhum';
      const skippedText = skipped.map(({ member, reason }) => `<@${member.id}> (${reason})`).join(', ');
      if (!recipients.length) {
        throw new Error(`Nenhum ponto foi alterado. Membros ignorados: ${skippedText || 'nenhum membro elegível'}.`);
      }
      // O log "Pontos adicionados/removidos" já é enviado pelo applyPoints; não duplica aqui.
      resultDetails = `Aplicado a ${recipientText}.${skippedText ? ` Não aplicado a: ${skippedText}.` : ''}`;
    } else if (section === 'voice-points') {
      const channel = singleChannel(interaction, 'channel');
      const amount = validateNumber(text(interaction, 'amount'), { min: 1, max: 1_000_000, label: 'Quantidade' });
      if (!channel || !channel.members) throw new Error('Selecione uma call de voz válida.');
      const members = [...channel.members.values()].filter((member) => !member.user.bot);
      if (!callbacks.applyPoints) throw new Error('A operação de pontos não está disponível.');
      const result = await callbacks.applyPoints(guild, members, amount, 'add', interaction.user);
      const recipients = result?.recipients || members;
      const skipped = result?.skipped || [];
      if (!recipients.length) {
        const skippedText = skipped.map(({ member, reason }) => `<@${member.id}> (${reason})`).join(', ');
        throw new Error(`Nenhum ponto foi alterado. Membros ignorados: ${skippedText || 'nenhum membro elegível'}.`);
      }
      const skippedText = skipped.map(({ member, reason }) => `<@${member.id}> (${reason})`).join(', ');
      resultDetails = `Aplicado a ${recipients.map((member) => `<@${member.id}>`).join(', ')}.${skippedText ? ` Não aplicado a: ${skippedText}.` : ''}`;
    } else if (section === 'mute') {
      const userId = singleUserId(interaction, 'user');
      const member = await assertTargetBelowActor(interaction, userId);
      const type = choice(interaction, 'type');
      const minutes = validateNumber(text(interaction, 'minutes'), { min: 1, max: 2_147_483, label: 'Duração' });
      const reason = text(interaction, 'reason').trim();
      if (!reason) throw new Error('Informe o motivo do mute.');
      if (!callbacks.muteMember) throw new Error('A operação de mute não está disponível.');
      await callbacks.muteMember(guild, member, type, minutes, reason, interaction.user);
      changes.push(['mute', '—', `<@${member.id}> · ${type} · ${minutes} min`]);
    } else if (section === 'unmute') {
      const userId = singleUserId(interaction, 'user');
      const member = await assertTargetBelowActor(interaction, userId);
      const type = choice(interaction, 'type');
      if (!callbacks.unmuteMember) throw new Error('A operação de desmute não está disponível.');
      await callbacks.unmuteMember(guild, member, type, interaction.user);
      changes.push(['desmute', '—', `<@${member.id}> · ${type}`]);
    } else if (section === 'unverify') {
      if (!interaction.fields.getCheckbox('confirm')) throw new Error('Marque a confirmação para desverificar o membro.');
      const userId = singleUserId(interaction, 'user');
      const member = await assertTargetBelowActor(interaction, userId);
      if (!callbacks.unverifyMember) throw new Error('A operação de desverificação não está disponível.');
      await callbacks.unverifyMember(guild, member, interaction.user);
      changes.push(['desverificação', 'verificado', `<@${member.id}> removido`]);
    } else if (section === 'calls-add') {
      const selected = [...(interaction.fields.getSelectedChannels('channels')?.values() || [])];
      const list = configuredCalls(guild.id);
      const beforeCount = list.length;
      if (selected.length > MAX_COMPONENT_OPTIONS) throw new Error('Selecione no máximo 25 calls.');
      if (selected.some((channel) => ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type))) {
        throw new Error('Selecione somente calls de voz ou palco.');
      }
      const editableCalls = list.filter((entry) => entry.type !== 'category'
        && [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(guild.channels.cache.get(entry.id)?.type))
        .slice(0, MAX_COMPONENT_OPTIONS);
      const editableIds = new Set(editableCalls.map((entry) => entry.id));
      const isServiceCategory = (channel) => list.some((entry) => {
        if (entry.type !== 'category' || channel.parentId !== entry.id) return false;
        return !(entry.exceptions || []).includes(channel.id);
      });
      const skipped = selected.filter(isServiceCategory);
      const eligibleSelected = selected.filter((channel) => !isServiceCategory(channel));
      const preserved = list.filter((entry) => !editableIds.has(entry.id));
      const nextCalls = [
        ...preserved,
        ...eligibleSelected.map((channel) => ({ id: channel.id })),
      ];
      setPointSetting(guild.id, 'service_voice_channels_json', nextCalls);
      changes.push(['calls BP', `${beforeCount} cadastradas`, `${nextCalls.length} cadastradas`]);
      if (skipped.length) {
        warnings.push(`Não incluí ${skipped.map((channel) => `#${channel.name}`).join(', ')} porque uma configuração antiga de categoria já contabiliza essas calls.`);
      }
    } else if (section === 'calls-edit') {
      const list = configuredCalls(guild.id);
      const target = list.find((entry) => entry.id === channelId);
      if (!target) throw new Error('A call selecionada não está mais cadastrada.');
      const before = target.activity || 'nome da call';
      const activity = text(interaction, 'activity').trim() || null;
      target.activity = activity;
      setPointSetting(guild.id, 'service_voice_channels_json', list);
      changes.push(['atividade da call', before, activity || 'nome da call']);
    } else if (section === 'calls-exceptions') {
      const list = configuredCalls(guild.id);
      const category = list.find((entry) => entry.id === categoryId && entry.type === 'category');
      if (!category) throw new Error('A categoria selecionada não está mais cadastrada.');
      const selected = selectedIds(interaction.fields.getSelectedChannels('exceptions'));
      for (const id of selected) {
        const channel = guild.channels.cache.get(id);
        if (!channel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)
          || channel.parentId !== category.id) throw new Error('Cada exceção deve ser uma call de voz/palco dentro da categoria selecionada.');
      }
      category.exceptions = selected;
      setPointSetting(guild.id, 'service_voice_channels_json', list);
      changes.push(['exceções de categoria', 'lista anterior', `${selected.length} call(s) excluída(s)`]);
    } else if (section === 'staff') {
      const action = choice(interaction, 'action');
      const categoryId = choice(interaction, 'category');
      const current = managedStaffCategories(guild.id);
      if (action === 'clear-members') {
        if (typeof pointSystem.resetGroupMembers !== 'function') throw new Error('Operação indisponível.');
        const result = pointSystem.resetGroupMembers(guild.id);
        changes.push(['membros dos grupos BP', 'membros atribuídos', `todos removidos (${result.groups} grupo(s))`]);
        resultDetails = `Todos os ${result.groups} grupo(s) ficaram sem membros${result.converted ? `; ${result.converted} grupo(s) antigo(s) por cargo viraram grupos normais` : ''}. Adicione as pessoas de novo em "Atribuir membros".`;
      } else if (action === 'create') {
        const name = text(interaction, 'name').trim();
        const emoji = text(interaction, 'emoji').trim();
        const priority = validateNumber(text(interaction, 'priority'), { min: 1, max: 1000, label: 'Prioridade' });
        if (!name || !emoji) throw new Error('Informe nome e emoji para a categoria BP.');
        if (current.length >= MAX_COMPONENT_OPTIONS) throw new Error('O painel suporta até 25 categorias BP; remova uma antes de criar outra.');
        const next = [...current, { id: `bp-${randomUUID()}`, name, emoji, priority, member_ids: [] }]
          .sort((a, b) => Number(a.priority) - Number(b.priority));
        pointSystem.setSetting(guild.id, 'staff_categories_json', next);
        changes.push(['categoria BP', 'não cadastrada', name]);
      } else {
        const index = current.findIndex((item) => item.id === categoryId);
        if (index < 0) throw new Error('Selecione uma categoria BP existente.');
        const category = current[index];
        if (action === 'remove') {
          pointSystem.setSetting(guild.id, 'staff_categories_json', current.filter((item) => item.id !== category.id));
          changes.push(['categoria BP', category.name, 'removida']);
        } else if (action === 'edit') {
          const name = text(interaction, 'name').trim();
          const emoji = text(interaction, 'emoji').trim();
          const priority = validateNumber(text(interaction, 'priority'), { min: 1, max: 1000, label: 'Prioridade' });
          if (!name || !emoji) throw new Error('Informe nome e emoji para a categoria BP.');
          current[index] = { ...category, name, emoji, priority };
          current.sort((a, b) => Number(a.priority) - Number(b.priority));
          pointSystem.setSetting(guild.id, 'staff_categories_json', current);
          changes.push(['categoria BP', category.name, name]);
        } else {
          throw new Error('Ação de categoria BP inválida.');
        }
      }
    } else if (section === 'staff-members') {
      // A categoria escolhida antes de abrir o formulário vem no customId e tem prioridade.
      const categoryId = channelId || choice(interaction, 'category');
      const categories = managedStaffCategories(guild.id);
      const category = categories.find((item) => item.id === categoryId);
      if (!category) throw new Error('Selecione uma categoria BP criada no painel.');
      const selectedUsers = interaction.fields.getSelectedUsers('members');
      const memberIds = [...(selectedUsers?.values() || [])]
        .filter((user) => !user.bot)
        .map((user) => user.id);
      if (memberIds.length > MAX_COMPONENT_OPTIONS) throw new Error('Selecione no máximo 25 membros.');
      for (const item of categories) {
        item.member_ids = item.id === category.id
          ? memberIds
          : (item.member_ids || []).filter((id) => !memberIds.includes(id));
      }
      pointSystem.setSetting(guild.id, 'staff_categories_json', categories);
      changes.push(['membros da categoria BP', category.name, `${memberIds.length} membro(s)`]);
    } else if (section === 'goal-visual') {
      const hours = validateNumber(text(interaction, 'goal'), { min: 0, max: 1666, integer: false, label: 'Meta semanal' });
      const title = text(interaction, 'title').trim();
      const description = text(interaction, 'description').trim();
      if (!title || !description) throw new Error('Título e descrição do painel não podem ficar vazios.');
      setPointSettings(guild.id, {
        weekly_goal_minutes: Math.round(hours * 60),
        panel_title: title,
        panel_description: description,
      });
      changes.push(['meta e visual de horas', `${hoursSettingsFor(guild.id).weekly_goal_minutes} min`, `${Math.round(hours * 60)} min · ${title}`]);
    } else if (section === 'hour-channels') {
      const panel = singleChannel(interaction, 'panel');
      const report = singleChannel(interaction, 'report');
      const publish = interaction.fields.getCheckboxGroup('publish') || [];
      for (const channel of [panel, report].filter(Boolean)) verifyTextChannel(channel, guild);
      const current = hoursSettingsFor(guild.id);
      const before = `${current.panel_channel_id || '-'},${current.report_channel_id || '-'}`;
      const channelSettings = {};
      if (panel) channelSettings.panel_channel_id = panel.id;
      if (report) channelSettings.report_channel_id = report.id;
      const frequencyBefore = reportFrequencyOf(current);
      const frequency = choice(interaction, 'auto-report') || frequencyBefore;
      if (!REPORT_FREQUENCY_LABELS[frequency]) throw new Error('Frequência de relatório inválida.');
      channelSettings.auto_report_frequency = frequency;
      if (frequency !== frequencyBefore) {
        changes.push(['relatório automático', REPORT_FREQUENCY_LABELS[frequencyBefore], REPORT_FREQUENCY_LABELS[frequency]]);
      }
      if (frequency !== 'off' && !report && !current.report_channel_id) {
        warnings.push('O relatório automático só é publicado depois que um canal de relatórios for escolhido.');
      }
      if (publish.includes('report') && !callbacks.publishHoursReport) {
        throw new Error('Publicação de relatório não está disponível.');
      }
      setPointSettings(guild.id, channelSettings);
      if (publish.includes('report')) {
        const period = { daily: 'today', monthly: 'month' }[frequency] || 'week';
        try {
          await callbacks.publishHoursReport(guild, period);
        } catch (error) {
          reportError(error, 'publish hours report after saving channels');
          warnings.push(`Os canais foram salvos, mas o relatório não foi publicado: ${error.message || 'erro desconhecido'}.`);
        }
      }
      changes.push(['canais do BP', before, `${panel?.id || current.panel_channel_id || '-'},${report?.id || current.report_channel_id || '-'}`]);
    } else if (section === 'point-rewards') {
      const action = choice(interaction, 'action') || 'none';
      const role = singleRole(interaction, 'role');
      const perHour = validateNumber(text(interaction, 'per-hour') || '0', { min: 0, max: 100000, label: 'Pontos por hora de BP' });
      let rewards = parseRewards(settings.point_rewards_json);
      if (action !== 'none') {
        if (!role) throw new Error('Escolha o cargo da recompensa.');
        if (action === 'upsert') {
          if (role.managed || role.position >= guild.members.me.roles.highest.position) {
            throw new Error('O cargo da recompensa precisa ser um cargo comum abaixo do cargo do bot.');
          }
          const points = validateNumber(text(interaction, 'points'), { min: 1, max: 1_000_000_000, label: 'Pontos' });
          rewards = upsertReward(rewards, role.id, points);
          changes.push(['recompensa de pontos', '—', `${points} pts → <@&${role.id}>`]);
        } else if (action === 'remove') {
          if (!rewards.some((reward) => reward.roleId === role.id)) throw new Error('Esse cargo não é uma recompensa configurada.');
          rewards = rewards.filter((reward) => reward.roleId !== role.id);
          changes.push(['recompensa de pontos', `<@&${role.id}>`, 'removida']);
          if (callbacks.removeRewardRole) {
            callbacks.removeRewardRole(guild, role.id).catch((error) => reportError(error, 'remove reward role'));
          }
        }
      }
      const perHourBefore = Number(settings.bp_points_per_hour) || 0;
      updateSettings(guild.id, { point_rewards_json: JSON.stringify(rewards), bp_points_per_hour: perHour });
      if (perHour !== perHourBefore) changes.push(['pontos por hora de BP', String(perHourBefore), String(perHour)]);
      if (action !== 'none' && callbacks.syncAllRewards) {
        callbacks.syncAllRewards(guild).catch((error) => reportError(error, 'sync point rewards'));
      }
      resultDetails = [
        rewards.length
          ? `🎖️ Recompensas: ${rewards.map((reward) => `${reward.points} pts → <@&${reward.roleId}>`).join(' · ')}`
          : '🎖️ Nenhum cargo de recompensa.',
        perHour ? `⏱️ Cada hora de BP vale ${perHour} ponto(s).` : '⏱️ Horas de BP não viram pontos.',
      ].join('\n');
    } else if (section === 'notices') {
      const selected = interaction.fields.getCheckboxGroup('notices') || [];
      const afk = choice(interaction, 'afk') || 'off';
      pointSystem.setSettings(guild.id, {
        notify_goal_done: selected.includes('goal_done') ? 1 : 0,
        notify_goal_reminder: selected.includes('goal_reminder') ? 1 : 0,
        notify_inactivity: selected.includes('inactivity') ? 1 : 0,
        afk_mode: afk,
      });
      changes.push(['avisos e regra AFK', '—', `${selected.join(', ') || 'nenhum aviso'} · AFK: ${afk}`]);
      if (!(Number(hoursSettingsFor(guild.id).weekly_goal_minutes) > 0) && selected.some((value) => value.startsWith('goal'))) {
        warnings.push('Os avisos de meta só funcionam com uma meta semanal configurada (Meta e visual do BP).');
      }
    } else if (section === 'points-history') {
      if (typeof callbacks.getPointsHistory !== 'function') throw new Error('Histórico de pontos indisponível.');
      const userId = singleUserId(interaction, 'user');
      if (!userId) throw new Error('Selecione um membro.');
      const history = callbacks.getPointsHistory(guild.id, userId, 15);
      const lines = history.map((entry) => {
        const sign = entry.delta > 0 ? '+' : '−';
        const actorText = entry.actor_id ? ` por <@${entry.actor_id}>` : '';
        return `<t:${Math.floor(entry.created_at / 1000)}:d> **${sign}${Math.abs(entry.delta)}** (${entry.points_before} → ${entry.points_after}) · ${entry.source}${actorText}`;
      });
      await interaction.editReply({
        content: `📜 **Histórico de pontos de <@${userId}>**\n${fitLines(lines, 'Nenhuma alteração registrada desde a ativação do histórico.')}`,
        allowedMentions: { parse: [] },
      });
      return;
    } else if (section === 'absence') {
      const userId = singleUserId(interaction, 'user');
      const member = await assertHoursTarget(interaction, userId);
      const start = text(interaction, 'start').trim();
      const end = text(interaction, 'end').trim();
      pointSystem.registerAbsence(guild.id, userId, start, end, text(interaction, 'reason'), interaction.user.id);
      changes.push(['ausência no BP', '—', `<@${member.id}> · ${start} a ${end}`]);
      resultDetails = `🏖️ Ausência de <@${member.id}> registrada de ${start} a ${end}.`;
    } else if (section === 'hour-adjust') {
      const userId = singleUserId(interaction, 'user');
      const member = await assertHoursTarget(interaction, userId);
      const minutes = validateNumber(text(interaction, 'minutes'), { min: -100000, max: 100000, label: 'Minutos' });
      if (minutes === 0) throw new Error('O ajuste não pode ser zero.');
      const reason = text(interaction, 'reason').trim();
      if (!reason) throw new Error('Informe o motivo do ajuste.');
      pointSystem.recordAdjustment(guild.id, userId, pointSystem.dateFor(Date.now()), minutes * 60_000, 'admin_adjustment', reason, interaction.user.id);
      changes.push(['ajuste de horas', '—', `<@${member.id}> · ${minutes} min`]);
    } else if (section === 'hour-close') {
      const userId = singleUserId(interaction, 'user');
      const member = await assertHoursTarget(interaction, userId);
      const closed = await pointSystem.closeMemberSessions(guild, member, interaction.user.id, text(interaction, 'reason').trim() || 'fechamento pelo painel');
      changes.push(['fechar horas', 'ponto aberto', closed ? `<@${member.id}> fechado` : 'nenhuma sessão aberta']);
    } else if (section === 'export') {
      const start = text(interaction, 'start').trim() || '0000-01-01';
      const end = text(interaction, 'end').trim() || pointSystem.dateFor(Date.now());
      if (!pointSystem.isValidDateKey(start) || !pointSystem.isValidDateKey(end) || start > end) throw new Error('Informe datas válidas no formato YYYY-MM-DD e início não posterior ao fim.');
      const attachments = pointSystem.buildExportFiles(guild.id, start, end);
      await interaction.editReply({ content: `Exportação de horas de ${start} a ${end}.`, files: attachments });
      return;
    } else if (section === 'reset') {
      if (text(interaction, 'confirm').trim() !== 'RESETAR') throw new Error('Digite exatamente RESETAR para confirmar.');
      pointSystem.resetGeneral(guild.id, interaction.user.id);
      changes.push(['ranking Geral de horas', 'dados atuais', 'arquivado e reiniciado']);
    } else {
      throw new Error(`A seção ${section} não foi implementada.`);
    }

    // A configuração já está salva; reconciliar sessões/atualizar o painel do BP roda em segundo
    // plano (inclui a espera de 5 s do painel). Antes a resposta ficava presa esperando isso.
    const followUp = ['calls-add', 'calls-edit', 'calls-exceptions', 'staff', 'staff-members', 'notices'].includes(section)
      ? () => pointSystem.reconcile(guild)
      : ['goal-visual', 'hour-adjust', 'reset', 'hour-close', 'hour-channels', 'absence'].includes(section)
        ? () => pointSystem.refresh(guild)
        : null;
    if (followUp) {
      try {
        Promise.resolve(followUp()).catch((error) => reportError(error, `refresh after saving ${section}`));
      } catch (error) {
        reportError(error, `refresh after saving ${section}`);
      }
    }
    for (const [name, before, after] of changes) await logChangeSafely(interaction, name, before, after, warnings);
    refreshFixedConfigPanelSafely(guild);
    const status = `✅ Salvo: ${SECTIONS.find(([id]) => id === section)?.[1] || section}${resultDetails ? `\n${resultDetails}` : ''}${warnings.length ? `\n⚠️ ${warnings.join('\n⚠️ ')}` : ''}`;
    const payload = section === 'layout'
      ? layoutPreviewPayload(guild, status)
      : CATEGORIES.some((item) => item.id === categoryId)
        ? categoryPayload(guild, categoryId, Date.now(), status)
        : categoriesPayload(guild, Date.now(), status);
    return interaction.editReply(payload);
  };


  const handleInteraction = async (interaction) => {
    try {
      if (interaction.isChatInputCommand && interaction.isChatInputCommand() && interaction.commandName === 'config') {
        if (!await canOpenPanel(interaction)) return interaction.reply({ content: 'Use um cargo de controle (geral, pontos ou BP) ou de moderação para abrir o painel.', flags: MessageFlags.Ephemeral });
        const channel = interaction.options.getChannel('publicar');
        if (channel) return await publishFixedConfigPanel(interaction, channel);
        return await interaction.reply(welcomePayload(interaction.guild));
      }
      if (interaction.customId === 'config:open' && interaction.isButton && interaction.isButton()) {
        if (!await canOpenPanel(interaction)) return interaction.reply({ content: 'Use um cargo de controle (geral, pontos ou BP) ou de moderação para abrir o painel.', flags: MessageFlags.Ephemeral });
        return await openPanel(interaction);
      }
      if (typeof interaction.customId !== 'string' || !interaction.customId.startsWith('config:')) return false;
      let scopedSection = null;
      if (interaction.isModalSubmit?.() && interaction.customId.startsWith('config:modal:')) {
        scopedSection = interaction.customId.split(':')[2];
      } else if (interaction.customId.startsWith('config:layout-edit:')
        || interaction.customId.startsWith('config:layout-back:')) {
        scopedSection = 'layout';
      } else if (interaction.isStringSelectMenu?.() && interaction.customId.startsWith('config:section:')) {
        scopedSection = interaction.values[0];
      }
      // Entrar numa categoria (ou escolher uma tela dentro dela) exige acesso àquela categoria.
      // A negação é uma resposta privada: o painel da pessoa continua aberto como estava.
      const enteredCategory = interaction.isStringSelectMenu?.()
        ? interaction.customId.startsWith('config:categories:')
          ? interaction.values?.[0]
          : interaction.customId.startsWith('config:section:') ? interaction.customId.split(':')[2] : null
        : null;
      if (enteredCategory && !await canAccessCategory(interaction, enteredCategory)) {
        return interaction.reply(await deniedCategoryPayload(interaction, enteredCategory));
      }
      const canBrowseCategory = Boolean(enteredCategory) && interaction.customId.startsWith('config:categories:');
      const canReturnToCategories = interaction.customId.startsWith('config:home:');
      const scopedAllowed = scopedSection && HOURS_ADMIN_SECTIONS.has(scopedSection)
        && canManageHours(interaction);
      const scopedModerationAllowed = scopedSection && MODERATION_SECTIONS.has(scopedSection)
        && canManageModeration(interaction);
      const scopedPointsAllowed = scopedSection && POINTS_SECTIONS.has(scopedSection)
        && canManagePoints(interaction);
      if (!await canUse(interaction) && !canBrowseCategory && !canReturnToCategories
        && !scopedAllowed && !scopedModerationAllowed && !scopedPointsAllowed) {
        return interaction.reply({ content: 'Esta configuração exige o cargo de controle geral ou o cargo de controle do sistema correspondente (pontos, BP ou moderação).', flags: MessageFlags.Ephemeral });
      }
      if (interaction.isModalSubmit && interaction.isModalSubmit()) return await handleModal(interaction);
      if (interaction.isButton && interaction.isButton()) {
        if (interaction.customId.startsWith('config:layout-edit:')) {
          const [, , , issuedAt] = interaction.customId.split(':');
          if (isExpired(interaction, issuedAt)) return interaction.reply({ content: 'Esta configuração expirou. Abra de novo com /config.', flags: MessageFlags.Ephemeral });
          return interaction.showModal(makeModal('layout', interaction.guild, { issuedAt, categoryId: 'server' }));
        }
        if (interaction.customId.startsWith('config:layout-back:')) {
          const [, , , issuedAt] = interaction.customId.split(':');
          if (isExpired(interaction, issuedAt)) return interaction.reply({ content: 'Esta configuração expirou. Abra de novo com /config.', flags: MessageFlags.Ephemeral });
          return interaction.update(categoryPayload(interaction.guild, 'server', Date.now()));
        }
        if (interaction.customId.startsWith('config:home:')) {
          const [, , issuedAt] = interaction.customId.split(':');
          if (isExpired(interaction, issuedAt)) return interaction.reply({ content: 'Esta configuração expirou. Abra de novo com /config.', flags: MessageFlags.Ephemeral });
          return interaction.update(categoriesPayload(interaction.guild, Date.now()));
        }
        if (interaction.customId.startsWith('config:calls-page:')) {
          const [, , type, page, categoryId, issuedAt] = interaction.customId.split(':');
          if (isExpired(interaction, issuedAt)) return interaction.reply({ content: 'Esta configuração expirou. Abra de novo com /config.', flags: MessageFlags.Ephemeral });
          return interaction.update(serviceCallSelectPayload(interaction.guild, type === 'remove' ? 'calls-remove' : type, Number(page), categoryId, issuedAt));
        }
        if (interaction.customId.startsWith('config:equivalents:')) return await respondWithEquivalents(interaction);
      }
      if (interaction.isStringSelectMenu && interaction.isStringSelectMenu()) {
        if (interaction.customId.startsWith('config:categories:')) {
          const [, , issuedAt] = interaction.customId.split(':');
          if (isExpired(interaction, issuedAt)) return interaction.reply({ content: 'Esta configuração expirou. Abra de novo com /config.', flags: MessageFlags.Ephemeral });
          const categoryId = interaction.values[0];
          if (!CATEGORIES.some((category) => category.id === categoryId)) throw new Error('Categoria de configuração inválida.');
          return interaction.update(categoryPayload(interaction.guild, categoryId, Date.now()));
        }
        if (interaction.customId.startsWith('config:section:')) {
          const [, , categoryId, issuedAt] = interaction.customId.split(':');
          if (isExpired(interaction, issuedAt)) return interaction.reply({ content: 'Esta configuração expirou. Abra de novo com /config.', flags: MessageFlags.Ephemeral });
          const section = interaction.values[0];
          const category = CATEGORIES.find((item) => item.id === categoryId);
          if (!category || !category.sections.includes(section)) throw new Error('A opção selecionada não pertence a essa categoria.');
          return await showSection(interaction, section, issuedAt, categoryId);
        }
        if (interaction.customId.startsWith('config:remove-calls:')) {
          const [, , , issuedAt, categoryId] = interaction.customId.split(':');
          if (isExpired(interaction, issuedAt)) return interaction.reply({ content: 'Esta configuração expirou. Abra de novo com /config.', flags: MessageFlags.Ephemeral });
          await interaction.deferUpdate();
          const ids = interaction.values;
          const previous = configuredCalls(interaction.guildId);
          const list = previous.filter((entry) => !ids.includes(entry.id));
          for (const entry of list) {
            if (entry.type === 'category' && entry.exceptions) entry.exceptions = entry.exceptions.filter((id) => !ids.includes(id));
          }
          pointSystem.setSetting(interaction.guildId, 'service_voice_channels_json', list);
          const warnings = [];
          try {
            await pointSystem.reconcile(interaction.guild);
          } catch (error) {
            reportError(error, 'reconcile after removing service calls');
            warnings.push('A lista foi salva, mas a reconciliação de pontos falhou.');
          }
          await logChangeSafely(interaction, 'calls de serviço', `${previous.length} cadastradas`, `${list.length} cadastradas`, warnings);
          const status = `✅ Removidas ${ids.length} call(s)/categoria(s).${warnings.length ? `\n⚠️ ${warnings.join('\n⚠️ ')}` : ''}`;
          const payload = categoryPayload(interaction.guild, categoryId, Date.now(), status);
          delete payload.flags;
          return interaction.editReply(payload);
        }
        if (interaction.customId.startsWith('config:choose-staff:')) {
          const [, , issuedAt, categoryId] = interaction.customId.split(':');
          if (isExpired(interaction, issuedAt)) return interaction.reply({ content: 'Esta configuração expirou. Abra de novo com /config.', flags: MessageFlags.Ephemeral });
          const staffCategoryId = interaction.values[0];
          if (!managedStaffCategories(interaction.guildId).some((category) => category.id === staffCategoryId)) {
            throw new Error('A categoria BP selecionada não existe mais.');
          }
          return interaction.showModal(makeModal('staff-members', interaction.guild, { issuedAt, categoryId, channelId: staffCategoryId }));
        }
        if (interaction.customId.startsWith('config:choose-call:')) {
          const [, , section, , issuedAt, categoryId] = interaction.customId.split(':');
          if (isExpired(interaction, issuedAt)) return interaction.reply({ content: 'Esta configuração expirou. Abra de novo com /config.', flags: MessageFlags.Ephemeral });
          const id = interaction.values[0];
          const item = configuredCalls(interaction.guildId).find((entry) => entry.id === id);
          if (!item) throw new Error('A call selecionada não está mais cadastrada.');
          if (section === 'calls-exceptions') {
            const modal = makeModal(section, interaction.guild, { issuedAt, categoryId, channelId: id });
            return interaction.showModal(modal);
          }
          return interaction.showModal(makeModal(section, interaction.guild, {
            issuedAt,
            categoryId,
            channelId: id,
            activity: item.activity || '',
          }));
        }
      }
      return false;
    } catch (error) {
      if (error && (error.code === 10062 || error.code === 40060)) return false;
      if (interaction.isRepliable && interaction.isRepliable()) {
        const payload = { content: error.message || 'Falha ao atualizar as configurações.', flags: MessageFlags.Ephemeral };
        if (interaction.deferred && interaction.editReply) {
          delete payload.flags;
          await interaction.editReply(payload).catch(() => {});
        } else if (interaction.replied) await interaction.followUp(payload).catch(() => {});
        else await interaction.reply(payload).catch(() => {});
      }
      reportError(error, `interaction ${interaction.customId || interaction.commandName}`);
      return true;
    }
  };

  return {
    handleInteraction,
    canUse,
    panelPayload: categoriesPayload,
    categoryPayload,
    panelSummary,
    makeModal,
    publishFixedConfigPanel,
    refreshFixedConfigPanel,
  };
}

module.exports = { createConfigPanel, SECTIONS, CATEGORIES, PREFIX_FIELDS };
