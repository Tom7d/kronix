// Cargos por pontos: ao chegar em X pontos a pessoa recebe o cargo; se cair abaixo, perde.
// Os níveis são cumulativos (quem tem 1000 pontos fica com os cargos de 100, 500 e 1000).

const MAX_REWARDS = 10;

function parseRewards(json) {
  let list;
  try {
    list = JSON.parse(json || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const byRole = new Map();
  for (const item of list) {
    const points = Number(item && item.points);
    const roleId = item && String(item.roleId || '');
    if (!roleId || !Number.isInteger(points) || points < 1) continue;
    byRole.set(roleId, { points, roleId });
  }
  return [...byRole.values()].sort((a, b) => a.points - b.points).slice(0, MAX_REWARDS);
}

// Quais cargos de recompensa adicionar/remover para um saldo de pontos.
function rewardChanges(rewards, points, memberRoleIds) {
  const has = new Set(memberRoleIds);
  const add = [];
  const remove = [];
  for (const reward of rewards) {
    const deserves = points >= reward.points;
    if (deserves && !has.has(reward.roleId)) add.push(reward.roleId);
    if (!deserves && has.has(reward.roleId)) remove.push(reward.roleId);
  }
  return { add, remove };
}

function upsertReward(rewards, roleId, points) {
  if (!Number.isInteger(points) || points < 1) throw new Error('A quantidade de pontos precisa ser um número inteiro maior que zero.');
  const next = rewards.filter((reward) => reward.roleId !== roleId);
  if (next.length >= MAX_REWARDS) throw new Error(`Máximo de ${MAX_REWARDS} cargos por pontos.`);
  next.push({ roleId, points });
  return next.sort((a, b) => a.points - b.points);
}

module.exports = { MAX_REWARDS, parseRewards, rewardChanges, upsertReward };
