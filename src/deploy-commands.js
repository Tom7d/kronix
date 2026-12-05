require('dotenv').config();

const { createHash } = require('node:crypto');
const { REST, Routes, SlashCommandBuilder, ChannelType } = require('discord.js');
const { commands: pointCommands } = require('./ponto/commands');

const pointPeriodOption = () => (option) => option
  .setName('periodo')
  .setDescription('Periodo do ranking (padrao: geral)')
  .setRequired(false)
  .addChoices(
    { name: 'Geral (saldo total)', value: 'geral' },
    { name: 'Esta semana (pontos ganhos)', value: 'semana' },
    { name: 'Este mes (pontos ganhos)', value: 'mes' },
  );

const commands = [
  new SlashCommandBuilder().setName('ajuda').setDescription('Mostra os comandos disponiveis'),
  new SlashCommandBuilder().setName('diagnostico').setDescription('Verifica comandos, configurações e dependências do bot'),
  new SlashCommandBuilder().setName('config').setDescription('Abre o painel mestre de configurações')
    .addChannelOption((option) => option.setName('publicar').setDescription('Publica/atualiza o painel fixo em um canal').setRequired(false).addChannelTypes(ChannelType.GuildText)),
  new SlashCommandBuilder().setName('ranking').setDescription('Mostra o ranking geral de pontos')
    .addStringOption(pointPeriodOption())
    .addBooleanOption((option) => option.setName('grupos').setDescription('Somar os pontos por grupo do BP').setRequired(false)),
  new SlashCommandBuilder().setName('historico-pontos').setDescription('Mostra as ultimas alteracoes de pontos')
    .addUserOption((option) => option.setName('usuario').setDescription('Membro (padrao: voce)').setRequired(false)),
  new SlashCommandBuilder().setName('meus-pontos').setDescription('Mostra seus pontos'),
  new SlashCommandBuilder().setName('setcargos').setDescription('Define de um a tres cargos de controle do bot')
    .addRoleOption((option) => option.setName('cargo1').setDescription('Primeiro cargo').setRequired(true))
    .addRoleOption((option) => option.setName('cargo2').setDescription('Segundo cargo opcional').setRequired(false))
    .addRoleOption((option) => option.setName('cargo3').setDescription('Terceiro cargo opcional').setRequired(false)),
  new SlashCommandBuilder().setName('removecargo').setDescription('Remove um ou todos os cargos de controle')
    .addStringOption((option) => option.setName('opcao').setDescription('Cargo a remover').setRequired(true)
      .addChoices({ name: 'Cargo 1', value: '1' }, { name: 'Cargo 2', value: '2' }, { name: 'Cargo 3', value: '3' }, { name: 'Todos', value: 'todos' })),
  new SlashCommandBuilder().setName('addpontos').setDescription('Adiciona pontos a um usuario')
    .addUserOption((option) => option.setName('usuario').setDescription('Usuario que recebera os pontos').setRequired(true))
    .addIntegerOption((option) => option.setName('quantidade').setDescription('Quantidade de pontos').setRequired(true).setMinValue(1)),
  new SlashCommandBuilder().setName('removepontos').setDescription('Remove pontos de um usuario')
    .addUserOption((option) => option.setName('usuario').setDescription('Usuario que perdera os pontos').setRequired(true))
    .addIntegerOption((option) => option.setName('quantidade').setDescription('Quantidade de pontos').setRequired(true).setMinValue(1)),
  new SlashCommandBuilder().setName('addpontosvoz').setDescription('Adiciona pontos aos usuarios de uma call')
    .addChannelOption((option) => option.setName('canal').setDescription('Canal de voz').setRequired(true).addChannelTypes(ChannelType.GuildVoice))
    .addIntegerOption((option) => option.setName('quantidade').setDescription('Quantidade de pontos').setRequired(true).setMinValue(1)),
  new SlashCommandBuilder().setName('setlogs').setDescription('Configura o canal unico de logs')
    .addChannelOption((option) => option.setName('canal').setDescription('Canal de texto para logs').setRequired(true).addChannelTypes(ChannelType.GuildText)),
  new SlashCommandBuilder().setName('setlayout').setDescription('Personaliza o layout das mensagens neste servidor')
    .addStringOption((option) => option.setName('cor').setDescription('Cor hexadecimal, exemplo #f1c40f').setRequired(false))
    .addStringOption((option) => option.setName('categoria').setDescription('Categoria que recebera o prefixo').setRequired(false)
      .addChoices(
        { name: 'Geral', value: 'geral' },
        { name: 'Ranking', value: 'ranking' },
        { name: 'Pontos', value: 'pontos' },
        { name: 'Moderacao', value: 'moderacao' },
        { name: 'Verificacao', value: 'verificacao' },
        { name: 'Configuracao', value: 'configuracao' },
        { name: 'Logs', value: 'logs' },
      ))
    .addStringOption((option) => option.setName('prefixo').setDescription('Prefixo visual da categoria').setRequired(false).setMaxLength(80))
    .addStringOption((option) => option.setName('rodape').setDescription('Texto do rodape').setRequired(false).setMaxLength(100)),
  new SlashCommandBuilder().setName('fixaranking').setDescription('Configura e atualiza o ranking fixo')
    .addChannelOption((option) => option.setName('canal').setDescription('Canal de texto do ranking').setRequired(false).addChannelTypes(ChannelType.GuildText))
    .addStringOption((option) => option.setName('descricao').setDescription('Descricao exibida no ranking fixo').setRequired(false).setMaxLength(300))
    .addStringOption((option) => option.setName('remover').setDescription('Remover o ranking fixo atual').setRequired(false)
      .addChoices({ name: 'Sim', value: 'sim' })),
  new SlashCommandBuilder().setName('mute').setDescription('Aplica mute temporario')
    .addUserOption((option) => option.setName('usuario').setDescription('Usuario a ser mutado').setRequired(true))
    .addStringOption((option) => option.setName('tipo').setDescription('Tipo de mute').setRequired(true)
      .addChoices({ name: 'Chat', value: 'chat' }, { name: 'Voz', value: 'voz' }, { name: 'Todos', value: 'todos' }))
    .addIntegerOption((option) => option.setName('minutos').setDescription('Duracao em minutos').setRequired(true).setMinValue(1))
    .addStringOption((option) => option.setName('motivo').setDescription('Motivo obrigatorio').setRequired(true).setMaxLength(500)),
  new SlashCommandBuilder().setName('desmute').setDescription('Remove um mute antes do tempo')
    .addUserOption((option) => option.setName('usuario').setDescription('Usuario que sera desmutado').setRequired(true))
    .addStringOption((option) => option.setName('tipo').setDescription('Tipo de mute a remover').setRequired(true)
      .addChoices({ name: 'Chat', value: 'chat' }, { name: 'Voz', value: 'voz' }, { name: 'Todos', value: 'todos' })) ,
  new SlashCommandBuilder().setName('configverificacao').setDescription('Configura o cargo e a tag da verificacao')
    .addRoleOption((option) => option.setName('cargo').setDescription('Cargo recebido apos a verificacao').setRequired(true))
    .addStringOption((option) => option.setName('tag').setDescription('Tag antes do nome, por exemplo <SKBR>').setRequired(true).setMinLength(1).setMaxLength(20)),
  new SlashCommandBuilder().setName('painelverificacao').setDescription('Publica o painel de verificacao')
    .addChannelOption((option) => option.setName('canal').setDescription('Canal de texto do painel').setRequired(true).addChannelTypes(ChannelType.GuildText)),
  new SlashCommandBuilder().setName('desverificar').setDescription('Remove a verificacao e restaura o nome anterior')
    .addUserOption((option) => option.setName('usuario').setDescription('Usuario que sera desverificado').setRequired(true)),
].map((command) => command.toJSON()).concat(pointCommands);

