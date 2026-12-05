const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const testDatabaseDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'kronix-test-'));
process.env.DB_PATH = path.join(testDatabaseDirectory, 'bot.db');
const {
  database,
  getSettings,
  updateSettings,
  getVerificationMember,
  saveVerificationMember,
  removeVerificationMember,
  getUser,
  changePoints,
  getPointsHistory,
  getPeriodRanking,
  undoPointsBatch,
  addBpTimePoints,
  getMeta,
  setMeta,
  backupsToDelete,
  resetPoints,
  getRanking,
  countUsers,
  getUserRank,
  saveMute,
  getExpiredMutes,
  getActiveMutes,
  removeMute,
  claimInteraction,
  clearRankingFixed,
  saveModerationAction,
} = require('./database');

const commandSource = fs.readFileSync(path.join(__dirname, 'deploy-commands.js'), 'utf8');
const { commands: pointCommands } = require('./ponto/commands');
const { commands: registeredCommands } = require('./deploy-commands');
const { BASE_COMMAND_HANDLERS, getCommandCoverage } = require('./diagnostics');
const testGuild = `local-test-${Date.now()}`;
const secondTestGuild = `${testGuild}-second`;
const testUser = 'user-local';
const adminRoleIds = ['role-1', 'role-2', 'role-3'];

function check(condition, message) {
  assert.ok(condition, message);
  console.log(`PASS  ${message}`);
}

function configuredRoleMember(memberRoleIds) {
  return memberRoleIds.some((roleId) => adminRoleIds.includes(roleId));
}

