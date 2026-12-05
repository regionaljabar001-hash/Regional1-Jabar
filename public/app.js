const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const state = { authenticated: false, branches: [], assets: [], auctions: [], toastTimer: null };
const currency = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0
});
const numberFormat = new Intl.NumberFormat("id-ID");

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function money(value) {
  return currency.format(Number(value || 0));
}

function units(value) {
  return `${numberFormat.format(Number(value || 0))} unit`;
}

function dateLabel(value) {
  if (!value) return "-";
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? escapeHtml(value) : date.toLocaleDateString("id-ID", {
    day: "numeric", month: "short", year: "numeric"
  });
}

function localDateValue() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  const data = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || `Permintaan gagal (${response.status}).`);
  return data;
}

function showToast(message, isError = false) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove("visible"), 3300);
}

function setMessage(element, message, success = false) {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("success", success);
}

function setAccess(authenticated) {
  state.authenticated = authenticated;
  $("#access-label").textContent = authenticated ? "Akses internal aktif" : "Katalog publik";
  $("#access-button").textContent = authenticated ? "Keluar internal" : "Masuk internal";
}

function showView(view) {
  if (view !== "catalog" && view !== "login" && !state.authenticated) {
    state.requestedView = view;
    view = "login";
  }
  $$(".page").forEach((page) => { page.hidden = page.dataset.page !== view; });
  $$(".nav-item").forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  if (view === "dashboard" && state.authenticated) loadDashboard();
  if (view === "branches" && state.authenticated) loadBranches();
  if (view === "assets" && state.authenticated) loadAssets();
  if (view === "auction-input" && state.authenticated) loadAuctionForm();
  if (view === "monitoring" && state.authenticated) loadMonitoring();
  if (view === "sales" && state.authenticated) loadSales();
  if (view === "catalog") loadCatalog();
  if (view === "reports" && state.authenticated) loadReports();
}

function navigateTo(view) {
  const hash = `#${view}`;
  if (window.location.hash !== hash) window.history.pushState(null, "", hash);
  showView(view);
}

function branchOptions(selected = "", withPlaceholder = true) {
  const placeholder = withPlaceholder ? '<option value="">Pilih cabang</option>' : "";
  const options = state.branches.map((branch) =>
    `<option value="${branch.id}" ${String(branch.id) === String(selected) ? "selected" : ""}>${escapeHtml(branch.name)}</option>`
  ).join("");
  return placeholder + options;
}

async function loadBranchData() {
  state.branches = await api("/api/branches");
  $$(".branch-select").forEach((select) => {
    const preserveBlank = select.id === "monitor-branch";
    const current = select.value;
    select.innerHTML = `${preserveBlank ? '<option value="">Semua cabang</option>' : '<option value="">Pilih cabang</option>'}${state.branches.map((branch) =>
      `<option value="${branch.id}">${escapeHtml(branch.name)}</option>`
    ).join("")}`;
    if ([...select.options].some((option) => option.value === current)) select.value = current;
  });
  $("#catalog-branch").innerHTML = `<option value="">Semua cabang</option>${state.branches.map((branch) =>
    `<option value="${branch.id}">${escapeHtml(branch.name)}</option>`
  ).join("")}`;
}

function renderStat(label, value, icon, suffix = "") {
  return `<article class="stat-card"><div class="stat-top"><span>${label}</span><span class="stat-icon">${icon}</span></div><strong class="stat-value">${value}<span class="stat-unit">${suffix}</span></strong></article>`;
}

async function loadDashboard() {
  try {
    const data = await api("/api/dashboard");
    const totals = data.totals;
    $("#dashboard-cards").innerHTML = [
      renderStat("Total aset awal", numberFormat.format(totals.initial_units), "▤", " unit"),
      renderStat("Sudah masuk lelang", numberFormat.format(totals.auctioned_units), "◷", " unit"),
      renderStat("Total barang terjual", numberFormat.format(totals.sold_units), "✓", " unit"),
      renderStat("Sisa barang tersedia", numberFormat.format(totals.available_units), "▣", " unit"),
      renderStat("Total nilai aset", money(totals.asset_value), "Rp", ""),
      renderStat("Total nilai daftar lelang", money(totals.auction_value), "Rp", "")
    ].join("");
    $("#dashboard-branches").innerHTML = data.branches.length ? data.branches.map((branch) => `
      <tr>
        <td><span class="table-primary">${escapeHtml(branch.name)}</span></td>
        <td>${units(branch.initial_units)}</td>
        <td>${units(branch.auctioned_units)}</td>
        <td>${units(branch.sold_units)}</td>
        <td><span class="pill">${units(branch.available_units)}</span></td>
        <td>${money(branch.asset_value)}</td>
      </tr>`).join("") : '<tr><td class="empty-cell" colspan="6">Belum ada data aset.</td></tr>';
    updateSimulation();
  } catch (error) {
    showToast(error.message, true);
  }
}

