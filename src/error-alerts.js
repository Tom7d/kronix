// Alertas de erro em um canal privado do Discord (ERROR_CHANNEL_ID).
// O mesmo tipo de erro é enviado no máximo uma vez a cada `cooldownMs`; as repetições nesse
// intervalo são contadas e informadas no próximo alerta, para um erro em loop não virar spam.
// Falha ao enviar o alerta nunca gera outro alerta (evita recursão).
function createErrorAlerts({ send, now = () => Date.now(), cooldownMs = 10 * 60_000, maxLength = 1800 } = {}) {
  const state = new Map();
  const pending = new Set();

  const format = (context, error, details, suppressed) => {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    const stack = error instanceof Error && error.stack
      ? error.stack.split('\n').slice(1, 6).join('\n')
      : '';
    const lines = [
      `🚨 **Erro no bot** · \`${context}\``,
      details ? `Detalhes: ${details}` : null,
      suppressed ? `(+${suppressed} ocorrência(s) suprimida(s) desde o último alerta)` : null,
      '```',
      `${message}${stack ? `\n${stack}` : ''}`.slice(0, maxLength - 200),
      '```',
    ].filter(Boolean);
    return lines.join('\n').slice(0, maxLength);
  };

  return {
    report(context, error, details = '') {
      if (typeof send !== 'function') return;
      const key = String(context || 'geral');
      const current = now();
      const entry = state.get(key) || { lastSent: -Infinity, suppressed: 0 };
      if (current - entry.lastSent < cooldownMs) {
        entry.suppressed += 1;
        state.set(key, entry);
        return;
      }
      const text = format(key, error, details, entry.suppressed);
      state.set(key, { lastSent: current, suppressed: 0 });
      const task = Promise.resolve()
        .then(() => send(text))
        .catch(() => {})
        .finally(() => pending.delete(task));
      pending.add(task);
      if (state.size > 500) {
        for (const [stateKey, value] of state) if (current - value.lastSent > cooldownMs) state.delete(stateKey);
      }
    },
    flush: () => Promise.all([...pending]),
  };
}

module.exports = { createErrorAlerts };