try {
  const expectedCommands = [
    'ajuda', 'diagnostico', 'config', 'ranking', 'meus-pontos',
    'setcargos', 'removecargo', 'addpontos', 'removepontos', 'addpontosvoz',
    'setlogs', 'setlayout', 'fixaranking', 'mute',
    'configverificacao', 'painelverificacao', 'desverificar', 'desmute', 'historico-pontos',
  ];

  for (const command of expectedCommands) check(commandSource.includes(`setName('${command}')`), `comando /${command} esta registrado`);
  check(!commandSource.includes("setName('setranking')"), 'comando antigo /setranking foi removido');
  for (const removed of ['status', 'vercargos', 'rankings']) {
    check(!commandSource.includes(`setName('${removed}')`), `comando duplicado /${removed} foi removido (fica no /diagnostico ou /ranking)`);
  }
  const commandNames = [...expectedCommands, ...pointCommands.map((command) => command.name)];
  check(new Set(commandNames).size === commandNames.length, 'nao existem nomes de comandos duplicados');
  check(registeredCommands.length === commandNames.length, 'registro de deploy contem todos os comandos esperados');
  const commandCoverage = getCommandCoverage(new Set([
    ...pointCommands.map((command) => command.name),
    ...BASE_COMMAND_HANDLERS,
  ]));
  check(!commandCoverage.duplicates.length, 'diagnostico detecta registro de comandos sem duplicatas');
  check(!commandCoverage.unhandled.length && !commandCoverage.unregisteredHandlers.length,
    'todos os comandos registrados possuem handler e vice-versa');

  const settings = getSettings(testGuild);
  check(settings.guild_id === testGuild, 'configuracao do servidor e criada');
  check(settings.embed_title_prefix === 'Kronix', 'prefixo geral padrao e criado');
  check(settings.embed_prefix_ranking === 'Ranking', 'prefixo de ranking padrao e criado');
  check(settings.embed_prefix_logs === 'Logs', 'prefixo de logs padrao e criado');
  updateSettings(secondTestGuild, { embed_color: '#334455', logs_channel_id: 'other-server-logs' });
  check(getSettings(secondTestGuild).embed_color === '#334455', 'segundo servidor tem layout proprio');
  check(getSettings(secondTestGuild).logs_channel_id === 'other-server-logs', 'segundo servidor tem canal de logs proprio');
  check(getSettings(testGuild).embed_color !== getSettings(secondTestGuild).embed_color,
    'configuracoes de servidores diferentes nao se misturam');
  updateSettings(testGuild, {
    admin_role_1: adminRoleIds[0],
    admin_role_2: adminRoleIds[1],
    admin_role_3: adminRoleIds[2],
    logs_channel_id: 'logs-channel',
    ranking_channel_id: 'ranking-channel',
    embed_color: '#22aa66',
    embed_footer: 'Teste local',
    embed_prefix_ranking: 'Ranking local',
  });
  const updatedSettings = getSettings(testGuild);
  check(updatedSettings.logs_channel_id === 'logs-channel', 'canal de logs e salvo');
  check(updatedSettings.ranking_channel_id === 'ranking-channel', 'canal do ranking e salvo');
  check(updatedSettings.embed_color === '#22aa66', 'layout por servidor e salvo');
  check(updatedSettings.embed_prefix_ranking === 'Ranking local', 'prefixo de ranking e salvo');
  updateSettings(testGuild, {
    config_panel_channel_id: 'master-config-channel',
    config_panel_message_id: 'master-config-message',
  });
  check(getSettings(testGuild).config_panel_message_id === 'master-config-message', 'mensagem do painel mestre e salva');

  updateSettings(testGuild, {
    verification_role_id: 'verified-role',
    verification_channel_id: 'verification-channel',
    verification_message_id: 'verification-message',
    verification_tag: '<SKBR>',
  });
  const verificationSettings = getSettings(testGuild);
  check(verificationSettings.verification_role_id === 'verified-role', 'cargo de verificacao e salvo');
  check(verificationSettings.verification_tag === '<SKBR>', 'tag de verificacao e salva');
  saveVerificationMember(testGuild, testUser, 'Nome antigo');
  check(getVerificationMember(testGuild, testUser).original_nickname === 'Nome antigo', 'membro verificado e salvo');
  removeVerificationMember(testGuild, testUser);
  check(!getVerificationMember(testGuild, testUser), 'membro desverificado e removido');

  updateSettings(testGuild, { mute_role_id: 'mute-role-99' });
  check(getSettings(testGuild).mute_role_id === 'mute-role-99', 'role do mute e salva no banco');

  updateSettings(testGuild, { admin_role_1: 'only-control-role', admin_role_2: null, admin_role_3: null });
  const oneControlRole = getSettings(testGuild);
  check(oneControlRole.admin_role_1 === 'only-control-role' && !oneControlRole.admin_role_2 && !oneControlRole.admin_role_3, 'um unico cargo de controle e aceito');

  updateSettings(testGuild, { ranking_fixed: 1, ranking_channel_id: 'fixed-ranking', ranking_message_id: 'msg-123' });
  clearRankingFixed(testGuild);
  const clearedRanking = getSettings(testGuild);
  check(clearedRanking.ranking_fixed === 0, 'ranking fixo e limpo corretamente');
  check(clearedRanking.ranking_channel_id === null, 'canal do ranking fixo e limpo corretamente');
  check(clearedRanking.ranking_message_id === null, 'mensagem do ranking fixo e limpo corretamente');

  check(configuredRoleMember(['role-2']), 'membro com cargo configurado e identificado');
  check(!configuredRoleMember(['unrelated-admin-role']), 'administrador sem cargo configurado nao e bloqueado');
  check(!configuredRoleMember([]), 'membro sem cargo configurado nao e bloqueado');

  changePoints(testGuild, 'normal-user', 25);
  changePoints(secondTestGuild, 'normal-user', 3);
  changePoints(testGuild, 'unrelated-admin', 12);
  changePoints(testGuild, 'configured-admin', 50);
  resetPoints(testGuild, 'configured-admin');
  check(getUser(testGuild, 'normal-user').points === 25, 'adicao de pontos funciona');
  check(getUser(secondTestGuild, 'normal-user').points === 3, 'pontos do mesmo usuario sao separados por servidor');
  check(getUser(testGuild, 'normal-user').points === 25, 'pontos de um servidor nao alteram outro servidor');
  check(getUser(testGuild, 'unrelated-admin').points === 12, 'administrador fora dos cargos pode receber pontos');
  check(getUser(testGuild, 'configured-admin').points === 0, 'cargo configurado zera pontos');
  changePoints(testGuild, 'normal-user', -100);
  check(getUser(testGuild, 'normal-user').points === 0, 'pontos nunca ficam negativos');

  for (let index = 0; index < 25; index += 1) changePoints(testGuild, `rank-user-${index}`, index + 1);
  const firstPage = getRanking(testGuild, 20, 0);
  const secondPage = getRanking(testGuild, 20, 20);
  check(firstPage.length === 20, 'ranking retorna 20 usuarios na primeira pagina');
  check(secondPage.length === 6, 'ranking retorna o restante na segunda pagina');
  check(firstPage[0].points > firstPage[1].points, 'ranking ordena por pontos decrescentes');
  check(countUsers(testGuild) === 26, 'contagem do ranking considera somente pontos positivos');
  check(getUserRank(testGuild, 'rank-user-24') === 1, 'posicao individual do ranking e calculada no banco');

  const expiry = Date.now() - 1;
  saveMute(testGuild, 'muted-user', 'chat', expiry, 'teste chat', 'moderator');
  saveMute(testGuild, 'muted-user', 'voz', expiry, 'teste voz', 'moderator');
  saveMute(testGuild, 'muted-user', 'todos', expiry, 'teste todos', 'moderator');
  check(getActiveMutes(testGuild, 'muted-user').length === 3, 'mutes chat, voz e todos sao armazenados');
  check(getExpiredMutes(Date.now()).filter((mute) => mute.guild_id === testGuild).length === 3, 'mutes vencidos sao encontrados');
  removeMute(testGuild, 'muted-user', 'chat');
  check(getActiveMutes(testGuild, 'muted-user').length === 2, 'mute individual pode ser removido');
  saveModerationAction(testGuild, 'muted-user', 'mute_aplicado', 'chat', 'teste', 5, 'moderator');
  check(database.prepare('SELECT COUNT(*) AS total FROM moderation_actions WHERE guild_id = ?').get(testGuild).total === 1, 'historico de moderacao e salvo');

  check(claimInteraction('interaction-local'), 'primeiro processo reivindica a interacao');
  check(!claimInteraction('interaction-local'), 'segunda tentativa da mesma interacao e ignorada');

  // Histórico de pontos
  const historyStart = Date.now() - 1;
  changePoints(testGuild, 'history-user', 10, { actorId: 'mod-1', source: '/addpontos' });
  changePoints(testGuild, 'history-user', -25, { actorId: 'mod-2', source: '/removepontos' });
  changePoints(testGuild, 'history-user', -5, { actorId: 'mod-2', source: '/removepontos' });
  const history = getPointsHistory(testGuild, 'history-user');
  check(history.length === 2, 'historico ignora alteracoes que nao mudaram o saldo');
  check(history[0].delta === -10 && history[0].points_after === 0, 'historico guarda o valor realmente removido');
  check(history[1].actor_id === 'mod-1' && history[1].source === '/addpontos', 'historico guarda autor e origem');
  changePoints(testGuild, 'history-winner', 40, { actorId: 'mod-1', source: '/addpontos' });
  changePoints(testGuild, 'history-winner', -15, { actorId: 'mod-1', source: '/removepontos' });
  const periodRanking = getPeriodRanking(testGuild, historyStart);
  check(periodRanking[0].user_id === 'history-winner' && periodRanking[0].points === 25, 'ranking do periodo usa o saldo liquido ganho');
  check(!periodRanking.some((row) => row.user_id === 'history-user'), 'ranking do periodo ignora quem nao ganhou pontos');

  // Desfazer um lote de pontos
  changePoints(testGuild, 'undo-a', 10, { actorId: 'mod', source: 'base' });
  changePoints(testGuild, 'undo-a', 5, { actorId: 'mod', source: '/addpontosvoz', batchId: 'lote-1' });
  changePoints(testGuild, 'undo-b', 5, { actorId: 'mod', source: '/addpontosvoz', batchId: 'lote-1' });
  const undo = undoPointsBatch(testGuild, 'lote-1', 'mod-2');
  check(undo.status === 'undone' && undo.changes.length === 2, 'desfazer reverte o lote inteiro');
  check(getUser(testGuild, 'undo-a').points === 10 && getUser(testGuild, 'undo-b').points === 0, 'desfazer volta os saldos anteriores');
  check(undoPointsBatch(testGuild, 'lote-1', 'mod-2').status === 'already_undone', 'o mesmo lote nao pode ser desfeito duas vezes');
  check(undoPointsBatch(testGuild, 'nao-existe', 'mod-2').status === 'not_found', 'lote inexistente e informado');
  changePoints(testGuild, 'undo-c', 3, { batchId: 'lote-2' });
  changePoints(testGuild, 'undo-c', -10, { source: 'remocao manual' });
  undoPointsBatch(testGuild, 'lote-2', 'mod');
  check(getUser(testGuild, 'undo-c').points === 0, 'desfazer nunca deixa saldo negativo');

  // Horas de BP viram pontos, guardando a sobra
  check(addBpTimePoints(testGuild, 'bp-user', 4 * 60_000, 10) === 0, '4 minutos a 10 pontos/hora ainda nao fecham 1 ponto');
  check(addBpTimePoints(testGuild, 'bp-user', 4 * 60_000, 10) === 1, 'a sobra acumula entre sessoes (8 min = 1 ponto)');
  check(addBpTimePoints(testGuild, 'bp-user', 60 * 60_000, 10) === 10, '1 hora a 10 pontos/hora = 10 pontos');
  check(getUser(testGuild, 'bp-user').points === 11, 'pontos de BP entram no saldo');
  check(addBpTimePoints(testGuild, 'bp-user', 60 * 60_000, 0) === 0, 'conversao desligada nao da pontos');

  // Metadados e rotação de backups
  setMeta('test-key', 'abc');
  check(getMeta('test-key') === 'abc', 'metadados do bot sao gravados');
  const backupNames = [];
  for (let day = 0; day < 40; day += 1) {
    for (const hour of [0, 6, 12, 18]) {
      const stamp = new Date(Date.UTC(2026, 0, 1 + day, hour)).toISOString().replace(/[:.]/g, '-');
      backupNames.push(`bot-${stamp}.db`);
    }
  }
  const toDelete = new Set(backupsToDelete(backupNames));
  const kept = backupNames.filter((name) => !toDelete.has(name)).sort().reverse();
  check(kept.slice(0, 7).every((name, index) => name === [...backupNames].sort().reverse()[index]), 'rotacao mantem as 7 copias mais recentes');
  check(new Set(kept.map((name) => name.slice(4, 14))).size === 30, 'rotacao mantem uma copia por dia dos ultimos 30 dias');
  check(kept.length === 30 + 5, 'rotacao apaga o restante');

  console.log('\nTodos os testes locais passaram.');
} finally {
  database.prepare('DELETE FROM users WHERE guild_id = ?').run(testGuild);
  database.prepare('DELETE FROM users WHERE guild_id = ?').run(secondTestGuild);
  database.prepare('DELETE FROM guild_settings WHERE guild_id = ?').run(testGuild);
  database.prepare('DELETE FROM guild_settings WHERE guild_id = ?').run(secondTestGuild);
  database.prepare('DELETE FROM active_mutes WHERE guild_id = ?').run(testGuild);
  database.prepare('DELETE FROM moderation_actions WHERE guild_id = ?').run(testGuild);
  database.prepare('DELETE FROM processed_interactions WHERE interaction_id = ?').run('interaction-local');
  database.prepare('DELETE FROM points_history WHERE guild_id = ?').run(testGuild);
  database.prepare('DELETE FROM bp_points_carry WHERE guild_id = ?').run(testGuild);
  database.prepare("DELETE FROM bot_meta WHERE key = 'test-key'").run();
  database.close();
  fs.rmSync(testDatabaseDirectory, { recursive: true, force: true });
}
