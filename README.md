# Kronix

Bot Discord de pontos acumulativos, ranking, mutes temporarios, verificacao de membros e logs por servidor.

Os embeds do sistema exibem a marca `🦊 TOM7D` no rodapé.

## Configuracao

1. Instale Node.js 20+.
2. Execute `npm install`.
3. Copie `.env.example` para `.env`.
4. Preencha `DISCORD_TOKEN` e `DISCORD_CLIENT_ID`.
5. Defina `DISCORD_GUILD_ID` apenas em testes para registrar comandos somente no servidor de teste (os comandos globais são apagados nesse modo). Em produção (Square Cloud) deixe essa variável **vazia**: os comandos são registrados globalmente e as configurações/dados continuam separados pelo ID de cada servidor.
6. Os comandos de barra são registrados **sozinhos ao iniciar o bot**, só quando a lista mudou desde o último registro. `npm run deploy` continua disponível para forçar o registro manualmente; `AUTO_DEPLOY_COMMANDS=false` desliga o registro automático.
7. Inicie com `npm start`.

## Teste local

Antes de iniciar, execute `npm test`. Esses testes nao usam o token nem acessam o Discord; eles validam os comandos, configuracoes por servidor, cargos de controle, pontos, ranking paginado, layout, verificacao, desverificacao, mutes e o sistema de ponto da equipe em um banco temporario.

O banco fica em `data/bot.db` e separa os dados por servidor. O bot nao exige um servidor padrao para funcionar em varios servidores.

## Diagnostico no console

O bot registra no terminal erros de interacao, falhas de login, erros do cliente Discord, problemas de permissoes, rejeicoes assincronas e excecoes nao tratadas. As mensagens incluem data, contexto e stack trace, por exemplo:

`[ERRO:interaction] name=verification-modal guild=...`

Mantenha o terminal aberto ao testar. Se aparecer `[ERRO:unhandledRejection]` ou `[ERRO:uncaughtException]`, guarde a mensagem completa e a stack trace para identificar a causa.

Administradores e cargos de controle podem executar `/diagnostico` dentro de cada servidor. Ele mostra no topo os servidores do bot e os cargos de controle (geral, pontos, BP e moderação) e consulta a publicação dos slash commands, cobertura local dos handlers, integridade do SQLite, cargos/canais configurados e rotina de atualização das horas; não altera configurações. Se os comandos estiverem desatualizados, reinicie o bot (ele registra sozinho) ou execute `npm.cmd run deploy`.

## Verificacao de membros

Depois de iniciar o bot (os comandos são registrados automaticamente):

1. Crie um cargo comum para os membros verificados e deixe esse cargo abaixo do cargo mais alto do bot.
2. Use `/config` e escolha **Verificação** para escolher o cargo, configurar a tag e publicar o painel.
3. Ou use os comandos equivalentes `/configverificacao` e `/painelverificacao`.
4. O membro clica em `Verificar agora`, informa o nome e recebe o cargo. O apelido fica no formato `TAG Nome`.

O bot precisa das permissoes `Manage Roles` e `Manage Nicknames`. Para impedir acesso antes da verificacao, configure as permissoes do servidor/canais para o `@everyone` e permita acesso ao cargo de verificado.

Use `/desverificar usuario:@membro` para remover o cargo de verificado e restaurar o apelido anterior salvo pelo bot.

## Dados e backups

O banco fica em `data/bot.db` e separa os dados por servidor. O bot cria um backup ao iniciar, a cada 6 horas e durante o encerramento. Em `data/backups/` ficam as 7 copias mais recentes e mais uma copia por dia dos ultimos 30 dias.

Para os dados sobreviverem se a hospedagem perder o disco, defina `BACKUP_CHANNEL_ID` no `.env` com o ID de um canal de texto **privado**: o bot envia para la uma copia do banco por dia (ate 8 MB). O arquivo contem os dados de todos os servidores, entao deixe somente voce com acesso ao canal. Para restaurar, pare o bot e substitua `data/bot.db` pelo arquivo baixado.

## Alertas de erro

Defina `ERROR_CHANNEL_ID` com um canal de texto privado para receber os erros do bot no Discord (útil na Square Cloud, sem precisar abrir o terminal). Cada tipo de erro é enviado no máximo uma vez a cada 10 minutos; as repetições são contadas e informadas no alerta seguinte.

