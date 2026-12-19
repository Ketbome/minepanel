"use strict";

const monitor = (() => {
  const panel = byId("live"), range = byId("historyRange");
  const stateLabel = byId("liveState"), alert = byId("overload");
  const note = byId("historyNote"), reading = byId("reading");
  const number = new Intl.NumberFormat("pt-BR",{maximumFractionDigits:1});
  const clock = new Intl.DateTimeFormat("pt-BR",{hour:"2-digit",minute:"2-digit",second:"2-digit"});
  const time = at => clock.format(at*1000);
  const charts = [
    ["tps", "TPS", "", 20, 18, "#83e6c0", "TPS baixo"],
    ["mspt", "MSPT", " ms", 60, 50, "#ffc280", "Tempo por tick alto"],
    ["cpu", "CPU", "%", 100, 100, "#75caff", "CPU alta"],
    ["memory", "Memória", "%", 100, 90, "#c4a7ff", "Memória alta"]
  ].map(([key,label,unit,scale,limit,color,warning]) => {
    const card = document.createElement("figure");
    const title = element("figcaption",label);
    const value = element("b","—");
    const canvas = document.createElement("canvas");
    canvas.setAttribute("role","img");
    card.style.setProperty("--line",color);
    title.append(value);
    card.append(title,canvas);
    byId("charts").append(card);
    return {key,label,unit,scale,limit,color,warning,card,value,canvas};
  });

  let source, selected, running, loaded, failed, offset = 0;
  let points = [], visible = [], end = 0;
  const format = (chart,n) => Number.isFinite(n) ? number.format(n)+chart.unit : "—";

  function plot(chart) {
    const {canvas,key,color,limit} = chart;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width*ratio);
    canvas.height = Math.round(height*ratio);
    const ctx = canvas.getContext("2d");
    ctx.scale(ratio,ratio);
    const values = visible.map(p=>p[key]).filter(Number.isFinite);
    const max = Math.max(chart.scale, Math.ceil(Math.max(...values)/10)*10);
    const y = n => height-5 - (height-13)*n/max;
    const left = Math.min(40,width*0.30);
    const x = at => width-4 - (width-left-4)*(end-at)/Number(range.value);
    const min = Math.min(...values), peak = Math.max(...values);
    canvas.setAttribute("aria-label",chart.label + (values.length
      ? " de " + format(chart,min) + " a " + format(chart,peak) : " sem leituras no período"));
    ctx.font = "11px system-ui";
    ctx.fillStyle = "#b5c7e4";
    if (!values.length) {
      ctx.fillText("Sem leituras",4,height/2+4);
      return;
    }
    ctx.fillText(format(chart,limit),0,y(limit)+4,left-4);
    ctx.setLineDash([3,4]);
    ctx.strokeStyle = "#697d9f";
    ctx.beginPath();
    ctx.moveTo(left,y(limit));
    ctx.lineTo(width,y(limit));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = "round";
    ctx.beginPath();
    let previous;
    for (const point of visible) {
      const n = point[key];
      if (!Number.isFinite(n)) { previous = null; continue; }
      if (!previous || point.at-previous.at > 40) {
        ctx.moveTo(x(point.at),y(n));
        ctx.fillRect(x(point.at)-1,y(n)-1,2,2);
      } else ctx.lineTo(x(point.at),y(n));
      previous = point;
    }
    ctx.stroke();
    if (previous) {
      ctx.beginPath();
      ctx.arc(x(previous.at),y(previous[key]),3,0,2*Math.PI);
      ctx.fill();
    }
  }

  function draw() {
    if (panel.hidden || document.hidden) return;
    end = Math.floor(Date.now()/1000) + offset;
    const start = end - Number(range.value);
    visible = points.filter(p=>p.at>=start && p.at<=end);
    byId("fromTime").textContent = time(start);
    byId("toTime").textContent = time(end);
    reading.textContent = "";
    for (const chart of charts) plot(chart);
    note.textContent = failed ? "Histórico indisponível. Tente novamente ao trocar o período."
      : current?.edition === "BEDROCK" ? "O Bedrock fornece CPU e memória. TPS e MSPT estão indisponíveis."
      : running && !visible.length ? "Coletando o histórico a cada 15 segundos…"
      : !running && !visible.length ? "Nenhuma leitura neste período." : "";
  }

  function inspect(event) {
    const box = event.currentTarget.getBoundingClientRect();
    const left = Math.min(40,box.width*0.30);
    const at = end - Number(range.value)*(box.right-4-event.clientX)/(box.width-left-4);
    const point = visible.reduce((p,q)=>!p || Math.abs(q.at-at)<Math.abs(p.at-at) ? q : p,null);
    reading.textContent = point && Math.abs(point.at-at) <= Math.max(10,Number(range.value)/box.width)
      ? [time(point.at), ...charts.map(c=>c.label+" "+format(c,point[c.key]))].join(" · ") : "";
  }

  for (const {canvas} of charts) {
    canvas.onpointermove = inspect;
    canvas.onpointerleave = () => { reading.textContent = ""; };
  }

  async function load() {
    const server = selected;
    loaded = true;
    try {
      const history = await request("/servers/"+server.id+"/metrics/history");
      if (server !== selected || !loaded) return;
      offset = history.now - Math.floor(Date.now()/1000);
      points = history.points.concat(points.filter(p=>p.at>(history.points.at(-1)?.at ?? 0)));
      failed = false;
    } catch {
      if (server !== selected || !loaded) return;
      failed = true;
    }
    panel.hidden = !running && !points.length && !failed;
    draw();
  }

  function display(stats, live = false) {
    const sample = stats?.sample;
    const values = {...sample, cpu:parseFloat(stats?.cpu), memory:parseFloat(stats?.memoryPercent)};
    const warnings = [];
    for (const chart of charts) {
      chart.value.textContent = format(chart,values[chart.key]);
      const over = stats?.alerts?.includes(chart.key) ?? false;
      chart.card.classList.toggle("over",over);
      if (over) warnings.push(chart.warning);
    }
    const message = warnings.length ? "Sobrecarga · " + warnings.join(" · ") : "";
    if (alert.textContent !== message) alert.textContent = message;
    stateLabel.dataset.live = String(live);
    stateLabel.textContent = live ? "● Ao vivo" : stats ? "Leitura periódica" : running ? "Conectando…" : "Histórico";
    byId("io").textContent = stats ? "RAM " + stats.memory + " · Rede ↓ / ↑ " + stats.network
      + " · Disco L / E " + stats.block + " · PIDs " + stats.pids : "";
    if (sample && sample.at > (points.at(-1)?.at ?? 0)) {
      points.push(sample);
      while (points[0].at < sample.at-86400) points.shift();
      offset = Math.max(offset, sample.at-Math.floor(Date.now()/1000));
      draw();
    } else if (!sample && running && Date.now()/1000+offset-end >= 15) {
      draw();
    }
  }

  function disconnect() {
    source?.close();
    source = null;
    display(null);
  }

  function close() {
    selected = null;
    running = loaded = failed = false;
    points = visible = [];
    offset = 0;
    panel.hidden = true;
    disconnect();
  }

  function update(state) {
    if (!current) return close();
    if (document.hidden) {
      loaded = false;
      return disconnect();
    }
    selected = current;
    const wasRunning = running;
    running = state === "running";
    if (!loaded) load();
    if (running !== wasRunning) {
      panel.hidden = !running && !points.length && !failed;
      disconnect();
      draw();
    }
    if (!running || source || !window.EventSource) return;
    const stream = source = new EventSource("/servers/"+current.id+"/metrics");
    stream.onmessage = event => {
      if (source === stream) display(JSON.parse(event.data),true);
    };
    stream.onerror = () => {
      if (source !== stream) return;
      disconnect();
      stateLabel.textContent = "Reconectando…";
    };
  }

  range.onchange = () => failed ? load() : draw();
  new ResizeObserver(draw).observe(byId("charts"));
  window.addEventListener("pagehide", close);
  return {update, close, connected: () => !!source, snapshot: display};
})();
