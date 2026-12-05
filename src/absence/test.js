const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createAbsenceSystem, parseDateText, parseRange, bpRange } = require('./index');

// ---- Datas ------------------------------------------------------------------------------------
const today = '2026-11-10'; // terça-feira
const dates = [
  ['agora', today],
  ['hj 17 horas', today],
  ['Hoje à noite', today],
  ['amanhã', '2026-11-11'],
  ['amanha cedo', '2026-11-11'],
  ['depois de amanhã', '2026-11-12'],
  ['n sei, provavelmente a noite', null],
  ['15/11', '2026-11-15'],
  ['15/11/2026', '2026-11-15'],
  ['05/01', '2027-01-05'],
  ['31/02', null],
  ['20 de novembro', '2026-11-20'],
  ['em 3 dias', '2026-11-13'],
  ['2 semanas', '2026-11-24'],
  ['sexta', '2026-11-13'],
  ['sexta-feira', '2026-11-13'],
  ['terça', today],
  ['2026-12-01', '2026-12-01'],
  ['', null],
];
for (const [text, expected] of dates) {
  assert.equal(parseDateText(text, today), expected, `"${text}" → ${expected}`);
}
assert.deepEqual(parseRange('agora', 'hj 17 horas', today), { start: today, back: today });
assert.deepEqual(bpRange({ start_date: today, return_date: today }), { start: today, end: today },
  'voltar no mesmo dia conta só o dia do início');
assert.deepEqual(bpRange({ start_date: today, return_date: '2026-11-15' }), { start: today, end: '2026-11-14' },
  'a ausência vai até o dia anterior à volta');
assert.equal(parseRange('15/11', 'amanhã', today).back, null, 'volta antes do início não é aceita');
assert.equal(bpRange({ start_date: today, return_date: null }), null);

// ---- Fluxo completo ---------------------------------------------------------------------------
const database = new Database(':memory:');
const registered = [];
const dms = [];
const logs = [];
let dmFails = false;
let nextMessageId = 1;

function makeChannel(id) {
  const messages = new Map();
  const channel = {
    id,
    name: id,
    sent: [],
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => {
      const message = {
        id: `msg-${nextMessageId++}`,
        author: { id: 'bot' },
        payload,
        edit: async (next) => { message.payload = next; return message; },
        delete: async () => { messages.delete(message.id); },
      };
      messages.set(message.id, message);
      channel.sent.push(message);
      return message;
    },
    messages: {
      fetch: async (messageId) => {
        if (!messages.has(messageId)) throw Object.assign(new Error('Unknown Message'), { code: 10008 });
        return messages.get(messageId);
      },
    },
  };
  return channel;
}

const panelChannel = makeChannel('panel-channel');
const reviewChannel = makeChannel('review-channel');
const approvedChannel = makeChannel('approved-channel');
const guild = {
  id: 'guild-1',
  name: 'Servidor Teste',
  ownerId: 'owner',
  members: { me: { id: 'bot' } },
  channels: {
    cache: new Map([panelChannel, reviewChannel, approvedChannel].map((channel) => [channel.id, channel])),
    fetch: async (id) => guild.channels.cache.get(id) || null,
  },
};
const client = {
  user: { id: 'bot' },
  users: {
    fetch: async (id) => ({
      id,
      send: async (payload) => {
        if (dmFails) throw Object.assign(new Error('Cannot send messages to this user'), { code: 50007 });
        dms.push([id, payload]);
      },
    }),
  },
};

const absence = createAbsenceSystem({
  client,
  database,
  pointSystem: {
    dateFor: () => today,
    registerAbsence: (...args) => registered.push(args),
    refresh: async () => {},
  },
  isManager: (member) => Boolean(member?.roles?.cache?.has('general-role')),
  sendLog: async (_guild, embed) => logs.push(embed),
  log: { error: (context, error) => { throw new Error(`erro inesperado: ${context}: ${error?.message}`); } },
});

function interactionFor(customId, kind, userId, { roles = [], text = {}, users = new Map() } = {}) {
  const interaction = {
    customId,
    guild,
    guildId: guild.id,
    user: { id: userId },
    member: { id: userId, roles: { cache: new Map(roles.map((role) => [role, {}])) } },
    memberPermissions: { has: () => false },
    isButton: () => kind === 'button',
    isModalSubmit: () => kind === 'modal',
    fields: {
      getTextInputValue: (key) => text[key] ?? '',
      getSelectedUsers: () => users,
    },
    deferred: false,
    replied: false,
    followUps: [],
    reply: async (payload) => { interaction.replied = true; interaction.response = payload; },
    deferReply: async () => { interaction.deferred = true; },
    deferUpdate: async () => { interaction.deferred = true; interaction.updatedMessage = true; },
    editReply: async (payload) => { interaction.replied = true; interaction.response = payload; },
    followUp: async (payload) => { interaction.followUps.push(payload); },
    update: async (payload) => { interaction.replied = true; interaction.response = payload; },
    showModal: async (modal) => { interaction.modal = modal.toJSON(); },
  };
  return interaction;
}