## Recompensas e desfazer

Em `/config → Sistema de pontos → Recompensas`: cargos automáticos por pontos (até 10 níveis, cumulativos; o cargo sai se o saldo cair abaixo; remover a recompensa tira o cargo de quem tinha) e **pontos por hora de BP** (cada hora em call contabilizada vira X pontos, proporcional aos minutos, guardando a sobra entre sessões). Os logs de alteração de pontos têm o botão **Desfazer**, que reverte a operação inteira (por exemplo, um `/addpontosvoz`) uma única vez. `/ranking grupos:True` soma os pontos por grupo do BP.

## Historico e ranking por periodo

Toda alteracao de pontos (comandos, `/addpontosvoz` e painel `/config`) fica registrada com autor, origem e saldo antes/depois. Use `/historico-pontos` para ver as suas; cargos de controle podem consultar outros membros. `/ranking periodo:semana` ou `periodo:mes` mostra os pontos liquidos ganhos no periodo (fuso America/Sao_Paulo). O historico comeca a partir desta versao; alteracoes anteriores nao entram nos rankings de semana/mes.

O historico de moderacao registra aplicacao e expiracao de mutes sem substituir os registros anteriores.

## Layout por servidor

Depois de configurar os cargos de controle com `/setcargos`, um controlador pode usar `/setlayout` para alterar a cor hexadecimal, o prefixo e o rodape dos embeds daquele servidor. Essa configuracao nao afeta outros servidores.

O comando `/setcargos` aceita de 1 a 3 cargos. `cargo1` e obrigatorio; `cargo2` e `cargo3` sao opcionais. Para liberar alguem antes do fim do tempo, use `/desmute usuario:@membro tipo:chat`, `voz` ou `todos`.

O prefixo pode ser separado por categoria. Exemplos:

`/setlayout categoria:ranking prefixo:Ranking do servidor`

`/setlayout categoria:pontos prefixo:Sistema de pontos`

`/setlayout categoria:moderacao prefixo:Moderacao`

`/setlayout categoria:verificacao prefixo:Verificacao`

`/setlayout categoria:logs prefixo:Auditoria`

O prefixo por categoria é um rótulo visual no cabeçalho dos embeds — não é um prefixo para executar comandos. Por exemplo, um embed de ranking pode mostrar `Ranking do servidor` e um embed de logs `Auditoria`. Se o valor específico estiver vazio, ele herda o prefixo geral.

Por padrao, o bot inicia com os prefixos `Kronix`, `Ranking`, `Pontos`, `Moderacao`, `Verificacao`, `Configuracao` e `Logs`. Os administradores podem trocar qualquer um deles pelo `/setlayout`.

## BP (bate-ponto)

O BP é separado do sistema normal de pontos e grava seus dados em tabelas `ponto_` no mesmo banco SQLite. As sessões são contabilizadas no fuso `America/Sao_Paulo`; somente membros dos grupos configurados e em calls liberadas participam.

## Configuração por telas

Execute `/config` para abrir o resumo do painel mestre e escolher uma categoria. **Sistema de pontos** contém apenas o ranking e as operações de pontos normais. **Sistema BP (bate-ponto)** concentra as calls, categorias de membros, permissões específicas do BP, painel e relatórios. **Moderação e controle do bot** reúne cargos de controle geral, cargos de moderação, logs, mutes e ações de moderação. Cargos de moderação podem aplicar/remover mute e desverificar membros sem receber acesso ao controle geral; cargos de controle geral continuam autorizados também. Cargos de controle do BP acessam todo o Sistema BP; cargos de controle de pontos acessam só o Sistema de pontos (veja "Cargos de controle" abaixo).

Em **Sistema BP → Criar categorias BP**, crie, edite ou remova grupos com nome, emoji e ordem de exibição. Em **Atribuir membros às categorias BP**, escolha os membros de cada grupo; cada membro fica em uma categoria por vez. Os grupos antigos configurados por cargo continuam funcionando, mas categorias novas não dependem de cargos. Não adiciona pontos normais nem escolhe calls. As calls são cadastradas separadamente e servem somente para contar o tempo. Para abrir o BP manual, o membro precisa estar atribuído a uma categoria, estar em uma call cadastrada e ter um dos cargos liberados em **Cargos autorizados ao BP manual**.

