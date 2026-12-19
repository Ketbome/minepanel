"use strict";

const byId = id => document.getElementById(id);
const isStopped = state => ["missing","created","exited"].includes(state);
const form = byId("access");
let setup = false;

function element(tag, text, css = "") {
  const node = document.createElement(tag);
  node.className = css;
  node.textContent = text;
  return node;
}

function entryRow(title, detail) {
  const box = element("div", "", "row entry");
  const name = element("div", "", "name");
  name.append(title, element("span", detail, "hint"));
  box.append(name);
  return box;
}

function downloadBlob(data, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(data);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function report(error) {
  byId("error").hidden = !error;
  byId("error").textContent = error?.message || "";
}

async function api(path, data) {
  const response = await fetch(path, data instanceof Blob ? {method:"PUT",body:data} : data === undefined ? {} : {
    method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(data)
  });
  if (response.ok && response.headers.get("content-disposition") === "attachment") return response.blob();
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(result?.message || "Não foi possível concluir a solicitação.");
    error.status = response.status;
    throw error;
  }
  return result;
}

function closeServer() {
  cancelPoll();
  storage.close();
  maintenance.close();
  game.close();
  discover.close();
  monitor.close();
  current = null;
}

function showLogin(initial) {
  byId("security").close();
  closeServer();
  status = {};
  document.querySelector("main").classList.remove("open");
  byId("console").hidden = true;
  byId("logs").textContent = "";
  byId("output").textContent = "";
  byId("command").reset();
  create.hidden = true;
  setup = initial;
  form.reset();
  byId("servers").replaceChildren();
  byId("panel").hidden = true;
  byId("title").textContent = setup ? "Criar administrador" : "Entrar no painel";
  byId("description").textContent = setup
    ? "Escolha um usuário sem @ e uma senha com pelo menos 15 caracteres. Consulte data/setup-code.txt para obter o código de instalação, válido por 15 minutos."
    : "Use sua conta local para acessar os servidores.";
  byId("identity").textContent = setup ? "Usuário" : "Usuário ou e-mail";
  byId("email").hidden = !setup;
  form.elements.email.required = setup;
  form.elements.email.disabled = !setup;
  form.elements.username.maxLength = setup ? 64 : 254;
  form.elements.password.autocomplete = setup ? "new-password" : "current-password";
  form.elements.password.minLength = setup ? 15 : 1;
  byId("installCode").hidden = form.elements.setupCode.disabled = !setup;
  byId("loginCode").hidden = form.elements.code.disabled = true;
  byId("submit").textContent = setup ? "Criar conta e entrar" : "Entrar";
  form.hidden = false;
}

const create = byId("create");
const fields = create.elements;
let current, admin, timer, refreshing, busy = false, generation = 0;
let permissions = {};
let status = {};

async function request(path, data) {
  try {
    return await api(path, data);
  } catch (error) {
    if (error.status !== 401) throw error;
    try {
      refreshing ??= api("/auth/refresh", {}).finally(() => { refreshing = null; });
      await refreshing;
      return await api(path, data);
    } catch (retryError) {
      if (retryError.status === 401) showLogin(false);
      throw retryError;
    }
  }
}

function describe(info) {
  if (!info) return "Sem conexão";
  if (info.state === "running") {
    return ({healthy:"Online",unhealthy:"Falha de saúde",starting:"Inicializando"})[info.health] || "Em execução";
  }
  return ({missing:"Novo",created:"Criado",exited:"Parado",restarting:"Reiniciando",paused:"Pausado",dead:"Falha"})[info.state] || info.state;
}

function controls() {
  byId("new").disabled = byId("logout").disabled = busy;
  if (!current) return;
  const info = status[current.id];
  const state = info?.state;
  storage.update(state);
  game.update(state);
  monitor.update(state);
  discover.update(state);
  byId("openPacks").hidden = byId("openCatalog").hidden = !admin || current.edition !== "JAVA";
  byId("openVersion").hidden = !permissions.changeServerVersion || !!current.activePack || !!current.installedNeoForge;
  maintenance.update(state);
  byId("openExtensions").hidden = !admin || current.edition === "BEDROCK";
  byId("versionPending").textContent = info?.versionPending ? "O Docker aplicará a configuração no próximo início." : "";
  const first = state === "missing";
  const running = state === "running";
  byId("state").textContent = describe(info);
  byId("state").classList.toggle("running",running);
  byId("approval").hidden = !admin || !first;
  byId("start").disabled = busy || !(first ? byId("eula").checked : ["created","exited"].includes(state));
  byId("restart").disabled = busy || !running;
  byId("stop").disabled = busy || !(running || state === "restarting");
  byId("archive").hidden = !isStopped(state);
  byId("archive").disabled = busy;
  byId("console").hidden = !(permissions.viewLogs || permissions.useConsole) || !state || first;
  byId("command").hidden = !permissions.useConsole || !running;
  byId("command").querySelector("button").disabled = busy;
  for (const button of byId("servers").querySelectorAll("button")) {
    button.disabled = busy;
    button.setAttribute("aria-pressed",button.value === current.id);
    button.querySelector("span").textContent = describe(status[button.value]);
  }
}

