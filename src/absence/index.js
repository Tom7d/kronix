// Sistema de ausência: o membro clica no painel, preenche um formulário (motivo, início e volta),
// o pedido vai para o canal dos responsáveis com os botões Aceitar/Recusar e o membro recebe a
// resposta por DM. Pedidos aceitos com datas reconhecidas também entram como ausência no BP.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');

const MAX_RESPONSIBLES = 5;
const MAX_RANGE_DAYS = 366;
const MAX_REASON = 300;
const MAX_DATE_TEXT = 60;
const COLORS = { pending: '#f1c40f', approved: '#2ecc71', rejected: '#e74c3c', cancelled: '#95a5a6' };

const WEEKDAYS = { domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6 };
const MONTHS = {
  janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6,
  julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
};
const MONTH_PATTERN = new RegExp(`\\b(\\d{1,2})\\s*(?:de\\s+)?(${Object.keys(MONTHS).join('|')})\\b`);

// ---- Datas (texto livre → AAAA-MM-DD) --------------------------------------------------------

function normalize(text) {
  return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

function keyFromParts(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function addDays(key, days) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function formatDateKey(key) {
  if (!key) return '';
  const [year, month, day] = key.split('-');
  return `${day}/${month}/${year}`;
}

// "dd/mm" sem ano usa o ano atual; se essa data já passou há mais de 2 meses, é do ano seguinte
// (ex.: em dezembro, "05/01" é janeiro do próximo ano).
function withYear(today, day, month, yearText) {
  if (yearText) {
    let year = Number(yearText);
    if (year < 100) year += 2000;
    return keyFromParts(year, month, day);
  }
  const currentYear = Number(today.slice(0, 4));
  const key = keyFromParts(currentYear, month, day);
  if (key && daysBetween(key, today) > 60) return keyFromParts(currentYear + 1, month, day);
  return key;
}

// Entende o que as pessoas costumam escrever: "agora", "hj 17 horas", "amanhã", "15/11",
// "15 de novembro", "em 3 dias", "sexta". Retorna null quando não dá para saber ("n sei").
function parseDateText(text, today) {
  const value = normalize(text);
  if (!value) return null;
  let match = value.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (match) return keyFromParts(Number(match[1]), Number(match[2]), Number(match[3]));
  match = value.match(/\b(\d{1,2})\s*[/.]\s*(\d{1,2})(?:\s*[/.]\s*(\d{2,4}))?\b/);
  if (match) return withYear(today, Number(match[1]), Number(match[2]), match[3]);
  match = value.match(MONTH_PATTERN);
  if (match) return withYear(today, Number(match[1]), MONTHS[match[2]]);
  if (/depois de amanha/.test(value)) return addDays(today, 2);
  if (/\bamanha\b/.test(value)) return addDays(today, 1);
  if (/\bontem\b/.test(value)) return addDays(today, -1);
  match = value.match(/\b(\d{1,3})\s*(dias?|semanas?)\b/);
  if (match) return addDays(today, Number(match[1]) * (match[2].startsWith('semana') ? 7 : 1));
  if (/semana que vem|proxima semana/.test(value)) return addDays(today, 7);
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  for (const [name, day] of Object.entries(WEEKDAYS)) {
    if (new RegExp(`\\b${name}\\b`).test(value)) return addDays(today, (day - weekday + 7) % 7);
  }
  if (/\b(hoje|hj|agora|ja|imediatamente)\b/.test(value)) return today;
  return null;
}

// Início e volta reconhecidos. A volta é o dia em que a pessoa retorna; a ausência no BP vai do
// início até o dia anterior à volta (ou só o dia do início, se ela volta no mesmo dia).
function parseRange(startText, returnText, today) {
  const start = parseDateText(startText, today);
  let back = parseDateText(returnText, today);
  if (!start || !back || back < start || daysBetween(start, back) > MAX_RANGE_DAYS) back = null;
  return { start, back };
}

function bpRange(request) {
  if (!request.start_date || !request.return_date) return null;
  const end = request.return_date > request.start_date ? addDays(request.return_date, -1) : request.start_date;
  return { start: request.start_date, end };
}

function cleanText(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeList(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

// ---- Sistema -----------------------------------------------------------------------------------

function createAbsenceSystem({
  client,
  database,
  pointSystem = null,
  baseEmbed = null,
  isManager = () => false,
  sendLog = null,
  log = console,
  now = () => Date.now(),
} = {}) {
  if (!client || !database) throw new TypeError('createAbsenceSystem requires client and database');

  database.exec(`
    CREATE TABLE IF NOT EXISTS absence_settings (
      guild_id TEXT PRIMARY KEY,
      panel_channel_id TEXT,
      panel_message_id TEXT,
      review_channel_id TEXT,
      approved_channel_id TEXT,
      reviewer_roles_json TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS absence_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      start_text TEXT NOT NULL,
      return_text TEXT NOT NULL,
      start_date TEXT,
      return_date TEXT,
      responsible_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected', 'cancelled')),
      review_channel_id TEXT,
      review_message_id TEXT,
      reviewer_id TEXT,
      review_reason TEXT,
      bp_note TEXT,
      dm_status TEXT,
      created_at INTEGER NOT NULL,
      reviewed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_absence_requests_user ON absence_requests (guild_id, user_id, status);
  `);

  const q = {
    getConfig: database.prepare('SELECT * FROM absence_settings WHERE guild_id = ?'),
    saveConfig: database.prepare(`
      INSERT INTO absence_settings (guild_id, panel_channel_id, panel_message_id, review_channel_id, approved_channel_id, reviewer_roles_json, updated_at)
      VALUES (@guild_id, @panel_channel_id, @panel_message_id, @review_channel_id, @approved_channel_id, @reviewer_roles_json, @updated_at)
      ON CONFLICT(guild_id) DO UPDATE SET
        panel_channel_id = excluded.panel_channel_id,
        panel_message_id = excluded.panel_message_id,
        review_channel_id = excluded.review_channel_id,
        approved_channel_id = excluded.approved_channel_id,
        reviewer_roles_json = excluded.reviewer_roles_json,
        updated_at = excluded.updated_at
    `),
    insert: database.prepare(`
      INSERT INTO absence_requests (guild_id, user_id, reason, start_text, return_text, start_date, return_date, responsible_ids_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    get: database.prepare('SELECT * FROM absence_requests WHERE id = ? AND guild_id = ?'),
    pendingFor: database.prepare("SELECT * FROM absence_requests WHERE guild_id = ? AND user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1"),
    setMessage: database.prepare('UPDATE absence_requests SET review_channel_id = ?, review_message_id = ? WHERE id = ?'),
    // Só muda se ainda estiver pendente: dois responsáveis clicando juntos não analisam duas vezes.
    decide: database.prepare(`
      UPDATE absence_requests SET status = ?, reviewer_id = ?, review_reason = ?, reviewed_at = ?
      WHERE id = ? AND guild_id = ? AND status = 'pending'
    `),
    cancel: database.prepare(`
      UPDATE absence_requests SET status = 'cancelled', reviewed_at = ?
      WHERE id = ? AND guild_id = ? AND user_id = ? AND status = 'pending'
    `),
    setResult: database.prepare('UPDATE absence_requests SET bp_note = ?, dm_status = ? WHERE id = ?'),
    recent: database.prepare('SELECT * FROM absence_requests WHERE guild_id = ? ORDER BY id DESC LIMIT ?'),
  };

  const report = (error, context) => {
    if (log && typeof log.error === 'function') log.error(`[AUSENCIA] ${context}`, error);
  };
  const today = () => (pointSystem && typeof pointSystem.dateFor === 'function'
    ? pointSystem.dateFor(now())
    : new Date(now()).toISOString().slice(0, 10));
  const embedFor = (guildId) => (typeof baseEmbed === 'function' ? baseEmbed(guildId) : new EmbedBuilder().setTimestamp());

  const getConfig = (guildId) => {
    const row = q.getConfig.get(guildId);
    return {
      guild_id: guildId,
      panel_channel_id: row?.panel_channel_id || null,
      panel_message_id: row?.panel_message_id || null,
      review_channel_id: row?.review_channel_id || null,
      approved_channel_id: row?.approved_channel_id || null,
      reviewer_roles: safeList(row?.reviewer_roles_json),
    };
  };

  const saveConfig = (guildId, values) => {
    const current = getConfig(guildId);
    const next = { ...current, ...values };
    q.saveConfig.run({
      guild_id: guildId,
      panel_channel_id: next.panel_channel_id || null,
      panel_message_id: next.panel_message_id || null,
      review_channel_id: next.review_channel_id || null,
      approved_channel_id: next.approved_channel_id || null,
      reviewer_roles_json: JSON.stringify(Array.isArray(next.reviewer_roles) ? next.reviewer_roles : []),
      updated_at: now(),
    });
    return getConfig(guildId);
  };

  const textChannel = async (guild, channelId) => {
    if (!channelId) return null;
    const channel = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
    return channel && channel.isTextBased && channel.isTextBased() ? channel : null;
  };

  const canSend = (channel, guild) => {
    const permissions = channel.permissionsFor ? channel.permissionsFor(guild.members.me) : null;
    return !permissions || permissions.has([
      PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
    ]);
  };

  const ephemeral = (interaction, content, components = []) => {
    const payload = { content, components, allowedMentions: { parse: [] } };
    if (interaction.deferred || interaction.replied) return interaction.editReply(payload);
    return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  };

  // ---- Mensagens ----

  const panelPayload = (guildId) => ({
    embeds: [embedFor(guildId)
      .setTitle('🏖️ Registro de ausência')
      .setDescription([
        'Vai ficar fora? Clique no botão abaixo e preencha:',
        '• **Motivo** da ausência',
        '• **Início** — ex.: `agora`, `hoje 18h`, `amanhã`, `15/11`',
        '• **Volta** — ex.: `hoje 17h`, `amanhã`, `20/11`, `em 3 dias`',
        '• **Responsáveis** que devem ser avisados (opcional)',
        '',
        'Os responsáveis analisam o pedido e você recebe a resposta **por DM**.',
      ].join('\n'))],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('absence:open').setLabel('Informar ausência').setEmoji('📝').setStyle(ButtonStyle.Primary),
    )],
  });

  const dateLine = (textValue, dateKey) => `${textValue}${dateKey ? ` · ${formatDateKey(dateKey)}` : ''}`;

  const detailLines = (request) => {
    const responsibles = safeList(request.responsible_ids_json);
    return [
      `**Nome:** <@${request.user_id}>`,
      `**Motivo:** ${request.reason}`,
      `**Início:** ${dateLine(request.start_text, request.start_date)}`,
      `**Volta:** ${dateLine(request.return_text, request.return_date)}`,
      `**Responsável:** ${responsibles.map((id) => `<@${id}>`).join(' ') || '—'}`,
    ];
  };

  const statusText = (request) => {
    const when = request.reviewed_at ? ` · <t:${Math.floor(request.reviewed_at / 1000)}:R>` : '';
    if (request.status === 'approved') return `✅ Aceita por <@${request.reviewer_id}>${when}`;
    if (request.status === 'rejected') {
      return `❌ Recusada por <@${request.reviewer_id}>${when}\n**Motivo da recusa:** ${request.review_reason || '—'}`;
    }
    if (request.status === 'cancelled') return `🚫 Cancelada pelo membro${when}`;
    return '⏳ Aguardando análise de um responsável.';
  };

  const reviewPayload = (guildId, request) => {
    const responsibles = safeList(request.responsible_ids_json);
    const fields = [{ name: 'Situação', value: statusText(request).slice(0, 1024) }];
    if (request.bp_note) fields.push({ name: 'BP', value: request.bp_note.slice(0, 1024), inline: true });
    if (request.dm_status) {
      fields.push({
        name: 'Aviso por DM',
        value: request.dm_status === 'sent' ? '📬 Membro avisado' : '⚠️ Não consegui avisar (DMs fechadas)',
        inline: true,
      });
    }
    const embed = embedFor(guildId)
      .setColor(COLORS[request.status] || COLORS.pending)
      .setTitle(`🏖️ Pedido de ausência #${request.id}`)
      .setDescription(detailLines(request).join('\n').slice(0, 4000))
      .addFields(fields);
    const pending = request.status === 'pending';
    // Enquanto pendente, marca os cargos que podem aceitar/recusar e as pessoas que o membro escolheu.
    const reviewerRoles = pending ? getConfig(guildId).reviewer_roles : [];
    const mentions = [
      ...reviewerRoles.map((id) => `<@&${id}>`),
      ...(pending ? responsibles.map((id) => `<@${id}>`) : []),
    ];
    return {
      content: mentions.join(' '),
      embeds: [embed],
      components: pending ? [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`absence:approve:${request.id}`).setLabel('Aceitar').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`absence:reject:${request.id}`).setLabel('Recusar').setEmoji('❌').setStyle(ButtonStyle.Danger),
      )] : [],
      allowedMentions: { users: pending ? responsibles : [], roles: reviewerRoles },
    };
  };

  const dmPayload = (guild, request) => {
    const approved = request.status === 'approved';
    const lines = [
      `Servidor: **${guild.name || guild.id}** · pedido #${request.id}`,
      '',
      `**Motivo:** ${request.reason}`,
      `**Início:** ${dateLine(request.start_text, request.start_date)}`,
      `**Volta:** ${dateLine(request.return_text, request.return_date)}`,
      '',
      approved ? `Aceita por <@${request.reviewer_id}>.` : `Recusada por <@${request.reviewer_id}>.`,
    ];
    if (!approved) lines.push(`**Motivo da recusa:** ${request.review_reason || '—'}`);
    return {
      embeds: [embedFor(guild.id)
        .setColor(approved ? COLORS.approved : COLORS.rejected)
        .setTitle(approved ? '✅ Sua ausência foi aceita' : '❌ Sua ausência foi recusada')
        .setDescription(lines.join('\n').slice(0, 4000))],
    };
  };

  const requestModal = () => {
    const input = (id, style, max, { required = true, value, placeholder } = {}) => {
      const builder = new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(max);
      if (value) builder.setValue(value);
      if (placeholder) builder.setPlaceholder(placeholder);
      return builder;
    };
    return new ModalBuilder()
      .setCustomId('absence:submit')
      .setTitle('Registrar ausência')
      .addLabelComponents(
        new LabelBuilder().setLabel('Motivo').setDescription('Por que você vai se ausentar?')
          .setTextInputComponent(input('reason', TextInputStyle.Paragraph, MAX_REASON, { placeholder: 'Ex.: visita em casa, viagem, pessoal' })),
        new LabelBuilder().setLabel('Início').setDescription('Ex.: agora, hoje 18h, amanhã, 15/11')
          .setTextInputComponent(input('start', TextInputStyle.Short, MAX_DATE_TEXT, { value: 'agora' })),
        new LabelBuilder().setLabel('Volta').setDescription('Ex.: hoje 17h, amanhã, 20/11, em 3 dias')
          .setTextInputComponent(input('return', TextInputStyle.Short, MAX_DATE_TEXT, { placeholder: 'Quando você volta?' })),
        new LabelBuilder().setLabel('Responsáveis (opcional)').setDescription('Quem deve ser avisado do seu pedido')
          .setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('responsibles')
            .setMinValues(0).setMaxValues(MAX_RESPONSIBLES).setRequired(false).setPlaceholder('Escolha até 5 pessoas')),
      );
  };

  const rejectModal = (id) => new ModalBuilder()
    .setCustomId(`absence:reject-modal:${id}`)
    .setTitle(`Recusar ausência #${id}`)
    .addLabelComponents(new LabelBuilder().setLabel('Motivo da recusa').setDescription('O membro recebe este motivo por DM.')
      .setTextInputComponent(new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Paragraph)
        .setRequired(true).setMaxLength(MAX_REASON)));

  const cancelRow = (request) => new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`absence:cancel:${request.id}`).setLabel(`Cancelar pedido #${request.id}`).setStyle(ButtonStyle.Secondary),
  );

  // ---- Painel ----

  const publishPanel = async (guild, channel) => {
    if (!channel || !channel.isTextBased || !channel.isTextBased()) throw new Error('Escolha um canal de texto para o painel de ausência.');
    if (!canSend(channel, guild)) throw new Error(`O bot precisa de Ver canal, Enviar mensagens e Incorporar links em #${channel.name}.`);
    const config = getConfig(guild.id);
    const oldChannel = await textChannel(guild, config.panel_channel_id);
    const oldMessage = oldChannel && config.panel_message_id
      ? await oldChannel.messages.fetch(config.panel_message_id).catch(() => null)
      : null;
    const payload = panelPayload(guild.id);
    const editable = oldMessage && oldChannel.id === channel.id && oldMessage.author?.id === client.user.id;
    const message = editable ? await oldMessage.edit(payload) : await channel.send(payload);
    if (oldMessage && !editable) await oldMessage.delete().catch((error) => report(error, 'remove old panel'));
    saveConfig(guild.id, { panel_channel_id: channel.id, panel_message_id: message.id });
    return message;
  };

  // Na inicialização: se a mensagem do painel sumiu, publica de novo (não edita se ela existe).
  const recoverPanel = async (guild) => {
    const config = getConfig(guild.id);
    if (!config.panel_channel_id) return false;
    const channel = await textChannel(guild, config.panel_channel_id);
    if (!channel) return false;
    const message = config.panel_message_id
      ? await channel.messages.fetch(config.panel_message_id).catch(() => null)
      : null;
    if (message) return false;
    const created = await channel.send(panelPayload(guild.id)).catch((error) => {
      report(error, `recover panel guild=${guild.id}`);
      return null;
    });
    if (created) saveConfig(guild.id, { panel_message_id: created.id });
    return Boolean(created);
  };

  // ---- Permissões ----

  const reviewDenial = (interaction, request) => {
    const guild = interaction.guild;
    const isOwner = guild.ownerId === interaction.user.id;
    if (request.user_id === interaction.user.id && !isOwner) {
      return 'Você não pode analisar o seu próprio pedido de ausência.';
    }
    if (isOwner) return null;
    const permissions = interaction.memberPermissions;
    if (permissions?.has?.(PermissionFlagsBits.ManageGuild) || permissions?.has?.(PermissionFlagsBits.Administrator)) return null;
    const member = interaction.member;
    if (isManager(member, guild)) return null;
    const roleIds = member?.roles?.cache ? [...member.roles.cache.keys()] : (Array.isArray(member?.roles) ? member.roles : []);
    if (getConfig(guild.id).reviewer_roles.some((roleId) => roleIds.includes(roleId))) return null;
    return 'Somente os responsáveis pelas ausências podem aceitar ou recusar pedidos.';
  };

  // ---- Ações ----

  const editReviewMessage = async (guild, request) => {
    const channel = await textChannel(guild, request.review_channel_id);
    const message = channel && request.review_message_id
      ? await channel.messages.fetch(request.review_message_id).catch(() => null)
      : null;
    if (message) await message.edit(reviewPayload(guild.id, request)).catch((error) => report(error, `edit review #${request.id}`));
  };

  const registerInBp = (guild, request, reviewerId) => {
    if (!pointSystem || typeof pointSystem.registerAbsence !== 'function') return null;
    const range = bpRange(request);
    if (!range) return '⚠️ Datas não reconhecidas: não entrou no BP (use `/bp-ausencia` se precisar).';
    try {
      pointSystem.registerAbsence(guild.id, request.user_id, range.start, range.end,
        `Ausência #${request.id}: ${request.reason}`.slice(0, MAX_REASON), reviewerId);
      if (typeof pointSystem.refresh === 'function') {
        Promise.resolve(pointSystem.refresh(guild)).catch((error) => report(error, 'refresh BP after absence'));
      }
      return range.start === range.end
        ? `🗓️ Registrada no BP: ${formatDateKey(range.start)}`
        : `🗓️ Registrada no BP: ${formatDateKey(range.start)} a ${formatDateKey(range.end)}`;
    } catch (error) {
      report(error, `register BP absence #${request.id}`);
      return `⚠️ Não entrou no BP: ${error.message}`;
    }
  };

  const notifyMember = async (guild, request) => {
    try {
      const user = await client.users.fetch(request.user_id);
      await user.send(dmPayload(guild, request));
      return 'sent';
    } catch (error) {
      // 50007 = o membro não aceita DMs do bot. Outros erros são registrados.
      if (error?.code !== 50007) report(error, `DM absence #${request.id}`);
      return 'failed';
    }
  };

  const postApproved = async (guild, request) => {
    const channel = await textChannel(guild, getConfig(guild.id).approved_channel_id);
    if (!channel) return;
    const embed = embedFor(guild.id)
      .setColor(COLORS.approved)
      .setTitle('🏖️ Ausência')
      .setDescription([...detailLines(request), '', statusText(request)].join('\n').slice(0, 4000));
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } })
      .catch((error) => report(error, `post approved #${request.id}`));
  };

  const finishDecision = async (interaction, request, status, reason) => {
    const { guild } = interaction;
    const changed = q.decide.run(status, interaction.user.id, reason, now(), request.id, guild.id).changes;
    if (!changed) {
      return interaction.followUp({ content: 'Esse pedido já foi analisado por outra pessoa.', flags: MessageFlags.Ephemeral });
    }
    let updated = q.get.get(request.id, guild.id);
    const bpNote = status === 'approved' ? registerInBp(guild, updated, interaction.user.id) : null;
    const dmStatus = await notifyMember(guild, updated);
    q.setResult.run(bpNote, dmStatus, request.id);
    updated = q.get.get(request.id, guild.id);
    await interaction.editReply(reviewPayload(guild.id, updated));
    if (status === 'approved') await postApproved(guild, updated);
    if (typeof sendLog === 'function') {
      const embed = embedFor(guild.id)
        .setColor(COLORS[status])
        .setTitle(status === 'approved' ? 'Ausência aceita' : 'Ausência recusada')
        .setDescription([...detailLines(updated), '', statusText(updated)].join('\n').slice(0, 4000));
      Promise.resolve(sendLog(guild, embed)).catch((error) => report(error, 'log decision'));
    }
    return updated;
  };

  const handleOpen = async (interaction) => {
    const config = getConfig(interaction.guildId);
    if (!config.review_channel_id) {
      return ephemeral(interaction, 'O sistema de ausência ainda não foi configurado (falta o canal dos responsáveis). Avise a administração.');
    }
    const pending = q.pendingFor.get(interaction.guildId, interaction.user.id);
    if (pending) {
      return ephemeral(interaction, `Você já tem o pedido **#${pending.id}** aguardando análise. Aguarde a resposta ou cancele-o para enviar outro.`, [cancelRow(pending)]);
    }
    return interaction.showModal(requestModal());
  };

  const handleSubmit = async (interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild } = interaction;
    const config = getConfig(guild.id);
    const reviewChannel = await textChannel(guild, config.review_channel_id);
    if (!reviewChannel) {
      return ephemeral(interaction, 'O canal dos responsáveis não está configurado ou não existe mais. Avise a administração.');
    }
    const pending = q.pendingFor.get(guild.id, interaction.user.id);
    if (pending) {
      return ephemeral(interaction, `Você já tem o pedido **#${pending.id}** aguardando análise.`, [cancelRow(pending)]);
    }
    const reason = cleanText(interaction.fields.getTextInputValue('reason'), MAX_REASON);
    const startText = cleanText(interaction.fields.getTextInputValue('start'), MAX_DATE_TEXT) || 'agora';
    const returnText = cleanText(interaction.fields.getTextInputValue('return'), MAX_DATE_TEXT);
    if (!reason || !returnText) return ephemeral(interaction, 'Preencha o motivo e quando você volta.');
    let selected = [];
    try {
      selected = [...(interaction.fields.getSelectedUsers('responsibles')?.values() || [])];
    } catch {
      selected = [];
    }
    const responsibles = [...new Set(selected.filter((user) => user && !user.bot && user.id !== interaction.user.id).map((user) => user.id))]
      .slice(0, MAX_RESPONSIBLES);
    const range = parseRange(startText, returnText, today());
    const { lastInsertRowid } = q.insert.run(
      guild.id, interaction.user.id, reason, startText, returnText, range.start, range.back,
      JSON.stringify(responsibles), now(),
    );
    const request = q.get.get(Number(lastInsertRowid), guild.id);
    let message;
    try {
      message = await reviewChannel.send(reviewPayload(guild.id, request));
    } catch (error) {
      q.cancel.run(now(), request.id, guild.id, interaction.user.id);
      report(error, `send review #${request.id}`);
      return ephemeral(interaction, 'Não consegui enviar seu pedido ao canal dos responsáveis (permissão do bot). Avise a administração.');
    }
    q.setMessage.run(reviewChannel.id, message.id, request.id);
    const dateNote = range.start && range.back ? '' : '\nℹ️ Não reconheci alguma das datas; os responsáveis vão ver exatamente o que você escreveu.';
    return ephemeral(interaction, `✅ Pedido de ausência **#${request.id}** enviado aos responsáveis. Você vai receber a resposta **por DM** — deixe suas mensagens diretas abertas para este servidor.${dateNote}`);
  };

  const loadForReview = async (interaction, idText) => {
    const request = q.get.get(Number(idText), interaction.guildId);
    if (!request) {
      await ephemeral(interaction, 'Não encontrei esse pedido de ausência.');
      return null;
    }
    const denial = reviewDenial(interaction, request);
    if (denial) {
      await ephemeral(interaction, denial);
      return null;
    }
    if (request.status !== 'pending') {
      await ephemeral(interaction, 'Esse pedido já foi analisado.');
      return null;
    }
    return request;
  };

  const handleCancel = async (interaction, idText) => {
    const changed = q.cancel.run(now(), Number(idText), interaction.guildId, interaction.user.id).changes;
    if (!changed) return interaction.update({ content: 'Esse pedido já foi analisado ou cancelado.', components: [] });
    await interaction.update({ content: `🚫 Pedido #${idText} cancelado. Você já pode enviar um novo.`, components: [] });
    const request = q.get.get(Number(idText), interaction.guildId);
    if (request) await editReviewMessage(interaction.guild, request);
    return request;
  };

  const handleInteraction = async (interaction) => {
    const customId = interaction.customId;
    if (typeof customId !== 'string' || !customId.startsWith('absence:')) return false;
    try {
      const [, action, idText] = customId.split(':');
      const isButton = interaction.isButton && interaction.isButton();
      const isModal = interaction.isModalSubmit && interaction.isModalSubmit();
      if (isButton && action === 'open') await handleOpen(interaction);
      else if (isModal && action === 'submit') await handleSubmit(interaction);
      else if (isButton && action === 'cancel') await handleCancel(interaction, idText);
      else if (isButton && action === 'approve') {
        const request = await loadForReview(interaction, idText);
        if (request) {
          await interaction.deferUpdate();
          await finishDecision(interaction, request, 'approved', null);
        }
      } else if (isButton && action === 'reject') {
        const request = await loadForReview(interaction, idText);
        if (request) await interaction.showModal(rejectModal(request.id));
      } else if (isModal && action === 'reject-modal') {
        const request = await loadForReview(interaction, idText);
        if (request) {
          const reason = cleanText(interaction.fields.getTextInputValue('reason'), MAX_REASON);
          if (!reason) {
            await ephemeral(interaction, 'Informe o motivo da recusa.');
          } else {
            await interaction.deferUpdate();
            await finishDecision(interaction, request, 'rejected', reason);
          }
        }
      }
    } catch (error) {
      if (error && (error.code === 10062 || error.code === 40060)) return true;
      report(error, `interaction ${customId}`);
      const content = 'Não foi possível concluir a ação de ausência. Tente de novo em instantes.';
      const payload = { content, flags: MessageFlags.Ephemeral };
      if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => {});
      else await interaction.reply(payload).catch(() => {});
    }
    return true;
  };

  return {
    handleInteraction,
    getConfig,
    saveConfig,
    publishPanel,
    recoverPanel,
    panelPayload,
    reviewPayload,
    getRecent: (guildId, limit = 10) => q.recent.all(guildId, limit),
  };
}

module.exports = {
  createAbsenceSystem,
  parseDateText,
  parseRange,
  bpRange,
  formatDateKey,
};
