const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { commands } = require('./commands');
const {
  createPointSystem, csvEscape, dateKey, embedLength, isValidDateKey, nextLocalMidnight, packEmbedsIntoMessages, reportBounds, unionDuration,
} = require('./index');
const { createCooldown } = require('../cooldown');

{
  let clock = 0;
  const cooldown = createCooldown({ now: () => clock });
  assert.equal(cooldown('a', 1000), false, 'primeiro clique passa');
  assert.equal(cooldown('a', 1000), true, 'clique repetido dentro do intervalo é bloqueado');
  assert.equal(cooldown('b', 1000), false, 'chaves diferentes são independentes');
  clock = 1500;
  assert.equal(cooldown('a', 1000), false, 'depois do intervalo volta a passar');
}

assert.equal(csvEscape('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"', 'CSV neutraliza fórmulas em textos');
assert.equal(csvEscape('@soma'), '"\'@soma"');
assert.equal(csvEscape(-30), '"-30"', 'números negativos não são alterados no CSV');
assert.equal(csvEscape('motivo normal'), '"motivo normal"');
{
  const fakeEmbeds = Array.from({ length: 7 }, (_, index) => ({ data: { title: `E${index}`, description: 'x'.repeat(2000) } }));
  const packed = packEmbedsIntoMessages(fakeEmbeds);
  assert.equal(packed.flat().length, 7, 'nenhum embed é perdido ao dividir em mensagens');
  for (const message of packed) {
    assert.ok(message.length <= 10);
    assert.ok(message.reduce((total, embed) => total + embedLength(embed), 0) <= 6000, 'cada mensagem respeita 6000 caracteres');
  }
}

const expected = [
  'bp-horas', 'bp-ranking', 'bp-grupos', 'bp-perfil', 'bp-historico', 'bp-ausencia', 'bp-painel',
  'bp-config', 'bp-ajustar', 'bp-ajustes', 'bp-fechar',
  'bp-inativos', 'bp-resetar', 'bp-exportar',
];
assert.deepEqual(commands.map((command) => command.name), expected);
assert.equal(unionDuration([[0, 100], [50, 150], [200, 300]]), 250);
assert.equal(dateKey(Date.UTC(2026, 0, 1, 2)), '2025-12-31');
assert.equal(nextLocalMidnight(Date.UTC(2026, 0, 1, 2)), Date.UTC(2026, 0, 1, 3));
assert.equal(isValidDateKey('0000-01-01'), true);
assert.equal(isValidDateKey('2024-02-29'), true);
assert.equal(isValidDateKey('2025-02-29'), false);
assert.equal(isValidDateKey('2026-13-01'), false);

const database = new Database(':memory:');
const errors = [];
const guild = {
  id: 'test-guild',
  ownerId: 'owner',
  voiceStates: { cache: new Map() },
  channels: { cache: new Map(), fetch: async () => null },
  members: { cache: new Map(), fetch: async (id) => guild.members.cache.get(id) || null },
  roles: { cache: new Map() },
};
const client = { guilds: { cache: new Map([[guild.id, guild]]) } };
const system = createPointSystem({ client, database, log: { error: (...args) => errors.push(args) } });
database.prepare('INSERT OR IGNORE INTO ponto_settings(guild_id,updated_at) VALUES(?,?)').run(guild.id, Date.now());
database.prepare(`
  UPDATE ponto_settings SET staff_roles_json = ?, admin_roles_json = ?, service_voice_channels_json = ?
  WHERE guild_id = ?
`).run(
  JSON.stringify([
    { id: 'role-one', name: 'Equipe Um', emoji: '1️⃣', priority: 1 },
    { id: 'role-two', name: 'Equipe Dois', emoji: '2️⃣', priority: 2 },
    { id: 'role-three', name: 'Equipe Três', emoji: '3️⃣', priority: 3 },
  ]),
  JSON.stringify(['admin-role']),
  JSON.stringify(['service-voice']),
  guild.id,
);

const staff = {
  id: 'staff-user',
  guild,
  user: { id: 'staff-user', bot: false, username: 'staff' },
  roles: { cache: new Map([['role-two', {}], ['role-three', {}]]) },
  permissions: { has: () => false },
  voice: { channelId: 'service-voice', channel: { id: 'service-voice', name: 'Plantão' } },
  displayName: 'Staff',
};
const admin = {
  id: 'admin-user',
  guild,
  user: { id: 'admin-user', bot: false, username: 'admin' },
  roles: { cache: new Map([['admin-role', {}]]) },
  permissions: { has: () => false },
  displayName: 'Admin',
};
guild.members.cache.set(staff.id, staff);
guild.members.cache.set(admin.id, admin);

const buttonInteraction = (member, customId) => {
  let response;
  return {
    guild, guildId: guild.id, member,
    memberPermissions: { has: () => false },
    user: member.user,
    customId,
    isButton: () => true,
    isRepliable: () => true,
    reply: async (payload) => { response = payload; },
    update: async (payload) => { response = payload; },
    followUp: async (payload) => { response = payload; },
    get response() { return response; },
  };
};

const commandInteraction = (name, member, values = {}) => {
  let response;
  return {
    guild, guildId: guild.id, member,
    memberPermissions: { has: () => false },
    user: member.user,
    commandName: name,
    options: {
      getUser: (key) => values[key] || null,
      getRole: (key) => values[key] || null,
      getInteger: (key) => values[key] ?? null,
      getString: (key) => values[key] ?? null,
      getChannel: (key) => values[key] || null,
      getSubcommand: () => values.subcommand || '',
    },
    isChatInputCommand: () => true,
    isRepliable: () => true,
    reply: async (payload) => { response = payload; },
    followUp: async (payload) => { response = payload; },
    get response() { return response; },
  };
};

(async () => {
  try {
    const callConfig = commandInteraction('bp-config', admin, {
      subcommand: 'call', acao: 'adicionar',
      canal: { id: 'service-voice-2', name: 'Live', type: ChannelType.GuildVoice },
    });
    await system.handleCommand(callConfig);
    let serviceChannels = JSON.parse(database.prepare('SELECT service_voice_channels_json FROM ponto_settings WHERE guild_id = ?').get(guild.id).service_voice_channels_json);
    assert.deepEqual(serviceChannels.find((channel) => channel.id === 'service-voice-2'), { id: 'service-voice-2' });

    const listCalls = commandInteraction('bp-config', admin, { subcommand: 'call', acao: 'listar' });
    await system.handleCommand(listCalls);
    assert.match(listCalls.response.content, /<#service-voice-2>/);

    await system.handleCommand(commandInteraction('bp-config', admin, {
      subcommand: 'call', acao: 'remover', canal: { id: 'service-voice-2', name: 'Live' },
    }));
    serviceChannels = JSON.parse(database.prepare('SELECT service_voice_channels_json FROM ponto_settings WHERE guild_id = ?').get(guild.id).service_voice_channels_json);
    assert.equal(serviceChannels.some((channel) => channel.id === 'service-voice-2'), false);

    const category = { id: 'service-category', type: ChannelType.GuildCategory, name: 'Service Category' };
    const excludedVoice = {
      id: 'excluded-voice',
      type: ChannelType.GuildVoice,
      name: 'Excluded Voice',
      parentId: category.id,
      members: new Map(),
      guild,
    };
    guild.channels.cache.set(category.id, category);
    guild.channels.cache.set(excludedVoice.id, excludedVoice);
    system.setSetting(guild.id, 'service_voice_channels_json', [
      { type: 'category', id: category.id, activity: 'legacy category', exceptions: [] },
    ]);
    assert.equal(system.isServiceVoice(guild.id, excludedVoice), true, 'voice channels inherit service from configured category');
    await system.handleCommand(commandInteraction('bp-config', admin, {
      subcommand: 'call', acao: 'excecoes', canal: category, excecoes: excludedVoice.id,
    }));
    assert.equal(system.isServiceVoice(guild.id, excludedVoice), false, 'category exception excludes its child voice channel');
    await system.onChannelDelete(excludedVoice);
    serviceChannels = JSON.parse(database.prepare('SELECT service_voice_channels_json FROM ponto_settings WHERE guild_id = ?').get(guild.id).service_voice_channels_json);
    assert.deepEqual(serviceChannels.find((item) => item.id === category.id).exceptions, [],
      'deleting an excluded voice channel persists exception cleanup');
    system.setSetting(guild.id, 'service_voice_channels_json', [
      { id: 'service-voice', activity: null },
      { id: category.id, type: 'category', activity: 'Categoria', exceptions: ['moved-voice'] },
    ]);
    await system.onChannelUpdate(
      { parentId: category.id },
      {
        id: 'moved-voice',
        type: ChannelType.GuildVoice,
        parentId: 'other-category',
        guild,
        members: new Map(),
      },
    );
    serviceChannels = JSON.parse(database.prepare('SELECT service_voice_channels_json FROM ponto_settings WHERE guild_id = ?').get(guild.id).service_voice_channels_json);
    assert.deepEqual(serviceChannels.find((item) => item.id === category.id).exceptions, [],
      'moving a voice channel out of a category clears its stale exception');

    const today = system.dateFor(Date.now());
    for (let index = 0; index < 17; index += 1) {
      const member = {
        id: `rank-member-${index}`,
        guild,
        user: { id: `rank-member-${index}`, bot: false, username: `Rank ${index}` },
        roles: { cache: new Map([['role-one', {}]]) },
        permissions: { has: () => false },
        displayName: `Rank ${index}`,
      };
      guild.members.cache.set(member.id, member);
      system.recordAdjustment(guild.id, member.id, today, (17 - index) * 60_000, 'test', 'ranking', admin.id);
    }
    const activityNow = Date.parse('2026-04-02T18:00:00Z');
    for (let index = 0; index < 4; index += 1) {
      const userId = `activity-member-${index}`;
      guild.members.cache.set(userId, {
        id: userId,
        guild,
        user: { id: userId, bot: false, username: userId },
        roles: { cache: new Map([['role-one', {}]]) },
        permissions: { has: () => false },
        displayName: `Activity ${index}`,
      });
      const endedAt = activityNow - 60_000;
      const startedAt = endedAt - (index + 1) * 3_600_000;
      database.prepare(`
        INSERT INTO ponto_sessions
          (guild_id,user_id,source,started_at,ended_at,last_seen,local_date,activity,group_role_id,started_by,ended_by,end_reason,created_at)
        VALUES(?,?,'voice',?,?,NULL,?,'Equipe Azul','role-one',?,?,'test',?)
      `).run(guild.id, userId, startedAt, endedAt, system.dateFor(startedAt), userId, userId, endedAt);
    }
    const groupRows = system.getGroupRanking(guild.id, 'all', activityNow);
    assert.equal(groupRows[0].name, 'Equipe Um');
    assert.equal(groupRows[0].memberCount, 4);
    assert.equal(groupRows[0].leaders.length, 3);
    assert.deepEqual(groupRows[0].leaders.map((row) => row.userId),
      ['activity-member-3', 'activity-member-2', 'activity-member-1']);
    assert.equal(groupRows[0].totalMs, 10 * 3_600_000,
      'group totals use each member role rather than voice-call activity labels');
    const activityRank = commandInteraction('bp-grupos', staff, { periodo: 'all' });
    await system.handleCommand(activityRank);
    assert.match(activityRank.response.embeds[0].data.title, /Grupos do BP — Geral/);
    assert.match(activityRank.response.embeds[0].data.fields[0].value, /<@activity-member-3>/,
      'BP group rankings identify users with Discord mentions');
    const generalRank = commandInteraction('bp-ranking', staff);
    await system.handleCommand(generalRank);
    assert.ok(generalRank.response.components[0].components.some((button) => button.data.label === 'Por grupo BP'),
      'general ranking offers a button to switch to member role groups');
    database.prepare('DELETE FROM ponto_sessions WHERE guild_id = ? AND activity = ?').run(guild.id, 'Equipe Azul');
    for (let index = 0; index < 4; index += 1) guild.members.cache.delete(`activity-member-${index}`);
    // /bp-tabela foi unificado no /bp-ranking (periodo:Geral mostra a tabela completa).
    const table = commandInteraction('bp-ranking', staff, { periodo: 'all' });
    await system.handleCommand(table);
    assert.match(table.response.content, /Ranking BP — Geral/);
    assert.match(table.response.content, /de 17 membro/);
    assert.equal(table.response.components.length, 1, 'full hours table paginates beyond 15 members');
    const nextRankPage = buttonInteraction(staff, 'ponto:rank-page:all:1');
    await system.handleInteraction(nextRankPage);
    assert.match(nextRankPage.response.content, /16–17 de 17/);
    assert.equal(nextRankPage.response.components[0].components[0].data.disabled, false);

    const categoryMember = {
      id: 'custom-category-member',
      guild,
      user: { id: 'custom-category-member', bot: false, username: 'Custom member' },
      roles: { cache: new Map() },
      permissions: { has: () => false },
      displayName: 'Custom member',
    };
    guild.members.cache.set(categoryMember.id, categoryMember);
    system.setSetting(guild.id, 'staff_categories_json', [{
      id: 'bp-custom-category',
      name: 'Equipe Customizada',
      emoji: '⭐',
      priority: 1000,
      member_ids: [categoryMember.id],
    }]);
    system.recordAdjustment(guild.id, categoryMember.id, today, 90 * 60_000, 'test', 'custom category', admin.id);
    const customGroup = system.getGroupRanking(guild.id, 'all')
      .find((group) => group.id === 'bp-custom-category');
    assert.equal(customGroup.memberCount, 1, 'a BP group can be created without binding a role');
    assert.equal(customGroup.leaders[0].userId, categoryMember.id,
      'members assigned to an independent category appear in its hours ranking');
    const weeklyReport = await system.createHoursReport(guild);
    assert.match(weeklyReport.embeds[0].data.title, /Relatório semanal BP/);
    assert.match(weeklyReport.embeds[0].data.fields[0].value, /# · Membro · Horas/,
      'weekly hours report uses a table layout');
    assert.match(JSON.stringify(weeklyReport.embeds), /<@custom-category-member>/,
      'weekly report rows use Discord user mentions');
    // Botões de período ficam no próprio painel (painel + ranking numa mensagem só).
    const switchFixedRanking = buttonInteraction(staff, 'ponto:rank:month');
    await system.handleInteraction(switchFixedRanking);
    const switchedEmbeds = switchFixedRanking.response.embeds;
    assert.match(switchedEmbeds[switchedEmbeds.length - 1].data.title, /Ranking BP — Mês/,
      'botão de período atualiza o ranking dentro do painel');
    assert.equal(switchFixedRanking.response.components.length, 2, 'painel tem botões de BP e de período');
    assert.equal(system.getSettings(guild.id).ranking_period, 'month',
      'fixed ranking period selection is persisted');

    // Abrir BP manual: basta estar em um grupo e numa call contabilizada (não exige cargo).
    const outsider = {
      ...staff,
      id: 'outsider',
      user: { id: 'outsider', bot: false, username: 'outsider' },
      roles: { cache: new Map() },
    };
    guild.members.cache.set(outsider.id, outsider);
    const deniedOutsider = buttonInteraction(outsider, 'ponto:open');
    await system.handleInteraction(deniedOutsider);
    assert.match(deniedOutsider.response.content, /não está em nenhum grupo/, 'quem não está em grupo não abre BP');
    guild.members.cache.delete(outsider.id);
    const notInCall = { ...staff, voice: { channelId: null, channel: null } };
    const deniedNoCall = buttonInteraction(notInCall, 'ponto:open');
    await system.handleInteraction(deniedNoCall);
    assert.match(deniedNoCall.response.content, /Entre em uma call/, 'fora de call contabilizada não abre BP');
    const opened = buttonInteraction(staff, 'ponto:open');
    await system.handleInteraction(opened);
    assert.match(opened.response.content, /BP aberto/, 'membro do grupo na call abre o BP sem cargo especial');
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM ponto_sessions WHERE source='manual' AND ended_at IS NULL").get().n, 1);
    let fixedPanelPayload;
    const panelChannel = {
      id: 'live-panel-channel',
      isTextBased: () => true,
      send: async (payload) => {
        fixedPanelPayload = payload;
        return { id: 'live-panel-message' };
      },
      messages: {
        fetch: async (messageId) => ({
          id: messageId,
          edit: async (payload) => { fixedPanelPayload = payload; },
        }),
      },
    };
    guild.channels.cache.set(panelChannel.id, panelChannel);
    await system.handleCommand(commandInteraction('bp-painel', admin, { canal: panelChannel }));
    assert.ok(fixedPanelPayload.embeds.some((embed) => JSON.stringify(embed.data).includes('Staff — desde')),
      'fixed panel lists members with an open punch and its start time');
    const closed = buttonInteraction(staff, 'ponto:close');
    await system.handleInteraction(closed);
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM ponto_sessions WHERE source='manual'").get().n, 0, 'sub-minute manual session is discarded');

    const oldState = { channelId: null, member: staff };
    staff.voice.channelId = 'service-voice';
    const newState = { channelId: 'service-voice', member: staff, channel: staff.voice.channel };
    guild.voiceStates.cache.set(staff.id, newState);
    await system.onVoiceStateUpdate(oldState, newState);
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM ponto_sessions WHERE source='voice' AND ended_at IS NULL").get().n, 1);
    await system.onVoiceStateUpdate(
      { channelId: 'service-voice', member: staff, mute: false },
      { channelId: 'service-voice', member: staff, mute: true },
    );
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM ponto_sessions WHERE source='voice' AND ended_at IS NULL").get().n, 1, 'mute interaction is ignored');
    const forcedClose = commandInteraction('bp-fechar', admin, { usuario: staff.user, motivo: 'teste' });
    await system.handleCommand(forcedClose);
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM ponto_sessions WHERE source='voice' AND ended_at IS NULL").get().n, 0);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_voice_suppressions').get().n, 1);
    await system.onReady();
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM ponto_sessions WHERE source='voice' AND ended_at IS NULL").get().n, 0, 'heartbeat does not reopen a forced-closed session');

    const reviewMessages = [];
    const reviewChannel = {
      id: 'review-channel',
      isTextBased: () => true,
      send: async (payload) => {
        reviewMessages.push(payload);
        return { id: `review-message-${reviewMessages.length}` };
      },
    };
    guild.channels.cache.set(reviewChannel.id, reviewChannel);
    await system.handleCommand(commandInteraction('bp-config', admin, {
      subcommand: 'relatorio', canal: reviewChannel,
    }));
    await system.handleCommand(commandInteraction('bp-config', admin, { subcommand: 'relatorio' }));
    assert.equal(reviewMessages.length, 1, 'weekly table report is published to the configured channel');
    assert.ok(reviewMessages[0].embeds, 'weekly report publication sends embeds instead of plain text');

    const adjustmentsBeforeRequest = database.prepare('SELECT COUNT(*) AS n FROM ponto_adjustments').get().n;
    const configView = commandInteraction('bp-config', admin, { subcommand: 'ver' });
    await system.handleCommand(configView);
    assert.match(configView.response.content, /Configuração do bate-ponto \(BP\)/);

    // Pedidos de correção foram removidos: botões antigos só explicam, sem mexer nas horas.
    let response;
    const oldApproveButton = buttonInteraction(admin, 'ponto:correction:approve:1');
    await system.handleInteraction(oldApproveButton);
    assert.match(oldApproveButton.response.content, /pedidos de correção foram desativados/);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_adjustments').get().n, adjustmentsBeforeRequest,
      'botão antigo de correção não altera horas');
    const removedCorrection = commandInteraction('bp-corrigir', staff, { minutos: 60, motivo: 'x' });
    assert.equal(await system.handleCommand(removedCorrection), false, '/bp-corrigir não existe mais');

    let deletedFixedMessage = null;
    const fixedChannel = {
      id: 'fixed-channel',
      isTextBased: () => true,
      messages: {
        fetch: async (messageId) => ({
          id: messageId,
          delete: async () => { deletedFixedMessage = messageId; },
        }),
      },
    };
    guild.channels.cache.set(fixedChannel.id, fixedChannel);
    database.prepare('UPDATE ponto_settings SET panel_channel_id = ?, panel_message_id = ? WHERE guild_id = ?')
      .run(fixedChannel.id, 'fixed-panel-message', guild.id);
    const removePanel = commandInteraction('bp-painel', admin, { remover: 'sim' });
    await system.handleCommand(removePanel);
    assert.equal(deletedFixedMessage, 'fixed-panel-message');
    const removedPanelSettings = database.prepare('SELECT panel_channel_id, panel_message_id FROM ponto_settings WHERE guild_id = ?').get(guild.id);
    assert.equal(removedPanelSettings.panel_channel_id, null);
    assert.equal(removedPanelSettings.panel_message_id, null);

    // Zerar horas é só do controle geral: o cargo de controle do BP sozinho é recusado.
    const bpOnlyReset = commandInteraction('bp-resetar', admin);
    await system.handleCommand(bpOnlyReset);
    assert.match(bpOnlyReset.response.content, /Somente o controle geral/);
    const bpOnlyConfirm = buttonInteraction(admin, 'ponto:reset-confirm');
    await system.handleInteraction(bpOnlyConfirm);
    assert.match(bpOnlyConfirm.response.content, /Somente o controle geral/);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_reset_history').get().n, 0,
      'o cargo do BP não consegue zerar as horas');

    const serverAdminPermissions = { has: (permission) => permission === PermissionFlagsBits.Administrator };
    const resetRequest = { ...commandInteraction('bp-resetar', admin), memberPermissions: serverAdminPermissions };
    await system.handleCommand(resetRequest);
    database.prepare("UPDATE ponto_sessions SET started_at = ?, last_seen = ? WHERE source='voice' AND ended_at IS NULL")
      .run(Date.now() - 61_000, Date.now() - 1_000);
    const reset = {
      ...buttonInteraction(admin, 'ponto:reset-confirm'),
      memberPermissions: serverAdminPermissions,
      update: async (payload) => { response = payload; },
    };
    const openBefore = database.prepare('SELECT COUNT(*) AS n FROM ponto_sessions WHERE guild_id = ? AND ended_at IS NULL').get(guild.id).n;
    await system.handleInteraction(reset);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_reset_history').get().n, 1);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_sessions WHERE guild_id = ? AND ended_at IS NOT NULL').get(guild.id).n, 0,
      'zerar apaga todas as sessões encerradas');
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_adjustments WHERE guild_id = ?').get(guild.id).n, 0,
      'zerar apaga os ajustes');
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_sessions WHERE guild_id = ? AND ended_at IS NULL').get(guild.id).n, openBefore,
      'quem estava em serviço continua com o BP aberto');
    assert.ok(system.getRanking(guild.id, 'month').every((row) => row.totalMs < 2 * 60_000), 'mês fica zerado após o reset');
    assert.ok(system.getRanking(guild.id, 'all').every((row) => row.totalMs < 2 * 60_000), 'geral fica zerado após o reset');
    assert.ok(database.prepare('SELECT COUNT(*) AS n FROM ponto_settings').get().n > 0);
    system.setSetting(guild.id, 'staff_roles_json', [{ id: 'role-one', name: 'Equipe Um', emoji: '1️⃣', priority: 1 }]);
    assert.equal(system.getStaffRoles(guild.id).length, 1, 'a single staff role remains configurable');
    staff.roles.cache = new Map([['role-one', {}]]);
    const newVoiceState = { channelId: 'service-voice', member: staff, channel: staff.voice.channel };
    guild.voiceStates.cache.set(staff.id, newVoiceState);
    await system.onVoiceStateUpdate({ channelId: null, member: staff }, newVoiceState);
    database.prepare("UPDATE ponto_sessions SET started_at = ?, last_seen = ? WHERE user_id = ? AND ended_at IS NULL")
      .run(Date.now() - 120_000, Date.now() - 1_000, staff.id);
    await system.onMemberRemove(staff);
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM ponto_sessions WHERE user_id = ? AND ended_at IS NULL").get(staff.id).n, 0,
      'leaving the guild closes open hour sessions immediately');
    assert.equal(database.prepare("SELECT end_reason FROM ponto_sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(staff.id).end_reason,
      'member_left');
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_member_heartbeat WHERE user_id = ?').get(staff.id).n, 0,
      'leaving the guild clears stale voice heartbeat');
    // Comandos BP adiam a resposta e depois editam (evita o limite de 3s do Discord).
    const deferredCalls = [];
    const deferredView = {
      ...commandInteraction('bp-config', admin, { subcommand: 'ver' }),
      deferred: false,
      replied: false,
      async deferReply(options) { this.deferred = true; deferredCalls.push(['defer', options]); },
      async editReply(payload) { this.replied = true; deferredCalls.push(['edit', payload]); },
      async reply() { throw new Error('reply não deveria ser chamado depois do defer'); },
    };
    await system.handleCommand(deferredView);
    assert.equal(deferredCalls[0][0], 'defer', 'comandos BP chamam deferReply primeiro');
    assert.equal(deferredCalls[1][0], 'edit', 'resposta adiada usa editReply');
    assert.match(deferredCalls[1][1].content, /Configuração do bate-ponto/);
    assert.equal('ephemeral' in deferredCalls[1][1], false, 'editReply não recebe a flag ephemeral');

    // Botão Atualizar responde na hora, sem esperar o debounce de 5s.
    const refreshButton = buttonInteraction(staff, 'ponto:refresh');
    const refreshStartedAt = Date.now();
    await system.handleInteraction(refreshButton);
    assert.ok(Date.now() - refreshStartedAt < 1000, 'botão Atualizar responde em menos de 1s');
    assert.match(refreshButton.response.content, /solicitada/);

    // /bp-inativos reconhece membros de categorias novas (sem cargo).
    const inactive = commandInteraction('bp-inativos', admin);
    await system.handleCommand(inactive);
    assert.match(inactive.response.content, /Custom member/, '/bp-inativos inclui membros atribuídos a categorias novas');

    // Tempo em que o bot ficou sem ver o membro não é contado.
    const gapNow = Date.now();
    const lastSeen = gapNow - 60 * 60_000;
    categoryMember.voice = { channelId: 'service-voice', channel: { id: 'service-voice', name: 'Plantão' } };
    guild.voiceStates.cache.set(categoryMember.id, {
      id: categoryMember.id, channelId: 'service-voice', channel: categoryMember.voice.channel, member: categoryMember,
    });
    const gapStartedAt = gapNow - 2 * 60 * 60_000;
    database.prepare(`
      INSERT INTO ponto_sessions (guild_id,user_id,source,started_at,last_seen,local_date,activity,group_role_id,started_by,created_at)
      VALUES(?,?,'voice',?,?,?,NULL,'bp-custom-category',?,?)
    `).run(guild.id, categoryMember.id, gapStartedAt, lastSeen, system.dateFor(gapStartedAt), categoryMember.id, gapStartedAt);
    await system.reconcile(guild);
    const gapClosed = database.prepare("SELECT * FROM ponto_sessions WHERE user_id = ? AND end_reason = 'offline_gap'").get(categoryMember.id);
    assert.ok(gapClosed, 'sessão com lacuna de heartbeat é fechada');
    assert.equal(gapClosed.ended_at, lastSeen, 'sessão é fechada no último momento em que o membro foi visto');
    const gapReopened = database.prepare('SELECT * FROM ponto_sessions WHERE user_id = ? AND ended_at IS NULL').get(categoryMember.id);
    assert.ok(gapReopened && gapReopened.started_at >= gapNow, 'nova sessão começa agora, sem contar o período offline');
    guild.voiceStates.cache.delete(categoryMember.id);

    // Evento de voz logo após o bot religar não conta o período em que o bot não acompanhou.
    const voiceGapStart = Date.now() - 2 * 60 * 60_000;
    const voiceGapSeen = Date.now() - 90 * 60_000;
    database.prepare('DELETE FROM ponto_sessions WHERE user_id = ? AND ended_at IS NULL').run(categoryMember.id);
    database.prepare(`
      INSERT INTO ponto_sessions (guild_id,user_id,source,started_at,last_seen,local_date,activity,group_role_id,started_by,created_at)
      VALUES(?,?,'voice',?,?,?,NULL,'bp-custom-category',?,?)
    `).run(guild.id, categoryMember.id, voiceGapStart, voiceGapSeen, system.dateFor(voiceGapStart), categoryMember.id, voiceGapStart);
    categoryMember.voice = { channelId: null, channel: null };
    await system.onVoiceStateUpdate(
      { channelId: 'service-voice', member: categoryMember },
      { channelId: null, member: categoryMember },
    );
    const voiceGapClosed = database.prepare('SELECT * FROM ponto_sessions WHERE user_id = ? AND started_at = ?')
      .get(categoryMember.id, voiceGapStart);
    assert.equal(voiceGapClosed.ended_at, voiceGapSeen, 'saída da call após lacuna fecha no último momento visto');
    assert.equal(voiceGapClosed.end_reason, 'offline_gap');

    // Índice de categorias é refeito quando a configuração muda, mesmo por escrita direta no banco.
    const probe = {
      id: 'memo-probe', guild,
      user: { id: 'memo-probe', bot: false, username: 'probe' },
      roles: { cache: new Map([['role-one', {}]]) },
      permissions: { has: () => false },
      displayName: 'Probe',
    };
    const categoriesBefore = system.getSettings(guild.id).staff_categories_json;
    assert.equal(system.getGroupRanking(guild.id, 'all').some((group) => group.id === 'role-one'), true);
    database.prepare('UPDATE ponto_settings SET staff_categories_json = ? WHERE guild_id = ?').run(JSON.stringify([
      { id: 'memo-category', name: 'Memo', emoji: '🧪', priority: 5000, member_ids: [probe.id] },
    ]), guild.id);
    guild.members.cache.set(probe.id, probe);
    system.recordAdjustment(guild.id, probe.id, system.dateFor(Date.now()), 5 * 60_000, 'test', 'memo', admin.id);
    const memoGroup = system.getGroupRanking(guild.id, 'all').find((group) => group.id === 'memo-category');
    assert.ok(memoGroup && memoGroup.rows.some((row) => row.userId === probe.id),
      'categoria nova tem prioridade sobre a antiga por cargo e o índice acompanha a mudança');
    const exported = system.getStaffCategories(guild.id);
    exported[0].member_ids.push('mutated');
    assert.equal(system.getStaffCategories(guild.id)[0].member_ids.includes('mutated'), false,
      'alterar a lista exportada não contamina o índice interno');
    database.prepare('UPDATE ponto_settings SET staff_categories_json = ? WHERE guild_id = ?').run(categoriesBefore, guild.id);
    guild.members.cache.delete(probe.id);

    // /bp-horas (cálculo por membro) bate com o cálculo geral por dia.
    const hoursCheck = commandInteraction('bp-horas', staff, { usuario: staff.user });
    await system.handleCommand(hoursCheck);
    assert.match(hoursCheck.response.content, /Seu BP nos últimos 15 dias/);

    // Ausências: quem está ausente hoje não aparece como inativo.
    const insertAbsence = database.prepare(`
      INSERT INTO ponto_absences(guild_id,user_id,start_date,end_date,reason,actor_id,created_at) VALUES(?,?,?,?,?,?,?)
    `);
    const todayKey = system.dateFor(Date.now());
    insertAbsence.run(guild.id, 'rank-member-0', todayKey, todayKey, 'férias', admin.id, Date.now());
    const inactiveWithLeave = commandInteraction('bp-inativos', admin);
    await system.handleCommand(inactiveWithLeave);
    assert.match(inactiveWithLeave.response.content, /Em ausência \(1\)/);
    assert.match(inactiveWithLeave.response.content, /Rank 0 — ausente até/);
    assert.equal(/^Rank 0 — sem registro/m.test(inactiveWithLeave.response.content), false,
      'membro ausente não entra na lista de inativos');

    // Meta semanal proporcional aos dias de ausência.
    system.setSetting(guild.id, 'weekly_goal_minutes', 700);
    const weekStart = reportBounds('week').start;
    insertAbsence.run(guild.id, staff.id, weekStart, weekStart, 'consulta', admin.id, Date.now());
    const goalCheck = commandInteraction('bp-horas', staff, { usuario: staff.user });
    await system.handleCommand(goalCheck);
    assert.match(goalCheck.response.content, /\/ 10h 00m/, 'meta de 700 min com 1 dia de ausência vira 600 min');
    assert.match(goalCheck.response.content, /1 dia\(s\) de ausência descontado/);
    const weekEnd = new Date(Date.parse(`${weekStart}T12:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
    insertAbsence.run(guild.id, staff.id, weekStart, weekEnd, 'licença', admin.id, Date.now());
    const goalWaived = commandInteraction('bp-horas', staff, { usuario: staff.user });
    await system.handleCommand(goalWaived);
    assert.match(goalWaived.response.content, /Meta semanal dispensada/, 'ausência na semana toda dispensa a meta');
    system.setSetting(guild.id, 'weekly_goal_minutes', 0);

    // Relatório semanal automático: domingo a partir das 23h, uma vez por semana.
    const sundayLate = Date.UTC(2026, 10, 9, 2, 30); // domingo 08/11/2026 23:30 em São Paulo
    const sundayEarly = Date.UTC(2026, 10, 9, 0, 30); // domingo 21:30
    const reportsBefore = reviewMessages.length;
    assert.equal(await system.maybePublishWeeklyReport(guild, sundayEarly), false, 'antes das 23h não publica');
    assert.equal(await system.maybePublishWeeklyReport(guild, sundayLate), true, 'domingo 23h publica o relatório');
    assert.equal(await system.maybePublishWeeklyReport(guild, sundayLate + 10 * 60_000), false, 'não publica duas vezes na mesma semana');
    assert.ok(reviewMessages.length > reportsBefore, 'relatório automático é enviado ao canal de relatórios');
    system.setSetting(guild.id, 'last_auto_report_week', null);
    await system.handleCommand(commandInteraction('bp-config', admin, { subcommand: 'relatorio', automatico: 'nao' }));
    assert.equal(await system.maybePublishWeeklyReport(guild, sundayLate), false, 'relatório automático pode ser desligado');

    // Frequências: diário (todo dia 23h) e mensal (último dia do mês 23h).
    const tuesdayLate = Date.UTC(2026, 10, 11, 2, 30); // terça 10/11/2026 23:30 em São Paulo
    await system.handleCommand(commandInteraction('bp-config', admin, { subcommand: 'relatorio', automatico: 'diario' }));
    let reportsCount = reviewMessages.length;
    assert.equal(await system.maybePublishWeeklyReport(guild, tuesdayLate), true, 'relatório diário sai em qualquer dia às 23h');
    assert.match(reviewMessages.at(-1).embeds[0].data.title, /Relatório diário BP/);
    assert.equal(await system.maybePublishWeeklyReport(guild, tuesdayLate + 60_000), false, 'diário não repete no mesmo dia');
    await system.handleCommand(commandInteraction('bp-config', admin, { subcommand: 'relatorio', automatico: 'mensal' }));
    reportsCount = reviewMessages.length;
    assert.equal(await system.maybePublishWeeklyReport(guild, tuesdayLate), false, 'mensal não sai no meio do mês');
    const lastDayLate = Date.UTC(2026, 11, 1, 2, 30); // 30/11/2026 23:30 em São Paulo (último dia)
    assert.equal(await system.maybePublishWeeklyReport(guild, lastDayLate), true, 'mensal sai no último dia do mês às 23h');
    assert.match(reviewMessages.at(-1).embeds[0].data.title, /Relatório mensal BP/);
    assert.ok(reviewMessages.length > reportsCount);
    await system.handleCommand(commandInteraction('bp-config', admin, { subcommand: 'relatorio', automatico: 'nao' }));
    assert.equal(system.getSettings(guild.id).auto_report_frequency, 'off');

    // Uma pessoa = um grupo: horas antigas de outro grupo contam no grupo ATUAL.
    const mover = {
      id: 'group-mover', guild,
      user: { id: 'group-mover', bot: false, username: 'mover' },
      roles: { cache: new Map([['role-one', {}]]) },
      permissions: { has: () => false },
      displayName: 'Mover',
    };
    guild.members.cache.set(mover.id, mover);
    const moverStart = Date.now() - 35 * 60_000;
    database.prepare(`
      INSERT INTO ponto_sessions (guild_id,user_id,source,started_at,ended_at,last_seen,local_date,activity,group_role_id,started_by,created_at)
      VALUES(?,?,'voice',?,?,?,?,NULL,'role-one',?,?)
    `).run(guild.id, mover.id, moverStart, moverStart + 30 * 60_000, moverStart + 30 * 60_000, system.dateFor(moverStart), mover.id, moverStart);
    const categoriesBeforeMove = system.getSettings(guild.id).staff_categories_json;
    system.setSetting(guild.id, 'staff_categories_json', [
      ...JSON.parse(categoriesBeforeMove), { id: 'mover-new-group', name: 'Novo', emoji: '🆕', priority: 900, member_ids: [mover.id] },
    ]);
    const groupsWithMover = system.getGroupRanking(guild.id, 'today').filter((group) => group.rows.some((row) => row.userId === mover.id));
    assert.deepEqual(groupsWithMover.map((group) => group.id), ['mover-new-group'],
      'quem trocou de grupo aparece só no grupo atual, com todas as horas');
    assert.equal(groupsWithMover[0].rows[0].totalMs, 30 * 60_000);
    system.setSetting(guild.id, 'staff_categories_json', JSON.parse(categoriesBeforeMove));
    guild.members.cache.delete(mover.id);

    // Sessão abandonada (bot offline) não é esticada até a meia-noite por outra leitura.
    const sleeper = 'midnight-sleeper';
    const sleeperStart = Date.parse('2026-11-08T22:35:00Z'); // 19:35 em São Paulo
    const sleeperSeen = Date.parse('2026-11-08T23:00:00Z'); // visto pela última vez às 20:00
    database.prepare(`
      INSERT INTO ponto_sessions (guild_id,user_id,source,started_at,last_seen,local_date,activity,group_role_id,started_by,created_at)
      VALUES(?,?,'voice',?,?,'2026-11-08',NULL,'role-one',?,?)
    `).run(guild.id, sleeper, sleeperStart, sleeperSeen, sleeper, sleeperStart);
    system.getRanking(guild.id, 'all');
    const sleeperRows = database.prepare('SELECT * FROM ponto_sessions WHERE user_id = ? ORDER BY started_at').all(sleeper);
    assert.equal(sleeperRows.length, 1, 'não cria continuação depois da meia-noite');
    assert.equal(sleeperRows[0].ended_at, sleeperSeen, 'fecha no último momento visto (20:00), não às 00:00');
    assert.equal(sleeperRows[0].end_reason, 'offline_gap');
    database.prepare('DELETE FROM ponto_sessions WHERE user_id = ?').run(sleeper);

    // Painel e relatório com muitos membros respeitam o limite de 6000 caracteres por mensagem.
    const bigDatabase = new Database(':memory:');
    const bigGuild = {
      id: 'big-guild',
      ownerId: 'owner',
      voiceStates: { cache: new Map() },
      channels: { cache: new Map(), fetch: async () => null },
      members: { cache: new Map(), fetch: async (id) => bigGuild.members.cache.get(id) || null },
      roles: { cache: new Map() },
    };
    const bigSystem = createPointSystem({
      client: { guilds: { cache: new Map([[bigGuild.id, bigGuild]]) } },
      database: bigDatabase,
      log: { error: (...args) => errors.push(args) },
    });
    try {
      const bigCategories = [];
      const sessionStart = Date.now() - 90 * 60_000;
      for (let group = 0; group < 40; group += 1) {
        const memberIds = [];
        for (let index = 0; index < 10; index += 1) {
          const id = `big-${group}-${index}`;
          memberIds.push(id);
          bigGuild.members.cache.set(id, {
            id, guild: bigGuild,
            user: { id, bot: false, username: id },
            roles: { cache: new Map() },
            permissions: { has: () => false },
            displayName: `Membro com apelido bem comprido ${group}-${index}`,
          });
          bigDatabase.prepare(`
            INSERT INTO ponto_sessions (guild_id,user_id,source,started_at,last_seen,local_date,activity,group_role_id,started_by,created_at)
            VALUES(?,?,'voice',?,?,?,NULL,?,?,?)
          `).run(bigGuild.id, id, sessionStart, Date.now(), bigSystem.dateFor(sessionStart), `big-cat-${group}`, id, sessionStart);
        }
        bigCategories.push({
          id: `big-cat-${group}`, name: `Categoria com nome comprido número ${group}`, emoji: '⭐', priority: group + 1, member_ids: memberIds,
        });
      }
      bigSystem.setSetting(bigGuild.id, 'staff_categories_json', bigCategories);
      const messageChars = (embeds) => embeds.reduce((total, embed) => total + embedLength(embed), 0);

      const bigReport = await bigSystem.createHoursReport(bigGuild);
      assert.ok(bigReport.messages.length > 1, 'relatório grande é dividido em várias mensagens');
      for (const message of bigReport.messages) {
        assert.ok(message.embeds.length <= 10);
        assert.ok(messageChars(message.embeds) <= 6000, 'cada mensagem do relatório respeita 6000 caracteres');
      }
      const reportGroups = bigReport.messages.flatMap((message) => message.embeds)
        .flatMap((embed) => embed.data.fields || []).filter((field) => field.name.includes('Categoria com nome comprido'));
      assert.equal(reportGroups.length, 40, 'nenhuma categoria é omitida do relatório');

      let bigPanelPayload;
      const bigPanelChannel = {
        id: 'big-panel',
        isTextBased: () => true,
        send: async (payload) => { bigPanelPayload = payload; return { id: 'big-panel-message' }; },
        messages: { fetch: async () => null },
      };
      bigGuild.channels.cache.set(bigPanelChannel.id, bigPanelChannel);
      const bigAdmin = { ...admin, guild: bigGuild };
      await bigSystem.handleCommand({
        ...commandInteraction('bp-painel', bigAdmin, { canal: bigPanelChannel }),
        guild: bigGuild,
        guildId: bigGuild.id,
        memberPermissions: { has: () => true },
      });
      assert.ok(bigPanelPayload, 'painel com 400 membros em serviço é publicado sem erro');
      assert.ok(bigPanelPayload.embeds.length <= 10);
      assert.ok(messageChars(bigPanelPayload.embeds) <= 6000, 'painel respeita 6000 caracteres somando os embeds');
      assert.match(JSON.stringify(bigPanelPayload.embeds.map((embed) => embed.data)), /e mais \d+ membro\(s\) em serviço/,
        'painel informa quantos membros ficaram fora da lista');
    } finally {
      bigSystem.shutdown();
      bigDatabase.close();
    }

    // Meta semanal concluída: DM uma vez por semana; desligado sem meta.
    const sentGoalDms = [];
    const goalMember = {
      id: 'goal-member', guild,
      user: { id: 'goal-member', bot: false, username: 'goal' },
      roles: { cache: new Map([['role-one', {}]]) },
      permissions: { has: () => false },
      displayName: 'Goal',
      send: async (payload) => { sentGoalDms.push(payload); },
    };
    const belowGoal = { ...goalMember, id: 'below-goal', user: { id: 'below-goal', bot: false, username: 'below' } };
    guild.members.cache.set(goalMember.id, goalMember);
    guild.members.cache.set(belowGoal.id, belowGoal);
    const goalToday = system.dateFor(Date.now());
    system.recordAdjustment(guild.id, goalMember.id, goalToday, 70 * 60_000, 'test', 'meta', admin.id);
    system.recordAdjustment(guild.id, belowGoal.id, goalToday, 20 * 60_000, 'test', 'meta', admin.id);
    system.setSetting(guild.id, 'weekly_goal_minutes', 0);
    assert.deepEqual(await system.checkWeeklyGoals(guild), [], 'sem meta configurada não envia aviso');
    system.setSetting(guild.id, 'weekly_goal_minutes', 60);
    const firstGoalCheck = await system.checkWeeklyGoals(guild);
    assert.ok(firstGoalCheck.includes(goalMember.id), 'quem bateu a meta é avisado');
    assert.equal(firstGoalCheck.includes(belowGoal.id), false, 'quem não bateu a meta não é avisado');
    assert.equal(sentGoalDms.length, 1, 'uma DM enviada');
    assert.match(sentGoalDms[0].embeds[0].data.title, /Meta semanal concluída/);
    assert.deepEqual(await system.checkWeeklyGoals(guild), [], 'não repete o aviso na mesma semana');
    assert.equal(sentGoalDms.length, 1);
    system.setSetting(guild.id, 'weekly_goal_minutes', 0);
    guild.members.cache.delete(goalMember.id);
    guild.members.cache.delete(belowGoal.id);

    // ---- Avisos: lembrete de meta (sábado 12h) e quase inativo ----
    const reminderDms = [];
    const makeStaff = (id, extra = {}) => ({
      id, guild,
      user: { id, bot: false, username: id },
      roles: { cache: new Map([['role-one', {}]]) },
      permissions: { has: () => false },
      displayName: id,
      send: async (payload) => { reminderDms.push([id, payload]); },
      ...extra,
    });
    const lagging = makeStaff('lagging-member');
    guild.members.cache.set(lagging.id, lagging);
    system.recordAdjustment(guild.id, lagging.id, '2026-11-12', 20 * 60_000, 'test', 'lembrete', admin.id);
    system.setSettings(guild.id, { weekly_goal_minutes: 60, notify_goal_reminder: 1 });
    const saturdayNoon = Date.UTC(2026, 10, 14, 16, 0); // sábado 14/11/2026 13:00 em São Paulo
    const fridayNoon = Date.UTC(2026, 10, 13, 16, 0);
    assert.deepEqual(await system.checkGoalReminders(guild, fridayNoon), [], 'lembrete só no sábado');
    const reminded = await system.checkGoalReminders(guild, saturdayNoon);
    assert.ok(reminded.includes(lagging.id), 'quem não bateu a meta recebe lembrete');
    assert.match(reminderDms.find(([id]) => id === lagging.id)[1].embeds[0].data.description, /Faltam \*\*0h 40m\*\*/);
    assert.equal((await system.checkGoalReminders(guild, saturdayNoon + 3_600_000)).includes(lagging.id), false, 'lembrete uma vez por semana');
    system.setSettings(guild.id, { notify_goal_reminder: 0 });
    assert.deepEqual(await system.checkGoalReminders(guild, Date.UTC(2026, 10, 21, 16, 0)), [], 'lembrete desligado não envia');

    const idleMember = makeStaff('idle-member');
    guild.members.cache.set(idleMember.id, idleMember);
    const idleEnd = Date.now() - 6 * 86_400_000;
    database.prepare(`
      INSERT INTO ponto_sessions (guild_id,user_id,source,started_at,ended_at,last_seen,local_date,activity,group_role_id,started_by,created_at)
      VALUES(?,?,'voice',?,?,?,?,NULL,'role-one',?,?)
    `).run(guild.id, idleMember.id, idleEnd - 3_600_000, idleEnd, idleEnd, system.dateFor(idleEnd), idleMember.id, idleEnd);
    assert.deepEqual(await system.checkInactivityWarnings(guild), [], 'aviso de inatividade vem desligado');
    system.setSettings(guild.id, { notify_inactivity: 1 });
    const warnedIdle = await system.checkInactivityWarnings(guild);
    assert.ok(warnedIdle.includes(idleMember.id), 'quem está a 1 dia de ficar inativo é avisado');
    assert.equal(warnedIdle.includes(lagging.id), false, 'quem nunca teve sessão não recebe aviso');
    assert.match(reminderDms.find(([id]) => id === idleMember.id)[1].embeds[0].data.title, /quase inativo/);
    assert.deepEqual(await system.checkInactivityWarnings(guild), [], 'um aviso por período sem atividade');
    system.setSettings(guild.id, { notify_inactivity: 0, weekly_goal_minutes: 0 });
    guild.members.cache.delete(lagging.id);
    guild.members.cache.delete(idleMember.id);

    // ---- Relatório compara com o período anterior ----
    system.recordAdjustment(guild.id, 'rank-member-2', system.dateFor(Date.now()), 30 * 60_000, 'test', 'tendência', admin.id);
    const trendReport = await system.createHoursReport(guild, 'week');
    assert.match(trendReport.embeds[0].data.fields[0].value, /vs\. anterior/, 'relatório mostra comparação com o período anterior');

    // ---- Troca de call contabilizada não corta a sessão; regra AFK (ensurdecido) ----
    system.setSetting(guild.id, 'service_voice_channels_json', [{ id: 'service-voice' }, { id: 'service-voice-b' }]);
    const voiceA = { id: 'service-voice', name: 'Plantão', members: new Map() };
    const voiceB = { id: 'service-voice-b', name: 'Plantão B', members: new Map() };
    const walker = makeStaff('walker', { voice: { channelId: null, channel: null, selfDeaf: false, serverDeaf: false } });
    guild.members.cache.set(walker.id, walker);
    const joinVoice = async (channel, deaf = false) => {
      const previous = { channelId: walker.voice.channelId, selfDeaf: walker.voice.selfDeaf, guild, member: walker };
      walker.voice = { channelId: channel ? channel.id : null, channel, selfDeaf: deaf, serverDeaf: false };
      await system.onVoiceStateUpdate(previous, { channelId: walker.voice.channelId, selfDeaf: deaf, guild, member: walker });
    };
    await joinVoice(voiceA);
    const firstWalkerSession = database.prepare('SELECT id FROM ponto_sessions WHERE user_id = ? AND ended_at IS NULL').get(walker.id);
    assert.ok(firstWalkerSession, 'entrar na call abre o BP');
    await joinVoice(voiceB);
    assert.equal(database.prepare('SELECT id FROM ponto_sessions WHERE user_id = ? AND ended_at IS NULL').get(walker.id).id, firstWalkerSession.id,
      'trocar entre calls contabilizadas mantém a mesma sessão');
    system.setSetting(guild.id, 'afk_mode', 'deaf');
    await joinVoice(voiceB, true);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_sessions WHERE user_id = ? AND ended_at IS NULL').get(walker.id).n, 0,
      'ensurdecer fecha o BP quando a regra AFK está ligada');
    const deafOpen = buttonInteraction(walker, 'ponto:open');
    await system.handleInteraction(deafOpen);
    assert.match(deafOpen.response.content, /ensurdecido/, 'não abre BP manual ensurdecido');
    await joinVoice(voiceB, false);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_sessions WHERE user_id = ? AND ended_at IS NULL').get(walker.id).n, 1,
      'desensurdecer volta a contar');
    await joinVoice(null);

    // ---- Regra AFK (sozinho na call por mais de 10 minutos) ----
    system.setSetting(guild.id, 'afk_mode', 'alone');
    const loner = makeStaff('loner');
    const lonelyChannel = { id: 'service-voice', name: 'Plantão', members: new Map([[loner.id, loner]]) };
    loner.voice = { channelId: lonelyChannel.id, channel: lonelyChannel, selfDeaf: false, serverDeaf: false };
    guild.members.cache.set(loner.id, loner);
    const savedVoiceStates = new Map(guild.voiceStates.cache);
    guild.voiceStates.cache.clear();
    guild.voiceStates.cache.set(loner.id, { id: loner.id, channelId: lonelyChannel.id, channel: lonelyChannel, member: loner });
    const lonelyStart = Date.now();
    await system.heartbeat(guild, lonelyStart);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_sessions WHERE user_id = ? AND ended_at IS NULL').get(loner.id).n, 1,
      'sozinho há pouco tempo ainda conta');
    await system.heartbeat(guild, lonelyStart + 11 * 60_000);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM ponto_sessions WHERE user_id = ? AND ended_at IS NULL').get(loner.id).n, 0,
      'sozinho há mais de 10 minutos para de contar');
    const lonelyCounted = database.prepare('SELECT COALESCE(SUM(ended_at - started_at), 0) AS total FROM ponto_sessions WHERE user_id = ?').get(loner.id).total;
    assert.equal(lonelyCounted, 0, 'o tempo sozinho não é contado');
    guild.voiceStates.cache.clear();
    for (const [key, value] of savedVoiceStates) guild.voiceStates.cache.set(key, value);
    system.setSetting(guild.id, 'afk_mode', 'off');
    guild.members.cache.delete(loner.id);
    guild.members.cache.delete(walker.id);

    // ---- Gancho de sessão fechada (usado para converter horas de BP em pontos) ----
    const hookCalls = [];
    const hookDatabase = new Database(':memory:');
    const hookSystem = createPointSystem({
      client, database: hookDatabase, log: { error: (...args) => errors.push(args) },
      hooks: { onSessionClosed: (event) => hookCalls.push(event) },
    });
    try {
      const hookStart = Date.now() - 10 * 60_000;
      hookDatabase.prepare(`
        INSERT INTO ponto_sessions (guild_id,user_id,source,started_at,last_seen,local_date,activity,group_role_id,started_by,created_at)
        VALUES(?,?,'voice',?,?,?,NULL,NULL,?,?)
      `).run(guild.id, 'hook-user', hookStart, Date.now(), hookSystem.dateFor(hookStart), 'hook-user', hookStart);
      await hookSystem.closeMemberSessions(guild, { id: 'hook-user', voice: {} }, admin.id, 'teste');
      assert.equal(hookCalls.length, 1, 'fechar uma sessão avisa o gancho');
      assert.ok(Math.abs(hookCalls[0].durationMs - 10 * 60_000) < 5_000, 'gancho recebe a duração da sessão');
    } finally {
      hookSystem.shutdown();
      hookDatabase.close();
    }

    // Zerar membros dos grupos: grupos por cargo viram grupos normais, todos sem membros.
    const beforeReset = system.getSettings(guild.id);
    const groupReset = system.resetGroupMembers(guild.id);
    const afterReset = system.getSettings(guild.id);
    assert.equal(JSON.parse(afterReset.staff_roles_json).length, 0, 'não sobram grupos baseados em cargo');
    const resetCategories = JSON.parse(afterReset.staff_categories_json);
    assert.equal(resetCategories.length, groupReset.groups);
    assert.ok(resetCategories.every((category) => category.member_ids.length === 0), 'todos os grupos ficam sem membros');
    assert.ok(resetCategories.some((category) => category.name === 'Equipe Um'), 'grupo antigo por cargo mantém o nome');
    system.setSettings(guild.id, {
      staff_roles_json: JSON.parse(beforeReset.staff_roles_json),
      staff_categories_json: JSON.parse(beforeReset.staff_categories_json),
    });

    assert.equal(errors.length, 0, JSON.stringify(errors));
    console.log('ponto internal tests passed');
  } finally {
    system.shutdown();
    database.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