function cancelPoll() {
  generation++;
  clearTimeout(timer);
  timer = null;
}

function select(server) {
  closeServer();
  current = server;
  const bedrock = server.edition === "BEDROCK";
  byId("packName").textContent = server.activePack ? "Modpack ativo · " + server.activePack.name + " " + server.activePack.version : "";
  byId("world").textContent = server.serverName;
  const range = bedrock ? " · UDP " + (+server.port + 1) + "–" + (+server.port + server.maxPlayers) : "";
  const address = server.localOnly ? "Host Docker 127.0.0.1:" : server.publicHost ? server.publicHost + ":" : "Porta TCP da VPS · ";
  byId("spec").textContent = (bedrock ? "Bedrock" : "Java · " + server.serverType)
    + (server.installedNeoForge ? " " + server.installedNeoForge + " · CurseForge importado" : "")
    + " · " + server.minecraftVersion + " · " + server.memoryMb + " MiB · " + server.maxPlayers
    + " jogadores · " + address + server.port + range;
  byId("eula").checked = false;
  byId("command").reset();
  for (const id of ["notice","output","logs","metrics"]) byId(id).textContent = "";
  controls();
  poll();
}

function showDetails(info) {
  if (info?.resources) monitor.snapshot(info.resources);
  if (!permissions.viewLogs) return;
  const logs = byId("logs");
  const text = info?.logs == null ? "Registros indisponíveis" : info.logs || "Aguardando registros…";
  if (logs.textContent === text) return;
  const atEnd = logs.scrollHeight - logs.clientHeight - logs.scrollTop < 30;
  logs.textContent = text;
  if (atEnd) logs.scrollTop = logs.scrollHeight;
}

async function poll() {
  timer = null;
  const ticket = generation;
  const engine = byId("engine");
  try {
    // Only request a Docker snapshot if the live stream failed.
    const snapshot = status[current?.id]?.state === "running" && !monitor.connected();
    const path = current ? "/" + current.id + (snapshot ? "" : "?resources=false") : "";
    const states = await request("/servers/all-status" + path);
    if (ticket !== generation) return;
    status = states;
    engine.textContent = "● Docker conectado";
    engine.dataset.ok = "true";
    if (current) showDetails(status[current.id]);
  } catch (error) {
    if (ticket !== generation) return;
    if (error.status === 404 && current) {
      await populate().catch(report);
      return;
    }
    status = {};
    engine.dataset.ok = "false";
    engine.textContent = error.message;
    byId("metrics").textContent = "";
  } finally {
    if (ticket === generation) {
      controls();
      timer = setTimeout(() => { if (!document.hidden) poll(); }, current ? 5000 : 15000);
    }
  }
}

document.addEventListener("visibilitychange", () => {
  monitor.update(status[current?.id]?.state);
  if (!document.hidden && timer) {
    clearTimeout(timer);
    poll();
  }
});

async function populate(preferred) {
  const ticket = generation;
  const servers = await request("/servers");
  if (ticket !== generation) return;
  byId("servers").replaceChildren(...servers.map(server => {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.value = server.id;
    button.append(server.serverName, document.createElement("span"));
    button.onclick = () => select(server);
    row.append(button);
    return row;
  }));
  byId("description").textContent = servers.length ? "Selecione um servidor para acompanhar o estado."
    : permissions.accessAllServers ? "Crie o primeiro servidor Java ou Bedrock. Ele ficará parado até você iniciar."
    : "Sua conta ainda não tem acesso a servidores.";
  byId("workspace").hidden = !servers.length;
  if (servers.length) select(servers.find(s => s.id === preferred) || servers[0]);
  else {
    closeServer();
    poll();
  }
}

async function dashboard() {
  const me = await request("/auth/me");
  admin = me.role === "ADMIN";
  status = {};
  permissions = me.access.permissions;
  byId("controls").hidden = !(permissions.useConsole || permissions.viewLogs || permissions.viewServerFiles || permissions.changeServerVersion);
  byId("new").hidden = !permissions.accessAllServers;
  byId("start").parentElement.hidden = !admin;
  byId("logs").hidden = !permissions.viewLogs;
  byId("openFiles").hidden = !permissions.viewServerFiles;
  for (const id of ["openWorlds","openBackups","openTasks","openPlayers","worldsTab","playersTab","installNow"]) {
    byId(id).hidden = !admin;
  }
  await populate();
  form.reset();
  form.hidden = true;
  document.querySelector("main").classList.add("open");
  byId("title").textContent = "Servidores de " + me.username;
  byId("panel").hidden = false;
}