Em **Servidor e aparência → Layout geral**, a paleta oferece cores prontas; também é possível informar uma cor hexadecimal. A tela mostra uma prévia do embed antes e depois de salvar.

Em **Moderação e controle do bot → Cargos de moderação**, selecione os cargos autorizados a aplicar/remover mute e desverificar. Deixe a seleção vazia para que essas ações continuem restritas aos cargos de controle geral e administradores do servidor.

As opções administrativas do BP ficam em `/config → Sistema BP` e também nos comandos `/bp-config call`, `/bp-config meta`, `/bp-config relatorio`, `/bp-config visual` e `/bp-config ver`. Os cargos de controle do BP ficam em `/config → Cargos de controle`. O sistema de ausências tem categoria própria: `/config → Ausências`.

Em `/config → Sistema BP → Calls que contabilizam BP`, as calls já cadastradas aparecem marcadas; desmarque uma para parar de contabilizar e marque uma nova para incluí-la. Não há mais agrupamento de ranking por call/atividade: o ranking é separado pelas categorias de membros configuradas na categoria Sistema BP. Sessões começam e terminam automaticamente ao entrar/sair de uma call cadastrada. Configurações antigas que usavam categorias de voz continuam sendo reconhecidas para não interromper o BP.

**Regras do BP (versão simplificada):** cada pessoa fica em **um único grupo**. Ao entrar em uma call contabilizada o BP abre sozinho e, ao sair, fecha. Se por algum motivo não abrir, o botão **Abrir BP** do painel funciona para qualquer membro de um grupo que esteja numa call contabilizada — não é preciso cargo. Nos rankings, todo o tempo da pessoa conta no grupo atual dela. Em `/config → Sistema BP → Criar categorias BP`, a ação **Zerar membros de TODOS os grupos** esvazia os grupos para remontar a equipe (grupos antigos baseados em cargo viram grupos normais).

Use `/bp-painel canal:#canal` para publicar o painel do BP: **uma mensagem só** com quem está em serviço agora (com as horas de hoje) e o ranking por grupo, com os botões Abrir/Fechar/Atualizar e Semana/Mês/Geral. Passe `remover:Sim` para remover a mensagem. O antigo `/bp-rank-fixo` foi incorporado ao painel; servidores que tinham as duas mensagens têm a do ranking apagada automaticamente. A semana vai de segunda a domingo.

`/bp-resetar` (ou `/config → Zerar todas as horas do BP`) zera **todas** as horas — hoje, semana, mês e geral — e só pode ser usado pelo **controle geral**; quem está em call continua contando a partir do reset. Grupos, calls e ausências são mantidos. Use `/bp-exportar` antes se quiser guardar os dados. `/bp-ranking` mostra o ranking (com `periodo`: hoje, semana, mês, geral ou últimos 15 dias; geral mostra a tabela completa paginada). `/bp-grupos` mostra o total e os três primeiros membros de cada grupo configurado. `/bp-config relatorio` configura o canal ou publica o relatório semanal em tabelas por categoria. Com o canal configurado, o relatório também é publicado sozinho às 23h (Brasília) na frequência escolhida em `/bp-config relatorio automatico:` ou no `/config`: **diário** (todo dia), **semanal** (domingo, padrão), **mensal** (último dia do mês) ou **desligado**. Para corrigir horas, quem administra o BP usa `/bp-ajustar` (ou `/config → Ajustar horas`); `/bp-ajustes` lista os últimos ajustes com o autor.

Com meta semanal configurada (`/bp-config meta` ou `/config → Meta e visual do BP`), quem bater a meta recebe uma DM de parabéns, uma vez por semana. Meta 0 desliga a meta e o aviso. Quem está com as DMs fechadas simplesmente não recebe.

Em `/config → Sistema BP → Avisos por DM e regra AFK`:
- **Avisos:** meta batida (ligado por padrão), lembrete de meta no sábado às 12h para quem ainda não bateu, e aviso de "quase inativo" 2 dias antes do limite de inatividade (desligados por padrão). As DMs saem uma por vez, com intervalo, para respeitar os limites do Discord.
- **Regra AFK** (desligada por padrão): ensurdecido não conta, sozinho na call por mais de 10 minutos não conta (o tempo sozinho é descontado), ou as duas.

Trocar entre calls contabilizadas mantém a mesma sessão de BP. O relatório automático mostra, para cada pessoa, quanto subiu (▲) ou caiu (▼) em relação ao período anterior.

