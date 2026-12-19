"use strict";

const storage = (() => {
  const dialog = byId("manager");
  const entries = byId("entries");
  const editor = byId("editor");
  const text = editor.querySelector("textarea");
  const message = byId("storageMessage");
  const names = new Intl.Collator("pt-BR", {numeric:true});
  const sizes = new Intl.NumberFormat("pt-BR", {maximumFractionDigits:1});
  let session, pending, worlds, dir, file, locked;

  function close() {
    session = null;
    dialog.close();
    entries.replaceChildren();
    file = null;
    text.value = "";
  }

  function inLibrary(path) {
    return ["FORGE","NEOFORGE"].includes(current?.serverType) && path?.split("/")[0].toLowerCase() === "libraries";
  }

  function update(state = status[current?.id]?.state) {
    if (!dialog.open) return;
    const stopped = isStopped(state);
    const protectedPath = !permissions.useServerFiles || locked || file?.protected;
    byId("lockHint").textContent = !permissions.useServerFiles ? "Sua conta tem acesso somente para leitura." : locked && inLibrary(dir)
      ? "Somente leitura. Você está vendo a pasta local. O servidor usa as bibliotecas do volume Linux do Docker."
      : protectedPath ? "Somente leitura. Use a aba Mundos para gerenciar os mapas." : stopped
      ? worlds ? "Arquivar preserva os arquivos fora da pasta do jogo." : "Edição em UTF-8 até 1 MiB. Envio até 64 MiB."
      : "Somente leitura. Pare o servidor e verifique a conexão com o Docker para fazer alterações ou exportar mundos.";
    for (const button of dialog.querySelectorAll("button")) {
      button.disabled = pending || (button.hasAttribute("data-write") && (!stopped || protectedPath));
    }
    text.readOnly = !stopped || pending || !!protectedPath;
  }

  function discard() {
    return editor.hidden || text.value === file.original || confirm("Descartar as alterações não salvas?");
  }

  function requestData(path, data) {
    const active = session;
    return request(active.base + path, data).then(value => {
      if (active !== session) throw new Error("O servidor selecionado mudou.");
      return value;
    });
  }

  async function run(task, progress = "Carregando…") {
    if (pending || !session) return;
    const active = session;
    pending = true;
    message.textContent = progress;
    update();
    try {
      await task();
      if (active === session) message.textContent = "";
    } catch (error) {
      if (active === session) message.textContent = error.message;
    } finally {
      if (active === session) { pending = false; update(); }
    }
  }

  function button(label, action, write = false, css = "secondary") {
    const el = element("button",label,css);
    if (write) el.dataset.write = "";
    el.onclick = action;
    return el;
  }

  function download(url, name) {
    run(async () => {
      downloadBlob(await requestData(url), name);
    }, "Preparando download…");
  }

  const join = name => dir ? dir + "/" + name : name;
  const content = path => "/files/content?path=" + encodeURIComponent(path);
  const pack = name => "/worlds/zip?name=" + encodeURIComponent(name);

  function edit(path, data = {}, readOnly = false) {
    file = {path, protected:readOnly, revision:data.revision, crlf:data.text?.includes("\r\n")};
    byId("editing").textContent = path;
    text.value = data.text || "";
    file.original = text.value;
    byId("browser").hidden = true;
    editor.hidden = false;
    update();
    text.focus();
  }

  function change(data) {
    run(async () => {
      await requestData(worlds ? "/worlds" : "/files", data);
      await list(worlds,dir);
    }, "Salvando…");
  }

  function fileRow(item) {
    const {name, directory, size} = item;
    const path = join(name);
    const row = element("div","","row entry");
    if (directory) {
      row.append(button(name + "/", () => browse(false,path),false,"name"));
    } else {
      row.append(element("span",name,"name"),element("span",
        size < 1024 ? size + " B" : sizes.format(size / 1024) + " KiB","hint"));
      if (size <= 1048576) row.append(button("Abrir", () => run(async () => {
        edit(path, await requestData(content(path) + "&revision=read"),item.protected);
      })));
      row.append(button("Baixar", () => download(content(path), name)));
    }
    if (item.protected) {
      row.append(element("span",!dir && inLibrary(name) ? "Volume Docker · pasta local protegida" : "Protegido","hint"));
      return row;
    }
    row.append(button("Renomear", () => {
      const next = prompt("Novo nome",name);
      if (next && next !== name) change({action:"rename", path, name:next});
    },true),button("Arquivar", () => {
      if (confirm("Mover " + path + " para fora da pasta do jogo? Os dados ficarão no disco.")) {
        change({action:"trash",path,confirm:path});
      }
    },true,"danger"));
    return row;
  }

  function worldRow(name, active) {
    const row = element("div","","row entry");
    row.append(element("strong", name, "name"));
    if (active) row.append(element("span","Selecionado","running"));
    else row.append(button("Selecionar", () => change({action:"select", name}), true));
    row.append(button("Exportar", () => download(pack(name), name + (current.edition === "BEDROCK" ? ".mcworld" : ".zip")),true));
    if (!active) row.append(button("Arquivar", () => {
      if (confirm("Arquivar o mundo " + name + " e suas dimensões? Os dados ficarão no disco.")) {
        change({action:"archive",name,confirm:name});
      }
    },true,"danger"));
    return row;
  }

  async function list(showWorlds, path) {
    const data = await requestData(showWorlds ? "/worlds" : "/files?path=" + encodeURIComponent(path));
    worlds = showWorlds;
    locked = !worlds && data.protected;
    dir = path;
    file = null;
    text.value = "";
    editor.hidden = true;
    byId("browser").hidden = false;
    byId("filesTab").setAttribute("aria-pressed",!worlds);
    byId("worldsTab").setAttribute("aria-pressed",worlds);
    byId("fileTools").hidden = worlds;
    byId("worldTools").hidden = !worlds;
    byId("parentDir").hidden = !dir;
    if (worlds) {
      byId("storagePath").textContent = "Próximo início · " + data.active +
        (data.worlds.includes(data.active) ? "" : " · a gerar");
      entries.replaceChildren(...data.worlds.map(name => worldRow(name, name === data.active)));
    } else {
      byId("storagePath").textContent = "mc-data/" + dir;
      data.entries.sort((a,b) => b.directory - a.directory || names.compare(a.name,b.name));
      entries.replaceChildren(...data.entries.map(fileRow));
    }
    if (!entries.childElementCount) entries.append(element("p",worlds ? "Nenhum mundo gerado ou importado." : "Pasta vazia.","hint"));
    entries.scrollTop = 0;
  }

  function browse(showWorlds,path = "") {
    if (discard()) run(() => list(showWorlds,path));
  }

  function open(showWorlds) {
    pending = locked = false;
    worlds = showWorlds;
    dir = "";
    editor.hidden = byId("browser").hidden = true;
    session = {base:"/servers/" + current.id};
    byId("storageTitle").textContent = current.serverName;
    dialog.showModal();
    browse(worlds);
  }

  byId("openFiles").onclick = () => open(false);
  byId("openWorlds").onclick = () => open(true);
  byId("closeManager").onclick = () => { if (discard()) close(); };
  dialog.oncancel = event => { event.preventDefault(); if (!pending && discard()) close(); };
  byId("filesTab").onclick = () => browse(false);
  byId("worldsTab").onclick = () => browse(true);
  byId("parentDir").onclick = () => browse(false,dir.split("/").slice(0,-1).join("/"));
  byId("reloadStorage").onclick = byId("cancelEdit").onclick = () => browse(worlds,dir);
  byId("newFolder").onclick = () => {
    const name = prompt("Nome da pasta");
    if (name) change({action:"mkdir",path:join(name)});
  };
  byId("newFile").onclick = () => {
    const name = prompt("Nome do arquivo");
    if (name) edit(join(name));
  };
  byId("saveFile").onclick = () => run(async () => {
    const blob = new Blob([file.crlf ? text.value.replaceAll("\n","\r\n") : text.value]);
    if (blob.size > 1048576) throw new Error("O editor aceita até 1 MiB.");
    const revision = file.revision ? "&revision=" + file.revision : "";
    await requestData(content(file.path) + revision,blob);
    await list(false,dir);
  }, "Gravando arquivo…");
  byId("newWorld").onclick = () => {
    const name = prompt("Nome do mundo a gerar no próximo início. Use letras, números, espaços, hífen ou sublinhado.");
    if (name) change({action:"create",name});
  };

  function upload(trigger, input, world) {
    byId(trigger).onclick = () => byId(input).click();
    byId(input).onchange = event => {
      const selected = event.target.files[0];
      event.target.value = "";
      if (!selected) return;
      const name = world ? prompt("Nome do mundo importado",selected.name.replace(/\.(zip|mcworld)$/i,"")) : selected.name;
      if (!name) return;
      run(async () => {
        const limit = world ? 512 : 64;
        if (selected.size > limit * 1048576) throw new Error("O limite é " + limit + " MiB.");
        await requestData(world ? pack(name) : content(join(name)),selected);
        await list(world,dir);
      },world ? "Enviando e verificando o mundo…" : "Enviando arquivo…");
    };
  }
  upload("uploadFile","fileInput",false);
  upload("importWorld","worldInput",true);
  return {close,update};
})();
