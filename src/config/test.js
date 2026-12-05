const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { CATEGORIES, createConfigPanel, SECTIONS } = require('./index');

const database = new Database(':memory:');
const storedSettings = {
  guild_id: 'config-test',
  admin_role_1: null,
  admin_role_2: null,
  admin_role_3: null,
  logs_channel_id: null,
  ranking_fixed: 0,
  ranking_channel_id: null,
  ranking_message_id: null,
  ranking_description: '',
  moderation_roles_json: '[]',
  embed_color: '#f1c40f',
  embed_footer: 'Kronix',
  embed_title_prefix: 'Kronix',
  embed_prefix_configuracao: 'Configuração',
  verification_role_id: null,
  verification_tag: '<SKBR>',
  verification_channel_id: null,
  verification_message_id: null,
};
const hoursSettings = {
  weekly_goal_minutes: 0,
  panel_channel_id: null,
  ranking_channel_id: null,
  report_channel_id: null,
  panel_title: 'Ponto da equipe',
  panel_description: 'Descrição do painel',
  admin_roles_json: '[]',
  manual_roles_json: '[]',
  staff_categories_json: '[]',
};
const serviceCalls = [];
const staffRoles = [{ id: 'one-staff-role', name: 'Equipe', emoji: '🎙️', priority: 1 }];
const settingWrites = [];
const recordedAdjustments = [];
const appliedPointOperations = [];
let pointRefreshes = 0;
let pointReconciliations = 0;
let failLogWrites = false;
const logs = [];
const errors = [];
const actor = {
  id: 'moderator',
  roles: { highest: { position: 20 }, cache: new Map() },
  permissions: { has: (permission) => permission === PermissionFlagsBits.Administrator },
  user: { id: 'moderator', bot: false },
};
const botMember = {
  id: 'bot',
  roles: { highest: { position: 10 } },
};
const members = new Map([[actor.id, actor], [botMember.id, botMember]]);
const guild = {
  id: storedSettings.guild_id,
  ownerId: 'owner',
  members: {
    me: botMember,
    cache: members,
    fetch: async (id) => members.get(id) || null,
  },
  roles: { cache: new Map() },
  channels: { cache: new Map(), fetch: async (id) => guild.channels.cache.get(id) || null },
};
const pointSystem = {
  getSettings: () => hoursSettings,
  getServiceVoiceChannels: () => serviceCalls,
  getStaffRoles: () => staffRoles,
  getStaffCategories: () => [
    ...JSON.parse(hoursSettings.staff_categories_json),
    ...staffRoles.map((role) => ({ ...role, role_id: role.id, member_ids: [], legacy: true })),
  ],
  getAdminRoleIds: () => ['hours-admin'],
  setSetting: (id, key, value) => {
    settingWrites.push([id, key, value]);
    if (key === 'service_voice_channels_json') serviceCalls.splice(0, serviceCalls.length, ...value);
    else if (key.endsWith('_json')) hoursSettings[key] = JSON.stringify(value);
    else hoursSettings[key] = value;
  },
  setSettings: (id, values) => {
    for (const [key, value] of Object.entries(values)) pointSystem.setSetting(id, key, value);
    return hoursSettings;
  },
  refresh: async () => { pointRefreshes += 1; },
  reconcile: async () => { pointReconciliations += 1; },
  dateFor: () => '2025-12-31',
  recordAdjustment: (...args) => recordedAdjustments.push(args),
  closeMemberSessions: async () => false,
  resetGeneral: () => {},
  isValidDateKey: (value) => /^\d{4}-\d{2}-\d{2}$/.test(value),
  buildExportFiles: (_guildId, start, end) => [{ name: `ponto-sessoes-${start}-${end}.csv` }],
  getTopGeneral: () => [{ userId: 'all-time-leader', totalMs: 100 * 3_600_000 }],
  getRanking: (_guildId, period) => (period === 'week' ? [{ userId: 'weekly-leader', totalMs: 5 * 3_600_000 + 30 * 60_000 }] : []),
  inactiveReportText: () => Array.from({ length: 200 }, (_, index) => `Membro inativo ${index} — sem registro`).join('\n'),
  registerAbsence: (...args) => registeredAbsences.push(args),
  afkModes: { off: 'Desligada (conta tudo)', deaf: 'Ensurdecido não conta', alone: 'Sozinho', both: 'Ambos' },
  getResetHistory: () => [
    { reset_at: Date.now(), actor_id: 'moderator', archived_ranking_json: JSON.stringify({ all: [{ userId: 'top-user', totalMs: 7_200_000 }] }) },
    { reset_at: Date.now() - 1000, actor_id: 'moderator', archived_ranking_json: JSON.stringify([{ userId: 'old-format', totalMs: 3_600_000 }]) },
  ],
};
const registeredAbsences = [];
const pointsHistoryCalls = [];
const absenceConfig = { reviewer_roles: [] };
const panel = createConfigPanel({
  client: { user: { id: botMember.id } },
  database,
  getSettings: () => storedSettings,
  updateSettings: (_id, values) => Object.assign(storedSettings, values),
  pointSystem,
  callbacks: {
    applyPoints: async (_guild, selected, amount, operation, _actor, options) => {
      appliedPointOperations.push({ selected, amount, operation, options });
      return { recipients: selected, skipped: [] };
    },
    logChange: async (...args) => {
      if (failLogWrites) throw new Error('test log channel unavailable');
      logs.push(args);
    },
    getPointsHistory: (guildId, userId, limit) => {
      pointsHistoryCalls.push([guildId, userId, limit]);
      return [{ delta: -3, points_before: 10, points_after: 7, actor_id: 'moderator', source: '/removepontos', created_at: Date.now() }];
    },
    absence: {
      getConfig: () => ({ ...absenceConfig }),
      saveConfig: (_guildId, values) => Object.assign(absenceConfig, values),
      publishPanel: async () => true,
    },
  },
  log: { error: (...args) => errors.push(args) },
});

