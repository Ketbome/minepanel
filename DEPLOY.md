# Migração do MinePanel no Coolify

A versão Rust preparada para `theme/taylor-swift` usa um único serviço chamado `frontend`. O binário serve a interface e a API na porta interna 3000. As portas do jogo ficam em loopback por padrão. Confirme como os jogadores chegam aos servidores antes de trocar o painel.

## Se o jogo inicia e ninguém conecta

No terminal Linux do host Docker, rode `BASE_DIR=/srv/minepanel sh deploy/diagnostico.sh` a partir da pasta extraída. Ajuste o caminho se o Coolify usar outro. O script consulta espaço, memória, arquivos de origem, estado dos contêineres conhecidos e portas. Não para serviços nem imprime os valores do ambiente.

- Compare a edição, versão, modpack e porta com o cliente. Aguarde o fim da inicialização do jogo. Em Java, confira se a porta interna `25565/tcp` aparece associada à porta externa esperada, ou se existe um proxy de jogo. Rede do host, imagens personalizadas ou proxy exigem conferência separada.
- O domínio HTTPS do painel não encaminha automaticamente Minecraft. Em uma conexão Java direta, use o domínio do jogo ou IP da VPS e a porta publicada. Teste do seu computador com `Test-NetConnection -ComputerName jogo.example.org -Port 25565` usando os valores reais. Um teste TCP bem-sucedido indica apenas que a porta aceita conexão. Se falhar, confira o IP resolvido, o encaminhamento e as regras de rede no provedor e na VPS. Não exponha RCON, o socket Docker ou o banco.
- Para conexão Java direta no Rust, defina no Coolify a variável opcional `JAVA_BINDINGS` apenas após revisar o acesso desejado. Exemplo ilustrativo `ilha=192.0.2.10:25565,vila=192.0.2.10:25566`. Substitua pelos IDs cadastrados, pelo IPv4 real de uma interface da VPS e pelas portas exatas desses servidores. Em VPS com NAT, a interface pode ter IP privado. O painel recusa endereços genéricos, duplicações e portas divergentes. O serviço web continua na porta 3000. Bedrock continua local.
- Defina `JAVA_PUBLIC_HOST` com o domínio do jogo, sem protocolo nem porta, quando quiser exibir o endereço aos jogadores. A interface só mostra esse domínio para servidores publicados por `JAVA_BINDINGS`. O domínio não muda o endereço de escuta. O site antigo pode exibir o IP do navegador quando falta o IP público da instância.
- Para aplicar ou remover a publicação, pare o jogo, atualize a configuração do painel, faça o deploy e use **Iniciar**. **Reiniciar** reutiliza o contêiner e pode conservar uma publicação anterior. Ao remover o acesso, confira também o mapeamento efetivo no Docker. Servidores atrás de Velocity ou outro proxy exigem validação de rotas e identidade antes da troca.

## Antes do primeiro push

1. No Coolify, confira a aplicação ligada ao repositório `eliabexp/minepanel-swift`, a branch e o arquivo `docker-compose.coolify.yml`. Salve a configuração atual, o identificador do último deploy estável e as variáveis antigas, inclusive `JWT_SECRET`, em local privado. A referência de código usada na migração foi `ca7ebcb`.
2. Confira `FRONTEND_URL` com a origem HTTPS exata do domínio, sem caminho, e `BASE_DIR` com o caminho absoluto no host, normalmente `/srv/minepanel`. O domínio existente deve apontar para `frontend` na porta interna 3000. O proxy deve preservar Host, definir X-Forwarded-Proto como https, redirecionar HTTP para HTTPS e permitir SSE. Revise limites de upload para mundos de até 512 MiB. A API usa a mesma origem. Remova a rota pública antiga do backend na troca.
3. Verifique se há SSO configurado por variável de ambiente, proxy de jogadores, servidores offline, montagens personalizadas, versões não suportadas ou integrações que precisam do sistema anterior. **Se algum for essencial, não publique até validar a compatibilidade.** O importador verifica a cópia do disco e não consulta as configurações do Coolify.
4. Reserve espaço para a cópia de segurança integral e outra cópia dos dados ativos dos servidores. Faça também um backup em outro armazenamento. Inclua música, volumes Docker, backups externos e outros caminhos externos a `data` e `servers`. Eles não entram na cópia automática.
5. Para o ensaio, use uma cópia isolada. Para a troca definitiva, feche o acesso, pare os agendadores, salve e pare os servidores de jogo, os serviços auxiliares e o painel antigo pelo Coolify. Espere a gravação do banco finalizar. Mantenha a aplicação antiga parada até decidir entre ativação e reversão.

## Converter os dados no host Linux

O pacote de migração traz a imagem Linux amd64 testada. Extraia o pacote em uma pasta privada fora de `BASE_DIR`. Execute nela, com Docker Compose instalado.

```sh
sha256sum -c SHA256SUMS
docker image load -i minepanel-rust.tar
export BASE_DIR=/srv/minepanel
export LEGACY_TZ=UTC
docker compose -f docker-compose.migrate.yml run --rm migrate audit
```

Use o fuso do processo antigo, por exemplo `America/Sao_Paulo` se esse era o valor de `TZ`. A simulação verifica a integridade do banco, contas, permissões, tarefas, integrações, diretórios dos servidores e presença do mundo selecionado. Cria o banco temporário em memória no contêiner e percorre os arquivos sem copiar seu conteúdo. O Compose pode criar as pastas vazias de saída. Não grava na origem nem inicia jogos. O comando direto equivalente é `minepanel audit <cópia>`.

Depois de validar o relatório, o backup externo, a capacidade do disco e a parada dos serviços, execute na mesma sessão.

