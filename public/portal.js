const portalDashboard = document.querySelector("#portal-dashboard");
const reportView = document.querySelector("#sold-assets-report-view");
const reportMenu = document.querySelector("#report-region-menu");
const reportDetail = document.querySelector("#report-detail-view");
const reportForm = document.querySelector("#sold-assets-report-form");
const reportMessage = document.querySelector("#sold-assets-report-message");
const reportResults = document.querySelector("#sold-assets-report-results");
const deductionForm = document.querySelector("#auction-deduction-form");
const deductionMessage = document.querySelector("#auction-deduction-message");
const numberFormat = new Intl.NumberFormat("id-ID");
const currencyFormat = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 2
});
const depositStatusLabels = {
  not_deposited: "Uang belum disetor",
  deposited_regional: "Uang disetor Regional",
  deposited_hq: "Uang disetor kantor pusat"
};
const regions = {
  regional1: {
    apiBase: "/api",
    title: "Laporan Regional 1 Jawa Barat"
  },
  regional2: {
    apiBase: "/regional2/api",
    title: "Laporan Regional 2"
  }
};
let selectedRegion = null;
let selectedFilters = new URLSearchParams();
let editingDeductionId = null;
let currentDeductions = [];

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function formatDate(value) {
  if (!value) return "-";
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? "-"
    : date.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

function formatTimestamp(value) {
  if (!value) return "Belum ada transaksi";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Belum ada transaksi"
    : date.toLocaleString("id-ID", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Jakarta"
    });
}

function localDateValue() {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
}

function setDeductionEditorMode(isEditing) {
  document.querySelector("#deduction-entry-panel summary").textContent =
    isEditing ? "Edit Pengeluaran Uang Keluar" : "Penginputan Uang Keluar";
  document.querySelector("#auction-deduction-submit").textContent =
    isEditing ? "Simpan perubahan" : "Simpan pengeluaran";
  document.querySelector("#cancel-deduction-edit").hidden = !isEditing;
}

function cancelDeductionEdit(closePanel = true) {
  editingDeductionId = null;
  deductionForm.reset();
  deductionForm.elements.branchId.value = reportForm.elements.branchId.value;
  deductionForm.elements.deductionDate.value = localDateValue();
  deductionMessage.textContent = "";
  deductionMessage.classList.remove("success");
  setDeductionEditorMode(false);
  if (closePanel) document.querySelector("#deduction-entry-panel").open = false;
}

function showDashboard() {
  portalDashboard.hidden = false;
  reportView.hidden = true;
  history.replaceState(null, "", "/");
}

function showReportMenu(updateAddress = true) {
  portalDashboard.hidden = true;
  reportView.hidden = false;
  reportMenu.hidden = false;
  reportDetail.hidden = true;
  selectedRegion = null;
  if (updateAddress) history.replaceState(null, "", "#laporan-aset-terjual");
}

async function responseData(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Permintaan gagal (${response.status}).`);
  }
  return data;
}

async function selectReportRegion(regionKey, updateAddress = true) {
  const region = regions[regionKey];
  if (!region) return;
  selectedRegion = regionKey;
  reportMenu.hidden = true;
  reportDetail.hidden = false;
  reportResults.hidden = true;
  reportForm.reset();
  deductionForm.reset();
  editingDeductionId = null;
  document.querySelector("#deduction-entry-panel").open = false;
  setDeductionEditorMode(false);
  deductionMessage.textContent = "";
  deductionForm.elements.deductionDate.value = localDateValue();
  reportMessage.textContent = "";
  reportMessage.classList.remove("success");
  document.querySelector("#report-detail-title").textContent = region.title;
  document.querySelector("#report-submenu-back").focus();
  if (updateAddress) history.replaceState(null, "", `#laporan-${regionKey}`);

  const branchSelect = reportForm.elements.branchId;
  const deductionBranchSelect = deductionForm.elements.branchId;
  branchSelect.innerHTML = '<option value="">Semua cabang</option>';
  deductionBranchSelect.innerHTML = '<option value="">Pilih cabang</option>';
  try {
    const response = await fetch(`${region.apiBase}/public/branches`, {
      credentials: "same-origin",
      cache: "no-store"
    });
    const branches = await responseData(response);
    if (!Array.isArray(branches)) throw new Error("Daftar cabang tidak valid.");
    const branchOptions = branches.map((branch) =>
      `<option value="${escapeHtml(branch.id)}">${escapeHtml(branch.name)}</option>`
    ).join("");
    branchSelect.innerHTML += branchOptions;
    deductionBranchSelect.innerHTML += branchOptions;
  } catch (error) {
    reportMessage.textContent = `Daftar cabang tidak dapat dimuat: ${error.message}`;
  }
}

