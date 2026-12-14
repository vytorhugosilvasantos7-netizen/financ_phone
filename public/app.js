"use strict";

const $ = (selector) => document.querySelector(selector);
const config = window.FINANCERTO_CONFIG;
const sessionKey = "meu-bolso-session";
const categories = {
  food: ["Alimentação", "♧"], transport: ["Transporte", "↗"], home: ["Casa", "⌂"],
  health: ["Saúde", "✚"], leisure: ["Lazer", "✦"], bills: ["Contas", "≡"], other: ["Outros", "•"],
};
const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const dateFormatter = new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeZone: "UTC" });
const localDate = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

let session = null;
let db;
let signingUp = false;
let syncPromise = null;
let syncAgain = false;
let syncHealthy = false;
let refreshPromise = null;
let editingId = null;
let pushRegistration = null;

function status(element, message, kind = "") {
  element.textContent = message;
  element.classList.toggle("error", kind === "error");
  element.classList.toggle("success", kind === "success");
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("meu-bolso", 2);
    request.onupgradeneeded = (event) => {
      if (event.oldVersion < 1) request.result.createObjectStore("expenses", { keyPath: "id" });
      if (event.oldVersion < 2) {
        request.result.createObjectStore("settings", { keyPath: "user_id" });
        const cursor = request.transaction.objectStore("expenses").openCursor();
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (!item) return;
          item.update({ ...item.value, kind: item.value.kind || "expense", deleted: Boolean(item.value.deleted), updated_at: item.value.updated_at || item.value.created_at });
          item.continue();
        };
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Feche as outras abas do Meu Bolso e tente novamente."));
  });
}

function getSettings(userId) {
  return new Promise((resolve, reject) => {
    const request = db.transaction("settings", "readonly").objectStore("settings").get(userId);
    request.onsuccess = () => resolve(request.result || { user_id: userId, data: { categories: [], budgets: {} }, updated_at: null, pending: false });
    request.onerror = () => reject(request.error);
  });
}

function writeSettings(settings) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("settings", "readwrite");
    transaction.objectStore("settings").put(settings);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error("A gravação local foi interrompida."));
  });
}

function deleteSettings(userId) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("settings", "readwrite");
    transaction.objectStore("settings").delete(userId);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error("A exclusão local foi interrompida."));
  });
}

function mergeRemote(storeName, records, sentVersions = {}) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");
    const store = transaction.objectStore(storeName);
    for (const record of records) {
      const key = storeName === "settings" ? record.user_id : record.id;
      const request = store.get(key);
      request.onsuccess = () => {
        const current = request.result;
        if (current?.pending && current.updated_at !== sentVersions[key]) return;
        if (current && !current.pending && Date.parse(current.updated_at) > Date.parse(record.updated_at)) return;
        store.put({ ...record, pending: false });
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error("A atualização local foi interrompida."));
  });
}

function nextVersion(previous) {
  return new Date(Math.max(Date.now(), previous ? Date.parse(previous) + 1 : 0)).toISOString();
}

function categoryName(id) {
  return categories[id]?.[0] || (id.startsWith("custom:") ? id.slice(7) : id);
}

function updateCategorySelects(settings) {
  const options = [...Object.entries(categories).map(([id, value]) => [id, value[0]]),
    ...settings.data.categories.map((name) => [`custom:${name}`, name])];
  for (const [select, includeGeneral] of [[$("#category"), false], [$("#budget-category"), true]]) {
    const previous = select.value;
    select.replaceChildren();
    if (includeGeneral) select.add(new Option("Limite geral", "total"));
    options.forEach(([id, label]) => select.add(new Option(label, id)));
    if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  }
}

function allExpenses() {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("expenses", "readonly");
    const request = transaction.objectStore("expenses").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function writeExpenses(puts, deletes = []) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("expenses", "readwrite");
    const store = transaction.objectStore("expenses");
    puts.forEach((item) => store.put(item));
    deletes.forEach((id) => store.delete(id));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error("A gravação local foi interrompida."));
  });
}

