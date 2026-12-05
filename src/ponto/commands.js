const { SlashCommandBuilder, ChannelType } = require('discord.js');

const userOption = (required = false) => (option) => option
  .setName('usuario')
  .setDescription('Membro relacionado ao comando')
  .setRequired(required);

const dateOption = (name, description) => (option) => option
  .setName(name)
  .setDescription(description)
  .setRequired(false);

const periodOption = () => (option) => option
  .setName('periodo')
  .setDescription('Período do relatório; horas usa últimos 15 dias por padrão')
  .setRequired(false)
  .addChoices(
    { name: 'Hoje', value: 'today' },
    { name: 'Esta semana', value: 'week' },
    { name: 'Este mês', value: 'month' },
    { name: 'Geral', value: 'all' },
    { name: 'Últimos 15 dias', value: '15days' },
  );

const commands = [
  new SlashCommandBuilder().setName('bp-horas').setDescription('Mostra horas registradas no bate-ponto')
    .addUserOption(userOption())
    .addStringOption(periodOption()),
  new SlashCommandBuilder().setName('bp-ranking').setDescription('Ranking de horas do bate-ponto')
    .addStringOption(periodOption()),
  new SlashCommandBuilder().setName('bp-grupos').setDescription('Mostra total e top 3 de cada grupo da equipe')
    .addStringOption(periodOption()),
  new SlashCommandBuilder().setName('bp-perfil').setDescription('Mostra o perfil de bate-ponto da equipe')
    .addUserOption(userOption()),
  new SlashCommandBuilder().setName('bp-historico').setDescription('Mostra o histórico do bate-ponto')
    .addUserOption(userOption()),
  new SlashCommandBuilder().setName('bp-ausencia').setDescription('Registra uma ausência no bate-ponto')
    .addStringOption((option) => option.setName('inicio').setDescription('Data inicial YYYY-MM-DD').setRequired(true))
    .addStringOption((option) => option.setName('fim').setDescription('Data final YYYY-MM-DD').setRequired(true))
    .addStringOption((option) => option.setName('motivo').setDescription('Motivo').setRequired(true).setMaxLength(300))
    .addUserOption(userOption()),
  new SlashCommandBuilder().setName('bp-painel').setDescription('Publica o painel do BP (quem está em serviço + ranking)')
    .addChannelOption((option) => option.setName('canal').setDescription('Canal de texto do painel').setRequired(false).addChannelTypes(ChannelType.GuildText))
    .addStringOption((option) => option.setName('remover').setDescription('Remover o painel atual').setRequired(false)
      .addChoices({ name: 'Sim', value: 'sim' })),
  new SlashCommandBuilder().setName('bp-config').setDescription('Configura calls, meta, relatório e visual do bate-ponto')
    .addSubcommand((subcommand) => subcommand.setName('call').setDescription('Seleciona calls que contabilizam horas')
      .addStringOption((option) => option.setName('acao').setDescription('Adicionar, remover ou listar calls').setRequired(true)
        .addChoices({ name: 'Adicionar', value: 'adicionar' }, { name: 'Remover', value: 'remover' }, { name: 'Listar', value: 'listar' }))
      .addChannelOption((option) => option.setName('canal').setDescription('Call de voz que contará as horas').setRequired(false)
        .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))
    .addSubcommand((subcommand) => subcommand.setName('meta').setDescription('Meta semanal em minutos; quem bater recebe uma DM')
      .addIntegerOption((option) => option.setName('minutos').setDescription('Minutos por semana; 0 desativa a meta e o aviso').setRequired(true).setMinValue(0).setMaxValue(100000)))
    .addSubcommand((subcommand) => subcommand.setName('relatorio').setDescription('Configura o canal ou publica relatório semanal')
      .addChannelOption((option) => option.setName('canal').setDescription('Canal de texto dos relatórios').setRequired(false).addChannelTypes(ChannelType.GuildText))
      .addStringOption((option) => option.setName('automatico').setDescription('Publicar sozinho às 23h (padrão: semanal, aos domingos)').setRequired(false)
        .addChoices(
          { name: 'Diário (todo dia às 23h)', value: 'diario' },
          { name: 'Semanal (domingo às 23h)', value: 'semanal' },
          { name: 'Mensal (último dia do mês às 23h)', value: 'mensal' },
          { name: 'Desligado', value: 'nao' },
        )))
    .addSubcommand((subcommand) => subcommand.setName('visual').setDescription('Configura o painel do bate-ponto')
      .addStringOption((option) => option.setName('titulo').setDescription('Título do painel').setRequired(true).setMaxLength(256))
      .addStringOption((option) => option.setName('descricao').setDescription('Descrição do painel').setRequired(true).setMaxLength(4000)))
    .addSubcommand((subcommand) => subcommand.setName('ver').setDescription('Mostra a configuração atual')),
  new SlashCommandBuilder().setName('bp-ajustar').setDescription('Adiciona/remove horas do BP (administrador)')
    .addUserOption((option) => option.setName('usuario').setDescription('Membro').setRequired(true))
    .addIntegerOption((option) => option.setName('minutos').setDescription('Minutos; negativo remove').setRequired(true).setMinValue(-100000).setMaxValue(100000))
    .addStringOption((option) => option.setName('motivo').setDescription('Motivo').setRequired(true).setMaxLength(300)),
  new SlashCommandBuilder().setName('bp-ajustes').setDescription('Mostra os últimos ajustes de horas do bate-ponto'),
  new SlashCommandBuilder().setName('bp-fechar').setDescription('Fecha seu BP ou encerra o BP de um membro')
    .addUserOption(userOption())
    .addStringOption((option) => option.setName('motivo').setDescription('Motivo para fechamento administrativo').setRequired(false).setMaxLength(300)),
  new SlashCommandBuilder().setName('bp-inativos').setDescription('Lista membros sem atividade recente no BP'),
  new SlashCommandBuilder().setName('bp-resetar').setDescription('Zera TODAS as horas do BP (dia, semana, mês e geral)'),
  new SlashCommandBuilder().setName('bp-exportar').setDescription('Exporta registros do bate-ponto em CSV')
    .addStringOption(dateOption('inicio', 'Data inicial YYYY-MM-DD'))
    .addStringOption(dateOption('fim', 'Data final YYYY-MM-DD')),
].map((command) => command.toJSON());

module.exports = { commands };