function makeFilters() {
  const filters = new URLSearchParams();
  const fromDate = reportForm.elements.fromDate.value;
  const toDate = reportForm.elements.toDate.value;
  const branchId = reportForm.elements.branchId.value;
  if (fromDate) filters.set("fromDate", fromDate);
  if (toDate) filters.set("toDate", toDate);
  if (branchId) filters.set("branchId", branchId);
  return filters;
}

function renderReport(report) {
  const count = Number(report.totals.transactionCount || 0);
  const quantity = Number(report.totals.totalQuantity || 0);
  const total = Number(report.totals.totalValue || 0);
  const financial = report.financial;
  const deductions = Array.isArray(report.deductions) ? report.deductions : [];
  currentDeductions = deductions;
  const categories = financial.categories;
  document.querySelector("#report-region-name").textContent = report.region;
  document.querySelector("#report-period").textContent = report.period;
  document.querySelector("#report-branch-name").textContent = report.branchLabel;
  document.querySelector("#report-transaction-count").textContent = numberFormat.format(count);
  document.querySelector("#report-total-quantity").textContent = numberFormat.format(quantity);
  document.querySelector("#report-sales-total").textContent = currencyFormat.format(total);
  document.querySelector("#report-total-value").textContent = currencyFormat.format(total);
  document.querySelector("#report-financial-proceeds").textContent =
    currencyFormat.format(Number(financial.proceeds || 0));
  document.querySelector("#report-income-total").textContent =
    currencyFormat.format(Number(financial.proceeds || 0));
  document.querySelector("#report-deductions-total").textContent =
    currencyFormat.format(Number(financial.deductions_total || 0));
  document.querySelector("#report-deductions-table-total").textContent =
    currencyFormat.format(Number(financial.deductions_total || 0));
  document.querySelector("#report-ending-balance").textContent =
    currencyFormat.format(Number(financial.ending_balance || 0));
  document.querySelector("#not-deposited-proceeds").textContent =
    currencyFormat.format(Number(categories.not_deposited.proceeds || 0));
  document.querySelector("#not-deposited-balance").textContent =
    currencyFormat.format(Number(categories.not_deposited.ending_balance || 0));
  document.querySelector("#regional-deposited-proceeds").textContent =
    currencyFormat.format(Number(categories.deposited_regional.proceeds || 0));
  document.querySelector("#regional-deposited-expenses").textContent =
    currencyFormat.format(Number(categories.deposited_regional.deductions || 0));
  document.querySelector("#regional-deposited-balance").textContent =
    currencyFormat.format(Number(categories.deposited_regional.ending_balance || 0));
  document.querySelector("#hq-deposited-proceeds").textContent =
    currencyFormat.format(Number(categories.deposited_hq.proceeds || 0));
  document.querySelector("#hq-deposited-balance").textContent =
    currencyFormat.format(Number(categories.deposited_hq.ending_balance || 0));
  document.querySelector("#deposit-total-proceeds").textContent =
    currencyFormat.format(Number(financial.proceeds || 0));
  document.querySelector("#deposit-total-expenses").textContent =
    currencyFormat.format(Number(financial.deductions_total || 0));
  document.querySelector("#deposit-total-balance").textContent =
    currencyFormat.format(Number(financial.ending_balance || 0));
  deductionForm.elements.branchId.value = reportForm.elements.branchId.value;
  document.querySelector("#report-updated-at").textContent = formatTimestamp(report.lastUpdatedAt);
  const incomeRows = Array.isArray(report.incomeRows) ? report.incomeRows : [];
  document.querySelector("#auction-income-rows").innerHTML = incomeRows.length
    ? incomeRows.map((row, index) => {
      const depositStatusLabel = depositStatusLabels[row.deposit_status];
      if (!depositStatusLabel) throw new Error("Kategori setoran uang masuk tidak valid.");
      return `
        <tr>
          <td>${numberFormat.format(index + 1)}</td>
          <td>${escapeHtml(row.branch_name)}</td>
          <td>${escapeHtml(formatDate(row.sold_date))}</td>
          <td>${escapeHtml(row.asset_name)}</td>
          <td>${escapeHtml(depositStatusLabel)}</td>
          <td class="report-currency">${currencyFormat.format(Number(row.actual_sale_total || 0))}</td>
        </tr>`;
    }).join("")
    : '<tr><td class="report-empty" colspan="6">Belum ada transaksi uang masuk untuk filter yang dipilih.</td></tr>';
  document.querySelector("#sold-assets-report-rows").innerHTML = report.rows.length
    ? report.rows.map((row, index) => `
      <tr>
        <td>${numberFormat.format(index + 1)}</td>
        <td>${escapeHtml(row.branch_name)}</td>
        <td>${escapeHtml(formatDate(row.sold_date))}</td>
        <td>${escapeHtml(row.asset_name)}</td>
        <td class="report-quantity">${numberFormat.format(Number(row.quantity_sold || 0))}</td>
        <td class="report-currency">${currencyFormat.format(Number(row.sold_value || 0))}</td>
      </tr>`).join("")
    : '<tr><td class="report-empty" colspan="6">Data transaksi belum tersedia untuk filter yang dipilih.</td></tr>';
  document.querySelector("#auction-deduction-rows").innerHTML = deductions.length
    ? deductions.map((deduction, index) => `
    <tr>
      <td>${numberFormat.format(index + 1)}</td>
      <td>${escapeHtml(deduction.branch_name)}</td>
      <td>${escapeHtml(formatDate(deduction.deduction_date))}</td>
      <td>${escapeHtml(deduction.description)}</td>
      <td class="report-currency">${currencyFormat.format(Number(deduction.amount || 0))}</td>
      <td class="deduction-action">
        <button type="button" class="deduction-edit" data-edit-deduction="${escapeHtml(deduction.id)}"
          aria-label="Edit pengeluaran ${escapeHtml(deduction.description)}">Edit</button>
        <button type="button" class="deduction-delete" data-delete-deduction="${escapeHtml(deduction.id)}"
          aria-label="Hapus pengeluaran ${escapeHtml(deduction.description)}">Hapus</button>
      </td>
    </tr>`).join("")
    : '<tr><td class="report-empty" colspan="6">Belum ada pengeluaran untuk filter yang dipilih.</td></tr>';
  const signatures = (selectedRegion === "regional1"
    ? [
      ["Tri Setya Y", "Supervisor Admin"],
      ["M Zundi", "Audit Regional"],
      ["Risdianto", "Manager Ops"],
      ["Andi Oktora", "Regional Manager"]
    ]
    : [
      ["Irwan", "Supervisor Admin"],
      ["Asep Juhara", "Audit Regional"],
      ["II Yulianto", "Manager Ops"],
      ["Andi Oktora", "Regional Manager"]
    ]);
  const signatureContainer = document.querySelector("#report-signatures");
  signatureContainer.style.gridTemplateColumns = `repeat(${signatures.length}, minmax(0, 1fr))`;
  signatureContainer.innerHTML = signatures.map(([name, role]) => `
      <div class="report-signature">
        <span class="signature-space" aria-hidden="true"></span>
        <strong>${escapeHtml(name)}</strong>
        <span>${escapeHtml(role)}</span>
      </div>`).join("");
  reportResults.hidden = false;
}

