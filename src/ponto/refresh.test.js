// Painel do BP com muita gente ao mesmo tempo: o refresh não pode ficar adiado para sempre
// nem rodar duas vezes em paralelo (o que publicava o painel em dobro).
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createPointSystem } = require('./index');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let active = 0;
let maxActive = 0;
const sent = [];
const edits = [];
const slow = async (ms, work) => {
  active += 1;
  maxActive = Math.max(maxActive, active);
  try {
    await sleep(ms);
    return work();
  } finally {
    active -= 1;
  }
};
const messages = new Map();
const panelChannel = {
  id: 'panel-channel',
  name: 'painel',
  isTextBased: () => true,
  send: (payload) => slow(120, () => {
    const message = { id: `panel-${sent.length + 1}`, edit: (next) => slow(120, () => edits.push(next)) };
    sent.push(payload);
    messages.set(message.id, message);
    return message;
  }),
  messages: { fetch: async (id) => messages.get(id) || Promise.reject(Object.assign(new Error('Unknown Message'), { code: 10008 })) },
};
const guild = {
  id: 'refresh-guild',
  name: 'Teste',
  ownerId: 'owner',
  voiceStates: { cache: new Map() },
  channels: { cache: new Map([[panelChannel.id, panelChannel]]), fetch: async (id) => guild.channels.cache.get(id) || null },
  members: { cache: new Map(), fetch: async () => null },
  roles: { cache: new Map() },
};
const client = { guilds: { cache: new Map([[guild.id, guild]]) } };
const database = new Database(':memory:');
const errors = [];
const system = createPointSystem({
  client,
  database,
  log: { error: (...args) => errors.push(args) },
  timing: { refreshDebounceMs: 40, refreshMaxWaitMs: 150 },
});
system.setSettings(guild.id, { panel_channel_id: panelChannel.id });

(async () => {
  try {
    // 1) Dois pedidos com o primeiro refresh ainda enviando a mensagem: o segundo espera o
    //    primeiro terminar e edita a mesma mensagem (antes: duas mensagens de painel).
    const first = system.refresh(guild);
    await sleep(60); // o primeiro já está no meio do envio (120 ms)
    const second = system.refresh(guild);
    await Promise.all([first, second]);
    assert.equal(sent.length, 1, 'o painel é publicado uma vez só');
    assert.equal(edits.length, 1, 'o segundo refresh edita a mesma mensagem');
    assert.equal(maxActive, 1, 'nunca há dois refreshes do mesmo servidor ao mesmo tempo');

    // 2) Pedidos sem parar (gente entrando/saindo de call a cada 20 ms): mesmo assim o painel
    //    atualiza dentro do limite de espera, em vez de esperar o movimento acabar.
    const startedAt = Date.now();
    let firstDoneAt = null;
    const pending = [];
    while (Date.now() - startedAt < 700) {
      const request = system.refresh(guild);
      if (!pending.length) request.then(() => { firstDoneAt = Date.now(); });
      pending.push(request);
      await sleep(20);
    }
    assert.ok(firstDoneAt !== null, 'o painel atualizou durante o movimento contínuo');
    assert.ok(firstDoneAt - startedAt < 450, `atualizou em ${firstDoneAt - startedAt} ms (limite de espera + envio)`);
    await Promise.all(pending);
    assert.equal(sent.length, 1, 'continua com uma única mensagem de painel');
    assert.equal(maxActive, 1);
    assert.equal(errors.length, 0, JSON.stringify(errors));
    console.log('BP panel refresh concurrency tests passed.');
  } finally {
    system.shutdown();
    database.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
