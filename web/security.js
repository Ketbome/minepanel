"use strict";

(() => {
  const dialog = byId("security");
  const settings = byId("settings");
  const fields = settings.elements;
  const message = byId("securityMessage");
  const factor = byId("factor");
  const save = byId("saveSettings");
  let enabled, action;

  function clear() {
    settings.reset();
    byId("qr").removeAttribute("src");
    byId("manual").textContent = message.textContent = "";
    settings.hidden = byId("pair").hidden = byId("choices").hidden = true;
  }
  dialog.onclose = clear;
  byId("closeSecurity").onclick = () => dialog.close();
  byId("openSecurity").onclick = async () => {
    clear();
    dialog.showModal();
    message.textContent = "Carregando…";
    try {
      ({enabled} = await request("/auth/security"));
      if (!dialog.open) return;
      message.textContent = enabled ? "Verificação em duas etapas ativa." : "Verificação em duas etapas desativada.";
      factor.textContent = enabled ? "Desativar verificação" : "Ativar verificação";
      byId("choices").hidden = false;
    } catch (error) { message.textContent = error.message; }
  };

  async function edit(kind) {
    clear();
    action = kind;
    save.textContent = {enable:"Confirmar ativação", disable:"Confirmar desativação", password:"Alterar senha"}[kind];
    fields.newPassword.disabled = byId("newPassword").hidden = kind !== "password";
    fields.code.disabled = byId("verifyCode").hidden = !enabled && kind !== "enable";
    if (kind === "enable") {
      message.textContent = "Gerando código…";
      try {
        const data = await request("/auth/security/enroll", {});
        if (!dialog.open) return;
        byId("qr").src = "data:image/png;base64," + data.qr;
        byId("manual").textContent = data.secret;
        byId("pair").hidden = false;
      } catch (error) { message.textContent = error.message; return; }
    }
    message.textContent = "A confirmação encerra as outras sessões da conta.";
    settings.hidden = false;
    fields.password.focus();
  }
  factor.onclick = () => edit(enabled ? "disable" : "enable");
  byId("editPassword").onclick = () => edit("password");
  settings.onsubmit = async event => {
    event.preventDefault();
    save.disabled = true;
    try {
      const result = await request("/auth/security", {action, ...Object.fromEntries(new FormData(settings))});
      if (!dialog.open) return;
      clear();
      message.textContent = result.recovery
        ? "Verificação ativada. Guarde este código de recuperação em local seguro. Ele só aparece agora e desativa a verificação ao ser usado. " + result.recovery
        : action === "disable" ? "Verificação desativada." : "Senha alterada.";
    } catch (error) {
      message.textContent = error.message;
      fields.code.value = "";
    } finally { save.disabled = false; }
  };
})();
