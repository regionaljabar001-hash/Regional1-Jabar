const portalDashboard = document.querySelector("#portal-dashboard");
const reportView = document.querySelector("#sold-assets-report-view");
const reportMenu = document.querySelector("#report-region-menu");
const reportDetail = document.querySelector("#report-detail-view");
const reportForm = document.querySelector("#sold-assets-report-form");
const reportMessage = document.querySelector("#sold-assets-report-message");
const reportResults = document.querySelector("#sold-assets-report-results");
const numberFormat = new Intl.NumberFormat("id-ID");
const currencyFormat = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 2
});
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
  reportMessage.textContent = "";
  reportMessage.classList.remove("success");
  document.querySelector("#report-detail-title").textContent = region.title;
  document.querySelector("#report-submenu-back").focus();
  if (updateAddress) history.replaceState(null, "", `#laporan-${regionKey}`);

  const branchSelect = reportForm.elements.branchId;
  branchSelect.innerHTML = '<option value="">Semua cabang</option>';
  try {
    const response = await fetch(`${region.apiBase}/public/branches`, {
      credentials: "same-origin",
      cache: "no-store"
    });
    const branches = await responseData(response);
    if (!Array.isArray(branches)) throw new Error("Daftar cabang tidak valid.");
    branchSelect.innerHTML += branches.map((branch) =>
      `<option value="${escapeHtml(branch.id)}">${escapeHtml(branch.name)}</option>`
    ).join("");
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
  document.querySelector("#report-region-name").textContent = report.region;
  document.querySelector("#report-period").textContent = report.period;
  document.querySelector("#report-branch-name").textContent = report.branchLabel;
  document.querySelector("#report-transaction-count").textContent = numberFormat.format(count);
  document.querySelector("#report-total-quantity").textContent = numberFormat.format(quantity);
  document.querySelector("#report-sales-total").textContent = currencyFormat.format(total);
  document.querySelector("#report-total-value").textContent = currencyFormat.format(total);
  document.querySelector("#report-updated-at").textContent = formatTimestamp(report.lastUpdatedAt);
  document.querySelector("#sold-assets-report-rows").innerHTML = report.rows.length
    ? report.rows.map((row, index) => `
      <tr>
        <td>${numberFormat.format(index + 1)}</td>
        <td>${escapeHtml(row.branch_name)}</td>
        <td>${escapeHtml(row.asset_name)}</td>
        <td>${escapeHtml(formatDate(row.sold_date))}</td>
        <td class="report-quantity">${numberFormat.format(Number(row.quantity_sold || 0))}</td>
        <td class="report-currency">${currencyFormat.format(Number(row.sold_value || 0))}</td>
      </tr>`).join("")
    : '<tr><td class="report-empty" colspan="6">Data transaksi belum tersedia untuk filter yang dipilih.</td></tr>';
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
    if (!Array.isArray(report.rows) || !report.totals) {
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