const buttonIds = (payload) => (payload.components || []).flatMap((row) => row.toJSON().components.map((item) => item.custom_id));
const embedText = (payload) => {
  const embed = payload.embeds[0].toJSON();
  return [embed.title, embed.description, ...(embed.fields || []).map((field) => `${field.name}: ${field.value}`)].join('\n');
};

(async () => {
  // Sem configuração: avisa em vez de abrir o formulário.
  const notConfigured = interactionFor('absence:open', 'button', 'member-1');
  await absence.handleInteraction(notConfigured);
  assert.match(notConfigured.response.content, /ainda não foi configurado/);

  absence.saveConfig(guild.id, {
    review_channel_id: reviewChannel.id,
    approved_channel_id: approvedChannel.id,
    reviewer_roles: ['absence-reviewer'],
  });
  await absence.publishPanel(guild, panelChannel);
  assert.deepEqual(buttonIds(panelChannel.sent[0].payload), ['absence:open'], 'o painel tem o botão de pedir ausência');
  assert.equal(absence.getConfig(guild.id).panel_message_id, panelChannel.sent[0].id);
  await absence.publishPanel(guild, panelChannel);
  assert.equal(panelChannel.sent.length, 1, 'republicar no mesmo canal edita a mensagem em vez de duplicar');

  // Abre o formulário.
  const open = interactionFor('absence:open', 'button', 'member-1');
  await absence.handleInteraction(open);
  assert.equal(open.modal.custom_id, 'absence:submit');
  assert.deepEqual(open.modal.components.map(({ component }) => component.custom_id), ['reason', 'start', 'return', 'responsibles']);

  // Envia o pedido (igual ao exemplo: "agora" / "hj 17 horas").
  const submit = interactionFor('absence:submit', 'modal', 'member-1', {
    text: { reason: 'pessoal', start: 'agora', return: 'hj 17 horas' },
    users: new Map([['boss-1', { id: 'boss-1', bot: false }], ['member-1', { id: 'member-1', bot: false }]]),
  });
  await absence.handleInteraction(submit);
  assert.equal(submit.deferred, true, 'o envio é confirmado antes de mandar a mensagem');
  assert.match(submit.response.content, /#1/);
  assert.match(submit.response.content, /DM/);
  const review = reviewChannel.sent[0];
  assert.equal(review.payload.content, '<@&absence-reviewer> <@boss-1>',
    'marca o cargo que pode aceitar e os responsáveis escolhidos (sem o próprio membro)');
  assert.deepEqual(review.payload.allowedMentions, { users: ['boss-1'], roles: ['absence-reviewer'] });
  assert.deepEqual(buttonIds(review.payload), ['absence:approve:1', 'absence:reject:1']);
  const reviewText = embedText(review.payload);
  for (const part of ['**Nome:** <@member-1>', '**Motivo:** pessoal', '**Início:** agora · 10/11/2026', '**Volta:** hj 17 horas · 10/11/2026', '**Responsável:** <@boss-1>']) {
    assert.ok(reviewText.includes(part), `o pedido mostra ${part}`);
  }

  // Pedido pendente: não abre outro, oferece cancelar.
  const openAgain = interactionFor('absence:open', 'button', 'member-1');
  await absence.handleInteraction(openAgain);
  assert.equal(openAgain.modal, undefined);
  assert.deepEqual(buttonIds(openAgain.response), ['absence:cancel:1']);

  // Permissões.
  const selfApprove = interactionFor('absence:approve:1', 'button', 'member-1', { roles: ['absence-reviewer'] });
  await absence.handleInteraction(selfApprove);
  assert.match(selfApprove.response.content, /próprio pedido/);
  const stranger = interactionFor('absence:approve:1', 'button', 'member-2');
  await absence.handleInteraction(stranger);
  assert.match(stranger.response.content, /Somente os responsáveis/);
  assert.equal(registered.length, 0);

  // Aceita.
  const approve = interactionFor('absence:approve:1', 'button', 'reviewer-1', { roles: ['absence-reviewer'] });
  await absence.handleInteraction(approve);
  assert.equal(approve.updatedMessage, true, 'aceitar edita a própria mensagem do pedido');
  assert.deepEqual(buttonIds(approve.response), [], 'os botões somem depois da análise');
  assert.match(embedText(approve.response), /Aceita por <@reviewer-1>/);
  assert.match(embedText(approve.response), /Membro avisado/);
  assert.match(embedText(approve.response), /Registrada no BP: 10\/11\/2026/);
  assert.equal(registered[0][1], 'member-1');
  assert.deepEqual(registered[0].slice(2, 4), [today, today], 'entra no BP só no dia de hoje');
  assert.equal(dms[0][0], 'member-1');
  assert.match(dms[0][1].embeds[0].toJSON().title, /aceita/);
  assert.equal(approvedChannel.sent.length, 1, 'a ausência aceita é anunciada no canal configurado');
  assert.equal(logs.length, 1, 'a decisão vai para os logs');

  const approveTwice = interactionFor('absence:approve:1', 'button', 'reviewer-2', { roles: ['general-role'] });
  await absence.handleInteraction(approveTwice);
  assert.match(approveTwice.response.content, /já foi analisado/);

  // Recusa com motivo (controle geral pode analisar).
  const submit2 = interactionFor('absence:submit', 'modal', 'member-1', {
    text: { reason: 'viagem', start: 'amanhã', return: '20/11' },
  });
  await absence.handleInteraction(submit2);
  assert.match(submit2.response.content, /#2/);
  const rejectButton = interactionFor('absence:reject:2', 'button', 'reviewer-2', { roles: ['general-role'] });
  await absence.handleInteraction(rejectButton);
  assert.equal(rejectButton.modal.custom_id, 'absence:reject-modal:2', 'recusar pede o motivo');
  dmFails = true;
  const rejectSubmit = interactionFor('absence:reject-modal:2', 'modal', 'reviewer-2', {
    roles: ['general-role'],
    text: { reason: 'semana de evento, precisamos de todos' },
  });
  await absence.handleInteraction(rejectSubmit);
  dmFails = false;
  const rejectedText = embedText(rejectSubmit.response);
  assert.match(rejectedText, /Recusada por <@reviewer-2>/);
  assert.match(rejectedText, /semana de evento/);
  assert.match(rejectedText, /Não consegui avisar/, 'mostra quando a DM do membro está fechada');
  assert.equal(registered.length, 1, 'recusa não entra no BP');
  assert.equal(approvedChannel.sent.length, 1, 'recusa não é anunciada');

  // Cancelar o próprio pedido.
  const submit3 = interactionFor('absence:submit', 'modal', 'member-3', {
    text: { reason: 'médico', start: '12/11', return: '13/11' },
  });
  await absence.handleInteraction(submit3);
  const cancelOther = interactionFor('absence:cancel:3', 'button', 'member-1');
  await absence.handleInteraction(cancelOther);
  assert.match(cancelOther.response.content, /já foi analisado ou cancelado/, 'ninguém cancela o pedido de outra pessoa');
  const cancel = interactionFor('absence:cancel:3', 'button', 'member-3');
  await absence.handleInteraction(cancel);
  assert.match(cancel.response.content, /cancelado/);
  const reviewMessage3 = reviewChannel.sent[2];
  assert.deepEqual(buttonIds(reviewMessage3.payload), [], 'o pedido cancelado perde os botões no canal dos responsáveis');
  assert.match(embedText(reviewMessage3.payload), /Cancelada pelo membro/);

  // Datas não reconhecidas: aceita, mas avisa que não entrou no BP.
  const submit4 = interactionFor('absence:submit', 'modal', 'member-4', {
    text: { reason: 'Visita em casa', start: 'agora', return: 'n sei, provavelmente a noite' },
  });
  await absence.handleInteraction(submit4);
  assert.match(submit4.response.content, /Não reconheci alguma das datas/);
  const approve4 = interactionFor('absence:approve:4', 'button', 'owner');
  await absence.handleInteraction(approve4);
  assert.match(embedText(approve4.response), /Datas não reconhecidas/);
  assert.equal(registered.length, 1);

  // Painel apagado: é publicado de novo na inicialização.
  await panelChannel.sent[0].delete();
  assert.equal(await absence.recoverPanel(guild), true);
  assert.equal(await absence.recoverPanel(guild), false, 'não republica se a mensagem existe');

  console.log('Absence system tests passed.');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
