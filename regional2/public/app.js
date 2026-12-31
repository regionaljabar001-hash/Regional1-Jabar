const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const state = { authenticated: false, branches: [], assets: [], auctions: [], toastTimer: null };
const currency = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0
});
const numberFormat = new Intl.NumberFormat("id-ID");
const inventoryConditions = ["Baik", "Rusak ringan", "Rusak berat", "Lainnya"];
const maxPhotoSize = 600 * 1024;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

async function preparePhotoData(file) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Foto harus berformat JPG, PNG, atau WebP.");
  }
  if (file.size > 12 * 1024 * 1024) {
    throw new Error("Ukuran foto maksimal 12 MB sebelum dikompres.");
  }

  const imageUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("Foto tidak dapat dibuka."));
      image.src = imageUrl;
    });

    const longestSide = Math.max(image.naturalWidth, image.naturalHeight);
    if (!longestSide) throw new Error("Foto tidak memiliki ukuran yang valid.");
    let scale = Math.min(1, 1280 / longestSide);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Browser tidak dapat memproses foto.");

    while (scale >= 0.25) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
      if (!blob) throw new Error("Foto gagal dikompres.");
      if (blob.size <= maxPhotoSize) {
        return await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.onerror = () => reject(new Error("Foto gagal dibaca."));
          reader.readAsDataURL(blob);
        });
      }
      scale *= 0.75;
    }
    throw new Error("Ukuran foto terlalu besar setelah dikompres.");
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}

function money(value) {
  return currency.format(Number(value || 0));
}