async function reloadCurrentReport() {
  const region = regions[selectedRegion];
  const query = selectedFilters.toString();
  const response = await fetch(
    `${region.apiBase}/reports/sold-assets${query ? `?${query}` : ""}`,
    { credentials: "same-origin", cache: "no-store" }
  );
  const report = await responseData(response);
  if (!Array.isArray(report.rows) || !Array.isArray(report.incomeRows)
    || !report.totals || !report.financial) {
    throw new Error("Format laporan keuangan tidak valid.");
  }
  renderReport(report);
}

document.querySelector("#open-sold-assets-menu").addEventListener("click", (event) => {
  event.preventDefault();
  showReportMenu();
});

document.querySelector("#report-back").addEventListener("click", showDashboard);
document.querySelector("#report-submenu-back").addEventListener("click", () => showReportMenu());
document.querySelectorAll("[data-report-region]").forEach((button) => {
  button.addEventListener("click", () => selectReportRegion(button.dataset.reportRegion));
});

window.addEventListener("hashchange", () => {
  const regionMatch = window.location.hash.match(/^#laporan-(regional1|regional2)$/);
  if (regionMatch) {
    selectReportRegion(regionMatch[1], false);
  } else if (window.location.hash === "#laporan-aset-terjual") {
    showReportMenu(false);
  } else {
    portalDashboard.hidden = false;
    reportView.hidden = true;
  }
});

if (window.location.hash === "#laporan-aset-terjual") {
  showReportMenu(false);
} else {
  const initialRegion = window.location.hash.match(/^#laporan-(regional1|regional2)$/);
  if (initialRegion) {
    showReportMenu(false);
    selectReportRegion(initialRegion[1], false);
  }
}

reportForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!selectedRegion) return;
  const submitButton = reportForm.querySelector('button[type="submit"]');
  const pin = reportForm.elements.pin.value;
  const filters = makeFilters();
  if (filters.has("fromDate") && filters.has("toDate")
    && filters.get("fromDate") > filters.get("toDate")) {
    reportMessage.textContent = "Tanggal awal tidak boleh melewati tanggal akhir.";
    return;
  }
  submitButton.disabled = true;
  reportResults.hidden = true;
  reportMessage.textContent = "";
  reportMessage.classList.remove("success");

  try {
    const region = regions[selectedRegion];
    const login = await fetch(`${region.apiBase}/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ pin })
    });
    await responseData(login);
    const query = filters.toString();
    const reportResponse = await fetch(
      `${region.apiBase}/reports/sold-assets${query ? `?${query}` : ""}`,
      { credentials: "same-origin", cache: "no-store" }
    );
    const report = await responseData(reportResponse);
    if (!Array.isArray(report.rows) || !Array.isArray(report.incomeRows) || !report.totals) {
      throw new Error("Format laporan tidak valid.");
    }
    selectedFilters = filters;
    renderReport(report);
    reportMessage.textContent = "Laporan berhasil dimuat.";
    reportMessage.classList.add("success");
  } catch (error) {
    reportMessage.textContent = error.message;
  } finally {
    reportForm.elements.pin.value = "";
    submitButton.disabled = false;
  }
});

deductionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!selectedRegion) return;
  const submitButton = document.querySelector("#auction-deduction-submit");
  const isEditing = editingDeductionId !== null;
  submitButton.disabled = true;
  deductionMessage.textContent = "";
  try {
    const region = regions[selectedRegion];
    const url = `${region.apiBase}/auction-deductions${
      isEditing ? `/${encodeURIComponent(editingDeductionId)}` : ""
    }`;
    const response = await fetch(url, {
      method: isEditing ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        branchId: deductionForm.elements.branchId.value,
        deductionDate: deductionForm.elements.deductionDate.value,
        description: deductionForm.elements.description.value,
        amount: deductionForm.elements.amount.value
      })
    });
    await responseData(response);
    editingDeductionId = null;
    setDeductionEditorMode(false);
    await reloadCurrentReport();
    deductionForm.elements.description.value = "";
    deductionForm.elements.amount.value = "";
    deductionForm.elements.deductionDate.value = localDateValue();
    deductionMessage.textContent = isEditing
      ? "Perubahan pengeluaran berhasil disimpan. Periksa filter laporan bila data tidak terlihat."
      : "Pengeluaran berhasil dicatat. Periksa filter laporan bila data tidak terlihat.";
    deductionMessage.classList.add("success");
  } catch (error) {
    deductionMessage.textContent = error.message;
    deductionMessage.classList.remove("success");
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#cancel-deduction-edit").addEventListener("click", () => {
  cancelDeductionEdit();
});

document.querySelector("#auction-deduction-rows").addEventListener("click", async (event) => {
  const editButton = event.target.closest("[data-edit-deduction]");
  if (editButton && selectedRegion) {
    const deduction = currentDeductions.find(
      (item) => String(item.id) === editButton.dataset.editDeduction
    );
    if (!deduction) {
      deductionMessage.textContent = "Data pengeluaran tidak ditemukan pada laporan.";
      deductionMessage.classList.remove("success");
      return;
    }
    editingDeductionId = String(deduction.id);
    deductionForm.elements.branchId.value = deduction.branch_id;
    deductionForm.elements.deductionDate.value = String(deduction.deduction_date).slice(0, 10);
    deductionForm.elements.description.value = deduction.description;
    deductionForm.elements.amount.value = deduction.amount;
    document.querySelector("#deduction-entry-panel").open = true;
    setDeductionEditorMode(true);
    deductionMessage.textContent = `Mengedit pengeluaran ${deduction.description}.`;
    deductionMessage.classList.remove("success");
    deductionForm.elements.description.focus();
    document.querySelector("#deduction-entry-panel").scrollIntoView({
      behavior: "smooth",
      block: "center"
    });
    return;
  }
  const button = event.target.closest("[data-delete-deduction]");
  if (!button || !selectedRegion) return;
  if (!window.confirm("Hapus catatan pengeluaran ini? Saldo akhir laporan akan dihitung ulang.")) return;
  button.disabled = true;
  deductionMessage.textContent = "";
  try {
    const region = regions[selectedRegion];
    const response = await fetch(
      `${region.apiBase}/auction-deductions/${encodeURIComponent(button.dataset.deleteDeduction)}`,
      { method: "DELETE", credentials: "same-origin" }
    );
    await responseData(response);
    if (editingDeductionId === button.dataset.deleteDeduction) cancelDeductionEdit(false);
    await reloadCurrentReport();
    deductionMessage.textContent = "Catatan pengeluaran berhasil dihapus.";
    deductionMessage.classList.add("success");
  } catch (error) {
    deductionMessage.textContent = error.message;
    deductionMessage.classList.remove("success");
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#report-print").addEventListener("click", () => window.print());
document.querySelectorAll("[data-report-export]").forEach((button) => {
  button.addEventListener("click", async () => {
    if (!selectedRegion) return;
    button.disabled = true;
    reportMessage.textContent = "";
    try {
      const region = regions[selectedRegion];
      const query = selectedFilters.toString();
      const response = await fetch(
        `${region.apiBase}/reports/sold-assets.${button.dataset.reportExport}${query ? `?${query}` : ""}`,
        { credentials: "same-origin", cache: "no-store" }
      );
      if (!response.ok) await responseData(response);
      const blob = await response.blob();
      const extension = button.dataset.reportExport;
      const fileName = `laporan-aset-terjual-${selectedRegion}.${extension}`;
      const link = document.createElement("a");
      const objectUrl = URL.createObjectURL(blob);
      link.href = objectUrl;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
    } catch (error) {
      reportMessage.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
});
