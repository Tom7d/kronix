// Limite simples de cliques: impede que a mesma chave (ex.: usuário + botão)
// dispare de novo antes de `ms` milissegundos. Entradas antigas são limpas sozinhas.
function createCooldown({ now = () => Date.now(), maxEntries = 5000 } = {}) {
  const lastUse = new Map();
  return function isOnCooldown(key, ms) {
    const current = now();
    const previous = lastUse.get(key);
    if (previous !== undefined && current - previous < ms) return true;
    lastUse.set(key, current);
    if (lastUse.size > maxEntries) {
      for (const [entryKey, at] of lastUse) {
        if (current - at > 60_000) lastUse.delete(entryKey);
      }
    }
    return false;
  };
}

module.exports = { createCooldown };