async function loadBranches() {
  try {
    await loadBranchData();
    $("#branch-list").innerHTML = state.branches.map((branch) =>
      `<div class="branch-card">${escapeHtml(branch.name)}</div>`
    ).join("");
  } catch (error) { showToast(error.message, true); }
}

async function loadAssets() {
  try {
    await loadBranchData();
    state.assets = await api("/api/assets");
    $("#asset-table").innerHTML = state.assets.length ? state.assets.map((asset) => `
      <tr>
        <td><span class="table-primary">${escapeHtml(asset.name)}</span><span class="table-secondary">${escapeHtml(asset.code)} · ${escapeHtml(asset.category)}</span></td>
        <td>${escapeHtml(asset.branch_name)}</td><td>${escapeHtml(asset.condition)}</td>
        <td>${units(asset.quantity_initial)}</td><td>${units(asset.unauctioned_units)}</td>
        <td>${units(asset.auction_unsold_units)}</td><td>${units(asset.sold_units)}</td>
        <td><span class="pill">${units(asset.available_units)}</span></td>
      </tr>`).join("") : '<tr><td class="empty-cell" colspan="8">Belum ada data aset. Tambahkan aset melalui form di atas.</td></tr>';
  } catch (error) { showToast(error.message, true); }
}

async function loadAuctionForm() {
  try {
    await loadBranchData();
    state.assets = await api("/api/assets");
    populateAssetSelect();
  } catch (error) { showToast(error.message, true); }
}

function populateAssetSelect() {
  const branchId = $("#auction-form [name=branchId]").value;
  const availableAssets = state.assets.filter((asset) =>
    String(asset.branch_id) === String(branchId) && asset.unauctioned_units > 0
  );
  $("#auction-asset").innerHTML = `<option value="">Pilih barang</option>${availableAssets.map((asset) =>
    `<option value="${asset.id}">${escapeHtml(asset.code)} — ${escapeHtml(asset.name)} (belum dilelang ${asset.unauctioned_units})</option>`
  ).join("")}`;
}

async function loadMonitoring() {
  try {
    await loadBranchData();
    const branchId = $("#monitor-branch").value;
    const params = branchId ? `?branchId=${encodeURIComponent(branchId)}` : "";
    state.auctions = await api(`/api/auctions${params}`);
    $("#auction-table").innerHTML = state.auctions.length ? state.auctions.map((auction) => `
      <tr>
        <td>${dateLabel(auction.auction_date)}</td>
        <td><span class="table-primary">${escapeHtml(auction.asset_name)}</span><span class="table-secondary">${escapeHtml(auction.branch_name)} · ${escapeHtml(auction.code)}</span></td>
        <td>${units(auction.quantity_listed)}</td><td>${units(auction.quantity_sold)}</td>
        <td>${units(auction.quantity_unsold)}</td><td>${money(auction.total_price)}</td>
        <td><span class="pill ${auction.quantity_unsold === 0 ? "pill-muted" : auction.quantity_sold > 0 ? "pill-warning" : ""}">${auction.quantity_unsold === 0 ? "Selesai terjual" : auction.quantity_sold > 0 ? "Terjual sebagian" : "Belum terjual"}</span></td>
      </tr>`).join("") : '<tr><td class="empty-cell" colspan="7">Belum ada barang yang masuk daftar lelang.</td></tr>';
  } catch (error) { showToast(error.message, true); }
}

async function loadSales() {
  try {
    await loadBranchData();
    const [sales, auctions] = await Promise.all([api("/api/sales"), api("/api/auctions")]);
    state.auctions = auctions;
    $("#sales-table").innerHTML = sales.length ? sales.map((sale) => `
      <tr>
        <td>${dateLabel(sale.sale_date)}</td>
        <td><span class="table-primary">${escapeHtml(sale.asset_name)}</span><span class="table-secondary">${escapeHtml(sale.branch_name)} · ${escapeHtml(sale.code)}</span></td>
        <td>${units(sale.quantity_sold)}</td><td>${money(sale.unit_price)}</td><td>${money(sale.total_price)}</td>
        <td>${escapeHtml(sale.notes || "-")}</td>
      </tr>`).join("") : '<tr><td class="empty-cell" colspan="6">Belum ada transaksi barang terjual.</td></tr>';
    populateAuctionSelect();
  } catch (error) { showToast(error.message, true); }
}

