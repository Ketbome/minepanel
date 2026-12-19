"use strict";

const game = (() => {
  const dialog = byId("game");
  const message = byId("gameMessage");
  const version = byId("versionForm");
  const player = byId("playerForm");
  const tabs = {version,extensions:byId("extensionsPanel"),players:byId("playersPanel")};
  const actions = {kick:"Expulsar",allow:"Adicionar à lista de acesso",remove:"Remover da lista de acesso",
    op:"Tornar operador",deop:"Remover operador",ban:"Banir",pardon:"Desbanir",
    whitelistOn:"Ativar lista de acesso",whitelistOff:"Desativar lista de acesso"};
  let session, tab, pending, online;
  const isBedrock = () => current.edition === "BEDROCK";
  const loader = () => current.serverType;
  const kind = () => loader() === "PAPER" ? "plugin" : "mod";

  function close() {
    dialog.close();
    session = null;
    online = null;
    byId("extensionList").replaceChildren();
    byId("playerList").replaceChildren();
    player.reset();
    message.textContent = "";
  }

  function update(state = status[current?.id]?.state) {
    if (!dialog.open) return;
    const stopped = isStopped(state);
    const running = state === "running";
    const consent = state !== "missing" || byId("eula").checked;
    for (const control of dialog.querySelectorAll("button, input, select")) {
      control.disabled = pending || (control.hasAttribute("data-stopped") && !stopped)
        || (control.hasAttribute("data-running") && !running);
    }
    version.elements.loader.disabled = pending || isBedrock();
    byId("installNow").disabled = pending || !stopped || !consent;
    byId("installHint").textContent = consent
      ? "A instalação ocorre pelo Docker ao iniciar. Confira o progresso no console."
      : "Para instalar agora, feche esta janela e aceite a EULA na página do servidor.";
    byId("gameHint").textContent = tab === "players"
      ? running ? "Clique em um nome para preencher o campo abaixo." : "Somente dados salvos. Os comandos exigem um servidor em execução."
      : stopped ? "" : "Pare o servidor e verifique a conexão com o Docker para fazer alterações.";
    if (!running && online) {
      online = null;
      byId("playerList").replaceChildren();
      byId("playerCount").textContent = "Atualize a lista de jogadores";
    }
  }

  async function call(path, data) {
    const active = session;
    const result = await request(active.base + path, data);
    if (session !== active) throw new Error("O servidor selecionado mudou.");
    return result;
  }

  async function run(work, progress = "Carregando…") {
    if (!session || pending) return;
    const active = session;
    pending = true;
    message.textContent = progress;
    update();
    try {
      const note = await work();
      if (session === active) message.textContent = note || "";
    } catch (error) {
      if (session === active) message.textContent = error.message;
    } finally {
      if (session === active) {
        pending = false;
        update();
      }
    }
  }

  function button(label, fn, css = "secondary") {
    const el = element("button",label,css);
    el.onclick = fn;
    return el;
  }

  function versionTab() {
    version.reset();
    version.elements.loader.replaceChildren(...Array.from(fields.serverType.options,o => o.cloneNode(true)));
    version.elements.loader.value = loader();
    version.elements.release.value = current.minecraftVersion;
    byId("releaseHint").textContent = isBedrock()
      ? "Use LATEST ou o número completo de uma versão Bedrock a partir de 1.26.50. A disponibilidade depende da imagem."
      : "Use LATEST ou uma versão numérica disponível para o tipo escolhido, como 1.21.4. Paper usa plugins. Fabric, Forge e NeoForge usam mods.";
  }

  version.onsubmit = event => {
    event.preventDefault();
    const start = event.submitter === byId("installNow");
    const id = current.id;
    const data = {serverType:version.elements.loader.value,minecraftVersion:version.elements.release.value.trim().toUpperCase(),
      backup:version.elements.backup.checked,confirm:id};
    if (!confirm("Aplicar " + data.serverType + " " + data.minecraftVersion + " em " + current.serverName +
      (start ? " e iniciar o servidor?" : " no próximo início?"))) return;
    const acceptEula = byId("eula").checked;
    run(async () => {
      const result = await call("/version",data);
      await populate(id);
      if (current?.id !== id) return;
      if (start) await operate("start",{acceptEula});
      else byId("notice").textContent = (result.backupCreated ? "Backup criado. " : "") + "Versão salva. Inicie para instalar.";
    },"Preparando a instalação…");
  };

  async function extensions() {
    const vanilla = loader() === "VANILLA";
    byId("uploadJar").hidden = vanilla;
    byId("loaderName").textContent = loader() + " · " + current.minecraftVersion;
    byId("jarHint").textContent = vanilla
      ? "Escolha Paper na aba Versão para usar plugins ou um carregador de mods para usar mods."
      : "Envie apenas JARs de fontes confiáveis, compatíveis com " + loader() + ", até 64 MiB. Eles executam código no servidor. Aplique as mudanças iniciando o jogo.";
    const data = await call("/extensions");
    const items = data.map(item => {
      const supported = !vanilla && item.kind === kind();
      const label = item.enabled ? supported ? "Habilitado" : "Fora de uso" : "Desabilitado";
      const box = entryRow(item.name,item.kind + " · " + label + " · " + Math.ceil(item.size / 1024) + " KiB");
      const {name,kind:category,enabled} = item;
      const change = action => run(async () => {
        await call("/extensions",{action,kind:category,name,enabled,confirm:name});
        await extensions();
        return "Arquivo atualizado.";
      });
      if (item.enabled || supported) {
        const toggle = button(item.enabled ? "Desabilitar" : "Habilitar",() => change("toggle"));
        toggle.dataset.stopped = "";
        box.append(toggle);
      }
      const archive = button("Arquivar", () => {
        if (confirm("Arquivar " + name + " e manter as configurações?")) change("archive");
      },"danger");
      archive.dataset.stopped = "";
      box.append(archive);
      return box;
    });
    byId("extensionList").replaceChildren(...items);
    if (!items.length) byId("extensionList").textContent = "Nenhum JAR instalado.";
  }

  byId("uploadJar").onclick = () => byId("jarInput").click();
  byId("jarInput").onchange = event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    run(async () => {
      if (file.size > 64 * 1048576) throw new Error("O limite é 64 MiB.");
      await call("/extensions?kind=" + kind() + "&name=" + encodeURIComponent(file.name),file);
      await extensions();
      return "JAR salvo. Confira o carregamento no console ao iniciar.";
    },"Verificando o arquivo…");
  };

  async function players(queryOnline) {
    const saved = await call("/players");
    let note = saved.warnings.length ? "Falha ao ler " + saved.warnings.join(", ") + ". " : "";
    if (queryOnline) {
      online = null;
      if (status[current.id]?.state === "running") {
        try {
          const result = await call("/players",{action:"list"});
          online = result.online;
          if (!online) note += result.output || "Confira a resposta no console.";
        } catch (error) {
          if (!session) throw error;
          note += error.message;
        }
      }
    }
    const map = new Map(saved.players.map(p => [p.name.toLowerCase(),p]));
    for (const name of online || []) {
      const key = name.toLowerCase();
      map.set(key,{...map.get(key),name,online:true});
    }
    const items = [...map.values()].sort((a,b) => Number(!!b.online) - Number(!!a.online) || a.name.localeCompare(b.name));
    byId("playerCount").textContent = (online ? online.length + " online · " : "") + items.length + " conhecidos";
    byId("playerList").replaceChildren(...items.map(p => {
      const pick = button(p.name,() => {
        player.elements.player.value = p.name;
        player.elements.action.focus();
      },"player");
      const badges = [p.online && "Online",p.operator && "Operador",p.allowed && "Lista de acesso",p.banned && "Banido"].filter(Boolean);
      return entryRow(pick,badges.join(" · ") || "Registro local");
    }));
    return note;
  }

  function send(action,name = "") {
    const target = name ? " · " + name : "";
    if (!confirm(actions[action] + target + " em " + current.serverName + "?")) return;
    run(async () => {
      const result = await call("/players",{action,name});
      const note = await players(true);
      return [result.output || "Comando enviado. Confira a resposta no console.",note].filter(Boolean).join("\n");
    },"Enviando comando…");
  }

  player.onsubmit = event => {
    event.preventDefault();
    send(player.elements.action.value,player.elements.player.value.trim());
  };
  byId("enableWhitelist").onclick = () => send("whitelistOn");
  byId("disableWhitelist").onclick = () => send("whitelistOff");
  byId("refreshPlayers").onclick = () => run(() => players(true));
  byId("reloadJars").onclick = () => run(extensions);

  function show(next) {
    tab = next;
    for (const [id,panel] of Object.entries(tabs)) {
      panel.hidden = tab !== id;
      byId(id+"Tab").setAttribute("aria-pressed",tab === id);
    }
    message.textContent = "";
    if (tab === "version") versionTab();
    if (tab === "extensions") run(extensions);
    if (tab === "players") {
      const keys = ["kick","allow","remove","op","deop"];
      if (!isBedrock()) keys.push("ban","pardon");
      player.elements.action.replaceChildren(...keys.map(key => new Option(actions[key],key)));
      byId("enableWhitelist").hidden = byId("disableWhitelist").hidden = isBedrock();
      byId("playerHint").textContent = isBedrock()
        ? "A lista usa os nomes salvos no allowlist.json. Respostas dos comandos aparecem no console."
        : "A lista reúne jogadores online, cache, operadores, lista de acesso e banimentos.";
      run(() => players(true));
    }
    update();
  }

  function open(next) {
    session = {base:"/servers/" + current.id};
    pending = false;
    byId("gameTitle").textContent = current.serverName;
    byId("versionTab").hidden = !!current.activePack || !!current.installedNeoForge;
    byId("extensionsTab").hidden = !admin || isBedrock();
    dialog.showModal();
    show(next);
  }
  byId("openVersion").onclick = () => open("version");
  byId("openExtensions").onclick = () => open("extensions");
  byId("openPlayers").onclick = () => open("players");
  for (const id of Object.keys(tabs)) byId(id+"Tab").onclick = () => show(id);
  byId("closeGame").onclick = close;
  dialog.oncancel = event => {event.preventDefault(); if (!pending) close();};
  return {close,update};
})();