function saveSession(data) {
  if (!data.access_token || !data.refresh_token || !data.user?.id || !Number.isFinite(data.expires_in)) {
    throw new Error("A resposta de autenticação está incompleta.");
  }
  const next = {
    access_token: data.access_token, refresh_token: data.refresh_token,
    user: { id: data.user.id, email: data.user.email },
    expires_at: Date.now() + data.expires_in * 1000,
  };
  localStorage.setItem(sessionKey, JSON.stringify(next));
  session = next;
}

async function request(path, options = {}) {
  const response = await fetch(`${config.supabaseUrl.replace(/\/$/, "")}${path}`, {
    ...options,
    headers: { apikey: config.publishableKey, ...options.headers },
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { throw new Error(`Resposta inesperada do servidor (${response.status}).`); }
  }
  if (!response.ok) {
    throw new Error(data?.msg || data?.message || data?.error_description || data?.error || `Erro do servidor (${response.status}).`);
  }
  return data;
}

async function accessToken() {
  if (!session) throw new Error("Entre na sua conta para sincronizar.");
  if (session.expires_at > Date.now() + 60000) return session.access_token;
  if (!refreshPromise) {
    refreshPromise = (async () => {
      const data = await request("/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      });
      saveSession(data);
      return session.access_token;
    })().finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

async function authenticated(path, options = {}) {
  const token = await accessToken();
  return request(path, { ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` } });
}

function vapidBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

async function disablePush() {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration("./");
  if (!registration || !("pushManager" in registration)) return;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return;
  await authenticated(`/rest/v1/mobile_push_subscriptions?endpoint=eq.${encodeURIComponent(subscription.endpoint)}`, { method: "DELETE" });
  if (!await subscription.unsubscribe()) throw new Error("O iPhone não confirmou a desativação da inscrição.");
}

function setView() {
  $("#auth-view").hidden = Boolean(session);
  $("#app-view").hidden = !session;
  $("#sign-out").hidden = !session;
}

async function render() {
  if (!session) return;
  const items = (await allExpenses()).filter((item) => item.user_id === session.user.id);
  const settings = await getSettings(session.user.id);
  updateCategorySelects(settings);
  const monthItems = items.filter((item) => !item.deleted && item.occurred_on.startsWith($("#month").value))
    .sort((a, b) => b.occurred_on.localeCompare(a.occurred_on) || b.created_at.localeCompare(a.created_at));
  const pending = items.filter((item) => item.pending).length + (settings.pending ? 1 : 0);
  const expenses = monthItems.filter((item) => item.kind !== "income");
  const income = monthItems.filter((item) => item.kind === "income").reduce((sum, item) => sum + Number(item.amount), 0);
  const total = expenses.reduce((sum, item) => sum + Number(item.amount), 0);
  $("#total").textContent = currency.format(total);
  $("#income-total").textContent = currency.format(income);
  $("#balance-total").textContent = currency.format(income - total);
  $("#count").textContent = expenses.length === 1 ? "1 gasto neste mês" : `${expenses.length} gastos neste mês`;
  $("#empty").hidden = monthItems.length > 0;
  $("#expense-list").replaceChildren(...monthItems.map((item) => {
    const row = document.createElement("article");
    row.className = "expense-item";
    const icon = document.createElement("span");
    icon.className = "category-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = item.kind === "income" ? "↙" : (categories[item.category] || categories.other)[1];
    const copy = document.createElement("div");
    copy.className = "expense-copy";
    const title = document.createElement("strong");
    title.textContent = item.description;
    const details = document.createElement("small");
    details.textContent = `${item.kind === "income" ? "Receita · " : ""}${categoryName(item.category)} · ${dateFormatter.format(new Date(`${item.occurred_on}T00:00:00Z`))}${item.pending ? " · Aguardando envio" : ""}`;
    copy.append(title, details);
    const amount = document.createElement("strong");
    amount.className = "expense-amount";
    amount.textContent = `${item.kind === "income" ? "+ " : "− "}${currency.format(Number(item.amount))}`;
    const actions = document.createElement("div");
    actions.className = "expense-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = "Editar";
    edit.setAttribute("aria-label", `Editar ${item.description}`);
    edit.addEventListener("click", () => openExpense(item));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Excluir";
    remove.setAttribute("aria-label", `Excluir ${item.description}`);
    remove.addEventListener("click", () => void removeExpense(item.id));
    actions.append(edit, remove);
    const trailing = document.createElement("div");
    trailing.className = "expense-trailing";
    trailing.append(amount, actions);
    row.append(icon, copy, trailing);
    return row;
  }));
  const byCategory = {};
  expenses.forEach((item) => { byCategory[item.category] = (byCategory[item.category] || 0) + Number(item.amount); });
  const report = $("#report");
  report.replaceChildren();
  if (!expenses.length) {
    const text = document.createElement("p");
    text.textContent = "Adicione gastos para ver a distribuição.";
    report.append(text);
  } else {
    Object.entries(byCategory).sort((a, b) => b[1] - a[1]).forEach(([category, value]) => {
      const row = document.createElement("div");
      row.className = "report-row";
      const label = document.createElement("div");
      label.className = "report-label";
      const title = document.createElement("span");
      title.textContent = categoryName(category);
      const amount = document.createElement("strong");
      amount.textContent = `${currency.format(value)} · ${Math.round(value / total * 100)}%`;
      label.append(title, amount);
      const meter = document.createElement("meter");
      meter.min = 0; meter.max = total; meter.value = value;
      meter.setAttribute("aria-label", `${categoryName(category)}: ${amount.textContent}`);
      row.append(label, meter);
      report.append(row);
    });
  }
  const budgets = settings.data.budgets[$("#month").value] || {};
  const budgetList = $("#budgets");
  budgetList.replaceChildren();
  Object.entries(budgets).forEach(([category, limit]) => {
    const spent = category === "total" ? total : byCategory[category] || 0;
    const line = document.createElement("p");
    line.className = spent > limit ? "budget-warning" : "";
    line.textContent = `${category === "total" ? "Geral" : categoryName(category)}: ${currency.format(spent)} de ${currency.format(limit)}${spent > limit ? " · Limite ultrapassado" : ""}`;
    budgetList.append(line);
  });
  const tags = $("#custom-categories");
  tags.replaceChildren(...settings.data.categories.map((name) => {
    const tag = document.createElement("span");
    tag.textContent = name;
    return tag;
  }));
  const connection = $("#connection");
  connection.classList.toggle("offline", !navigator.onLine || pending > 0);
  connection.textContent = !navigator.onLine
    ? `Sem internet${pending ? ` · ${pending} ${pending === 1 ? "alteração pendente" : "alterações pendentes"}` : " · seus dados estão neste aparelho"}`
    : pending ? `${pending} ${pending === 1 ? "alteração aguardando sincronização" : "alterações aguardando sincronização"}`
      : syncHealthy ? "Online · gastos sincronizados" : "Online · sincronização não confirmada";
}

async function sync() {
  if (!session) return;
  if (!navigator.onLine) {
    try { await render(); }
    catch (error) { status($("#app-status"), `Não foi possível ler os gastos: ${error.message}`, "error"); }
    return;
  }
  if (syncPromise) { syncAgain = true; return syncPromise; }
  syncPromise = (async () => {
    const userId = session.user.id;
    const items = (await allExpenses()).filter((item) => item.user_id === userId && item.pending);
    let conflict = false;
    for (const item of items) {
      const { pending, ...record } = item;
      const saved = await authenticated("/rest/v1/rpc/save_mobile_transaction", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ p_record: record }),
      });
      if (!saved?.id || !saved.updated_at) throw new Error("Resposta de sincronização inválida.");
      if (Date.parse(saved.updated_at) > Date.parse(item.updated_at)) conflict = true;
      await mergeRemote("expenses", [saved], { [item.id]: item.updated_at });
      await render();
    }
    const settings = await getSettings(userId);
    if (settings.pending) {
      const saved = await authenticated("/rest/v1/rpc/save_mobile_settings", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ p_data: settings.data, p_updated_at: settings.updated_at }),
      });
      if (!saved?.user_id || !saved.updated_at || !saved.data) throw new Error("Resposta de configurações inválida.");
      if (Date.parse(saved.updated_at) > Date.parse(settings.updated_at)) conflict = true;
      await mergeRemote("settings", [saved], { [userId]: settings.updated_at });
    }
    const remote = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
      const page = await authenticated(`/rest/v1/mobile_expenses?select=id,user_id,description,amount,category,occurred_on,created_at,updated_at,kind,deleted&user_id=eq.${encodeURIComponent(userId)}&order=id.asc&limit=${pageSize}&offset=${offset}`);
      if (!Array.isArray(page)) throw new Error("Lista de gastos recebida em formato inválido.");
      remote.push(...page);
      if (page.length < pageSize) break;
    }
    await mergeRemote("expenses", remote);
    const remoteSettings = await authenticated(`/rest/v1/mobile_settings?select=user_id,data,updated_at&user_id=eq.${encodeURIComponent(userId)}`);
    if (!Array.isArray(remoteSettings)) throw new Error("Configurações recebidas em formato inválido.");
    await mergeRemote("settings", remoteSettings);
    syncHealthy = true;
    status($("#app-status"), conflict ? "Uma alteração mais recente de outro aparelho substituiu uma alteração local. Confira os dados." : "", conflict ? "error" : "");
    await render();
  })().catch(async (error) => {
    syncHealthy = false;
    status($("#app-status"), `Não foi possível sincronizar: ${error.message}. Seus gastos locais foram mantidos. Tente novamente quando houver conexão.`, "error");
    try { await render(); }
    catch (readError) { status($("#app-status"), `Não foi possível sincronizar nem ler os gastos locais: ${readError.message}`, "error"); }
  }).finally(() => {
    syncPromise = null;
    if (syncAgain) {
      syncAgain = false;
      if (syncHealthy && session && navigator.onLine) void sync();
    }
  });
  return syncPromise;
}

$("#auth-switch").addEventListener("click", () => {
  signingUp = !signingUp;
  $("#auth-panel-eyebrow").textContent = signingUp ? "COMECE POR AQUI" : "BEM-VINDO DE VOLTA";
  $("#auth-panel-title").textContent = signingUp ? "Crie sua conta" : "Acesse sua conta";
  $("#auth-submit").firstChild.textContent = signingUp ? "Criar minha conta " : "Entrar na minha conta ";
  $("#auth-switch-label").textContent = signingUp ? "Já tem uma conta?" : "Ainda não tem uma conta?";
  $("#auth-switch").textContent = signingUp ? "Entrar" : "Criar conta";
  $("#password").autocomplete = signingUp ? "new-password" : "current-password";
  $("#password").minLength = signingUp ? 12 : 0;
  $("#password").placeholder = signingUp ? "Pelo menos 12 caracteres" : "Sua senha";
  status($("#auth-status"), "");
});

$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#auth-submit");
  button.disabled = true;
  status($("#auth-status"), signingUp ? "Criando conta..." : "Entrando...");
  try {
    if (!db) throw new Error("O armazenamento local não está disponível. Verifique as permissões do navegador.");
    const data = await request(signingUp ? "/auth/v1/signup" : "/auth/v1/token?grant_type=password", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: $("#email").value.trim(), password: $("#password").value }),
    });
    if (signingUp && !data.access_token) {
      status($("#auth-status"), "Confira seu e-mail para confirmar a conta e depois entre.", "success");
      return;
    }
    saveSession(data);
    $("#auth-form").reset();
    setView();
    await render();
    await sync();
  } catch (error) {
    status($("#auth-status"), `Não foi possível entrar: ${error.message}`, "error");
  } finally { button.disabled = false; }
});

$("#sign-out").addEventListener("click", async () => {
  const button = $("#sign-out");
  button.disabled = true;
  try {
    if (syncPromise) await syncPromise;
    const local = (await allExpenses()).filter((item) => item.user_id === session.user.id);
    const settings = await getSettings(session.user.id);
    if (local.some((item) => item.pending) || settings.pending) throw new Error("Há alterações aguardando sincronização. Conecte-se e sincronize antes de sair.");
    await disablePush();
    await authenticated("/auth/v1/logout", { method: "POST" });
    await writeExpenses([], local.map((item) => item.id));
    await deleteSettings(session.user.id);
    localStorage.removeItem(sessionKey);
    session = null;
    syncHealthy = false;
    $("#shortcut-key").value = "";
    $("#key-area").hidden = true;
    status($("#shortcut-status"), "");
    status($("#push-status"), "");
    setView();
    status($("#auth-status"), "Você saiu da conta.", "success");
  } catch (error) {
    status($("#app-status"), `Não foi possível sair: ${error.message}`, "error");
  } finally { button.disabled = false; }
});

$("#reconnect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#reconnect").disabled = true;
  try {
    const data = await request("/auth/v1/token?grant_type=password", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: session.user.email, password: $("#reconnect-password").value }),
    });
    if (data.user?.id !== session.user.id) throw new Error("A conta retornada não corresponde à conta atual.");
    saveSession(data);
    $("#reconnect-form").reset();
    status($("#reconnect-status"), "Conta reconectada. Verifique o estado da sincronização acima.", "success");
    await sync();
  } catch (error) {
    status($("#reconnect-status"), `Não foi possível reconectar: ${error.message}`, "error");
  } finally { $("#reconnect").disabled = false; }
});

function openExpense(item = null) {
  editingId = item?.id || null;
  $("#expense-form").reset();
  $("#expense-title").textContent = item ? "Editar movimentação" : "Nova movimentação";
  $("#description").value = item?.description || "";
  $("#kind").value = item?.kind || "expense";
  $("#amount").value = item?.amount || "";
  $("#date").value = item?.occurred_on || localDate();
  $("#category").value = item?.category || "food";
  status($("#form-status"), "");
  $("#expense-dialog").showModal();
  $("#description").focus();
}

async function removeExpense(id) {
  if (!confirm("Excluir esta movimentação?")) return;
  try {
    const item = (await allExpenses()).find((entry) => entry.id === id && entry.user_id === session.user.id);
    if (!item) throw new Error("Movimentação não encontrada.");
    await writeExpenses([{ ...item, deleted: true, updated_at: nextVersion(item.updated_at), pending: true }]);
    await render();
    await sync();
  } catch (error) { status($("#app-status"), `Não foi possível excluir: ${error.message}`, "error"); }
}

$("#add").addEventListener("click", () => openExpense());
$("#close").addEventListener("click", () => $("#expense-dialog").close());
$("#expense-dialog").addEventListener("click", (event) => {
  if (event.target === $("#expense-dialog")) $("#expense-dialog").close();
});
$("#expense-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const description = $("#description").value.trim();
  const amount = Number($("#amount").value);
  if (!description || !Number.isFinite(amount) || amount <= 0 || amount > 9999999999.99 || !$("#date").value) {
    status($("#form-status"), "Confira a descrição, o valor e a data.", "error");
    return;
  }
  $("#save").disabled = true;
  try {
    const previous = editingId ? (await allExpenses()).find((entry) => entry.id === editingId && entry.user_id === session.user.id && !entry.deleted) : null;
    if (editingId && !previous) throw new Error("Movimentação não encontrada.");
    const created = new Date().toISOString();
    const item = {
      id: previous?.id || crypto.randomUUID(), user_id: session.user.id, description,
      amount: amount.toFixed(2), category: $("#category").value, occurred_on: $("#date").value,
      kind: $("#kind").value, deleted: false, created_at: previous?.created_at || created,
      updated_at: nextVersion(previous?.updated_at), pending: true,
    };
    await writeExpenses([item]);
  } catch (error) {
    status($("#form-status"), `Não foi possível guardar o gasto: ${error.message}`, "error");
    return;
  } finally { $("#save").disabled = false; }
  $("#expense-dialog").close();
  try { await render(); await sync(); }
  catch (error) { status($("#app-status"), `O gasto foi guardado, mas não foi possível atualizar a tela: ${error.message}`, "error"); }
});

$("#category-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = $("#new-category").value.trim();
  try {
    if (!name || name.length > 70) throw new Error("Informe um nome de até 70 caracteres.");
    const settings = await getSettings(session.user.id);
    const names = [...Object.values(categories).map((value) => value[0]), ...settings.data.categories];
    if (names.some((existing) => existing.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) throw new Error("Essa categoria já existe.");
    settings.data.categories.push(name);
    settings.updated_at = nextVersion(settings.updated_at);
    settings.pending = true;
    await writeSettings(settings);
    $("#new-category").value = "";
    status($("#category-status"), "Categoria guardada neste aparelho.", "success");
    await render();
    await sync();
  } catch (error) { status($("#category-status"), `Não foi possível salvar: ${error.message}`, "error"); }
});

$("#budget-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const amount = Number($("#budget-amount").value);
  try {
    if (!$("#month").value || !Number.isFinite(amount) || amount < 0 || amount > 9999999999.99) throw new Error("Confira o mês e o valor.");
    const settings = await getSettings(session.user.id);
    const month = $("#month").value;
    settings.data.budgets[month] ||= {};
    if (amount === 0) delete settings.data.budgets[month][$("#budget-category").value];
    else settings.data.budgets[month][$("#budget-category").value] = Number(amount.toFixed(2));
    settings.updated_at = nextVersion(settings.updated_at);
    settings.pending = true;
    await writeSettings(settings);
    status($("#budget-status"), "Limite guardado neste aparelho.", "success");
    await render();
    await sync();
  } catch (error) { status($("#budget-status"), `Não foi possível salvar: ${error.message}`, "error"); }
});

$("#month").addEventListener("change", () => void render().catch((error) => status($("#app-status"), `Não foi possível ler os gastos: ${error.message}`, "error")));
$("#sync").addEventListener("click", () => void sync());
window.addEventListener("online", () => void sync());
window.addEventListener("offline", () => void render().catch((error) => status($("#app-status"), `Não foi possível ler os gastos: ${error.message}`, "error")));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void sync(); });

$("#enable-push").addEventListener("click", async () => {
  $("#enable-push").disabled = true;
  $("#disable-push").disabled = true;
  try {
    if (!config.vapidPublicKey) throw new Error("O serviço de notificações ainda não foi configurado no servidor.");
    if (!window.isSecureContext || !("Notification" in window) || !("serviceWorker" in navigator)) throw new Error("Este navegador não oferece notificações para este site.");
    if (!window.matchMedia("(display-mode: standalone)").matches && !navigator.standalone) throw new Error("Adicione o site à Tela de Início e abra-o pelo ícone antes de ativar.");
    if (!pushRegistration) throw new Error("O site ainda está preparando as notificações. Aguarde e tente novamente.");
    if (!("pushManager" in pushRegistration)) throw new Error("Este iPhone não oferece suporte a Web Push.");
    if (Notification.permission === "denied") throw new Error("A permissão para notificações não foi concedida.");
    const key = vapidBytes(config.vapidPublicKey);
    const subscription = await pushRegistration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const data = subscription.toJSON();
    if (!data.endpoint || !data.keys?.p256dh || !data.keys?.auth) throw new Error("O iPhone retornou uma inscrição incompleta.");
    const url = new URL(data.endpoint);
    if (url.protocol !== "https:" || !url.hostname.endsWith(".push.apple.com") || url.port || url.username || url.password) {
      throw new Error("Este serviço aceita inscrições de notificação do iPhone.");
    }
    await authenticated("/rest/v1/mobile_push_subscriptions?on_conflict=endpoint", {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ user_id: session.user.id, endpoint: data.endpoint, keys: data.keys }),
    });
    status($("#push-status"), "Lembretes ativados neste iPhone. A entrega depende do serviço de agendamento e do iOS.", "success");
  } catch (error) {
    status($("#push-status"), `Não foi possível ativar: ${error.message}`, "error");
  } finally { $("#enable-push").disabled = false; $("#disable-push").disabled = false; }
});

$("#disable-push").addEventListener("click", async () => {
  $("#enable-push").disabled = true;
  $("#disable-push").disabled = true;
  try {
    await disablePush();
    status($("#push-status"), "Lembretes desativados neste navegador.", "success");
  } catch (error) {
    status($("#push-status"), `Não foi possível desativar: ${error.message}`, "error");
  } finally { $("#enable-push").disabled = false; $("#disable-push").disabled = false; }
});

$("#create-key").addEventListener("click", async () => {
  if (!confirm("Criar uma chave desativa qualquer atalho anterior. Continuar?")) return;
  $("#create-key").disabled = true;
  $("#key-area").hidden = true;
  $("#shortcut-key").value = "";
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const key = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    await authenticated("/rest/v1/rpc/set_mobile_shortcut_key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ p_key: key }) });
    $("#shortcut-key").value = key;
    $("#key-area").hidden = false;
    status($("#shortcut-status"), "Chave criada. Copie agora; ela não será exibida novamente.", "success");
  } catch (error) {
    status($("#shortcut-status"), `Não foi possível confirmar a criação: ${error.message}. A chave anterior pode ter sido desativada; crie outra.`, "error");
  } finally { $("#create-key").disabled = false; }
});
$("#revoke-key").addEventListener("click", async () => {
  if (!confirm("Revogar a chave e impedir que o atalho salve gastos?")) return;
  $("#revoke-key").disabled = true;
  try {
    await authenticated("/rest/v1/rpc/revoke_mobile_shortcut_key", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    $("#shortcut-key").value = "";
    $("#key-area").hidden = true;
    status($("#shortcut-status"), "Chave revogada.", "success");
  } catch (error) { status($("#shortcut-status"), `Não foi possível revogar a chave: ${error.message}`, "error"); }
  finally { $("#revoke-key").disabled = false; }
});
document.querySelectorAll("[data-copy]").forEach((button) => button.addEventListener("click", async () => {
  const input = document.getElementById(button.dataset.copy);
  try {
    if (!input.value) throw new Error("Conteúdo indisponível.");
    await navigator.clipboard.writeText(input.value);
    status($("#shortcut-status"), "Copiado.", "success");
  } catch (error) {
    input.select();
    status($("#shortcut-status"), `Não foi possível copiar automaticamente: ${error.message}. Selecione e copie manualmente.`, "error");
  }
}));

async function start() {
  $("#month").value = localDate().slice(0, 7);
  if (!config?.supabaseUrl || !config?.publishableKey) throw new Error("Configure o Supabase antes de usar o site.");
  $("#shortcut-url").value = `${config.supabaseUrl.replace(/\/$/, "")}/rest/v1/rpc/add_mobile_shortcut_expense`;
  $("#shortcut-apikey").value = config.publishableKey;
  db = await openDatabase();
  const stored = localStorage.getItem(sessionKey);
  if (stored) {
    const saved = JSON.parse(stored);
    if (!saved.access_token || !saved.refresh_token || !saved.user?.id || !Number.isFinite(saved.expires_at)) throw new Error("Sessão local inválida. Limpe os dados do site somente após verificar seus gastos sincronizados.");
    session = saved;
  }
  setView();
  if (session) { await render(); await sync(); }
  if ("serviceWorker" in navigator && window.isSecureContext) {
    try {
      await navigator.serviceWorker.register("./service-worker.js");
      pushRegistration = await navigator.serviceWorker.ready;
    } catch (error) {
      status(session ? $("#app-status") : $("#auth-status"), `Não foi possível preparar o acesso offline: ${error.message}`, "error");
    }
  } else {
    status(session ? $("#app-status") : $("#auth-status"), "Acesso offline exige HTTPS e suporte a service workers.", "error");
  }
}

start().catch((error) => status(session ? $("#app-status") : $("#auth-status"), `Não foi possível iniciar: ${error.message}`, "error"));