if (!process.env.DISCORD_TOKEN || !process.env.DISCORD_CLIENT_ID) {
  if (require.main === module) throw new Error('Defina DISCORD_TOKEN e DISCORD_CLIENT_ID no arquivo .env');
}

async function deployCommands({
  token = process.env.DISCORD_TOKEN,
  clientId = process.env.DISCORD_CLIENT_ID,
  guildId = process.env.DISCORD_GUILD_ID,
} = {}) {
  if (!token || !clientId) throw new Error('Defina DISCORD_TOKEN e DISCORD_CLIENT_ID no arquivo .env');
  const rest = new REST({ version: '10' }).setToken(token);
  const route = guildId
    ? Routes.applicationGuildCommands(clientId, guildId)
    : Routes.applicationCommands(clientId);

  if (guildId) {
    console.log('Limpando comandos globais antigos para o modo de testes...');
    await rest.put(Routes.applicationCommands(clientId), { body: [] });
  }
  console.log(`Registrando ${commands.length} comando(s)...`);
  await rest.put(route, { body: commands });
  console.log('Comandos registrados.');
}

// Registro automático ao iniciar o bot: só chama a API do Discord quando a lista de comandos
// (ou o modo teste/global) mudou desde o último registro. Evita ter que rodar "npm run deploy"
// a cada atualização e não gasta o limite diário de criação de comandos do Discord.
function commandsFingerprint(guildId = process.env.DISCORD_GUILD_ID) {
  return createHash('sha256')
    .update(JSON.stringify({ scope: guildId || 'global', commands }))
    .digest('hex');
}

async function syncCommandsIfChanged({
  getMeta, setMeta, token = process.env.DISCORD_TOKEN, clientId, guildId = process.env.DISCORD_GUILD_ID,
  deploy = deployCommands,
} = {}) {
  if (String(process.env.AUTO_DEPLOY_COMMANDS || '').toLowerCase() === 'false') return 'disabled';
  const fingerprint = commandsFingerprint(guildId);
  if (getMeta('commands_fingerprint') === fingerprint) return 'unchanged';
  await deploy({ token, clientId, guildId });
  setMeta('commands_fingerprint', fingerprint);
  return 'deployed';
}

if (require.main === module) {
  deployCommands().catch((error) => {
    console.error('Falha ao registrar os comandos:', error);
    process.exitCode = 1;
  });
}

module.exports = { commands, deployCommands, commandsFingerprint, syncCommandsIfChanged };