function populateAuctionSelect() {
  const branchId = $("#sale-form [name=branchId]").value;
  const auctions = state.auctions.filter((auction) =>
    String(auction.branch_id) === String(branchId) && auction.quantity_unsold > 0
  );
  $("#sale-auction").innerHTML = `<option value="">Pilih barang dalam daftar lelang</option>${auctions.map((auction) =>
    `<option value="${auction.id}">${escapeHtml(auction.code)} — ${escapeHtml(auction.asset_name)} (sisa ${auction.quantity_unsold})</option>`
  ).join("")}`;
}

async function loadCatalog() {
  try {
    const [items, branches] = await Promise.all([
      api("/api/public/catalog"),
      api("/api/public/branches")
    ]);
    $("#catalog-branch").innerHTML = `<option value="">Semua cabang</option>${branches.map((branch) =>
      `<option value="${branch.id}">${escapeHtml(branch.name)}</option>`
    ).join("")}`;
    state.catalogItems = items;
    renderCatalog();
  } catch (error) {
    showToast(error.message, true);
    $("#catalog-grid").innerHTML = "";
    $("#catalog-empty").hidden = false;
    $("#catalog-empty").textContent = "Katalog belum dapat dimuat. Coba muat ulang.";
  }
}

function safePhotoUrl(value) {
  try {
    const url = new URL(value, window.location.origin);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch { return ""; }
}

function renderCatalog() {
  const search = ($("#catalog-search").value || "").trim().toLocaleLowerCase("id");
  const branchId = $("#catalog-branch").value;
  const items = (state.catalogItems || []).filter((item) => {
    const matchesBranch = !branchId || String(item.branch_id) === String(branchId);
    const content = `${item.name} ${item.code} ${item.category} ${item.branch_name}`.toLocaleLowerCase("id");
    return matchesBranch && content.includes(search);
  });
  $("#catalog-empty").hidden = items.length > 0;
  $("#catalog-empty").textContent = "Belum ada barang tersedia pada katalog.";
  $("#catalog-grid").innerHTML = items.map((item) => {
    const photo = safePhotoUrl(item.photo_url);
    const image = photo
      ? `<img class="catalog-image" src="${escapeHtml(photo)}" alt="${escapeHtml(item.name)}">`
      : '<div class="catalog-image" aria-label="Foto barang tidak tersedia">▧</div>';
    return `<article class="catalog-card">${image}<div class="catalog-body">
      <span class="pill">${units(item.quantity_available)} tersedia</span>
      <h2>${escapeHtml(item.name)}</h2>
      <p class="catalog-meta">${escapeHtml(item.branch_name)} · ${escapeHtml(item.category)}<br>Kode: ${escapeHtml(item.code)}</p>
      <div class="catalog-price"><span>Harga satuan lelang</span><strong>${item.unit_price === null ? "Belum ditentukan" : money(item.unit_price)}</strong>
      ${item.auction_date ? `<span>Info lelang: ${dateLabel(item.auction_date)}</span>` : ""}</div>
    </div></article>`;
  }).join("");
}

async function loadReports() {
  try {
    const rows = await api("/api/reports/branches");
    $("#report-table").innerHTML = rows.map((branch) => `
      <tr>
        <td><span class="table-primary">${escapeHtml(branch.name)}</span></td>
        <td>${units(branch.initial_units)}</td><td>${units(branch.auctioned_units)}</td>
        <td>${units(branch.sold_units)}</td><td><span class="pill">${units(branch.available_units)}</span></td>
        <td>${money(branch.asset_value)}</td><td>${money(branch.auction_value)}</td>
      </tr>`).join("");
  } catch (error) { showToast(error.message, true); }
}

function updateSimulation() {
  const initial = Number($("#sim-initial").value);
  const auction = Math.min(Number($("#sim-auction").value), initial);
  const sold = Math.min(Number($("#sim-sold").value), auction);
  $("#sim-auction").max = initial;
  $("#sim-sold").max = auction;
  $("#sim-auction").value = auction;
  $("#sim-sold").value = sold;
  $("#initial-output").textContent = units(initial);
  $("#auction-output").textContent = units(auction);
  $("#sold-output").textContent = units(sold);
  $("#simulation-results").innerHTML = [
    ["Belum dilelang", initial - auction],
    ["Dilelang, belum terjual", auction - sold],
    ["Sudah terjual", sold],
    ["Sisa seluruh aset", initial - sold]
  ].map(([label, amount]) => `<div class="sim-result"><span>${label}</span><strong>${units(amount)}</strong></div>`).join("");
}

async function submitForm(form, endpoint, messageSelector, successMessage, afterSuccess) {
  const message = $(messageSelector);
  setMessage(message, "");
  const submitButton = $("button[type=submit]", form);
  submitButton.disabled = true;
  try {
    const body = Object.fromEntries(new FormData(form).entries());
    await api(endpoint, { method: "POST", body: JSON.stringify(body) });
    form.reset();
    setMessage(message, successMessage, true);
    showToast(successMessage);
    if (afterSuccess) await afterSuccess();
  } catch (error) {
    setMessage(message, error.message);
  } finally {
    submitButton.disabled = false;
  }
}

function viewFromHash() {
  const view = window.location.hash.slice(1);
  return $$(".page").some((page) => page.dataset.page === view) ? view : "catalog";
}

window.addEventListener("popstate", () => showView(viewFromHash()));

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-view]");
  if (!link) return;
  event.preventDefault();
  navigateTo(link.dataset.view);
});