function depositStatusLabel(value) {
  return ({
    not_deposited: "Uang belum disetor",
    deposited_regional: "Uang disetor Regional",
    deposited_hq: "Uang disetor kantor pusat"
  })[value] || "Uang belum disetor";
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
  const response = await fetch(new URL(url.replace(/^\/+/, ""), document.baseURI), {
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

function downloadAssetCsvTemplate() {
  const content = AssetCsv.createTemplate();
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "template-input-aset.csv";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  if (view === "assets" && state.authenticated) loadAssetForm();
  if (view === "inventory-list" && state.authenticated) loadAssets();
  if (view === "auction-input" && state.authenticated) loadAuctionForm();
  if (view === "monitoring" && state.authenticated) loadMonitoring();
  if (view === "sales" && state.authenticated) loadSales();
  if (view === "catalog") loadCatalog();
  if (view === "reports" && state.authenticated) loadReports();
  if (view === "expenses" && state.authenticated) {
    if (!$("#expense-form").elements.deductionDate.value) {
      $("#expense-form").elements.deductionDate.value = localDateValue();
    }
    if (!state.branches.length) loadBranchData().catch((error) => showToast(error.message, true));
  }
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
    const showAllBranches = select.id === "monitor-branch" || select.id === "inventory-branch";
    const current = select.value;
    select.innerHTML = `${showAllBranches ? '<option value="">Semua cabang</option>' : '<option value="">Pilih cabang</option>'}${state.branches.map((branch) =>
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
    updateStockSummary(totals);
    $("#dashboard-branches").innerHTML = data.branches.length ? data.branches.map((branch) => `
      <tr>
        <td><span class="table-primary">${escapeHtml(branch.name)}</span></td>
        <td>${units(branch.initial_units)}</td>
        <td>${units(branch.auctioned_units)}</td>
        <td>${units(branch.sold_units)}</td>
        <td><span class="pill">${units(branch.available_units)}</span></td>
        <td>${money(branch.asset_value)}</td>
      </tr>`).join("") : '<tr><td class="empty-cell" colspan="6">Belum ada data aset.</td></tr>';
  } catch (error) {
    showToast(error.message, true);
  }
}

function updateStockSummary(totals) {
  const initial = Math.max(0, Number(totals.initial_units) || 0);
  const auctioned = Math.min(initial, Math.max(0, Number(totals.auctioned_units) || 0));
  const sold = Math.min(auctioned, Math.max(0, Number(totals.sold_units) || 0));
  const segments = [
    { label: "Belum dilelang", amount: initial - auctioned, className: "stock-segment-unauctioned" },
    { label: "Dilelang, belum terjual", amount: auctioned - sold, className: "stock-segment-unsold" },
    { label: "Sudah terjual", amount: sold, className: "stock-segment-sold" }
  ];

  $("#stock-available").textContent = numberFormat.format(initial - sold);
  $("#stock-stack").setAttribute(
    "aria-label",
    segments.map((segment) => `${segment.label}: ${units(segment.amount)}`).join(", ")
  );
  $("#stock-stack").innerHTML = segments.map((segment) => {
    const percentage = initial ? (segment.amount / initial) * 100 : 0;
    return `<span class="stock-segment ${segment.className}" style="width:${percentage}%" aria-hidden="true"></span>`;
  }).join("");
  $("#stock-legend").innerHTML = segments.map((segment) => {
    const percentage = initial ? Math.round((segment.amount / initial) * 100) : 0;
    return `<div class="stock-legend-item">
      <span class="stock-legend-label"><i class="${segment.className}"></i>${segment.label}</span>
      <strong>${units(segment.amount)}</strong>
      <small>${percentage}%</small>
    </div>`;
  }).join("");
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
    renderInventory();
  } catch (error) { showToast(error.message, true); }
}

function renderInventory() {
  const branchId = $("#inventory-branch").value;
  const assets = branchId
    ? state.assets.filter((asset) => String(asset.branch_id) === branchId)
    : state.assets;
  const emptyMessage = state.assets.length
    ? "Tidak ada aset pada cabang yang dipilih."
    : "Belum ada data aset. Tambahkan aset melalui menu Inventaris Aset.";
  $("#asset-table").innerHTML = assets.length
    ? renderAssetRows(assets)
    : `<tr><td class="empty-cell" colspan="11">${emptyMessage}</td></tr>`;

  const totals = assets.reduce((result, asset) => {
    const condition = inventoryConditions.includes(asset.condition) ? asset.condition : "Lainnya";
    result.initial += Number(asset.quantity_initial);
    result.unauctioned += Number(asset.unauctioned_units);
    result.auctionUnsold += Number(asset.auction_unsold_units);
    result.sold += Number(asset.sold_units);
    result.available += Number(asset.available_units);
    result.conditions[condition] += Number(asset.available_units);
    return result;
  }, {
    initial: 0, unauctioned: 0, auctionUnsold: 0, sold: 0,
    available: 0, conditions: { "Baik": 0, "Rusak ringan": 0, "Rusak berat": 0, "Lainnya": 0 }
  });
  $("#inventory-totals").innerHTML = `<tr class="inventory-total-row">
    <th scope="row" colspan="5">TOTAL · ${numberFormat.format(assets.length)} jenis barang</th>
    <td>${units(totals.initial)}</td><td>${units(totals.unauctioned)}</td>
    <td class="inventory-unsold-column">${units(totals.auctionUnsold)}</td><td>${units(totals.sold)}</td>
    <td>${units(totals.available)}</td><td class="inventory-action-column"></td>
  </tr>
  <tr class="inventory-condition-row">
    <th scope="row" colspan="1">TOTAL KONDISI TERSEDIA</th>
    ${inventoryConditions.map((condition) => `<td class="inventory-condition-total">${units(totals.conditions[condition])}</td>`).join("")}
    <td colspan="6"></td>
  </tr>`;
}

async function loadAssetForm() {
  try {
    await loadBranchData();
  } catch (error) { showToast(error.message, true); }
}

async function exportInventoryXlsx() {
  const branchId = $("#inventory-branch").value;
  const query = branchId ? `?branch_id=${encodeURIComponent(branchId)}` : "";
  try {
    const response = await fetch(new URL(`api/assets/export.xlsx${query}`, document.baseURI));
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `Ekspor gagal (${response.status}).`);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/i)?.[1]
      || "daftar-inventaris.xlsx";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    showToast(error.message, true);
  }
}

function renderAssetRows(assets) {
  const groups = new Map();
  for (const asset of assets) {
    if (!groups.has(asset.branch_name)) groups.set(asset.branch_name, []);
    groups.get(asset.branch_name).push(asset);
  }

  return [...groups.entries()].map(([branchName, branchAssets]) => {
    const heading = `<tr class="asset-group-row"><td colspan="11"><div class="asset-group-content">
      <span class="asset-group-heading">${escapeHtml(branchName)}</span>
    </div></td></tr>`;
    const rows = branchAssets.map((asset) => `
      <tr>
        <td><span class="table-primary">${escapeHtml(asset.name)}</span><span class="table-secondary">${escapeHtml(asset.code)} · ${escapeHtml(asset.category)}</span></td>
        ${inventoryConditions.map((condition) => `<td class="inventory-condition-qty">${numberFormat.format(condition === (inventoryConditions.includes(asset.condition) ? asset.condition : "Lainnya") ? Number(asset.available_units) : 0)}</td>`).join("")}
        <td>${units(asset.quantity_initial)}</td><td>${units(asset.unauctioned_units)}</td>
        <td class="inventory-unsold-column">${units(asset.auction_unsold_units)}</td><td>${units(asset.sold_units)}</td>
        <td><span class="pill">${units(asset.available_units)}</span></td>
        <td class="inventory-action-column"><button class="table-action" type="button" data-edit-asset="${escapeHtml(asset.id)}" aria-label="Edit ${escapeHtml(asset.name)}">Edit</button></td>
      </tr>`).join("");
    const totals = branchAssets.reduce((result, asset) => {
      const condition = inventoryConditions.includes(asset.condition) ? asset.condition : "Lainnya";
      result.initial += Number(asset.quantity_initial);
      result.unauctioned += Number(asset.unauctioned_units);
      result.auctionUnsold += Number(asset.auction_unsold_units);
      result.sold += Number(asset.sold_units);
      result.available += Number(asset.available_units);
      result.conditions[condition] += Number(asset.available_units);
      return result;
    }, {
      initial: 0,
      unauctioned: 0,
      auctionUnsold: 0,
      sold: 0,
      available: 0,
      conditions: { "Baik": 0, "Rusak ringan": 0, "Rusak berat": 0, "Lainnya": 0 }
    });
    const subtotal = `<tr class="asset-branch-subtotal">
      <th scope="row" colspan="1">Subtotal · ${escapeHtml(branchName)} · ${numberFormat.format(branchAssets.length)} jenis</th>
      ${inventoryConditions.map((condition) => `<td>${units(totals.conditions[condition])}</td>`).join("")}
      <td>${units(totals.initial)}</td><td>${units(totals.unauctioned)}</td>
      <td class="inventory-unsold-column">${units(totals.auctionUnsold)}</td><td>${units(totals.sold)}</td>
      <td>${units(totals.available)}</td><td class="inventory-action-column"></td>
    </tr>`;
    return heading + rows + subtotal;
  }).join("");
}

function openAssetEdit(id) {
  const asset = state.assets.find((item) => String(item.id) === String(id));
  if (!asset) return;
  const form = $("#asset-edit-form");
  form.elements.id.value = asset.id;
  form.elements.branchId.value = asset.branch_id;
  form.elements.code.value = asset.code;
  form.elements.name.value = asset.name;
  form.elements.category.value = asset.category;
  form.elements.photoUrl.value = asset.photo_url || "";
  form.elements.quantityInitial.value = asset.quantity_initial;
  form.elements.assetValuePerUnit.value = asset.asset_value_per_unit;
  form.elements.condition.value = asset.condition;
  form.elements.notes.value = asset.notes || "";
  setMessage($("#asset-edit-message"), "");
  $("#asset-edit-dialog").showModal();
}

async function loadAuctionForm() {
  try {
    await loadBranchData();
    const [assets, auctions] = await Promise.all([
      api("/api/assets"),
      api("/api/auctions")
    ]);
    state.assets = assets;
    state.auctions = auctions;
    populateAssetSelect();
    renderAuctionInputTable();
  } catch (error) { showToast(error.message, true); }
}

function renderAuctionInputTable() {
  $("#auction-input-table").innerHTML = state.auctions.length ? state.auctions.map((auction) => `
    <tr>
      <td>${dateLabel(auction.auction_date)}</td>
      <td><span class="table-primary">${escapeHtml(auction.asset_name)}</span><span class="table-secondary">${escapeHtml(auction.branch_name)} · ${escapeHtml(auction.code)}</span></td>
      <td>${units(auction.quantity_listed)}</td>
      <td>${units(auction.quantity_sold)}</td>
      <td>${units(auction.quantity_unsold)}</td>
      <td>${money(auction.unit_price)}</td>
      <td>${money(auction.total_price)}</td>
      <td><button class="table-action" type="button" data-edit-auction="${auction.id}">Edit</button></td>
    </tr>
  `).join("") : '<tr><td class="empty-cell" colspan="8">Belum ada data lelang tersimpan.</td></tr>';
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
        <td><button class="table-action" type="button" data-edit-auction="${auction.id}">Edit</button></td>
      </tr>`).join("") : '<tr><td class="empty-cell" colspan="8">Belum ada barang yang masuk daftar lelang.</td></tr>';
  } catch (error) { showToast(error.message, true); }
}

async function loadSales() {
  try {
    const sales = await api("/api/sales");
    state.sales = sales;
    $("#sales-table").innerHTML = sales.length ? sales.map((sale) => `
      <tr>
        <td>${dateLabel(sale.sale_date)}</td>
        <td><span class="table-primary">${escapeHtml(sale.asset_name)}</span><span class="table-secondary">${escapeHtml(sale.branch_name)} · ${escapeHtml(sale.code)}</span></td>
        <td>${units(sale.quantity_sold)}</td><td>${money(sale.unit_price)}</td><td>${money(sale.total_price)}</td>
        <td>${escapeHtml(depositStatusLabel(sale.deposit_status))}</td><td>${escapeHtml(sale.notes || "-")}</td>
        <td><button class="table-action" type="button" data-edit-sale="${sale.id}">Edit</button></td>
      </tr>`).join("") : '<tr><td class="empty-cell" colspan="8">Belum ada transaksi barang terjual.</td></tr>';
  } catch (error) { showToast(error.message, true); }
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
  $("#catalog-grid").innerHTML = items.map((item) => `
    <article class="catalog-item">
      <div class="catalog-item-main">
        <h2>${escapeHtml(item.name)}</h2>
        <p class="catalog-meta">${escapeHtml(item.branch_name)} · ${escapeHtml(item.category)} · Kode: ${escapeHtml(item.code)}</p>
        ${item.auction_date ? `<p class="catalog-meta">Info lelang: ${dateLabel(item.auction_date)}</p>` : ""}
      </div>
      <div class="catalog-item-side">
        <span class="pill">${units(item.quantity_available)} tersedia</span>
        <div class="catalog-price"><span>Harga satuan lelang</span><strong>${item.unit_price === null ? "Belum ditentukan" : money(item.unit_price)}</strong></div>
      </div>
    </article>`
  ).join("");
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

async function submitForm(form, endpoint, messageSelector, successMessage, afterSuccess) {
  const message = $(messageSelector);
  setMessage(message, "");
  const submitButton = $("button[type=submit]", form);
  submitButton.disabled = true;
  try {
    const body = Object.fromEntries(new FormData(form).entries());
    const photoInput = form.querySelector('input[type="file"][name="photo"]');
    if (photoInput) {
      delete body.photo;
      if (photoInput.files[0]) body.photoData = await preparePhotoData(photoInput.files[0]);
    }
    const result = await api(endpoint, { method: "POST", body: JSON.stringify(body) });
    form.reset();
    const finalMessage = typeof successMessage === "function" ? successMessage(result) : successMessage;
    setMessage(message, finalMessage, true);
    showToast(finalMessage);
    if (afterSuccess) await afterSuccess();
  } catch (error) {
    setMessage(message, error.message);
  } finally {
    submitButton.disabled = false;
  }
}

function openAuctionEdit(id) {
  const auction = state.auctions.find((item) => String(item.id) === String(id));
  if (!auction) return;
  const form = $("#auction-edit-form");
  form.elements.id.value = auction.id;
  form.elements.quantityListed.value = auction.quantity_listed;
  form.elements.auctionDate.value = String(auction.auction_date || "").slice(0, 10);
  form.elements.unitPrice.value = auction.unit_price;
  form.elements.totalPrice.value = auction.total_price;
  form.elements.notes.value = auction.notes || "";
  setMessage($("#auction-edit-message"), "");
  $("#auction-edit-dialog").showModal();
}

function openSaleEdit(id) {
  const sale = (state.sales || []).find((item) => String(item.id) === String(id));
  if (!sale) return;
  const form = $("#sale-edit-form");
  form.elements.id.value = sale.id;
  form.elements.quantitySold.value = sale.quantity_sold;
  form.elements.saleDate.value = String(sale.sale_date || "").slice(0, 10);
  form.elements.unitPrice.value = sale.unit_price;
  form.elements.totalPrice.value = sale.total_price;
  form.elements.depositStatus.value = sale.deposit_status || "not_deposited";
  form.elements.notes.value = sale.notes || "";
  setMessage($("#sale-edit-message"), "");
  $("#sale-edit-dialog").showModal();
}

function viewFromHash() {
  const view = window.location.hash.slice(1);
  return $$(".page").some((page) => page.dataset.page === view) ? view : "catalog";
}

window.addEventListener("popstate", () => showView(viewFromHash()));

document.addEventListener("click", (event) => {
  const assetEdit = event.target.closest("[data-edit-asset]");
  if (assetEdit) {
    openAssetEdit(assetEdit.dataset.editAsset);
    return;
  }
  const auctionEdit = event.target.closest("[data-edit-auction]");
  if (auctionEdit) {
    openAuctionEdit(auctionEdit.dataset.editAuction);
    return;
  }
  const saleEdit = event.target.closest("[data-edit-sale]");
  if (saleEdit) {
    openSaleEdit(saleEdit.dataset.editSale);
    return;
  }
  const closeDialog = event.target.closest("[data-close-dialog]");
  if (closeDialog) {
    document.getElementById(closeDialog.dataset.closeDialog).close();
    return;
  }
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
  await submitForm(event.currentTarget, "/api/assets", "#asset-message", (asset) =>
    `Aset berhasil disimpan. Kode barang: ${asset.code}.`);
});

$("#asset-bulk-template").addEventListener("click", downloadAssetCsvTemplate);

$("#asset-bulk-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const file = form.elements.file.files[0];
  const submitButton = form.querySelector('[type="submit"]');
  const message = $("#asset-bulk-message");
  setMessage(message, "");
  submitButton.disabled = true;
  try {
    if (!file) throw new Error("Pilih file CSV terlebih dahulu.");
    if (!file.name.toLowerCase().endsWith(".csv")) throw new Error("File harus berformat CSV.");
    if (file.size > 700 * 1024) throw new Error("Ukuran file maksimal 700 KB.");
    await loadBranchData();
    const assets = AssetCsv.parseAssetCsv(await file.text(), state.branches);
    const result = await api("/api/assets/bulk", {
      method: "POST",
      body: JSON.stringify({ assets })
    });
    const successMessage = `${numberFormat.format(result.imported)} aset berhasil diunggah.`;
    setMessage(message, successMessage, true);
    showToast(successMessage);
    form.reset();
  } catch (error) {
    setMessage(message, error.message);
  } finally {
    submitButton.disabled = false;
  }
});

$("#asset-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const body = Object.fromEntries(new FormData(form).entries());
  const id = body.id;
  delete body.id;
  const submitButton = form.querySelector('[type="submit"]');
  setMessage($("#asset-edit-message"), "");
  submitButton.disabled = true;
  try {
    await api(`/api/assets/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) });
    $("#asset-edit-dialog").close();
    showToast("Data aset berhasil diperbarui.");
    await loadAssets();
  } catch (error) {
    setMessage($("#asset-edit-message"), error.message);
  } finally {
    submitButton.disabled = false;
  }
});

$("#auction-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await submitForm(event.currentTarget, "/api/auctions", "#auction-message", "Data lelang dan hasil penjualan berhasil disimpan.", async () => {
    await loadAuctionForm();
  });
});

$("#expense-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector('[type="submit"]');
  setMessage($("#expense-message"), "");
  submitButton.disabled = true;
  try {
    await api("/api/auction-deductions", {
      method: "POST",
      body: JSON.stringify({
        branchId: form.elements.branchId.value,
        deductionDate: form.elements.deductionDate.value,
        description: form.elements.description.value,
        amount: form.elements.amount.value
      })
    });
    form.elements.description.value = "";
    form.elements.amount.value = "";
    setMessage($("#expense-message"), "Pengeluaran berhasil dicatat.", true);
    showToast("Pengeluaran berhasil dicatat.");
  } catch (error) {
    setMessage($("#expense-message"), error.message);
  } finally {
    submitButton.disabled = false;
  }
});

$("#auction-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const id = form.elements.id.value;
  const body = Object.fromEntries(new FormData(form).entries());
  try {
    await api(`/api/auctions/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) });
    $("#auction-edit-dialog").close();
    showToast("Data lelang berhasil diperbarui.");
    await loadAuctionForm();
    await loadMonitoring();
  } catch (error) {
    setMessage($("#auction-edit-message"), error.message);
  }
});