function configHelp() {
  const bed = fields.edition.value === "BEDROCK";
  fields.serverType.disabled = bed;
  fields.minecraftVersion.pattern = bed ? "LATEST|[0-9]{1,3}([.][0-9]{1,3}){2,3}" : "LATEST|[0-9]{1,3}([.][0-9]{1,3}){1,2}";
  if (bed) {
    fields.serverType.value = "VANILLA";
  }
  fields.port.max = bed ? 65535 - Number(fields.maxPlayers.value) : 65535;
  byId("help").textContent = bed
    ? "Bedrock requer LATEST ou uma versão a partir de 1.26.50 e reserva uma porta UDP por jogador."
    : "Use LATEST ou uma versão como 1.21.4. O limite do contêiner inclui 1 GiB adicional para a JVM.";
}
fields.edition.onchange = () => {
  fields.minecraftVersion.value = "LATEST";
  fields.port.value = fields.edition.value === "JAVA" ? 25565 : 19132;
  configHelp();
};
fields.maxPlayers.oninput = configHelp;
fields.serverName.oninput = () => {
  if (!fields.id.dataset.edited) fields.id.value = fields.serverName.value.normalize("NFD")
    .replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,40).replace(/^-|-$/g,"");
};
fields.id.oninput = () => { fields.id.dataset.edited = "yes"; };
byId("new").onclick = () => {
  create.reset();
  delete fields.id.dataset.edited;
  byId("createError").hidden = true;
  create.hidden = false;
  configHelp();
  fields.serverName.focus();
};
byId("cancel").onclick = () => { create.hidden = true; };
create.onsubmit = async event => {
  event.preventDefault();
  const btn = create.querySelector("button");
  btn.disabled = true;
  const data = Object.fromEntries(new FormData(create));
  data.serverType = fields.serverType.value;
  data.memoryMb = Number(data.memoryMb);
  data.maxPlayers = Number(data.maxPlayers);
  try {
    await request("/servers",data);
    create.hidden = true;
    await populate(data.id);
  } catch (error) {
    byId("createError").textContent = error.message;
    byId("createError").hidden = false;
  } finally { btn.disabled = false; }
};

async function operate(action, data = {}) {
  if (busy || !current) return;
  const server = current;
  busy = true;
  cancelPoll();
  controls();
  const notice = byId("notice");
  notice.textContent = ({start:"Iniciando… O primeiro download pode levar alguns minutos.",stop:"Parando e salvando o mundo…",restart:"Reiniciando…",command:"Enviando…",archive:"Arquivando…"})[action];
  try {
    const result = await request("/servers/" + server.id + "/" + action, data);
    if (current !== server) return;
    if (action === "archive") {
      await populate();
    } else if (action === "command") {
      byId("output").textContent = result.output || "Comando enviado. Confira o console.";
      byId("command").reset();
    } else status[server.id] = result;
    notice.textContent = "";
  } catch (error) { notice.textContent = error.message; }
  finally {
    busy = false;
    controls();
    if (current === server) poll();
  }
}
byId("eula").onchange = controls;
byId("start").onclick = () => operate("start",{acceptEula:byId("eula").checked});
byId("stop").onclick = () => operate("stop");
byId("restart").onclick = () => operate("restart");
byId("archive").onclick = () => {
  if (confirm("Arquivar " + current.serverName + "? O contêiner parado será removido. A configuração e o mundo ficarão guardados no disco.")) {
    operate("archive",{confirm:current.id});
  }
};
byId("command").onsubmit = event => {
  event.preventDefault();
  operate("command",{command:byId("command").elements.line.value});
};

async function start() {
  const {requiresSetup} = await api("/auth/setup-status");
  if (requiresSetup) return showLogin(true);
  await dashboard();
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  byId("submit").disabled = true;
  report(null);
  try {
    await api(setup ? "/auth/setup-admin" : "/auth/login", Object.fromEntries(new FormData(form)));
    form.reset();
    await dashboard();
  } catch (error) {
    if (!setup && error.status === 401) {
      byId("loginCode").hidden = form.elements.code.disabled = true;
      form.elements.code.value = "";
    } else if (!setup && (error.status === 428 || !form.elements.code.disabled)) {
      byId("loginCode").hidden = form.elements.code.disabled = false;
      form.elements.code.value = "";
      form.elements.code.focus();
    }
    if (setup && error.status === 409) showLogin(false);
    report(error);
  } finally {
    byId("submit").disabled = false;
  }
});

byId("logout").addEventListener("click", async () => {
  report(null);
  try {
    await api("/auth/logout", {});
    showLogin(false);
  } catch (error) { report(error); }
});

window.addEventListener("DOMContentLoaded", () => start().catch(error => {
  if (error.status !== 401) report(error);
}));