function makeInteraction(customId, kind, fields = {}) {
  const interaction = {
    customId,
    guild,
    guildId: guild.id,
    user: actor.user,
    member: actor,
    values: fields.values || [],
    fields: {
      getTextInputValue: (key) => fields.text?.[key] || '',
      // Igual ao discord.js: campo opcional sem seleção devolve null, não uma lista vazia.
      getSelectedChannels: (key) => fields.channels?.[key] || null,
      getSelectedRoles: (key) => fields.roles?.[key] || null,
      getSelectedUsers: (key) => fields.users?.[key] || null,
      getStringSelectValues: (key) => fields.choices?.[key] || [],
      getCheckbox: (key) => Boolean(fields.checkboxes?.[key]),
      getCheckboxGroup: (key) => fields.checkboxes?.[key] || [],
    },
    isModalSubmit: () => kind === 'modal',
    isStringSelectMenu: () => kind === 'select',
    isButton: () => kind === 'button',
    isChatInputCommand: () => kind === 'command',
    commandName: kind === 'command' ? customId : undefined,
    options: { getChannel: () => fields.channel || null },
    isRepliable: () => true,
    replied: false,
    reply: async (payload) => {
      interaction.response = payload;
      interaction.replied = true;
    },
    deferReply: async () => { interaction.deferred = true; },
    deferUpdate: async () => { interaction.deferred = true; },
    editReply: async (payload) => {
      interaction.response = payload;
      interaction.replied = true;
    },
    followUp: async (payload) => { interaction.response = payload; },
    showModal: async (modal) => { interaction.modal = modal; },
    update: async (payload) => { interaction.response = payload; },
  };
  return interaction;
}

