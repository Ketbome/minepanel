"use strict";

const maintenance = (() => {
  const dialog = byId("maintenance");
  const list = byId("maintenanceList");
  const message = byId("maintenanceMessage");
  const restore = byId("restoreForm");
  const task = byId("taskForm");
  const fields = task.elements;
  const select = byId("backupWorld");
  const labels = {backup:"Backup",start:"Iniciar",stop:"Parar",restart:"Reiniciar",command:"Comando",announce:"Anúncio"};
  let session, tasks, pending, backupId, taskId, timer;

  function close() {
    clearTimeout(timer);
    session = null;
    dialog.close();
    list.replaceChildren();
    select.replaceChildren();
  }

  function update(state = status[current?.id]?.state) {
    if (!dialog.open) return;
    const stopped = isStopped(state);
    byId("backupHint").textContent = !stopped
      ? "Pare o servidor e verifique o Docker para criar ou restaurar uma cópia manual."
      : select.options.length ? "Cópias locais do mundo e suas dimensões. Agende backups automáticos na aba Tarefas."
      : "Nenhum mundo gerado. Importe um mapa, inicie o jogo ou restaure uma cópia.";
    for (const el of dialog.querySelectorAll("button, input, select")) {
      el.disabled = pending || (el.hasAttribute("data-offline") && !stopped)
        || (el.id === "createBackup" && !select.value);
    }
    fields.keep.disabled = pending || fields.kind.value !== "backup";
  }

  async function call(path, data) {
    const active = session;
    const value = await request(active.base + path, data);
    if (session !== active) throw new Error("O servidor selecionado mudou.");
    return value;
  }

  function scheduleRefresh() {
    clearTimeout(timer);
    if (session && tasks) timer = setTimeout(async () => {
      if (!task.hidden || pending) return scheduleRefresh();
      const active = session;
      try {
        const data = await call("/schedules");
        if (tasks && task.hidden && !pending) render(data);
      } catch (error) {
        if (session === active) message.textContent = error.message;
      } finally {
        if (session === active) scheduleRefresh();
      }
    },5000);
  }

  async function run(work, progress = "Carregando…") {
    if (pending || !session) return;
    const active = session;
    pending = true;
    clearTimeout(timer);
    message.textContent = progress;
    update();
    try {
      const result = await work();
      if (session === active) message.textContent = result || "";
    } catch (error) {
      if (session === active) message.textContent = error.message;
    } finally {
      if (session === active) {
        pending = false;
        update();
        scheduleRefresh();
      }
    }
  }

  function button(title, action, offline = false) {
    const btn = element("button",title,"secondary");
    btn.onclick = action;
    if (offline) btn.dataset.offline = "";
    return btn;
  }

  const date = ms => new Date(ms).toLocaleString("pt-BR");

  function backupRow(b) {
    const source = b.taskId ? "Tarefa " + b.taskId : "Manual";
    const box = entryRow(b.world + " · " + date(b.createdAt),source + " · " + Math.ceil(b.size / 1024).toLocaleString("pt-BR") + " KiB");
    box.append(button("Baixar", () => run(async () => {
      const blob = await call("/backups/zip?id=" + encodeURIComponent(b.id));
      downloadBlob(blob, b.world + "-" + b.createdAt + (current.edition === "BEDROCK" ? ".mcworld" : ".zip"));
    },"Verificando integridade…")));
    box.append(button("Restaurar", () => {
      backupId = b.id;
      restore.reset();
      byId("restoreTitle").textContent = b.world + " · " + date(b.createdAt);
      restore.elements.destination.value = b.world.slice(0,40) + "-copia";
      restore.hidden = false;
      restore.elements.destination.select();
    },true));
    box.append(button("Arquivar", () => {
      if (confirm("Mover o backup de " + b.world + " de " + date(b.createdAt) + " para a pasta de arquivados?")) {
        change({action:"archive",id:b.id,confirm:b.id},"Backup arquivado.");
      }
    }));
    return box;
  }

  function taskRow(t) {
    const when = t.running ? "Em execução" : t.enabled ? date(t.at * 1000)
      : t.lastAt && !t.minutes && !t.cron ? "Encerrada" : "Pausada";
    const cadence = t.cron ? t.cron + " · " + t.timezone : t.minutes ? "A cada " + t.minutes + " min" : "Uma vez";
    const policy = t.kind !== "backup" ? "" : (t.stopForBackup ? " · Parada autorizada" : " · Somente parado")
      + (t.keep ? " · Manter " + t.keep : " · Guardar todas");
    const title = labels[t.kind] + (t.name ? " · " + t.name : "");
    const imported = t.previouslyEnabled == null ? "" : t.previouslyEnabled ? " · Ativa na origem" : " · Pausada na origem";
    const box = entryRow("#" + t.id + " · " + title + " · " + when,cadence + policy + imported);
    if (t.lastAt && t.message) {
      const css = t.result === "ok" ? "hint running" : "hint warning";
      box.firstChild.append(element("span", date(t.lastAt * 1000) + " · " + t.message, css));
    }
    if (!t.running) {
      if (t.enabled || t.cron || t.minutes || t.at * 1000 > Date.now()) {
        box.append(button(t.enabled ? "Pausar" : "Retomar", () => {
          if (!t.enabled && imported && !confirm("Ativar " + title + "?\n" + cadence + "\n" + (t.payload || ""))) return;
          change({action:"toggle",id:t.id,enabled:!t.enabled},"Agenda atualizada.");
        }));
      }
      if (!t.cron && !["command","announce"].includes(t.kind)) box.append(button("Editar", () => edit(t)));
      box.append(button("Excluir", () => {
        if (confirm("Excluir a tarefa " + t.id + "? Os backups já salvos continuam no disco.")) {
          change({action:"delete",id:t.id},"Tarefa excluída.");
        }
      }));
    }
    return box;
  }

  function render(data) {
    list.replaceChildren(...data.map(tasks ? taskRow : backupRow));
    if (!data.length) list.textContent = tasks ? "Nenhuma tarefa agendada." : "Nenhum backup salvo.";
  }

  async function load() {
    if (tasks) return render(await call("/schedules"));
    const worlds = await call("/worlds");
    select.replaceChildren(...worlds.worlds.map(name => new Option(name,name)));
    if (worlds.worlds.includes(worlds.active)) select.value = worlds.active;
    render(await call("/backups"));
  }

  function show(showTasks) {
    tasks = showTasks;
    task.hidden = restore.hidden = true;
    byId("backupPanel").hidden = tasks;
    byId("taskPanel").hidden = !tasks;
    byId("backupTab").setAttribute("aria-pressed",!tasks);
    byId("taskTab").setAttribute("aria-pressed",tasks);
    byId("maintenanceHeading").textContent = tasks ? "Tarefas e última execução" : "Backups disponíveis";
    list.replaceChildren();
    run(load);
  }

  function open(showTasks) {
    session = {base:"/servers/" + current.id};
    pending = false;
    byId("maintenanceTitle").textContent = current.serverName;
    dialog.showModal();
    show(showTasks);
  }

  function change(data, success) {
    run(async () => {
      await call(tasks ? "/schedules" : "/backups",data);
      task.hidden = restore.hidden = true;
      await load();
      return success;
    },tasks ? "Atualizando agenda…" : "Processando backup…");
  }

  function options() {
    const backup = fields.kind.value === "backup";
    byId("backupOptions").hidden = byId("keepField").hidden = !backup;
    byId("powerHint").hidden = backup;
    byId("powerHint").textContent = fields.kind.value === "start"
      ? "Iniciar exige que o servidor já tenha sido provisionado com a EULA aceita."
      : "Esta ação desconecta os jogadores.";
    update();
  }

  function edit(item) {
    task.reset();
    taskId = item?.id;
    fields.kind.value = item?.kind || "backup";
    const at = new Date(item?.at * 1000 > Date.now() ? item.at * 1000 : Date.now() + 60000);
    fields.at.value = new Date(at.getTime() - at.getTimezoneOffset() * 60000).toISOString().slice(0,19);
    fields.minutes.value = item?.minutes ?? 1440;
    fields.keep.value = item?.kind === "backup" ? item.keep : 7;
    fields.stopForBackup.checked = !!item?.stopForBackup;
    task.hidden = false;
    options();
    fields.kind.focus();
  }

  task.onsubmit = event => {
    event.preventDefault();
    const at = Math.floor(new Date(fields.at.value).getTime()/1000);
    if (at <= Date.now()/1000) {
      message.textContent = "Escolha um horário futuro.";
      return;
    }
    const backup = fields.kind.value === "backup";
    change({action:"save",id:taskId,kind:fields.kind.value,at,minutes:Number(fields.minutes.value),
      keep:backup ? Number(fields.keep.value) : 0,stopForBackup:backup && fields.stopForBackup.checked},"Tarefa ativada.");
  };
  restore.onsubmit = event => {
    event.preventDefault();
    const name = restore.elements.destination.value.trim();
    change({action:"restore",id:backupId,name,select:restore.elements.useWorld.checked},"Mundo restaurado como " + name + ".");
  };
  fields.kind.onchange = options;
  byId("newTask").onclick = () => edit();
  byId("cancelTask").onclick = () => { task.hidden = true; };
  byId("cancelRestore").onclick = () => { restore.hidden = true; };
  byId("createBackup").onclick = () => change({action:"create",world:select.value},"Backup salvo.");
  byId("openBackups").onclick = () => open(false);
  byId("openTasks").onclick = () => open(true);
  byId("backupTab").onclick = () => show(false);
  byId("taskTab").onclick = () => show(true);
  byId("refreshMaintenance").onclick = () => run(load);
  byId("closeMaintenance").onclick = close;
  dialog.oncancel = event => { event.preventDefault(); if (!pending) close(); };
  return {close,update};
})();