Ausências registradas com `/bp-ausencia` valem para o BP: quem está ausente no dia não aparece como inativo em `/bp-inativos` (fica numa lista separada), a meta semanal é reduzida proporcionalmente aos dias de ausência da semana e `/bp-perfil` mostra até quando a pessoa está ausente. Os membros consultam `/bp-horas`, `/bp-perfil` e `/bp-historico`.

O bot precisa ver as calls cadastradas e ter `View Channel`, `Send Messages` e `Embed Links` nos canais de painel, ranking e logs. Quem configura o BP precisa de `Manage Guild` ou de um cargo administrador do BP configurado. O BP não altera cargos nem o estado de voz dos membros.

No PowerShell do Windows, use `npm.cmd test`, `npm.cmd run deploy` e `npm.cmd start` se a política de execução bloquear `npm.ps1`.

## Cargos de controle (geral, pontos e BP)

Em `/config → Moderação e controle do bot → Cargos de controle` uma única tela define três tipos de cargo:

- **Controle geral** (1 a 3 cargos, o mesmo do `/setcargos`): pode tudo — configurações, pontos, BP e moderação.
- **Controle do sistema de pontos**: dá/remove pontos, ranking fixo, recompensas, histórico e o botão Desfazer. Não mexe no BP nem nas demais configurações.
- **Controle do sistema BP** (antigos "administradores do BP"): todas as telas e comandos do BP, inclusive o sistema de ausências. Só não escolhe quem controla o BP — isso fica com o controle geral.

Deixar pontos ou BP vazio significa que só o controle geral controla aquele sistema. `/diagnostico` mostra os três.

## Sistema de ausências

Em `/config → Sistema BP → Sistema de ausências` escolha:

1. **Canal do painel**: recebe a mensagem com o botão **Informar ausência**.
2. **Canal dos responsáveis** (deixe privado): cada pedido chega aqui com os botões **Aceitar** e **Recusar**.
3. **Canal de ausências aceitas** (opcional): anuncia para a equipe as ausências aceitas.
4. **Quem pode aceitar/recusar** (opcional): cargos extras. O controle geral e o controle do BP sempre podem.

O membro clica no botão e preenche motivo, início, volta e (opcional) os responsáveis que devem ser marcados. As datas aceitam texto livre (`agora`, `hj 17 horas`, `amanhã`, `15/11`, `20 de novembro`, `em 3 dias`, `sexta`). Ao recusar, o responsável informa o motivo. O membro recebe a resposta **por DM** (se as DMs estiverem fechadas, o pedido mostra o aviso). Ninguém analisa o próprio pedido; cada pessoa tem um pedido pendente por vez e pode cancelá-lo.

Quando as datas são reconhecidas, a ausência aceita também entra no BP (do início até o dia anterior à volta): a pessoa não aparece como inativa e a meta semanal é reduzida. Se não forem reconhecidas (ex.: "não sei"), o pedido avisa e a ausência pode ser registrada à mão com `/bp-ausencia`.

## SquareCloud

O arquivo `squarecloud.app` usa 1024 MB de memoria, a versao LTS do Node.js (`VERSION=recommended`) e reinicio automatico. O minimo da Square Cloud para bots e 256 MB; medido localmente, o bot usa cerca de 80 MB parado e mais ~1 MB a cada 1000 membros em cache, entao 512 MB ja sobram para a maioria dos casos.

O `squarecloud.ignore` deixa fora do upload:
- `node_modules/` — a Square Cloud instala as dependencias no Linux; a pasta local tem o `better-sqlite3` compilado para Windows e impediria o bot de iniciar.
- `.env` — configure `DISCORD_TOKEN`, `DISCORD_CLIENT_ID` (e opcionalmente `BACKUP_CHANNEL_ID`) nas variaveis de ambiente do painel.
- `data/` — reenviar o banco sobrescreveria os dados de producao. Para levar o banco atual no primeiro deploy, envie `data/bot.db` pelo gerenciador de arquivos do painel com o bot parado.

Não é preciso rodar `npm run deploy` antes: ao iniciar, o bot registra os comandos sozinho. Confira só que `DISCORD_GUILD_ID` está **vazio** nas variáveis de ambiente da Square Cloud. As DMs automáticas pendentes (meta, lembrete, inatividade) ficam salvas no banco e são enviadas depois de um reinício.
