# Migração do MinePanel para Rust

O backend usa Rust, Axum, Tokio e SQLx com SQLite. O mesmo binário serve a interface e a API. Cada servidor tem uma configuração persistente e um projeto Docker Compose independente.

**Produção no Coolify** — [Migração, publicação e reversão](DEPLOY.md). Prepare os dados antes do primeiro push para `theme/taylor-swift`. Os passos abaixo usam o modo local.

## Executar no Windows

No Prompt de Comando (CMD), entre na pasta e inicie a API.

```bat
cd /d C:\Users\gabri\minepanel\minepanel-rust
dev.cmd
```

Se já estiver na pasta, basta digitar `dev.cmd`. No PowerShell, use `.\dev.cmd`. Sem argumentos, o script executa `cargo run --release --locked`. Deixe o terminal aberto enquanto usa a API.

Abra [o painel local](http://minepanel-8092.localhost:8092/). O primeiro administrador precisa de usuário sem @, e-mail, senha de pelo menos 15 caracteres e do código em `data/setup-code.txt`. O código vale por 15 minutos. Se expirar, recarregue a página e consulte o arquivo de novo. Após o cadastro, o painel invalida o código e remove o arquivo. Se definiu `PANEL_DATA_DIR`, procure o arquivo nessa pasta.

Entre com usuário ou e-mail. No painel, abra **Segurança** para trocar a senha ou ativar a verificação em duas etapas. Leia o QR Code com um autenticador TOTP e confirme com sua senha e o código de seis dígitos. Guarde o código de recuperação fora do computador. Ele aparece uma única vez. Caso perca o autenticador, use esse código após digitar a senha. A recuperação encerra as sessões anteriores e desativa a verificação. Configure-a novamente. Cada código do autenticador vale para uma operação. Aguarde o próximo antes de confirmar outra.

Em outro CMD, teste as rotas públicas.

```bat
curl.exe --resolve minepanel-8092.localhost:8092:127.0.0.1 http://minepanel-8092.localhost:8092/health
curl.exe --resolve minepanel-8092.localhost:8092:127.0.0.1 http://minepanel-8092.localhost:8092/auth/setup-status
```

Use Ctrl+C para parar. A variável `PORT` troca a porta. O endereço fica restrito a `127.0.0.1`. Ajuste as duas ocorrências da porta em `http://minepanel-PORT.localhost:PORT/`. A página inicial em `localhost` ou `127.0.0.1` redireciona para esse endereço.

Nesta máquina, `dev.cmd` usa o Rust GNU instalado em `.tools` com os componentes rustfmt, clippy e llvm-tools. O script restaura o ambiente ao terminar. Em outro computador sem essa pasta, ele usa o Cargo do sistema. A compilação do SQLite requer um compilador C compatível. Execute o binário na raiz do projeto, com a pasta `migrations` disponível.

## Primeiro servidor

1. Abra o Docker Desktop no modo de contêineres Linux. Confira `docker version` e `docker compose version` no CMD. O painel usa o Docker CLI e o Compose local. Não é preciso instalar Java no Windows.
2. Entre como administrador e clique em **Novo servidor**. Preencha nome, identificador, edição, tipo, versão, porta, memória e número de jogadores. O identificador aceita até 40 caracteres, com letras minúsculas sem acento, números e hífens.
3. Clique em **Salvar servidor**. Isso reserva as portas no painel e grava `data/servers/<id>/server.json`. É possível cadastrar sem o Docker iniciado.
4. Leia a [EULA do Minecraft](https://www.minecraft.net/eula). Se concordar, marque a caixa e clique em **Iniciar**. Só então o Compose baixa a imagem se ela estiver ausente e inicia o contêiner. A primeira instalação pode demorar. Acompanhe o console até o jogo estar pronto.
5. Use o endereço local exibido no painel. **Parar** e **Reiniciar** dão até 90 segundos para o contêiner encerrar. Fechar o painel ou usar Ctrl+C encerra a API e mantém os servidores independentes. Pare-os pelo painel antes de fechar o Docker Desktop.

| Edição | Configuração e conexão local |
| --- | --- |
| [Java](https://docker-minecraft-server.readthedocs.io/en/latest/configuration/server-properties/) | Imagem `itzg/minecraft-server` com Java selecionado pela versão. Vanilla, Paper, Fabric, Forge ou NeoForge. Porta sugerida 25565/TCP. O limite do contêiner soma 1 GiB à memória da JVM. RCON fica interno. |
| [Bedrock](https://github.com/itzg/docker-minecraft-bedrock-server#nethernet) | Imagem `itzg/minecraft-bedrock-server:latest`. Versão `LATEST` ou versão numérica a partir de 1.26.50, com transporte NetherNet. Com 10 jogadores na porta 19132/TCP, o painel reserva também 19133 a 19142/UDP. A memória limita o contêiner. |

O painel publica as portas em `127.0.0.1` por padrão. Para acesso Java na VPS, confira `JAVA_BINDINGS` no [guia do Coolify](DEPLOY.md). No Windows, o destino é o mecanismo Linux do Docker Desktop. No Linux, é `/var/run/docker.sock`. O backend ignora contextos Docker remotos. Se o Docker estiver indisponível, a interface avisa e mantém as configurações salvas.

### Bibliotecas de Forge e NeoForge

Em servidores Forge e NeoForge, inclusive modpacks, o painel monta um [volume local do Docker](https://docs.docker.com/engine/storage/volumes/) em `/data/libraries`. A gravação dos JARs de instalação acontece no sistema de arquivos Linux do Docker. O restante de `/data`, incluindo mundos, mods e configurações, permanece na pasta do perfil. Vanilla, Paper, Fabric e Bedrock mantêm a configuração anterior.

- Para aplicar a alteração a um servidor antigo, use **Parar** e depois **Iniciar**. O Compose recria o contêiner. **Reiniciar** reaproveita o contêiner atual.
- Na primeira preparação, um contêiner temporário sem rede copia a pasta local `libraries` para o volume, com a origem montada somente para leitura. O painel mantém a pasta original protegida em **Arquivos**. Mudanças posteriores na cópia local não são sincronizadas.
- O nome do volume é `mpr-<id>-<chave>-libraries-<perfil>`. O perfil é `base` ou o SHA-256 do arquivo de modpack. O painel valida o proprietário e o driver do volume. A troca de perfil e o arquivamento preservam o volume para reutilização. Para listar esses volumes, use `docker volume ls --filter label=io.minepanel.rust.libraries`.
- A cópia do diretório do servidor não inclui o volume Linux. Ao migrar a instalação para outro computador, pare o servidor e [faça backup do volume](https://docs.docker.com/engine/storage/volumes/#back-up-restore-or-migrate-data-volumes) além da pasta do perfil. Preserve o nome e a etiqueta `io.minepanel.rust.libraries` com a chave do servidor. Evite remover volumes de perfis inativos que ainda pretende usar.

### Dados, permissões e operação

O painel gera a especificação Compose em memória e envia pela entrada padrão do CLI. As imagens, montagens e ferramentas do console são fixas. Cada operação verifica o nome e a etiqueta de propriedade do contêiner. O marcador `active` indica que o diretório de dados do perfil atual existe. O estado do contêiner vem do Docker. O painel distingue a execução do contêiner da disponibilidade do jogo quando há verificação de saúde.

Os mundos ficam em `data/servers/<id>/mc-data`, montado em `/data`. Pare os servidores antes de copiar a pasta de dados. **Arquivar** exige confirmação e só funciona com servidor sem contêiner ou parado. Remove o contêiner parado, guarda toda a pasta em `data/servers/.archive-<id>-<chave>` e libera o identificador e as portas. Os acessos específicos ao ID são retirados. Ainda não existe restauração pela interface.

### Desempenho no dashboard

O painel atualiza estados e registros cinco segundos após cada ciclo. Em **Desempenho**, escolha 5 minutos, 1 hora ou 24 horas e passe o ponteiro pelo gráfico para comparar as quatro métricas no mesmo instante. As linhas tracejadas marcam os limites.

| Métrica | Como é medida | Alerta |
| --- | --- | --- |
| TPS | Variação de `time query gametime` dividida pelos segundos transcorridos em `/proc/uptime`. A primeira taxa exige duas leituras. | Abaixo de 18 |
| MSPT | Tempo médio por tick informado por `tick query`. | 50 ms ou mais |
| CPU | Uso do contêiner. 100% equivale a um núcleo lógico ocupado. | 100% ou mais |
| Memória | Uso em relação ao limite do contêiner, incluindo recursos fora do heap Java. | 90% ou mais |

O aviso local aparece após duas leituras consecutivas fora do limite e desaparece quando a condição deixa de ser confirmada. Uma lacuna longa, troca de contêiner ou dado ausente interrompe a sequência. Alertas não executam ações automáticas.

Enquanto o processo Rust estiver ativo, o painel coleta amostras a cada 15 segundos, mesmo sem o navegador. A coleta atende dois servidores por vez e pode levar mais tempo em instalações grandes. O SQLite guarda as últimas 24 horas por chave de servidor e perfil de modpack. A limpeza roda a cada dez minutos. As lacunas indicam períodos sem medições. A parada do servidor preserva o histórico.

No Java, os comandos de leitura usam o RCON interno. O console e os registros exigem, respectivamente, `useConsole` e `viewLogs` no servidor autorizado. A falta de suporte a um comando deixa a métrica correspondente indisponível. O painel não calcula TPS quando o relógio do jogo para de avançar. O Bedrock mostra apenas os recursos do Docker. Rede e disco são acumulados e o número de PIDs inclui threads.

O painel compartilha uma leitura contínua de `docker stats` entre os observadores do mesmo contêiner, com até oito contêineres em tempo real. A aba oculta desconecta o gráfico. A consulta periódica fornece uma alternativa se o fluxo cair. Quando o jogo estiver pronto, use o console para um comando por vez, como `list`. No Bedrock, a resposta aparece nos registros.

| Rota | Permissão |
| --- | --- |
| GET `/servers/{id}/metrics` | Fluxo SSE. Requer acesso ao servidor em execução. O painel revalida a sessão e as permissões durante a transmissão. |
| GET `/servers/{id}/metrics/history` | Exige acesso ao servidor. Retorna `now` e `points` em ordem cronológica. Cada ponto contém `at` em segundos Unix, `cpu` e `memory` em porcentagem, `tps` e `mspt`. Uma métrica indisponível vale `null`. |
| GET `/servers/all-status/{id}` | Estado de todos os servidores permitidos. Inclui métricas do selecionado em execução e registros para quem tem `viewLogs`. Com `?resources=false`, devolve `resources: null` sem esperar pelo Docker Stats. O painel usa essa opção enquanto recebe as métricas via SSE. |
| GET `/servers`, `/servers/{id}`, `/servers/all-status`, `/servers/{id}/status`, `/servers/{id}/resources` | Conta com acesso ao servidor. CPU e memória exigem contêiner em execução. |
| POST `/servers` | `accessAllServers`. Cadastra sem iniciar. |
| POST `/servers/{id}/start` | Administrador. O primeiro provisionamento exige `{"acceptEula":true}` após a concordância do operador. |
| POST `/servers/{id}/stop` e `/servers/{id}/restart` | Administrador. |
| GET `/servers/{id}/logs` | `viewLogs`. Até 100 linhas recentes, com limite de bytes. |
| POST `/servers/{id}/command` | `useConsole`. Corpo `{"command":"list"}`. |
| POST `/servers/{id}/archive` | Administrador. Confirme o identificador no corpo, por exemplo `{"confirm":"ilha"}`. |

Exemplo de corpo para cadastrar um servidor com `POST /servers` usando a sessão de administrador.

```json
{"id":"ilha","serverName":"Ilha","edition":"JAVA","serverType":"PAPER","minecraftVersion":"LATEST","port":"25565","memoryMb":2048,"maxPlayers":10}
```

## Versão, plugins e mods

Entre como administrador e pare o servidor. Na aba **Versão**, escolha o tipo e informe uma versão numérica ou `LATEST`. A opção de backup vem marcada e copia o mundo selecionado se ele já foi gerado. Para preservar também plugins e configurações, guarde uma cópia da pasta do servidor. Mudar de tipo pode alterar a organização das dimensões. Voltar a versões antigas pode danificar mapas.

**Aplicar no próximo início** grava a configuração sem iniciar o jogo. **Instalar e iniciar** também solicita a inicialização pelo Docker, respeitando a confirmação da EULA. O Compose pode recriar o contêiner parado para aplicar a versão, inclusive na primeira inicialização de contêineres anteriores à identificação de versão. A montagem de dados, as portas, os acessos e a agenda são preservados. A imagem baixa o software na inicialização. A escolha de uma versão numérica não garante sua disponibilidade. Confira o console para confirmar a instalação.

No Java, o painel seleciona uma [imagem da JVM](https://docker-minecraft-server.readthedocs.io/en/latest/versions/java/) conforme a versão informada. Cada tipo pode exigir sua própria combinação de Java e Minecraft. No [Bedrock](https://github.com/itzg/docker-minecraft-bedrock-server#nethernet), use o número completo do servidor compatível com NetherNet ou `LATEST`.

| Tipo Java | Arquivos reconhecidos em **Plugins e mods** |
| --- | --- |
| Vanilla | Sem carregador de JARs adicionais. |
| [Paper](https://docker-minecraft-server.readthedocs.io/en/latest/types-and-platforms/server-types/paper/) | Plugins com `plugin.yml` ou `paper-plugin.yml`. |
| [Fabric](https://docker-minecraft-server.readthedocs.io/en/latest/types-and-platforms/server-types/fabric/) | Mods com `fabric.mod.json`. |
| [Forge ou NeoForge](https://docker-minecraft-server.readthedocs.io/en/latest/types-and-platforms/server-types/forge/) | Mods com descritores em `META-INF` ou `mcmod.info` no Forge antigo. |

O envio aceita JARs locais de até 64 MiB. **Desabilitar** adiciona o sufixo `.disabled`. **Habilitar** confere o descritor novamente. **Arquivar** guarda o JAR fora de `mc-data` e preserva as configurações. Para trocar um JAR de mesmo nome, arquive o anterior antes do envio. Desabilite mods incompatíveis antes de trocar de carregador. Instale apenas arquivos de confiança. No envio de um JAR local, o painel verifica a presença do descritor. Confira a origem e instale manualmente as dependências desse arquivo. A compatibilidade final aparece quando o jogo carrega os arquivos. Os pacotes Bedrock não são JARs.

## Catálogo Modrinth e modpacks

No servidor Java, entre como administrador e abra **Modrinth**. O painel envia a pesquisa e os filtros à [API de busca](https://docs.modrinth.com/api/operations/searchprojects/) e consulta as [versões do projeto](https://docs.modrinth.com/api/operations/getprojectversions/). A busca considera os projetos marcados como obrigatórios ou opcionais para servidor.

- **Plugins e mods** ficam disponíveis conforme o carregador. Paper aceita projetos Paper, Spigot e Bukkit. Fabric, Forge e NeoForge usam seu respectivo filtro. Com `LATEST` é possível pesquisar. Para instalar, escolha uma versão numérica de Minecraft na aba **Versão** e pare o servidor. Ao instalar um mod, o painel inclui as dependências obrigatórias declaradas pelo projeto no Modrinth. Para plugins, instale as dependências separadamente. O painel confere o tamanho, o SHA-512 e o descritor antes de publicar o JAR.
- **Modpacks** estão disponíveis inclusive em Vanilla e Paper. Adicione uma versão à biblioteca ou importe um [arquivo .mrpack](https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack) local de até 256 MiB. O manifesto precisa especificar Minecraft Java com versão numérica e um carregador Fabric, Forge ou NeoForge. A validação limita os caminhos e as fontes de download. Use apenas pacotes confiáveis, pois o conteúdo poderá executar código no contêiner.
- Pare o servidor e clique em **Ativar**. O painel usa a versão do pacote e monta o arquivo somente para leitura. No próximo início, o [instalador Modrinth da imagem itzg](https://docker-minecraft-server.readthedocs.io/en/latest/types-and-platforms/mod-platforms/modrinth-modpacks/) instala os arquivos do servidor e o carregador. Confira o console e o consumo de memória. Um pacote pode exigir mais recursos ou conter mods incompatíveis.
- Cada arquivo tem perfil próprio, identificado pelo SHA-256, com dados em `pack-<hash>-mc-data`, seleção de mundo e backups independentes. Contas do painel, portas e tarefas continuam associadas ao servidor. Revise os agendamentos antes da troca. Para voltar aos dados e à versão originais, pare e **Desative** o pacote. **Arquivar** retira o arquivo inativo da biblioteca e mantém seus dados. Importar o mesmo arquivo recupera o perfil.

### Instalação automática de mods

Em **Modrinth**, escolha **Mods**, busque um projeto, abra **Versões** e confirme em **Instalar JAR**. O resultado separa os arquivos instalados agora dos já encontrados no perfil. Por exemplo, para Fabric 1.21.4, a instalação do Tree Harvester 9.1 também traz o Collective.

- O Rust percorre as dependências `required` declaradas nos [dados de cada versão](https://docs.modrinth.com/api/operations/getversion/), inclusive as indiretas. Ignora as opcionais e as já incorporadas ao JAR. Dependências ausentes nos metadados podem exigir instalação manual.
- O painel respeita versões fixadas. Nos demais casos, reutiliza uma versão compatível identificada pelo SHA-512 ou escolhe uma versão compatível com preferência por estável, depois beta e alfa. O cálculo dos hashes é local. Não envia arquivos do servidor ao Modrinth.
- Cada operação admite até 32 projetos e 256 MiB no total, com 64 MiB por JAR. Em caso de versões exigidas conflitantes, arquivo desabilitado reconhecido ou destino ocupado, confira **Plugins e mods**. O painel não substitui arquivos nem reativa mods desabilitados.
- Os downloads vão para arquivos temporários. Após validar os JARs e confirmar novamente a parada do servidor, o painel publica os arquivos e tenta desfazer as inclusões do lote se ocorrer uma falha de gravação. A instalação de mods avulsos é independente do instalador de pacotes `.mrpack`.

| Rotas de administrador em `/servers/{id}` | Uso |
| --- | --- |
| GET `/modrinth?kind=mod&q=lithium&offset=0` | Busca paginada de `mod`, `plugin` ou `modpack`. Use `project` com o ID do projeto para obter até 100 versões. |
| POST `/modrinth` | Envie `{"kind":"mod","version":"ID"}` com o ID da versão. Para mods, a resposta inclui as listas de nomes `installed` e `reused`. Pacotes entram na biblioteca sem ativação automática. |
| GET ou PUT `/modpacks` | Lista a biblioteca ou recebe os bytes de um arquivo. |
| POST `/modpacks` | Envie `{"id":"SHA256","action":"activate"}`. Também aceita `deactivate` e `archive`. |

## Jogadores

Abra **Jogadores** e clique em **Atualizar**. A aba combina dados locais e a resposta ao comando `list` quando o jogo está em execução. Selecione um nome ou digite-o, escolha a ação e confirme. Há ações para expulsar, conceder ou retirar operador e gerenciar a lista de acesso. No Java também é possível banir, desbanir e ligar ou desligar a lista de acesso.

No Bedrock, o painel associa as permissões aos nomes conhecidos em `allowlist.json`. A imagem [envia as respostas ao log](https://github.com/itzg/docker-minecraft-bedrock-server#executing-server-commands). Se o servidor responder lentamente ou em outro formato, confira o console. A administração de jogadores do Minecraft é independente das contas do painel.

### API de administração do jogo

As rotas usam o prefixo `/servers/{id}` e exigem administrador, exceto `/version`, que permite `changeServerVersion` em um servidor autorizado.

| Rota | Operação |
| --- | --- |
| POST `/version` | Envie `serverType`, `minecraftVersion`, `backup` e `confirm` igual ao ID do servidor. A inicialização continua em `POST /start`. |
| GET ou PUT `/extensions` | Lista os JARs ou recebe seus bytes com `?kind=plugin&name=exemplo.jar` ou `kind=mod`. |
| POST `/extensions` | Envie `action` como `toggle` ou `archive`, com `kind`, `name` e o valor atual de `enabled`. Para arquivar, inclua `confirm` igual ao nome do arquivo. |
| GET `/players` | Lista nomes, permissões e avisos de leitura dos arquivos locais. |
| POST `/players` | Envie `action` como `list`, `kick`, `op`, `deop`, `allow`, `remove`, `ban`, `pardon`, `whitelistOn` ou `whitelistOff`. Para ações individuais inclua `name`. |

## Arquivos e mundos

Entre como administrador, escolha o servidor e abra **Arquivos** ou **Mundos**. O painel usa a pasta `mc-data` daquele servidor. Com o jogo em execução ou o Docker indisponível, a consulta e o download individual continuam disponíveis. Pare o servidor pelo painel antes de alterar dados ou exportar um mundo. Evite alterar as pastas por outro programa ou iniciar o contêiner externamente durante as operações.

### Arquivos

- Navegue pelas pastas, crie ou renomeie itens, baixe arquivos e envie arquivos de até 64 MiB. O envio exige um nome livre.
- **Abrir** permite editar texto UTF-8 de até 1 MiB. Se o conteúdo mudar em outra aba, a gravação é recusada. Copie suas alterações e reabra o arquivo para compará-las.
- O gerenciador bloqueia links, caminhos externos e alterações diretas na EULA e nos mundos reconhecidos. Use somente arquivos de origem confiável. Plugins e outros executáveis podem rodar no contêiner durante a inicialização.
- **Arquivar** move o item para `data/servers/<id>/.trash-*`, fora da montagem. Para restaurar, pare o servidor e o painel e mova o item de volta ao local original sem substituir dados existentes.

### Mundos

- **Novo mundo** escolhe um nome livre para geração pelo Minecraft no próximo início. O mapa anterior continua no disco. Use até 64 bytes em letras, números, espaços, hífens e sublinhados.
- **Importar mundo** aceita um ZIP ou `.mcworld` com `level.dat` na raiz ou dentro de uma única pasta. O Bedrock precisa da pasta `db`. O painel confere a estrutura, sem converter edições nem validar o conteúdo interno do jogo. Use mapas compatíveis com a versão escolhida.
- **Selecionar** grava `world.txt` ao lado de `server.json`. Essa escolha prevalece sobre `level-name` de `server.properties`. No próximo início, o Compose pode recriar o contêiner parado para aplicar [LEVEL no Java](https://docker-minecraft-server.readthedocs.io/en/latest/configuration/server-properties/#level-world-save-name) ou [LEVEL_NAME no Bedrock](https://github.com/itzg/docker-minecraft-bedrock-server#server-properties). A pasta de dados permanece montada.
- **Exportar** cria um pacote com o mundo. No Paper, se houver pastas irmãs `_nether` e `_the_end`, elas acompanham o mapa na exportação, na importação para outro Paper e no arquivamento. Selecione outro mundo antes de arquivar o atual.
- Cada pacote admite até 512 MiB compactados, 2 GiB extraídos e 50 mil entradas. Reserve espaço temporário em disco. A exportação de mundo não inclui plugins nem substitui uma cópia completa dos dados do servidor.

### API de armazenamento

As rotas abaixo usam o prefixo `/servers/{id}`. Em servidores autorizados, a leitura de arquivos exige `viewServerFiles` e a escrita exige `useServerFiles`. Mundos exigem administrador. Os caminhos são relativos a `mc-data`, separados por `/` e codificados na URL. Os pedidos PUT recebem os bytes diretamente.

| Rota | Operação |
| --- | --- |
| GET `/files?path=` | Lista a raiz ou uma pasta, com indicação de proteção. |
| POST `/files` | Envie `action` e `path`. Use `mkdir`, `rename` com `name` ou `trash` com `confirm` igual a `path`. |
| GET ou PUT `/files/content?path=arquivo.txt` | Baixa ou cria um arquivo. Para editar, acrescente `&revision=read` ao GET e devolva o hash recebido em `&revision=<hash>` no PUT. |
| GET ou POST `/worlds` | Lista mundos ou recebe `action` e `name`. Use `create`, `select` ou `archive` com `confirm` igual a `name`. |
| GET ou PUT `/worlds/zip?name=Ilha` | Exporta ou importa um pacote. A importação exige destino livre. |

## Backups e restauração

Como administrador, selecione o servidor e abra **Backups**. Para uma cópia manual, pare o jogo, escolha um mundo já gerado e clique em **Criar backup**. O painel grava um ZIP em `data/servers/<id>/backups/`, fora da montagem do jogo. Para manter uma cópia em outro dispositivo, use **Baixar**. O botão **Arquivar** move uma cópia para uma pasta `.trash-*` do servidor.

Para recuperar um mapa, pare o servidor, clique em **Restaurar**, escolha um nome livre e confirme em **Restaurar cópia**. Marque a opção de seleção para usar a cópia no próximo início. Para voltar ao mapa anterior, escolha-o em **Mundos**. O painel verifica o SHA-256 antes de baixar ou restaurar e recusa um destino existente. Não renomeie manualmente os pacotes na pasta de backups. Para recuperar um ZIP externo, use **Mundos** e **Importar mundo**.

Valem os mesmos limites da exportação de mundos, incluindo as dimensões do Paper. Os backups cobrem os dados do mundo. Configurações do servidor, plugins, contas e agenda exigem uma cópia separada da pasta de dados. Mantenha uma cópia em outro disco para se proteger de falhas no armazenamento local.

## Tarefas automáticas

1. Abra **Tarefas** e escolha **Nova tarefa**. Selecione backup, iniciar, parar ou reiniciar.
2. Informe a primeira execução no horário local do navegador. Para executar uma vez, use 0 minutos. Para repetir a cada seis horas, use 360. Os intervalos são fixos em minutos.
3. Para backups, escolha quantas cópias guardar por tarefa e por mundo. O formulário sugere 7. Zero mantém todas. A retenção exclui as mais antigas após salvar uma cópia nova e não afeta backups manuais ou de outras tarefas.
4. Clique em **Salvar e ativar**. Use a lista para editar, pausar, retomar, excluir e consultar o resultado mais recente. A edição reativa a tarefa. Excluir uma tarefa preserva seus backups.

O backup automático usa o mundo selecionado no momento da execução. Por padrão, o servidor precisa estar parado. A opção **Autorizar parada temporária** permite desconectar os jogadores, parar o contêiner em execução e tentar religar o mesmo contêiner depois, inclusive em caso de falha na cópia. Um servidor que já estava parado permanece parado. O primeiro provisionamento exige confirmação manual da EULA.

O processo Rust deve estar em execução. Pode fechar o navegador. O agendador consulta o SQLite a cada cinco segundos e executa até quatro tarefas simultâneas, uma por servidor. O painel adia tarefas quando outra operação ocupa o servidor. Com mais de um minuto de atraso, ações de energia e backups que autorizam parada são pulados. Backups sem parada podem recuperar uma execução atrasada. Os intervalos perdidos não geram uma sequência de execuções.

Use Ctrl+C e aguarde as tarefas em andamento. Uma interrupção forçada pode deixar o servidor parado. No próximo início, as tarefas interrompidas ficam pausadas com aviso para conferir o servidor. A agenda persiste no SQLite e pertence à instância do servidor. Arquivar o servidor remove suas tarefas e mantém os backups na pasta arquivada. Use somente um processo por pasta de dados.

### API de manutenção

Rotas de administrador com o prefixo `/servers/{id}`. Use os identificadores retornados pelas listagens. A agenda usa segundos Unix e o campo `createdAt` dos backups usa milissegundos Unix.

| Rota | Operação |
| --- | --- |
| GET `/backups` | Lista cópias, tamanho, data, mundo, hash e tarefa de origem. |
| GET `/backups/zip?id=...` | Baixa o pacote verificado. Codifique o ID na URL. |
| POST `/backups` | Envie `{"action":"create","world":"world"}`, `{"action":"restore","id":"...","name":"Copia","select":true}` ou `{"action":"archive","id":"...","confirm":"..."}`. |
| GET `/schedules` | Lista tarefas, horários e resultado mais recente. |
| POST `/schedules` | Use `action` igual a `save` com `kind` (`backup`, `start`, `stop` ou `restart`), `at` e `minutes`. Para backup, informe `keep` e `stopForBackup`. Inclua `id` para editar. Use `toggle` com `id` e `enabled` para pausar ou retomar, ou `delete` com `id` para excluir. |

## Banco e sessões

O primeiro início local cria `data/minepanel-rust.sqlite3` e aplica as migrações de `migrations/`. A variável `PANEL_DATA_DIR` permite separar bancos de teste. Mantenha a pasta privada, pois ela contém usuários, hashes de senha, sessões e a chave aleatória de assinatura. Para fazer uma cópia local, pare o serviço e copie a pasta inteira, incluindo arquivos WAL existentes. Para converter uma cópia do NestJS, use o [importador offline](DEPLOY.md).

As senhas usam Argon2id. O mínimo de 15 caracteres vale para senhas novas. O JWT HS256 dura até 15 minutos. A sessão termina oito horas após o login, mesmo com renovações. Cada renovação substitui o token anterior, armazenado apenas como hash SHA-256. O logout revoga a sessão atual. Desativar um usuário revoga todas as sessões dele. As verificações de senha e os cadastros compartilham um limite local de 10 operações por minuto. A renovação aceita 20 por minuto.

Os cookies `mp_rust_access` e `mp_rust_refresh` usam HttpOnly e SameSite Strict, restritos ao nome do painel. Cookies são compartilhados entre portas no mesmo nome de host. Não use esse nome para outros serviços. Mantenha o modo HTTP local restrito ao computador. Em produção, `PANEL_PUBLIC_URL` ativa as validações de HTTPS e os cookies com prefixo `__Host-` e atributo Secure. As sessões do NestJS não são reutilizadas.

Os segredos TOTP são cifrados com XChaCha20-Poly1305. Preserve o arquivo `totp.key` junto com o banco nas cópias de segurança e limite o acesso à pasta de dados. Quem tiver ambos poderá recuperar os segredos. O código de recuperação serve apenas para o segundo fator. Não há redefinição de senha por e-mail.

| Método e rota | Acesso e comportamento |
| --- | --- |
| GET `/auth/setup-status` | Público. Informa se a instalação precisa de administrador. |
| POST `/auth/setup-admin` | Exige `username`, `email`, `password` e `setupCode`. Cria o administrador uma vez e abre sessão. |
| POST `/auth/login` | Aceita `username` com nome ou e-mail e `password`. Em caso de HTTP 428, repita com `code` do autenticador ou de recuperação. |
| GET `/auth/security` | Retorna `enabled` para a conta atual. |
| POST `/auth/security/enroll` | Gera uma chave provisória e o QR Code localmente. A ativação expira em 10 minutos. |
| POST `/auth/security` | Exige `password` e `action` (`enable`, `disable` ou `password`). Inclua `code` ao ativar ou se já estiver ativo. Para trocar a senha, inclua `newPassword`. Encerra as outras sessões da conta. |
| GET `/auth/me` | Retorna identidade e permissões da sessão. |
| POST `/auth/refresh` e `/auth/logout` | Renovam ou encerram a sessão por cookie. |
| GET e POST `/users` | `manageUsers`. Lista ou cria usuários comuns sem acesso inicial. O e-mail é opcional. |
| PATCH `/users/{id}/access` | Somente administrador. Atualiza `isActive`, `serverAccess` ou os campos de `permissions` de uma conta comum. As permissões omitidas são preservadas. |
| GET `/servers` | Requer sessão e filtra a lista segundo o acesso atual. |

Para conceder acesso apenas ao servidor `ilha`, cadastre-o e envie o corpo abaixo para a rota PATCH. A administração de usuários está disponível pela API.

```json
{"serverAccess":["ilha"],"permissions":{"accessAllServers":false}}
```

## Inspeção offline

- `GET /health` responde `Server is running`.
- `GET /servers` exige sessão e retorna HTTP 401 sem ela. Os exemplos em `fixtures/servers` não são importados.
- O comando abaixo lê um diretório de configurações, escreve o resumo no terminal e encerra sem abrir a porta HTTP.

```bat
dev.cmd run --release --locked -- inspect fixtures/servers
```

O leitor procura `<id>/server.json` e exige que o ID corresponda à pasta. Ele ignora pastas ocultas, arquivos auxiliares, `servers.json` e Compose. Configurações inválidas geram aviso e os demais servidores continuam disponíveis. Nenhum arquivo de servidor é alterado.

A resposta contém `id`, `serverName`, `motd`, `port`, `serverType` e `active`. A porta é uma string. Como no painel atual, `active` indica a existência de `mc-data`. O estado online depende de uma consulta separada ao Docker.

## Verificação

```bat
dev.cmd fmt -- --check
dev.cmd clippy --release --locked --all-targets -- -D warnings
dev.cmd test --release --locked
```

Para incluir os testes de integração, use `dev.cmd test --release --locked -- --include-ignored`. Eles requerem Docker local e a imagem `postgres:18-alpine` em cache. O teste `modrinth_download` usa internet para consultar o catálogo e baixar o Lithium e o LuckPerms em pasta temporária, sem executar os JARs. Para omiti-lo, acrescente `--skip modrinth_download` após `--include-ignored`. Um teste usa apenas o utilitário sleep da imagem, sem PostgreSQL, Minecraft ou portas publicadas. Ele valida os manifestos Compose, a montagem e o ciclo de vida. Os demais verificam arquivamento, permissões, edições, isolamento de arquivos, agendamento, retenção e restauração. O teste de links físicos precisa de permissão para criar um link dentro da pasta temporária.

### Inicialização real com modpack

Os testes de inicialização real só iniciam o jogo com `MINEPANEL_TEST_EULA=TRUE`. Se você leu e aceita a [EULA do Minecraft](https://www.minecraft.net/eula) para esses testes, execute os comandos abaixo no PowerShell dentro da pasta do projeto. O filtro seleciona Forge e NeoForge.

```powershell
$env:MINEPANEL_TEST_EULA = "TRUE"
try {
    .\dev.cmd test --release --locked minecraft_modpack_boot -- --ignored --skip minecraft_modpack_boot_fabric --nocapture --test-threads=1
} finally {
    Remove-Item Env:MINEPANEL_TEST_EULA
}
```

Para testar apenas um carregador, use o nome da tabela no lugar de `minecraft_modpack_boot` e remova `--skip minecraft_modpack_boot_fabric`. Para incluir os três, remova apenas a opção `--skip` e seu argumento.

| Teste | Carregador | Conteúdo do .mrpack |
| --- | --- | --- |
| `minecraft_modpack_boot_forge` | Forge 54.1.22 | Tree Harvester 9.1 e Collective 8.3 |
| `minecraft_modpack_boot_neoforge` | NeoForge 21.4.161 | Tree Harvester 9.1 e Collective 8.3 |
| `minecraft_modpack_boot_fabric` | Fabric Loader 0.18.4 | Lithium 0.15.3 e Fabric API 0.119.4 |

Cada teste importa e ativa um pacote mínimo pelo painel em um servidor temporário do Minecraft Java 1.21.4. O teste Fabric também instala Tree Harvester pelo catálogo e verifica se o Collective é instalado uma única vez. A execução requer internet, Docker com contêineres Linux, uma porta livre de loopback e 2 GiB de heap por servidor. Os testes iniciam um servidor por vez.

O teste confere o carregador e os mods, aguarda `Done` e o estado `healthy` e envia `list` por RCON. Em Forge e NeoForge, consulta também os pacotes de dados ativos. Para Forge e NeoForge, o teste também para o servidor, remove o contêiner e cria outro com o mesmo volume e mundo. Ao final, confere `world/level.dat` e os hashes SHA-512 dos JARs, remove o contêiner e exclui o volume e o perfil temporários. A imagem Java 21 permanece no cache do Docker.

O tempo de preparação depende da conexão, da imagem em cache e dos recursos disponíveis no Docker Desktop. O teste aguarda até uma hora por carregador, informa o tempo de espera a cada minuto e renova a sessão do painel se ela expirar antes da parada. Se o contêiner encerrar durante a inicialização, consulte as últimas linhas do log exibidas pelo teste. Se a remoção do contêiner falhar, a pasta temporária é preservada e o teste informa o caminho.

### Carga de jogadores no Forge e NeoForge

O modo opcional de carga substitui a recriação do contêiner por três etapas com 0, 5 e 10 clientes Mineflayer. Exige Node.js 22 ou superior, npm e o Docker Linux com cgroup v2. Confira se o Docker já está respondendo. Se você aceita a EULA para os servidores temporários, execute no PowerShell na raiz do projeto.

```powershell
npm.cmd ci --prefix bench/players --ignore-scripts --no-fund --no-audit
$env:MINEPANEL_TEST_EULA = "TRUE"
$env:MINEPANEL_TEST_PLAYERS = "TRUE"
try {
    .\dev.cmd test --release --locked minecraft_modpack_boot -- --ignored --skip minecraft_modpack_boot_fabric --nocapture --test-threads=1
} finally {
    Remove-Item Env:MINEPANEL_TEST_PLAYERS, Env:MINEPANEL_TEST_EULA
}
```

Somente o executável de testes cria esses servidores sem autenticação de contas, com porta aleatória publicada em `127.0.0.1`. O servidor usa 2 GiB de heap e limite de 3 GiB, mundo plano com semente `12142026`, modo criativo, dificuldade pacífica, visão de 8 chunks e simulação de 6. Os bots caminham e saltam perto do ponto inicial. A pausa automática fica desativada para medir o servidor vazio.

Após 15 segundos de aquecimento por etapa, o teste registra 9 amostras separadas por pelo menos 5 segundos. Confere os jogadores via RCON em cada amostra e verifica o deslocamento de cada cliente. As linhas `RESULT` mostram o resumo. Os arquivos `target/mpr-mc-test-*-FORGE.json` e `target/mpr-mc-test-*-NEOFORGE.json` incluem as leituras de cada etapa concluída.

- **TPS** divide a variação de `time query gametime` pelo tempo decorrido em `/proc/uptime`.
- **CPU** usa a variação de `usage_usec` do contêiner. 100% equivale a um núcleo lógico ocupado.
- **Memória** mostra a média e o maior valor amostrado de `memory.current` menos `inactive_file`, em MiB. Os bots rodam fora do contêiner.

As etapas são sequenciais e compartilham o mesmo mundo de cada carregador. A JVM e o cache podem mudar durante a execução. Essa carga curta não simula exploração de terreno novo, combate ou grandes modpacks.

### Latência da API

Para medir a latência com a API em execução, abra outro PowerShell na pasta do projeto e rode

```powershell
.\measure.ps1 -Port 8092 -Requests 1000
.\measure.ps1 -Port 8092 -Requests 1000 -Authenticated
```

O script mede `/health`. Com `-Authenticated`, ele pede uma conta local, mede também `/servers` e encerra a sessão de teste. Use uma conta com acesso aos mesmos servidores em cada execução. O cliente faz uma solicitação por vez. Descarta 50 aquecimentos por rota e mede o tempo até receber todo o corpo. P50 é a mediana. P95 é o tempo em que 95% das requisições terminaram.

Medições locais em modo release com 1.000 requisições por rota e dois servidores fictícios. A segunda execução usou uma conta de administrador. Os tempos estão em milissegundos.

| Versão | Rota | P50 | P95 |
| --- | --- | ---: | ---: |
| Inicial | `/health` | 0,167 | 0,231 |
| Inicial | `/servers` | 0,171 | 0,219 |
| Com SQLite | `/health` | 0,230 | 0,291 |
| Com SQLite e sessão | `/servers` | 0,301 | 0,420 |

O catálogo ainda fica em memória. A rota protegida valida o JWT e consulta a sessão e os acessos no SQLite. O tempo de login fica fora da medição. As execuções ocorreram em momentos diferentes e não isolam o custo da autenticação. A comparação com o NestJS ainda precisa reproduzir a reconciliação do índice em disco, com os mesmos dados, hardware, concorrência e clientes.

## Ordem de migração proposta

1. **Identidade e acesso.** Complementar a autenticação local com recuperação de senha, auditoria e tokens com escopo.
2. **Catálogo.** Medir com 2, 50 e 200 configurações sintéticas. Avaliar edição e restauração das configurações pela interface.
3. **Operação no Docker.** Validar a entrada de jogadores e comandos dentro do jogo nas duas edições. Medir o custo de múltiplos observadores e avaliar o envio contínuo de logs.
4. **Demais recursos.** Cobrir proxy e notificações externas. Testar cada grupo antes de trocar as chamadas da interface. Evitar dois serviços escrevendo no mesmo diretório ou banco.
5. **Interface e transição.** Migrar as telas em etapas, preservando as personalizações do fork. Avaliar renderização em Rust e WebAssembly com base no tempo de carregamento e nas interações. Manter o backend anterior disponível para reversão durante a troca.

## Referência

Base local `minepanel-swift`, revisão `ca7ebcb`. Contratos consultados em `backend/src/app.service.ts`, `backend/src/server-management/dto/server-list-item.dto.ts` e `backend/src/docker-compose/server-store.service.ts`. Projeto original [Minepanel](https://github.com/Ketbome/minepanel), de Pablo Moraga Sandoval (Ketbome) e colaboradores. Veja [LICENSE](LICENSE) e [TRADEMARK.md](TRADEMARK.md).