(async () => {
  try {
    assert.equal(await panel.canUse({ guild, user: { id: 'owner' } }), true, 'server owner can use the panel');
    assert.equal(await panel.canUse({ guild, user: actor.user, member: actor }), true, 'higher role can use the panel');
    const adminBelowBot = {
      ...actor,
      roles: { highest: { position: 9 }, cache: new Map() },
    };
    assert.equal(await panel.canUse({ guild, user: actor.user, member: adminBelowBot }), false,
      'Administrator below the bot does not bypass hierarchy');

    const summary = panel.panelSummary(guild).toJSON();
    assert.match(summary.description, /1 grupos de membros/, 'one member group is recognized');

    const configCommand = makeInteraction('config', 'command');
    await panel.handleInteraction(configCommand);
    assert.equal(configCommand.response.components[0].components[0].data.custom_id, 'config:open',
      'config command first displays the summary and open-config button');

    const openConfig = makeInteraction('config:open', 'button');
    await panel.handleInteraction(openConfig);
    const categoryMenu = openConfig.response.components[0].components[0].toJSON();
    assert.equal(categoryMenu.custom_id.startsWith('config:categories:'), true,
      'opening config shows category navigation');
    assert.deepEqual(categoryMenu.options.map((option) => option.value),
      ['server', 'points', 'hours', 'absence', 'moderation', 'verification'],
      'config categories are grouped by system');
    assert.match(categoryMenu.options.find((option) => option.value === 'points').label, /Sistema de pontos/);
    assert.match(categoryMenu.options.find((option) => option.value === 'points').description, /pontos normais/i);
    assert.match(categoryMenu.options.find((option) => option.value === 'hours').label, /Sistema BP/);
    assert.match(categoryMenu.options.find((option) => option.value === 'hours').description, /grupos de membros/i);
    assert.match(categoryMenu.options.find((option) => option.value === 'moderation').description, /cargos de controle/i);
    const moderation = CATEGORIES.find((category) => category.id === 'moderation');
    assert.ok(['controls', 'logs', 'mute', 'unmute', 'unverify']
      .every((section) => moderation.sections.includes(section)),
    'control roles, logs and moderation actions are grouped together');
    assert.equal(['staff', 'admins'].some((section) => moderation.sections.includes(section)), false,
      'BP role settings are kept out of general moderation');
    const pointsCategory = CATEGORIES.find((category) => category.id === 'points');
    assert.deepEqual(pointsCategory.sections, ['ranking', 'points', 'voice-points', 'points-history', 'point-rewards'],
      'normal point settings stay in their own category');
    const bpCategory = CATEGORIES.find((category) => category.id === 'hours');
    assert.ok(['staff', 'staff-members', 'calls-add']
      .every((section) => bpCategory.sections.includes(section)),
    'BP groups and calls stay in the dedicated BP category');
    assert.equal(SECTIONS.some(([id]) => id === 'admins'), false,
      'cargos de controle do BP ficam só em "Cargos de controle"');
    assert.equal(['absence', 'absence-system'].some((section) => bpCategory.sections.includes(section)), false,
      'ausências são de uso geral e têm categoria própria');
    assert.deepEqual(CATEGORIES.find((category) => category.id === 'absence').sections, ['absence-system', 'absence']);
    const categorizedSections = CATEGORIES.flatMap((category) => category.sections);
    assert.equal(new Set(categorizedSections).size, categorizedSections.length,
      'each config section belongs to only one category');
    assert.deepEqual([...categorizedSections].sort(),
      SECTIONS.map(([id]) => id).filter((id) => id !== 'equivalents').sort(),
      'all config sections are reachable from the category menus');
    assert.equal(SECTIONS.some(([id]) => id === 'store'), false,
      'unimplemented points store is not offered in config');

    const chooseHours = makeInteraction(categoryMenu.custom_id, 'select', { values: ['hours'] });
    await panel.handleInteraction(chooseHours);
    const hourMenu = chooseHours.response.components[0].components[0].toJSON();
    assert.equal(hourMenu.custom_id.startsWith('config:section:hours:'), true,
      'selecting hours opens the specific hours settings');
    assert.equal(['controls', 'logs', 'mute'].some((section) => hourMenu.options.some((option) => option.value === section)), false,
      'BP category does not contain general control, logs or moderation settings');
    assert.match(hourMenu.options.find((option) => option.value === 'calls-add').description, /desmarque uma call/i);
    assert.ok(['staff', 'staff-members'].every((value) => hourMenu.options.some((option) => option.value === value)),
      'BP category exposes its member groups');

    const backToCategories = makeInteraction(
      chooseHours.response.components[1].components[0].data.custom_id,
      'button',
    );
    await panel.handleInteraction(backToCategories);
    assert.equal(backToCategories.response.components[0].components[0].toJSON().custom_id.startsWith('config:categories:'), true,
      'category view has navigation back to the category list');
    const chooseModeration = makeInteraction(
      backToCategories.response.components[0].components[0].toJSON().custom_id,
      'select',
      { values: ['moderation'] },
    );
    await panel.handleInteraction(chooseModeration);
    const moderationMenu = chooseModeration.response.components[0].components[0].toJSON();
    assert.ok(['controls', 'moderation-roles', 'logs', 'mute', 'unmute', 'unverify'].every((value) => moderationMenu.options.some((option) => option.value === value)),
      'moderation menu exposes general controls and moderation settings');
    assert.equal(['staff', 'admins'].some((value) => moderationMenu.options.some((option) => option.value === value)), false,
      'moderation menu keeps BP permissions separate');

    const modalSections = [
      'controls', 'moderation-roles', 'logs', 'ranking', 'layout', 'prefix-one', 'prefix-two', 'verification',
      'points', 'voice-points', 'mute', 'unmute', 'unverify', 'calls-add',
      'staff', 'staff-members', 'goal-visual', 'hour-channels', 'hour-adjust', 'hour-close', 'export', 'reset',
      'points-history', 'absence', 'absence-system', 'point-rewards', 'notices',
    ];
    for (const section of modalSections) {
      const modal = panel.makeModal(section, guild, { activity: 'Activity', channelId: 'voice' }).toJSON();
      assert.equal(modal.custom_id.startsWith(`config:modal:${section}:`), true, `${section} form builds successfully`);
      for (const { component } of modal.components) {
        if (component.type === 4) {
          assert.equal(Object.hasOwn(component, 'label'), false, `${section} text input relies on its Label component`);
        }
      }
    }
    const layoutModal = panel.makeModal('layout', guild).toJSON();
    assert.ok(layoutModal.components[0].description,
      'layout inputs explain their purpose in the config form');
    assert.equal(layoutModal.components[1].component.type, 3,
      'layout form includes a selectable palette of predefined colors');
    const prefixModal = panel.makeModal('prefix-one', guild).toJSON();
    assert.match(prefixModal.components[0].description, /embeds/);

    const invalidColor = makeInteraction(`config:modal:layout:${Date.now()}::`, 'modal', {
      text: { color: 'not-a-color', footer: 'new footer', prefix: 'new prefix' },
    });
    await panel.handleInteraction(invalidColor);
    assert.equal(invalidColor.deferred, true, 'modal submissions are acknowledged before validation');
    assert.equal(storedSettings.embed_color, '#f1c40f', 'invalid color is not saved');
    assert.match(invalidColor.response.content, /Cor inválida/, 'invalid color returns a useful validation error');

    const chooseServer = makeInteraction(`config:categories:${Date.now()}`, 'select', { values: ['server'] });
    await panel.handleInteraction(chooseServer);
    const chooseLayout = makeInteraction(chooseServer.response.components[0].components[0].data.custom_id, 'select', { values: ['layout'] });
    await panel.handleInteraction(chooseLayout);
    assert.match(chooseLayout.response.embeds[0].data.title, /Prévia do layout/,
      'layout settings open with a real embed preview');
    const editLayout = makeInteraction(chooseLayout.response.components[0].components[0].data.custom_id, 'button');
    await panel.handleInteraction(editLayout);
    assert.ok(editLayout.modal, 'layout preview opens its editor button');
    const validColor = makeInteraction(editLayout.modal.toJSON().custom_id, 'modal', {
      text: { color: '', footer: 'Rodapé teste', prefix: 'Teste' },
      choices: { palette: ['#3498db'] },
    });
    await panel.handleInteraction(validColor);
    assert.equal(storedSettings.embed_color, '#3498db', 'a palette color saves without requiring a hex input');
    assert.equal(validColor.response.embeds[0].data.color, 0x3498db,
      'saved layout preview immediately reflects the selected color');

    const category = { id: 'service-category', type: ChannelType.GuildCategory, name: 'Service', parentId: null };
    const exceptionVoice = { id: 'excluded-voice', type: ChannelType.GuildVoice, name: 'Excluded', parentId: category.id };
    const savedVoice = { id: 'saved-voice', type: ChannelType.GuildVoice, name: 'Saved voice', parentId: null };
    guild.channels.cache.set(category.id, category);
    guild.channels.cache.set(exceptionVoice.id, exceptionVoice);
    guild.channels.cache.set(savedVoice.id, savedVoice);
    serviceCalls.splice(0, serviceCalls.length, {
      id: category.id,
      type: 'category',
      activity: 'Stream',
      exceptions: [],
    }, { id: savedVoice.id });
    const callModal = panel.makeModal('calls-add', guild).toJSON();
    assert.deepEqual(callModal.components[0].component.default_values.map((item) => item.id), [savedVoice.id],
      'configured BP calls are preselected so they can be unchecked to remove');
    const exceptions = makeInteraction(`config:modal:calls-exceptions:${Date.now()}:${category.id}:`, 'modal', {
      channels: { exceptions: new Map([[exceptionVoice.id, exceptionVoice]]) },
    });
    await panel.handleInteraction(exceptions);
    assert.deepEqual(serviceCalls[0].exceptions, [exceptionVoice.id], 'category exceptions are persisted');
    assert.equal(settingWrites.some(([, key]) => key === 'service_voice_channels_json'), true, 'exception changes write the point setting');
    assert.equal(pointReconciliations, 1, 'service changes reconcile active voice sessions immediately');
    assert.equal(logs.length, 2, 'configuration changes are logged');

    const coveredCall = { id: 'covered-call', type: ChannelType.GuildVoice, name: 'Covered call', parentId: category.id };
    guild.channels.cache.set(coveredCall.id, coveredCall);
    const addCoveredCall = makeInteraction(`config:modal:calls-add:${Date.now()}:hours:`, 'modal', {
      channels: { channels: new Map([[coveredCall.id, coveredCall]]) },
    });
    await panel.handleInteraction(addCoveredCall);
    assert.equal(serviceCalls.some((entry) => entry.id === coveredCall.id), false,
      'a call already covered by a service category is not added twice');
    assert.equal(serviceCalls.some((entry) => entry.id === savedVoice.id), false,
      'unchecking a previously configured call removes it');
    assert.equal(pointReconciliations, 2, 'saving the unified calls selector reconciles active sessions');
    assert.match(addCoveredCall.response.embeds[0].data.description, /configuração antiga de categoria já conta/);

    const createCategory = makeInteraction(`config:modal:staff:${Date.now()}:hours:`, 'modal', {
      choices: { action: ['create'], category: ['none'] },
      text: { name: 'Equipe Azul', emoji: '🔵', priority: '1' },
    });
    await panel.handleInteraction(createCategory);
    let bpCategories = JSON.parse(hoursSettings.staff_categories_json);
    assert.equal(bpCategories.length, 1, 'BP category is created independently from roles');
    const firstCategoryId = bpCategories[0].id;
    const assignedMember = { id: 'assigned-member', bot: false };
    members.set(assignedMember.id, {
      id: assignedMember.id,
      user: assignedMember,
      roles: { highest: { position: 1 }, cache: new Map([['control-role', {}]]) },
    });
    storedSettings.admin_role_1 = 'control-role';
    const assignCategory = makeInteraction(`config:modal:staff-members:${Date.now()}:hours:`, 'modal', {
      choices: { category: [firstCategoryId] },
      users: { members: new Map([[assignedMember.id, assignedMember]]) },
    });
    await panel.handleInteraction(assignCategory);
    bpCategories = JSON.parse(hoursSettings.staff_categories_json);
    assert.deepEqual(bpCategories[0].member_ids, [assignedMember.id],
      'member assignment is saved separately from category creation');
    const createSecondCategory = makeInteraction(`config:modal:staff:${Date.now()}:hours:`, 'modal', {
      choices: { action: ['create'], category: [firstCategoryId] },
      text: { name: 'Equipe Verde', emoji: '🟢', priority: '2' },
    });
    await panel.handleInteraction(createSecondCategory);
    bpCategories = JSON.parse(hoursSettings.staff_categories_json);
    const secondCategoryId = bpCategories.find((category) => category.id !== firstCategoryId).id;
    const moveMember = makeInteraction(`config:modal:staff-members:${Date.now()}:hours:`, 'modal', {
      choices: { category: [secondCategoryId] },
      users: { members: new Map([[assignedMember.id, assignedMember]]) },
    });
    await panel.handleInteraction(moveMember);
    bpCategories = JSON.parse(hoursSettings.staff_categories_json);
    assert.deepEqual(bpCategories.find((category) => category.id === firstCategoryId).member_ids, [],
      'a member cannot remain in multiple BP categories');
    assert.deepEqual(bpCategories.find((category) => category.id === secondCategoryId).member_ids, [assignedMember.id]);

    // Com várias categorias, escolhe a categoria antes e o formulário abre com os membros DELA.
    const openStaffMembers = makeInteraction(`config:section:hours:${Date.now()}`, 'select', { values: ['staff-members'] });
    await panel.handleInteraction(openStaffMembers);
    const staffPicker = openStaffMembers.response.components[0].components[0].toJSON();
    assert.equal(staffPicker.custom_id.startsWith('config:choose-staff:'), true, 'pede a categoria antes de abrir o formulário');
    const pickSecond = makeInteraction(staffPicker.custom_id, 'select', { values: [secondCategoryId] });
    await panel.handleInteraction(pickSecond);
    const staffForm = pickSecond.modal.toJSON();
    assert.equal(staffForm.custom_id.split(':')[5], secondCategoryId, 'categoria escolhida vai no formulário');
    assert.deepEqual(staffForm.components[1].component.default_values.map((item) => item.id), [assignedMember.id],
      'formulário vem com os membros da categoria escolhida');
    const keepMembers = makeInteraction(staffForm.custom_id, 'modal', {
      choices: { category: [firstCategoryId] },
      users: { members: new Map([[assignedMember.id, assignedMember]]) },
    });
    await panel.handleInteraction(keepMembers);
    bpCategories = JSON.parse(hoursSettings.staff_categories_json);
    assert.deepEqual(bpCategories.find((category) => category.id === secondCategoryId).member_ids, [assignedMember.id],
      'salvar sem mudar a lista mantém os membros na categoria escolhida');
    const addMemberPoints = makeInteraction(`config:modal:points:${Date.now()}:points:`, 'modal', {
      users: { users: new Map([[assignedMember.id, assignedMember]]) },
      choices: { action: ['add'] },
      text: { amount: '250' },
    });
    await panel.handleInteraction(addMemberPoints);
    assert.equal(appliedPointOperations.at(-1).amount, 250);
    assert.equal(appliedPointOperations.at(-1).selected[0].id, assignedMember.id,
      'manual point adjustment records the selected recipient');
    assert.equal(appliedPointOperations.at(-1).options.allowControlRecipients, true,
      'an explicitly selected recipient can receive points even with a control role');
    assert.match(addMemberPoints.response.embeds[0].data.description, /<@assigned-member>/,
      'the point result identifies the member who received the points');

    const moderationRoles = makeInteraction(`config:modal:moderation-roles:${Date.now()}::`, 'modal', {
      roles: { roles: new Map([['moderator-role', { id: 'moderator-role' }]]) },
    });
    await panel.handleInteraction(moderationRoles);
    assert.deepEqual(JSON.parse(storedSettings.moderation_roles_json), ['moderator-role'],
      'moderation roles are configured separately from general bot controls');
    assert.match(panel.panelSummary(guild).toJSON().description, /Cargos de moderação: <@&moderator-role>/);

    const scopedModerator = {
      ...actor,
      permissions: { has: () => false },
      roles: { highest: { position: 5 }, cache: new Map([['moderator-role', {}]]) },
    };
    const moderationModal = makeInteraction(`config:section:moderation:${Date.now()}`, 'select', { values: ['mute'] });
    moderationModal.member = scopedModerator;
    await panel.handleInteraction(moderationModal);
    assert.ok(moderationModal.modal, 'moderation role can open moderation actions');
    const deniedControls = makeInteraction(`config:section:moderation:${Date.now()}`, 'select', { values: ['controls'] });
    deniedControls.member = scopedModerator;
    await panel.handleInteraction(deniedControls);
    assert.match(deniedControls.response.content, /exige o cargo de controle/);

    const lowerHoursAdmin = {
      ...actor,
      roles: { highest: { position: 5 }, cache: new Map([['hours-admin', {}]]) },
    };
    const sectionIssuedAt = Date.now();
    const scopedAdjustment = makeInteraction(`config:section:hours:${sectionIssuedAt}`, 'select', { values: ['hour-adjust'] });
    scopedAdjustment.member = lowerHoursAdmin;
    await panel.handleInteraction(scopedAdjustment);
    assert.ok(scopedAdjustment.modal,
      'configured hours administrators can open hour adjustment below the bot role');
    const bpReset = makeInteraction(`config:section:hours:${sectionIssuedAt}`, 'select', { values: ['reset'] });
    bpReset.member = lowerHoursAdmin;
    await panel.handleInteraction(bpReset);
    assert.equal(bpReset.modal, undefined, 'zerar horas do BP é só do controle geral');
    assert.match(bpReset.response.content, /cargo de controle/);
    const bpResetHistory = makeInteraction(`config:section:hours:${sectionIssuedAt}`, 'select', { values: ['reset-history'] });
    bpResetHistory.member = lowerHoursAdmin;
    await panel.handleInteraction(bpResetHistory);
    assert.doesNotMatch(bpResetHistory.response.content, /Últimos resets/, 'histórico de resets é só do controle geral');
    const bpResetModal = makeInteraction(`config:modal:reset:${sectionIssuedAt}:hours:`, 'modal', { confirm: 'RESETAR' });
    bpResetModal.member = lowerHoursAdmin;
    await panel.handleInteraction(bpResetModal);
    assert.match(bpResetModal.response.content, /exige o cargo de controle/, 'o formulário de reset também é bloqueado');
    const bpEntersAbsence = makeInteraction(`config:categories:${sectionIssuedAt}`, 'select', { values: ['absence'] });
    bpEntersAbsence.member = lowerHoursAdmin;
    await panel.handleInteraction(bpEntersAbsence);
    assert.ok(bpEntersAbsence.response.components, 'o cargo do BP entra na categoria Ausências');
    const bpAbsenceSystem = makeInteraction(`config:section:absence:${sectionIssuedAt}`, 'select', { values: ['absence-system'] });
    bpAbsenceSystem.member = lowerHoursAdmin;
    await panel.handleInteraction(bpAbsenceSystem);
    assert.ok(bpAbsenceSystem.modal, 'o cargo do BP configura o sistema de ausências');
    const deniedPointsForBp = makeInteraction(`config:section:points:${sectionIssuedAt}`, 'select', { values: ['points'] });
    deniedPointsForBp.member = lowerHoursAdmin;
    await panel.handleInteraction(deniedPointsForBp);
    assert.equal(deniedPointsForBp.modal, undefined, 'o cargo do BP não mexe em pontos');

    // O painel mostra todas as categorias, mas só entra quem tem o cargo daquela categoria.
    const bpEntersHours = makeInteraction(`config:categories:${sectionIssuedAt}`, 'select', { values: ['hours'] });
    bpEntersHours.member = lowerHoursAdmin;
    await panel.handleInteraction(bpEntersHours);
    assert.ok(bpEntersHours.response.components, 'o cargo do BP entra na categoria do BP');
    for (const blocked of ['points', 'server', 'verification']) {
      const attempt = makeInteraction(`config:categories:${sectionIssuedAt}`, 'select', { values: [blocked] });
      attempt.member = { ...lowerHoursAdmin, permissions: { has: () => false } };
      await panel.handleInteraction(attempt);
      assert.match(attempt.response.content, /🔒 Você não tem permissão/, `o cargo do BP não entra em ${blocked}`);
      assert.match(attempt.response.content, /Seu cargo libera: ⏱️ Sistema BP/, 'a mensagem diz o que o cargo libera');
      assert.equal(attempt.response.components, undefined, 'a negação não substitui o painel');
    }

    // Cargo de controle do sistema de pontos: só pontos/ranking.
    storedSettings.points_roles_json = JSON.stringify(['points-role']);
    const pointsController = {
      ...actor,
      permissions: { has: () => false },
      roles: { highest: { position: 5 }, cache: new Map([['points-role', {}]]) },
    };
    const openForPoints = makeInteraction('config', 'command');
    openForPoints.member = pointsController;
    await panel.handleInteraction(openForPoints);
    assert.equal(openForPoints.response.components[0].components[0].data.custom_id, 'config:open',
      'o cargo de pontos abre o painel');
    const browsePoints = makeInteraction(`config:categories:${sectionIssuedAt}`, 'select', { values: ['points'] });
    browsePoints.member = pointsController;
    await panel.handleInteraction(browsePoints);
    assert.ok(browsePoints.response.components, 'o cargo de pontos navega na categoria de pontos');
    const pointsForm = makeInteraction(`config:section:points:${sectionIssuedAt}`, 'select', { values: ['points'] });
    pointsForm.member = pointsController;
    await panel.handleInteraction(pointsForm);
    assert.ok(pointsForm.modal, 'o cargo de pontos abre a tela de adicionar/remover pontos');
    const pointsSubmit = makeInteraction(`config:modal:points:${Date.now()}:points:`, 'modal', {
      users: { users: new Map([[assignedMember.id, assignedMember]]) },
      choices: { action: ['add'] },
      text: { amount: '5' },
    });
    pointsSubmit.member = pointsController;
    await panel.handleInteraction(pointsSubmit);
    assert.equal(appliedPointOperations.at(-1).amount, 5, 'o cargo de pontos consegue aplicar pontos');
    const deniedHoursForPoints = makeInteraction(`config:section:hours:${sectionIssuedAt}`, 'select', { values: ['hour-adjust'] });
    deniedHoursForPoints.member = pointsController;
    await panel.handleInteraction(deniedHoursForPoints);
    assert.equal(deniedHoursForPoints.modal, undefined, 'o cargo de pontos não mexe no BP');
    for (const blocked of ['hours', 'server', 'moderation', 'verification']) {
      const attempt = makeInteraction(`config:categories:${sectionIssuedAt}`, 'select', { values: [blocked] });
      attempt.member = pointsController;
      await panel.handleInteraction(attempt);
      assert.match(attempt.response.content, /🔒 Você não tem permissão/, `o cargo de pontos não entra em ${blocked}`);
      assert.match(attempt.response.content, /Seu cargo libera: 🏆 Sistema de pontos\./);
    }
    const deniedControlsForPoints = makeInteraction(`config:section:moderation:${sectionIssuedAt}`, 'select', { values: ['controls'] });
    deniedControlsForPoints.member = pointsController;
    await panel.handleInteraction(deniedControlsForPoints);
    assert.equal(deniedControlsForPoints.modal, undefined, 'o cargo de pontos não altera cargos de controle');

    // Tela única com os três cargos de controle.
    const controlsModal = panel.makeModal('controls', guild).toJSON();
    assert.deepEqual(controlsModal.components.map(({ component }) => component.custom_id), ['roles', 'points-roles', 'bp-roles'],
      'a tela de cargos de controle tem geral, pontos e BP');
    const generalRole = { id: 'general-role', position: 3, managed: false };
    guild.roles.cache.set(generalRole.id, generalRole);
    const saveControls = makeInteraction(`config:modal:controls:${Date.now()}:moderation:`, 'modal', {
      roles: {
        roles: new Map([[generalRole.id, generalRole]]),
        'points-roles': new Map([['points-role-2', { id: 'points-role-2' }]]),
        'bp-roles': new Map([['bp-role-2', { id: 'bp-role-2' }]]),
      },
    });
    await panel.handleInteraction(saveControls);
    assert.equal(storedSettings.admin_role_1, generalRole.id, 'salva o controle geral');
    assert.deepEqual(JSON.parse(storedSettings.points_roles_json), ['points-role-2'], 'salva o controle de pontos');
    assert.deepEqual(settingWrites.at(-1), [guild.id, 'admin_roles_json', ['bp-role-2']], 'salva o controle do BP');

    // Duas pessoas com a mesma tela aberta: a segunda a salvar não desfaz a mudança da primeira.
    const formA = panel.makeModal('controls', guild, { issuedAt: Date.now(), categoryId: 'moderation' }).toJSON();
    const formB = panel.makeModal('controls', guild, { issuedAt: Date.now(), categoryId: 'moderation' }).toJSON();
    assert.equal(formA.custom_id.split(':').length, 7, 'o formulário leva a marca do estado atual');
    assert.ok(formA.custom_id.length <= 100);
    const saveB = makeInteraction(formB.custom_id, 'modal', {
      roles: {
        roles: new Map([[generalRole.id, generalRole]]),
        'points-roles': new Map([['points-role-B', { id: 'points-role-B' }]]),
        'bp-roles': new Map(),
      },
    });
    await panel.handleInteraction(saveB);
    assert.deepEqual(JSON.parse(storedSettings.points_roles_json), ['points-role-B'], 'a primeira pessoa salva normalmente');
    const saveA = makeInteraction(formA.custom_id, 'modal', {
      roles: {
        roles: new Map([[generalRole.id, generalRole]]),
        'points-roles': new Map([['points-role-A', { id: 'points-role-A' }]]),
        'bp-roles': new Map(),
      },
    });
    await panel.handleInteraction(saveA);
    assert.match(saveA.response.content, /Outra pessoa alterou/, 'a segunda pessoa é avisada');
    assert.deepEqual(JSON.parse(storedSettings.points_roles_json), ['points-role-B'], 'e a mudança da primeira não é desfeita');
    const reopened = panel.makeModal('controls', guild, { issuedAt: Date.now(), categoryId: 'moderation' }).toJSON();
    const saveAgain = makeInteraction(reopened.custom_id, 'modal', {
      roles: {
        roles: new Map([[generalRole.id, generalRole]]),
        'points-roles': new Map([['points-role-A', { id: 'points-role-A' }]]),
        'bp-roles': new Map(),
      },
    });
    await panel.handleInteraction(saveAgain);
    assert.deepEqual(JSON.parse(storedSettings.points_roles_json), ['points-role-A'], 'reabrindo a tela, salva normalmente');
    storedSettings.admin_role_1 = 'control-role';

    assert.equal(SECTIONS.some(([id]) => id === 'manual'), false,
      'BP manual não exige mais cargos, então a tela de cargos autorizados foi removida');

    const target = {
      id: 'target-member',
      user: { id: 'target-member', bot: false },
      roles: { highest: { position: 5 }, cache: new Map() },
    };
    members.set(target.id, target);
    const hourAdjustment = makeInteraction(`config:modal:hour-adjust:${Date.now()}::`, 'modal', {
      users: { user: new Map([[target.id, target.user]]) },
      text: { minutes: '60', reason: 'Ajuste de teste' },
    });
    await panel.handleInteraction(hourAdjustment);
    assert.equal(recordedAdjustments[0][2], '2025-12-31',
      'panel hour adjustments use the point system timezone rather than UTC date');
    assert.equal(pointRefreshes, 1, 'hour adjustments refresh fixed hour tables');

    serviceCalls.splice(0, serviceCalls.length, ...Array.from({ length: 30 }, (_, index) => {
      const channel = { id: `voice-${index}`, type: ChannelType.GuildVoice, name: `Voice ${index}`, parentId: null };
      guild.channels.cache.set(channel.id, channel);
      return { id: channel.id };
    }));
    const callSelection = panel.makeModal('calls-add', guild).toJSON().components[0].component;
    assert.equal(callSelection.default_values.length, 25,
      'the unified calls selector preselects up to its 25 manageable calls');

    const configChannel = {
      id: 'config-panel-channel',
      type: ChannelType.GuildText,
      name: 'config',
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async () => ({ id: 'config-panel-message' }),
    };
    const publishPanel = makeInteraction('config', 'command', { channel: configChannel });
    failLogWrites = true;
    await panel.handleInteraction(publishPanel);
    failLogWrites = false;
    assert.equal(storedSettings.config_panel_channel_id, configChannel.id,
      'fixed config panel settings remain saved when secondary logging fails');
    assert.match(publishPanel.response.content, /Painel de configurações publicado/,
      'fixed config panel reports success after publishing');
    assert.match(publishPanel.response.content, /não foi possível registrar/,
      'fixed config panel reports logging failure as a warning');
    assert.equal(publishPanel.deferred, true, 'fixed config panel acknowledges before Discord API operations');
    assert.equal(errors.length, 2, 'validation and logging errors are reported');

    // O painel fixo publicado é editado sozinho quando uma configuração é salva.
    const fixedPanelEdits = [];
    const fixedPanelMessage = { id: 'config-panel-message', author: { id: botMember.id }, edit: async (payload) => { fixedPanelEdits.push(payload); } };
    guild.channels.cache.set(configChannel.id, {
      ...configChannel,
      messages: { fetch: async (id) => (id === fixedPanelMessage.id ? fixedPanelMessage : null) },
    });
    assert.equal(await panel.refreshFixedConfigPanel(guild), true, 'painel fixo é atualizado no lugar');
    assert.equal(fixedPanelEdits.length, 1);
    assert.equal(fixedPanelEdits[0].flags, undefined, 'a edição do painel fixo não é efêmera');

    // Sistema de ausências salvo SEM os campos opcionais (canal de aceitas e cargos): antes dava
    // "Cannot read properties of null (reading 'values')".
    const reviewChannel = { ...configChannel, id: 'absence-review-channel', name: 'ausencias' };
    const absenceSystemModal = makeInteraction(`config:modal:absence-system:${Date.now()}:absence:`, 'modal', {
      channels: { review: new Map([[reviewChannel.id, reviewChannel]]) },
    });
    await panel.handleInteraction(absenceSystemModal);
    assert.match(absenceSystemModal.response.embeds[0].data.description, /Salvo: 🏖️ Sistema de ausências/,
      'sistema de ausências salva com campos opcionais vazios');
    assert.equal(absenceConfig.review_channel_id, reviewChannel.id);
    assert.deepEqual(absenceConfig.reviewer_roles, []);
    assert.equal(absenceConfig.approved_channel_id, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(fixedPanelEdits.length >= 2, 'salvar pelo painel atualiza o painel fixo');

    // Histórico de pontos no painel.
    const historyModal = makeInteraction(`config:modal:points-history:${Date.now()}::`, 'modal', {
      users: { user: new Map([[target.id, target.user]]) },
    });
    await panel.handleInteraction(historyModal);
    assert.deepEqual(pointsHistoryCalls[0], [guild.id, target.id, 15]);
    assert.match(historyModal.response.content, /−3\*\* \(10 → 7\) · \/removepontos por <@moderator>/,
      'painel mostra o histórico de pontos do membro');

    // Ausência pelo painel.
    const absenceModal = makeInteraction(`config:modal:absence:${Date.now()}::`, 'modal', {
      users: { user: new Map([[target.id, target.user]]) },
      text: { start: '2025-12-20', end: '2025-12-31', reason: 'Férias' },
    });
    await panel.handleInteraction(absenceModal);
    assert.deepEqual(registeredAbsences[0].slice(0, 5), [guild.id, target.id, '2025-12-20', '2025-12-31', 'Férias']);
    assert.match(absenceModal.response.embeds[0].data.description, /Ausência de <@target-member> registrada/);

    // Relatório automático pelo painel.
    for (const frequency of ['daily', 'monthly', 'off', 'weekly']) {
      await panel.handleInteraction(makeInteraction(`config:modal:hour-channels:${Date.now()}::`, 'modal', { choices: { 'auto-report': [frequency] } }));
      assert.equal(hoursSettings.auto_report_frequency, frequency, `painel salva o relatório automático ${frequency}`);
    }
    assert.match(panel.panelSummary(guild).toJSON().description, /Meta semanal: .* painel BP/,
      'resumo mostra um único painel do BP');
    const channelsForm = panel.makeModal('hour-channels', guild).toJSON();
    assert.ok(channelsForm.components.length <= 5, 'formulário de canais respeita o limite de 5 campos do Discord');
    assert.equal(JSON.stringify(channelsForm).includes('"ranking"'), false, 'não existe mais canal separado para o ranking BP');

    // Zerar membros de todos os grupos pelo painel.
    let groupResets = 0;
    pointSystem.resetGroupMembers = () => { groupResets += 1; return { groups: 3, converted: 2 }; };
    const clearGroups = makeInteraction(`config:modal:staff:${Date.now()}:hours:`, 'modal', { choices: { action: ['clear-members'] } });
    await panel.handleInteraction(clearGroups);
    assert.equal(groupResets, 1, 'ação zera membros de todos os grupos');
    assert.match(clearGroups.response.embeds[0].data.description, /3 grupo\(s\) ficaram sem membros; 2 grupo\(s\) antigo/);

    // Pontos pelo painel não exigem hierarquia de cargo (só bloqueiam bots).
    const higherMember = {
      id: 'higher-member',
      user: { id: 'higher-member', bot: false },
      roles: { highest: { position: 99 }, cache: new Map() },
    };
    members.set(higherMember.id, higherMember);
    const pointsToHigher = makeInteraction(`config:modal:points:${Date.now()}:points:`, 'modal', {
      users: { users: new Map([[higherMember.id, higherMember.user]]) },
      choices: { action: ['add'] },
      text: { amount: '10' },
    });
    const logsBeforePoints = logs.length;
    await panel.handleInteraction(pointsToHigher);
    assert.equal(appliedPointOperations.at(-1).selected[0].id, higherMember.id, 'membro com cargo mais alto pode receber pontos');
    assert.equal(logs.length, logsBeforePoints, 'pontos pelo painel não geram log duplicado de configuração');

    // Destaque usa a semana, não o ranking geral.
    const highlight = makeInteraction(`config:section:hours:${Date.now()}`, 'select', { values: ['highlight'] });
    await panel.handleInteraction(highlight);
    assert.match(highlight.response.content, /weekly-leader> — 5h 30m/);
    assert.equal(highlight.response.content.includes('all-time-leader'), false, 'destaque da semana não usa o ranking geral');

    // Listas longas cabem numa mensagem do Discord.
    const inactiveView = makeInteraction(`config:section:hours:${Date.now()}`, 'select', { values: ['inactive'] });
    await panel.handleInteraction(inactiveView);
    assert.ok(inactiveView.response.content.length <= 2000, 'lista de inativos cabe numa mensagem');
    assert.equal(SECTIONS.some(([id]) => id === 'reviews'), false, 'tela de correções pendentes foi removida');
    // Recompensas: cargo por pontos e pontos por hora de BP.
    const rewardRole = { id: 'reward-role', name: 'Bronze', position: 1, managed: false };
    guild.roles.cache.set(rewardRole.id, rewardRole);
    const rewardModal = makeInteraction(`config:modal:point-rewards:${Date.now()}::`, 'modal', {
      roles: { role: new Map([[rewardRole.id, rewardRole]]) },
      choices: { action: ['upsert'] },
      text: { points: '100', 'per-hour': '12' },
    });
    await panel.handleInteraction(rewardModal);
    assert.deepEqual(JSON.parse(storedSettings.point_rewards_json), [{ roleId: 'reward-role', points: 100 }], 'recompensa salva');
    assert.equal(storedSettings.bp_points_per_hour, 12, 'pontos por hora de BP salvos');
    assert.match(rewardModal.response.embeds[0].data.description, /100 pts → <@&reward-role>/);
    const highRole = { id: 'high-role', name: 'Alto', position: 50, managed: false };
    guild.roles.cache.set(highRole.id, highRole);
    const deniedReward = makeInteraction(`config:modal:point-rewards:${Date.now()}::`, 'modal', {
      roles: { role: new Map([[highRole.id, highRole]]) },
      choices: { action: ['upsert'] },
      text: { points: '100', 'per-hour': '12' },
    });
    await panel.handleInteraction(deniedReward);
    assert.match(deniedReward.response.content, /abaixo do cargo do bot/, 'cargo acima do bot é recusado');
    const removeReward = makeInteraction(`config:modal:point-rewards:${Date.now()}::`, 'modal', {
      roles: { role: new Map([[rewardRole.id, rewardRole]]) },
      choices: { action: ['remove'] },
      text: { 'per-hour': '0' },
    });
    await panel.handleInteraction(removeReward);
    assert.deepEqual(JSON.parse(storedSettings.point_rewards_json), [], 'recompensa removida');
    assert.equal(storedSettings.bp_points_per_hour, 0);

    // Avisos por DM e regra AFK.
    await panel.handleInteraction(makeInteraction(`config:modal:notices:${Date.now()}::`, 'modal', {
      checkboxes: { notices: ['goal_reminder', 'inactivity'] },
      choices: { afk: ['both'] },
    }));
    assert.equal(hoursSettings.notify_goal_done, 0);
    assert.equal(hoursSettings.notify_goal_reminder, 1);
    assert.equal(hoursSettings.notify_inactivity, 1);
    assert.equal(hoursSettings.afk_mode, 'both', 'regra AFK salva');

    // Histórico de resets (formato novo e antigo).
    const resetHistoryView = makeInteraction(`config:section:hours:${Date.now()}`, 'select', { values: ['reset-history'] });
    await panel.handleInteraction(resetHistoryView);
    assert.match(resetHistoryView.response.content, /<@top-user> 2h 00m/);
    assert.match(resetHistoryView.response.content, /<@old-format> 1h 00m/, 'resets antigos também aparecem');
    assert.equal(errors.length, 3, 'só o cargo acima do bot gerou erro esperado');
    console.log('Config panel tests passed.');
  } finally {
    database.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