$("#access-button").addEventListener("click", async () => {
  if (state.authenticated) {
    try {
      await api("/api/auth", { method: "DELETE" });
      setAccess(false);
      navigateTo("catalog");
    } catch (error) { showToast(error.message, true); }
  } else {
    navigateTo("login");
  }
});

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const pin = new FormData(form).get("pin");
  setMessage($("#login-message"), "");
  try {
    await api("/api/auth", { method: "POST", body: JSON.stringify({ pin }) });
    setAccess(true);
    form.reset();
    await loadBranchData();
    const destination = state.requestedView || "dashboard";
    state.requestedView = null;
    navigateTo(destination);
  } catch (error) { setMessage($("#login-message"), error.message); }
});

$("#branch-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await submitForm(event.currentTarget, "/api/branches", "#branch-message", "Cabang berhasil ditambahkan.", loadBranches);
});

$("#asset-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await submitForm(event.currentTarget, "/api/assets", "#asset-message", "Aset berhasil disimpan.", async () => {
    await loadAssets();
  });
});

$("#auction-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await submitForm(event.currentTarget, "/api/auctions", "#auction-message", "Barang berhasil masuk daftar lelang.", async () => {
    await loadAuctionForm();
  });
});

$("#sale-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await submitForm(event.currentTarget, "/api/sales", "#sale-message", "Hasil penjualan berhasil dicatat; stok telah diperbarui.", async () => {
    await loadSales();
  });
});

$("#asset-form [name=branchId]").addEventListener("focus", () => {
  if (!state.branches.length) loadBranchData().catch((error) => showToast(error.message, true));
});

$("#auction-form [name=branchId]").addEventListener("change", populateAssetSelect);
$("#sale-form [name=branchId]").addEventListener("change", populateAuctionSelect);
$("#monitor-branch").addEventListener("change", loadMonitoring);
$("#catalog-search").addEventListener("input", renderCatalog);
$("#catalog-branch").addEventListener("change", renderCatalog);
$("#catalog-refresh").addEventListener("click", loadCatalog);
$("#report-refresh").addEventListener("click", loadReports);
["#sim-initial", "#sim-auction", "#sim-sold"].forEach((selector) => $(selector).addEventListener("input", updateSimulation));

$("#auction-form [name=auctionDate]").value = localDateValue();
$("#sale-form [name=saleDate]").value = localDateValue();
$("#today-label").textContent = new Date().toLocaleDateString("id-ID", {
  weekday: "long", day: "numeric", month: "long", year: "numeric"
});

api("/api/auth/status").then(async (result) => {
  setAccess(result.authenticated);
  const requestedView = window.location.hash ? viewFromHash() : result.authenticated ? "dashboard" : "catalog";
  if (result.authenticated) {
    await loadBranchData();
    showView(requestedView);
  } else {
    showView(requestedView);
  }
}).catch((error) => {
  showToast(error.message, true);
  setAccess(false);
  showView("catalog");
});
