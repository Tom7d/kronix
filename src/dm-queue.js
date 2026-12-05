// Fila de DMs: envia uma mensagem por vez, com intervalo, para não esbarrar no limite de
// envio do Discord quando muitos avisos saem juntos (ex.: várias metas batidas no mesmo minuto).
// A fila tem tamanho máximo para não crescer sem limite se o Discord ficar fora do ar.
//
// Com `database`, a fila também fica salva no SQLite: se o bot reiniciar (deploy ou queda na
// Square Cloud) com DMs pendentes, `resume()` as envia de novo ao ligar. Sem isso, o aviso já
// estava marcado como "enviado" e a DM se perdia. DMs com mais de `maxAgeMs` são descartadas
// (um lembrete de ontem não faz mais sentido).
function createDmQueue({
  spacingMs = 1_200,
  maxQueued = 500,
  onError = () => {},
  wait,
  database = null,
  resolveUser = null,
  maxAgeMs = 24 * 60 * 60 * 1000,
  now = () => Date.now(),
} = {}) {
  const queue = [];
  let running = false;
  const sleep = wait || ((ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (timer.unref) timer.unref();
  }));

  let q = null;
  if (database) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS dm_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        context TEXT,
        created_at INTEGER NOT NULL
      )
    `);
    q = {
      insert: database.prepare('INSERT INTO dm_outbox(user_id, payload_json, context, created_at) VALUES(?,?,?,?)'),
      remove: database.prepare('DELETE FROM dm_outbox WHERE id = ?'),
      pending: database.prepare('SELECT * FROM dm_outbox ORDER BY id'),
      pruneOld: database.prepare('DELETE FROM dm_outbox WHERE created_at < ?'),
    };
  }

  const persist = (member, payload, context) => {
    if (!q || !member.id) return null;
    try {
      return Number(q.insert.run(member.id, JSON.stringify(payload), context, now()).lastInsertRowid);
    } catch (error) {
      onError(error, `salvar DM na fila (${context})`);
      return null;
    }
  };
  const forget = (rowId) => {
    if (q && rowId) q.remove.run(rowId);
  };

  const run = async () => {
    if (running) return;
    running = true;
    try {
      while (queue.length) {
        const item = queue.shift();
        try {
          const target = item.member || (resolveUser ? await resolveUser(item.userId) : null);
          if (!target || typeof target.send !== 'function') throw new Error(`Usuário ${item.userId} não encontrado para a DM.`);
          await target.send(item.payload);
        } catch (error) {
          onError(error, item.context);
        }
        // Enviada ou com falha definitiva (ex.: DM fechada): sai da fila salva.
        forget(item.rowId);
        if (queue.length) await sleep(spacingMs);
      }
    } finally {
      running = false;
    }
  };

  return {
    // Retorna false se a fila estiver cheia ou o membro não aceitar DMs pelo bot.
    send(member, payload, context = '') {
      if (!member || typeof member.send !== 'function' || queue.length >= maxQueued) return false;
      queue.push({ member, payload, context, rowId: persist(member, payload, context) });
      run();
      return true;
    },
    // Ao iniciar: recoloca na fila as DMs que ficaram pendentes antes do reinício.
    resume() {
      if (!q) return 0;
      q.pruneOld.run(now() - maxAgeMs);
      let resumed = 0;
      for (const row of q.pending.all()) {
        if (queue.some((item) => item.rowId === row.id)) continue;
        let payload;
        try {
          payload = JSON.parse(row.payload_json);
        } catch {
          forget(row.id);
          continue;
        }
        queue.push({ userId: row.user_id, payload, context: row.context || '', rowId: row.id });
        resumed += 1;
      }
      if (resumed) run();
      return resumed;
    },
    size: () => queue.length,
    idle: async () => {
      while (running || queue.length) await sleep(10);
    },
  };
}

module.exports = { createDmQueue };