```sh
docker compose -f docker-compose.migrate.yml run --rm migrate
```

Se usar o código-fonte em vez do pacote, gere a imagem com `docker build -t minepanel-rust:preflight .` no lugar da verificação e da carga do arquivo. Use o caminho real da instalação ao exportar `BASE_DIR`. O procedimento também funciona em outra arquitetura se as imagens base estiverem disponíveis para ela.

A conversão roda sem rede e sem o socket Docker. Lê `data` e `servers` em modo somente leitura. Grava uma cópia em `snapshots/minepanel-…` e compara os arquivos com a origem. Confira a saída completa e a contagem de contas e servidores. Em caso de erro, mantenha a versão anterior e investigue. Uma cópia interrompida deve ser considerada incompleta.

O importador também pode ser chamado diretamente com `minepanel migrate <cópia> <destino-novo>`. A cópia precisa conter `data/minepanel.db` e `servers/`. O destino aparece somente ao concluir a conversão. Um destino existente interrompe o processo.

## O que conferir

- **Contas e permissões.** IDs, e-mails, hashes bcrypt, perfis, estado ativo, lista de servidores e as dez permissões antigas são importados. Senhas novas usam Argon2id. Entre novamente e configure 2FA por conta. Produção exige administrador ativo e não libera cadastro inicial. OIDC detectado, proxy de Minecraft ativo na instância, permissão desconhecida ou vínculo a servidor ausente bloqueiam a troca. Confira as contas restritas. Permissões de arquivos globais e tokens ficam registradas sem rotas equivalentes. A alteração de acessos continua exclusiva de administradores.
- **Servidores.** A conversão gera identificadores Docker novos e copia `mc-data`, incluindo mundos, configurações e JARs. Confere o `level.dat` do mundo selecionado quando há dados. Confira versão, memória, propriedades, whitelist, mods e identidade dos jogadores antes de iniciar. Os servidores ficam parados. Nenhum projeto Docker antigo é reaproveitado.
- **Modpacks.** Identifique o pacote, a versão do Minecraft, o carregador e a versão deste antes da troca. A cópia de `mc-data` não recria os parâmetros de instalação externos. Tipos como `MODRINTH` e `CURSEFORGE` manual não são convertidos automaticamente. Não mude o tipo para contornar a verificação nem abra o mundo com outro carregador. Valide primeiro uma cópia isolada com o mesmo pacote e cliente.
- **CurseForge já instalado com NeoForge 26.x.** Para uma origem `AUTO_CURSEFORGE` confira a linha `NeoForge mod loading` do último início bem-sucedido. Antes da simulação e da conversão, exporte a versão exata no host, por exemplo `export LEGACY_NEOFORGE=ilha=26.2/26.2.0.95`. Troque `ilha` pelo ID real. Separe servidores por vírgula. O importador exige o mundo, ao menos um JAR de mod e a confirmação da versão e do fim da inicialização nos primeiros 16 MiB de `mc-data/logs/latest.log`. O Rust preserva os arquivos instalados e fixa a versão do NeoForge. A sincronização automática com o CurseForge fica desligada e a edição do carregador fica bloqueada. A validação não garante que cada mod esteja presente ou seja compatível. Compare o inventário, teste o carregamento do mundo e conecte com o mesmo modpack antes de publicar.
- **Tarefas.** Reinícios, comandos e anúncios rotativos por intervalo ou cron entram pausados, com nome, estado anterior, posição na rotação, horários e última mensagem. Confira cada comando e o fuso antes de retomar. A agenda pula horários perdidos. Comandos e anúncios migrados exigem Java. A edição de cron, comandos e anúncios não está disponível. Verifique a próxima execução após ativar.
- **Integrações.** Os registros de `settings`, `instance_settings`, `alert_configs` e `api_tokens` são copiados para `integration_records`, cifrados e verificados. Ficam inativos. SMTP, Discord, chaves de provedores e tokens antigos não são usados pelo painel. Guarde `integrations.key` junto ao backup protegido do Rust e o `JWT_SECRET` original em cofre privado para dados já cifrados pelo sistema anterior. Verifique também integrações definidas apenas no ambiente.
- **Preservação.** A cópia integral conserva o banco e os arquivos originais, inclusive histórico, convites, perfis de modpack e backups dentro das pastas copiadas. Esses itens não são todos convertidos para a interface. Reconfigure os backups automáticos. Não reutilize sessões anteriores.
- **Dados novos.** A aplicação grava em `BASE_DIR/rust/panel`. Preserve a pasta inteira, inclusive `totp.key`, o banco, WAL e mundos. Não exponha essa pasta como conteúdo estático. Rode uma única instância. O serviço de produção precisa do Docker local e o acesso ao socket é privilegiado. Restrinja o host e as pessoas que podem alterar a branch.

## Publicação e reversão

Publique apenas depois da conferência. A suíte padrão roda dentro do build da imagem. O workflow do GitHub roda em paralelo e não controla o webhook externo. Mantenha uma única instância e evite sobrepor dois agendadores. Após o deploy, confirme `/health`, login, permissões, listagem dos servidores, Docker, seleção dos mundos e métricas. Valide o acesso dos jogadores antes de reabrir a operação. Reative as tarefas revisadas.

Para reverter, bloqueie novas alterações, salve e pare os jogos criados pelo Rust e pare o serviço Rust. Faça uma cópia separada de `rust/panel` antes de voltar ao último deploy estável, com os volumes, domínios e segredos anteriores. A instalação antiga não recebe automaticamente alterações feitas depois da troca. Se houve progresso nos mundos, reconcilie as cópias antes de liberar os jogadores. Preserve ambos os conjuntos de dados.
