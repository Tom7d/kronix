const assert = require('node:assert/strict');
const { parseRewards, rewardChanges, upsertReward, MAX_REWARDS } = require('./rewards');
const { createDmQueue } = require('../dm-queue');
const { createErrorAlerts } = require('../error-alerts');

// Cargos por pontos
const rewards = parseRewards(JSON.stringify([
  { points: 500, roleId: 'prata' },
  { points: 100, roleId: 'bronze' },
  { points: 1000, roleId: 'ouro' },
  { points: 0, roleId: 'invalido' },
  { points: 'x', roleId: 'invalido2' },
]));
assert.deepEqual(rewards.map((reward) => reward.roleId), ['bronze', 'prata', 'ouro'], 'recompensas válidas, em ordem de pontos');
assert.deepEqual(parseRewards('{quebrado'), [], 'JSON corrompido não derruba o bot');
assert.deepEqual(rewardChanges(rewards, 650, ['bronze']), { add: ['prata'], remove: [] }, 'ganha os níveis alcançados');
assert.deepEqual(rewardChanges(rewards, 50, ['bronze', 'prata']), { add: [], remove: ['bronze', 'prata'] }, 'perde ao cair abaixo');
assert.deepEqual(rewardChanges(rewards, 1000, ['bronze', 'prata', 'ouro']), { add: [], remove: [] }, 'nada muda se já está certo');
assert.deepEqual(upsertReward(rewards, 'prata', 300).map((reward) => [reward.roleId, reward.points]),
  [['bronze', 100], ['prata', 300], ['ouro', 1000]], 'editar um cargo troca a pontuação dele');
assert.throws(() => upsertReward(rewards, 'novo', 0), /maior que zero/);
const full = Array.from({ length: MAX_REWARDS }, (_, index) => ({ roleId: `r${index}`, points: index + 1 }));
assert.throws(() => upsertReward(full, 'extra', 99), /Máximo/);

(async () => {
  // Fila de DMs: uma por vez, sem perder mensagens, e DM com falha não trava a fila.
  const delivered = [];
  const errors = [];
  const queue = createDmQueue({ spacingMs: 0, wait: () => Promise.resolve(), onError: (error) => errors.push(error) });
  const ok = (id) => ({ send: async (payload) => { delivered.push([id, payload]); } });
  const closed = { send: async () => { const error = new Error('Cannot send messages to this user'); error.code = 50007; throw error; } };
  assert.equal(queue.send(ok('a'), 1), true);
  assert.equal(queue.send(closed, 2), true);
  assert.equal(queue.send(ok('b'), 3), true);
  assert.equal(queue.send({}, 4), false, 'membro sem DM é ignorado');
  await queue.idle();
  assert.deepEqual(delivered, [['a', 1], ['b', 3]], 'DMs entregues em ordem, mesmo com uma falha no meio');
  assert.equal(errors[0].code, 50007);
  const small = createDmQueue({ maxQueued: 1, spacingMs: 0, wait: () => new Promise(() => {}) });
  small.send(ok('x'), 1);
  small.send(ok('y'), 2);
  assert.equal(small.send(ok('z'), 3), false, 'fila cheia recusa novas DMs em vez de crescer sem limite');

  // Fila salva no banco: DMs pendentes sobrevivem a um reinício do bot.
  const Database = require('better-sqlite3');
  const dmDb = new Database(':memory:');
  let clockMs = 1_000_000;
  const stuck = createDmQueue({ database: dmDb, spacingMs: 0, wait: () => new Promise(() => {}), now: () => clockMs });
  const blockedMember = (id) => ({ id, send: () => new Promise(() => {}) }); // "reinicia" antes de entregar
  stuck.send(blockedMember('u1'), { content: 'primeira' }, 'c1');
  stuck.send(blockedMember('u2'), { content: 'segunda' }, 'c2');
  assert.equal(dmDb.prepare('SELECT COUNT(*) AS n FROM dm_outbox').get().n, 2, 'DMs pendentes ficam salvas');
  dmDb.prepare('INSERT INTO dm_outbox(user_id, payload_json, context, created_at) VALUES(?,?,?,?)')
    .run('velho', JSON.stringify({ content: 'antiga' }), 'velha', clockMs - 2 * 24 * 60 * 60 * 1000);
  const redelivered = [];
  const afterRestart = createDmQueue({
    database: dmDb,
    spacingMs: 0,
    wait: () => Promise.resolve(),
    now: () => clockMs,
    resolveUser: async (userId) => ({ send: async (payload) => { redelivered.push([userId, payload.content]); } }),
  });
  assert.equal(afterRestart.resume(), 2, 'retoma as DMs pendentes (a de 2 dias atrás é descartada)');
  await afterRestart.idle();
  assert.deepEqual(redelivered, [['u1', 'primeira'], ['u2', 'segunda']], 'reenvia em ordem depois do reinício');
  assert.equal(dmDb.prepare('SELECT COUNT(*) AS n FROM dm_outbox').get().n, 0, 'DMs entregues saem da fila salva');
  dmDb.close();

  // Registro automático dos comandos: só chama o Discord quando a lista muda.
  const { syncCommandsIfChanged, commandsFingerprint } = require('../deploy-commands');
  const meta = new Map();
  let deploys = 0;
  const sync = () => syncCommandsIfChanged({
    getMeta: (key) => meta.get(key) ?? null,
    setMeta: (key, value) => meta.set(key, value),
    clientId: 'app',
    guildId: '',
    deploy: async () => { deploys += 1; },
  });
  assert.equal(await sync(), 'deployed', 'primeiro start registra os comandos');
  assert.equal(await sync(), 'unchanged', 'reinício sem mudança não chama o Discord');
  assert.equal(deploys, 1);
  assert.notEqual(commandsFingerprint('servidor-teste'), commandsFingerprint(''), 'trocar teste/global força novo registro');
  const failingSync = () => syncCommandsIfChanged({
    getMeta: () => null, setMeta: (key, value) => meta.set('falhou', value), clientId: 'app', guildId: '',
    deploy: async () => { throw new Error('Discord fora'); },
  });
  await assert.rejects(failingSync, /Discord fora/);
  assert.equal(meta.has('falhou'), false, 'se o registro falhar, tenta de novo no próximo start');

  // Alertas de erro: agrupa repetições e respeita o intervalo por contexto.
  let clock = 0;
  const sent = [];
  const alerts = createErrorAlerts({
    send: async (text) => { sent.push(text); },
    now: () => clock,
    cooldownMs: 600_000,
  });
  alerts.report('interaction', new Error('falhou'));
  alerts.report('interaction', new Error('falhou de novo'));
  alerts.report('backup', new Error('disco cheio'));
  await alerts.flush();
  assert.equal(sent.length, 2, 'um alerta por contexto dentro do intervalo');
  assert.match(sent[0], /interaction/);
  clock = 700_000;
  alerts.report('interaction', new Error('voltou'));
  await alerts.flush();
  assert.equal(sent.length, 3);
  assert.match(sent[2], /\+1 ocorrência\(s\) suprimida/, 'informa quantos erros iguais foram agrupados');
  const failing = createErrorAlerts({ send: async () => { throw new Error('canal sumiu'); }, now: () => clock });
  failing.report('x', new Error('y'));
  await failing.flush();

  console.log('Points features tests passed.');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