$("#sale-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const id = form.elements.id.value;
  const body = Object.fromEntries(new FormData(form).entries());
  try {
    await api(`/api/sales/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) });
    $("#sale-edit-dialog").close();
    showToast("Data penjualan berhasil diperbarui.");
    await loadSales();
  } catch (error) {
    setMessage($("#sale-edit-message"), error.message);
  }
});

$("#asset-form [name=branchId]").addEventListener("focus", () => {
  if (!state.branches.length) loadBranchData().catch((error) => showToast(error.message, true));
});

$("#auction-form [name=branchId]").addEventListener("change", populateAssetSelect);
$("#monitor-branch").addEventListener("change", loadMonitoring);
$("#inventory-branch").addEventListener("change", renderInventory);
$("#inventory-export-pdf").addEventListener("click", () => {
  document.body.classList.add("print-inventory");
  window.print();
});
$("#inventory-export-xlsx").addEventListener("click", exportInventoryXlsx);
window.addEventListener("afterprint", () => document.body.classList.remove("print-inventory"));
$("#catalog-search").addEventListener("input", renderCatalog);
$("#catalog-branch").addEventListener("change", renderCatalog);
$("#catalog-refresh").addEventListener("click", loadCatalog);
$("#report-refresh").addEventListener("click", loadReports);
$("#auction-form [name=auctionDate]").value = localDateValue();
$("#auction-form [name=saleDate]").value = localDateValue();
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
