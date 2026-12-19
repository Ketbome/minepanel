"use strict";

const discover = (() => {
  const dialog = byId("discover");
  const form = byId("catalogSearch");
  const kind = form.elements.kind;
  const upload = byId("packUpload");
  const results = byId("catalogResults");
  const note = byId("catalogNote");
  const help = byId("catalogHelp");
  const pages = byId("catalogPage");
  let session, pending, writing, offset, limit, total, query;

  function button(text, fn, stopped = false) {
    const btn = element("button", text, "secondary");
    btn.onclick = fn;
    btn.toggleAttribute("data-stopped", stopped);
    return btn;
  }
  function projectLink(id, title, type) {
    const link = element("a",title);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.href = "https://modrinth.com/" + type + "/" + id;
    return link;
  }
  function update(state = status[current?.id]?.state) {
    if (!dialog.open) return;
    const stopped = isStopped(state);
    for (const control of dialog.querySelectorAll("button, select, input")) {
      control.disabled = pending || (control.hasAttribute("data-stopped") && !stopped);
    }
    byId("closeCatalog").disabled = writing;
    byId("previousProjects").disabled = pending || !offset;
    byId("nextProjects").disabled = pending || offset+limit >= total || offset+limit > 10000;
  }
  function close() {
    session = null;
    dialog.close();
    results.replaceChildren();
    upload.reset();
  }
  async function run(message, fn, write = false) {
    if (pending || !session) return;
    const token = session;
    pending = true;
    writing = write;
    note.textContent = message;
    update();
    const call = async (path,data) => {
      const result = await request(token.base + path,data);
      if (token !== session) throw new Error();
      note.textContent = "";
      return result;
    };
    try { await fn(call); }
    catch (error) { if (session === token) note.textContent = error.message; }
    finally {
      if (session === token) {
        pending = writing = false;
        update();
      }
    }
  }
  function view(library) {
    byId("browse").setAttribute("aria-pressed",!library);
    byId("library").setAttribute("aria-pressed",library);
    form.hidden = library;
    upload.hidden = !library;
    results.replaceChildren();
    pages.hidden = true;
    const pack = kind.value === "modpack";
    help.textContent = library
      ? "Até 256 MiB. Cada versão tem mundos, arquivos e backups próprios. As tarefas do servidor seguem o perfil ativo. Pare o servidor para trocar de perfil."
      : pack ? "Pacotes Java para Fabric, Forge e NeoForge. Adicione à biblioteca e ative quando quiser."
      : current.serverType + " · " + current.minecraftVersion + (current.minecraftVersion === "LATEST"
        ? " · Escolha uma versão numérica em Versão para instalar."
        : " · Pare o servidor para instalar. Confira as dependências de cada versão.");
  }
  function switchPack(pack,action) {
    const prompt = {
      archive:"Arquivar o pacote? Os mundos e backups ficam no disco.",
      activate:"Ativar este perfil? O Docker instalará o pacote e suas dependências ao iniciar. Use somente fontes confiáveis.",
      deactivate:"Desativar o pacote e voltar aos mundos e à configuração originais?"
    };
    if (!confirm(pack.name + " · " + prompt[action])) return;
    run("Atualizando perfil…",async call => {
      await call("modpacks",{action,id:pack.id});
      if (action === "archive") await library(call);
      else await populate(current.id);
    },true);
  }
  async function library(call) {
    view(true);
    const packs = await call("modpacks");
    if (current.activePack && !packs.some(p => p.id === current.activePack.id)) {
      packs.unshift({...current.activePack,loader:""});
    }
    if (!packs.length) note.textContent = "Nenhum pacote. Importe um arquivo .mrpack ou escolha no catálogo.";
    for (const p of packs) {
      const active = p.id === current.activePack?.id;
      const detail = p.loader ? p.loader + " · Minecraft " + p.minecraft + " · " + p.files + " arquivos de servidor" : "Arquivo ausente ou inválido";
      const row = entryRow(p.name + " · " + p.version, detail);
      if (active) {
        row.append(element("b","Ativo","running"),button("Desativar",()=>switchPack(p,"deactivate"),true));
      } else {
        if (p.loader) row.append(button("Ativar",()=>switchPack(p,"activate"),true));
        row.append(button("Arquivar",()=>switchPack(p,"archive")));
      }
      results.append(row);
    }
  }
  function install(type,v) {
    const pack = type === "modpack";
    const mod = type === "mod";
    const action = pack ? "Adicionar à biblioteca" : mod ? "Instalar o mod e as dependências obrigatórias" : "Instalar no servidor";
    if (!confirm(action + " · " + v.name + "? Use apenas projetos de confiança.")) return;
    run(mod ? "Resolvendo dependências e verificando os JARs…" : "Baixando e verificando o arquivo…",async call => {
      const result = await call("modrinth",{kind:type,version:v.id});
      if (mod) {
        const summary = [];
        if (result.installed.length) summary.push("Instalados agora · " + result.installed.join(", "));
        if (result.reused.length) summary.push("Já instalados · " + result.reused.join(", "));
        note.textContent = summary.join(". ");
        return;
      }
      if (pack) await library(call);
      note.textContent = pack ? "Pacote adicionado. Ative o perfil para usá-lo." : "Instalado · " + v.name + ". Confira em Plugins e mods.";
    },true);
  }
  function versions(hit,type) {
    run("Consultando versões…",async call => {
      const data = await call("modrinth?" + new URLSearchParams({kind:type,project:hit.id}));
      const back = button("← Resultados",()=>search(offset));
      results.replaceChildren(back,element("h3",hit.title));
      pages.hidden = true;
      if (!data.versions.length) {
        note.textContent = "Nenhuma versão compatível dentro do limite de tamanho.";
        return;
      }
      const select = element("select","");
      select.setAttribute("aria-label","Versão do projeto");
      for (const v of data.versions) {
        select.add(new Option(v.number + " · " + v.type + " · " + v.loaders.join(", ") + " · " + v.games.join(", "),v.id));
      }
      const details = element("div","");
      select.onchange = () => {
        note.textContent = "";
        const v = data.versions[select.selectedIndex];
        details.replaceChildren(element("p",v.name + " · " + (v.size/1048576).toLocaleString("pt-BR",{maximumFractionDigits:2}) + " MiB","hint"));
        const pack = type === "modpack";
        if (v.required.length && !pack) {
          const deps = element("p",type === "mod" ? "Dependências obrigatórias incluídas automaticamente · " : "Instale também as dependências obrigatórias · ","hint");
          for (const id of v.required) deps.append(id ? projectLink(id,id,"mod") : "Veja o projeto", " ");
          details.append(deps);
        }
        if (pack || current.minecraftVersion !== "LATEST") {
          details.append(button(pack ? "Adicionar à biblioteca" : "Instalar JAR",()=>install(type,v),!pack));
        }
        update();
      };
      results.append(select,details);
      select.onchange();
    });
  }
  function search(start = 0) {
    run("Buscando no Modrinth…",async call => {
      view(false);
      const type = kind.value;
      if (!start) query = form.elements.q.value.trim();
      const data = await call("modrinth?" + new URLSearchParams({kind:type,q:query,offset:start}));
      offset = start;
      limit = data.limit;
      total = data.total;
      if (!data.hits.length) note.textContent = "Nenhum projeto encontrado para esses filtros.";
      for (const hit of data.hits) {
        const row = element("div","","row entry");
        const info = element("div","","name");
        info.append(projectLink(hit.id,hit.title,type),
          element("span",hit.author + " · " + hit.downloads.toLocaleString("pt-BR") + " downloads","hint"),
          element("p",hit.description));
        row.append(info,button("Versões",()=>versions(hit,type)));
        results.append(row);
      }
      pages.hidden = total <= limit;
      byId("projectCount").textContent = (offset+1) + "–" + (offset+data.hits.length) + " de " + total.toLocaleString("pt-BR");
    });
  }

  function open(packs) {
    session = {base:"/servers/" + current.id + "/"};
    pending = writing = false;
    byId("catalogTitle").textContent = current.serverName;
    form.reset();
    kind.replaceChildren();
    if (current.serverType === "PAPER") kind.add(new Option("Plugins","plugin"));
    if (["FABRIC","FORGE","NEOFORGE"].includes(current.serverType)) kind.add(new Option("Mods","mod"));
    kind.add(new Option("Modpacks","modpack"));
    dialog.showModal();
    if (packs) byId("library").onclick();
    else search();
  }
  byId("openCatalog").onclick = () => open(false);
  byId("openPacks").onclick = () => open(true);
  byId("closeCatalog").onclick = close;
  byId("browse").onclick = () => search();
  byId("library").onclick = () => run("Lendo biblioteca…",library);
  byId("previousProjects").onclick = () => search(Math.max(0,offset-limit));
  byId("nextProjects").onclick = () => search(offset+limit);
  dialog.oncancel = event => {event.preventDefault(); if (!writing) close();};
  kind.onchange = () => search();
  form.onsubmit = event => {event.preventDefault(); search();};
  upload.onsubmit = event => {
    event.preventDefault();
    const file = upload.querySelector("input").files[0];
    if (!file || !file.name.toLowerCase().endsWith(".mrpack") || file.size>256*1048576) {
      note.textContent = "Escolha um .mrpack de até 256 MiB.";
      return;
    }
    run("Validando pacote…",async call => {
      await call("modpacks",file);
      upload.reset();
      await library(call);
      note.textContent = "Pacote importado.";
    },true);
  };
  return {close,update};
})();
