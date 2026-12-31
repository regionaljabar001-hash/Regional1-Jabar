const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");
const JSZip = require("jszip");
const { createApp } = require("../server/app");

const branches = [{ id: "1", name: "Kantor Cabang Bekasi" }];
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "regional1-photo-test-"));
let insertedAssetValues;
let insertedAssetSql;
let reportQueryValues;
let reportQuerySql;
let deductionQueryValues;
let deductionInsertValues;
let deductionUpdateValues;
let deductionDeleteValues;
let saleInsertValues;
const auctionDeductions = [{
  id: "5",
  branch_id: "1",
  branch_name: "Kantor Cabang Bekasi",
  deduction_date: "2026-06-02",
  description: "Biaya angkut",
  amount: "20000.00"
}];
const reportRows = [
  {
    branch_name: "Kantor Cabang Bekasi",
    asset_name: "Regulator Gas",
    sold_date: "2026-06-02",
    transaction_count: 1,
    quantity_sold: 2,
    sold_value: "25000.00"
  },
  {
    branch_name: "Kantor Cabang Bekasi",
    asset_name: "Kompor Gas",
    sold_date: "2026-06-01",
    transaction_count: 1,
    quantity_sold: 1,
    sold_value: "75000.00"
  },
  {
    branch_name: "Kantor Cabang Bekasi",
    asset_name: "Lemari Pakaian",
    sold_date: "2026-06-01",
    transaction_count: 1,
    quantity_sold: 3,
    sold_value: "200000.00"
  }
];
const reportIncomeRows = [
  {
    branch_name: "Kantor Cabang Bekasi",
    asset_name: "Regulator Gas",
    sold_date: "2026-06-02",
    quantity_sold: 2,
    actual_sale_total: "100000.00",
    deposit_status: "not_deposited"
  },
  {
    branch_name: "Kantor Cabang Bekasi",
    asset_name: "Kompor Gas",
    sold_date: "2026-06-01",
    quantity_sold: 1,
    actual_sale_total: "200000.00",
    deposit_status: "deposited_regional"
  },
  {
    branch_name: "Kantor Cabang Bekasi",
    asset_name: "Lemari Pakaian",
    sold_date: "2026-06-01",
    quantity_sold: 3,
    actual_sale_total: "50000.00",
    deposit_status: "deposited_hq"
  }
];
const reportTotals = {
  transaction_count: 3,
  total_quantity: 6,
  total_value: "300000.00",
  actual_sale_total: "350000.00",
  not_deposited_total: "100000.00",
  deposited_regional_total: "200000.00",
  deposited_hq_total: "50000.00",
  last_updated_at: "2026-06-01T12:00:00.000Z"
};
const pool = {
  async query(sql, values) {
    if (sql.includes("WITH filtered_sales AS")) {
      reportQueryValues = values;
      reportQuerySql = sql;
      return {
        rows: [
          ...reportRows.map((row) => ({ ...row, row_type: "detail" })),
          ...reportIncomeRows.map((row) => ({ ...row, row_type: "income" })),
          {
            row_type: "total",
            transaction_count: reportTotals.transaction_count,
            quantity_sold: reportTotals.total_quantity,
            total_value: reportTotals.total_value,
            actual_sale_total: reportTotals.actual_sale_total,
            not_deposited_total: reportTotals.not_deposited_total,
            deposited_regional_total: reportTotals.deposited_regional_total,
            deposited_hq_total: reportTotals.deposited_hq_total,
            last_updated_at: reportTotals.last_updated_at
          }
        ]
      };
    }
    if (sql.includes("FROM auction_deductions d")) {
      deductionQueryValues = values;
      return { rows: auctionDeductions.map((deduction) => ({ ...deduction })) };
    }
    if (sql.includes("SELECT id FROM branches WHERE id")) {
      const branch = branches.find((item) => item.id === String(values[0]));
      return { rows: branch ? [branch] : [], rowCount: branch ? 1 : 0 };
    }
    if (sql.includes("INSERT INTO auction_deductions")) {
      deductionInsertValues = values;
      const deduction = {
        id: "6",
        branch_id: values[0],
        deduction_date: values[1],
        description: values[2],
        amount: values[3]
      };
      auctionDeductions.push({
        ...deduction,
        branch_name: branches.find((branch) => branch.id === String(values[0])).name
      });
      return { rows: [deduction] };
    }
    if (sql.includes("UPDATE auction_deductions")) {
      deductionUpdateValues = values;
      const index = auctionDeductions.findIndex((deduction) => deduction.id === String(values[4]));
      if (index < 0) return { rows: [], rowCount: 0 };
      const updated = {
        ...auctionDeductions[index],
        branch_id: String(values[0]),
        deduction_date: values[1],
        description: values[2],
        amount: values[3]
      };
      auctionDeductions[index] = updated;
      return { rows: [updated], rowCount: 1 };
    }
    if (sql.includes("DELETE FROM auction_deductions")) {
      deductionDeleteValues = values;
      const index = auctionDeductions.findIndex((deduction) => deduction.id === String(values[0]));
      if (index < 0) return { rows: [], rowCount: 0 };
      auctionDeductions.splice(index, 1);
      return { rows: [{ id: values[0] }], rowCount: 1 };
    }
    if (sql.includes("SELECT name FROM branches")) {
      const branch = branches.find((item) => item.id === String(values[0]));
      return { rows: branch ? [branch] : [], rowCount: branch ? 1 : 0 };
    }
    if (sql.includes("FROM sales s")) {
      return { rows: [] };
    }
    if (sql.includes("FROM branches")) return { rows: branches };
    if (sql.includes("WITH stock")) return { rows: [] };
    if (sql.includes("INSERT INTO assets")) {
      insertedAssetSql = sql;
      insertedAssetValues = values;
      return { rows: [{ code: "AST-000001", photo_url: values[3] }] };
    }
    throw new Error(`Unexpected query in test: ${sql}`);
  },
  async connect() {
    return {
      async query(sql, values) {
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
        if (sql.includes("SELECT id, quantity_initial FROM assets")) {
          return { rows: [{ id: 1, quantity_initial: 10 }], rowCount: 1 };
        }
        if (sql.includes("SELECT COALESCE(SUM(quantity_listed), 0)::int AS quantity FROM auction_entries")) {
          return { rows: [{ quantity: 0 }] };
        }
        if (sql.includes("SELECT id, quantity_listed FROM auction_entries")) {
          return { rows: [{ id: 1, quantity_listed: 10 }], rowCount: 1 };
        }
        if (sql.includes("SELECT COALESCE(SUM(quantity_sold), 0)::int AS quantity FROM sales")) {
          return { rows: [{ quantity: 0 }] };
        }
        if (sql.includes("INSERT INTO sales")) {
          saleInsertValues = values;
          return { rows: [{ id: 7, deposit_status: values[4] }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO auction_entries")) {
          return { rows: [{ id: 44 }], rowCount: 1 };
        }
        throw new Error(`Unexpected transaction query in test: ${sql}`);
      },
      release() {}
    };
  }
};

const server = createApp({
  pool,
  pin: "regional-pin-123",
  cookieSecret: "test-cookie-secret-that-is-long-enough-1234567890",
  uploadDir
}).listen(0, "127.0.0.1");
const ready = new Promise((resolve) => server.once("listening", resolve));

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

test("public catalog is readable, while internal routes require the shared PIN", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;

  const publicBranches = await fetch(`${origin}/api/public/branches`);
  assert.equal(publicBranches.status, 200);
  assert.deepEqual(await publicBranches.json(), branches);

  const denied = await fetch(`${origin}/api/branches`);
  assert.equal(denied.status, 401);

  const rejectedLogin = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "wrong-pin" })
  });
  assert.equal(rejectedLogin.status, 401);

  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Max-Age=2592000(?:;|$)/);
  const cookie = setCookie.split(";")[0];
  const expires = Number(decodeURIComponent(cookie.split("=")[1]).split(".")[0]);
  const remaining = expires - Math.floor(Date.now() / 1000);
  assert.ok(remaining >= 30 * 24 * 60 * 60 - 1);
  assert.ok(remaining <= 30 * 24 * 60 * 60);

  const allowed = await fetch(`${origin}/api/branches`, { headers: { Cookie: cookie } });
  assert.equal(allowed.status, 200);
  assert.deepEqual(await allowed.json(), branches);
});

test("the main URL shows the regional dashboard selector", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(origin);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<title>Dashboard Utama \| CMS Maju Regional Jabar<\/title>/);
  assert.match(html, /href="\/regional1\/"/);
  assert.match(html, /href="\/regional2\/"/);
  assert.match(html, /id="open-sold-assets-menu"/);
  assert.match(html, /data-report-region="regional1"/);
  assert.match(html, /data-report-region="regional2"/);
  assert.match(html, /id="auction-deduction-form"/);
  assert.match(html, /Rincian Uang Masuk Hasil Lelang/);
  assert.match(html, /Rincian Aset Terjual/);
  assert.match(html, /Penginputan Uang Keluar/);
  assert.match(html, /Pengelompokan Uang menurut Kategori Setoran/);
  assert.match(html, /id="auction-income-rows"/);
  assert.match(html, /id="not-deposited-balance"/);
  assert.match(html, /Tanggal Keluar/);
  assert.match(html, /Kategori uang hasil lelang/);
  assert.match(html, /src="\/assets\/cms-maju-logo\.jpg"/);
  assert.match(html, /Download Word/);
  assert.match(html, /PIN dikelola terpisah/);

  const portalScript = await fetch(`${origin}/portal.js`);
  assert.equal(portalScript.status, 200);
  const script = await portalScript.text();
  assert.match(script, /\["II Yulianto", "Manager Ops"\]/);
  assert.doesNotMatch(script, /\["Yulianto", "Manager Ops II"\]/);
  assert.match(script, /categories\.deposited_regional/);
  assert.match(script, /data-edit-deduction=/);
  assert.match(script, /method: isEditing \? "PUT" : "POST"/);
});

test("the supplied CMS logo is served to the report template", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${origin}/assets/cms-maju-logo.jpg`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /image\/jpeg/);
  const image = Buffer.from(await response.arrayBuffer());
  assert.deepEqual(image, fs.readFileSync(path.join(__dirname, "..", "shared", "cms-maju-logo.jpg")));
});

test("sold-asset reports require the Regional 1 session and only query the Regional 1 database", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  reportQueryValues = undefined;
  const denied = await fetch(`${origin}/api/reports/sold-assets?fromDate=2026-01-01&toDate=2026-12-31`);
  assert.equal(denied.status, 401);
  assert.equal(reportQueryValues, undefined);

  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const response = await fetch(
    `${origin}/api/reports/sold-assets?fromDate=2026-01-01&toDate=2026-12-31&branchId=1`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(response.status, 200);
  assert.deepEqual(reportQueryValues, ["2026-01-01", "2026-12-31", 1]);
  assert.match(reportQuerySql, /ae\.total_price \* s\.quantity_sold \/ ae\.quantity_listed/);
  assert.match(reportQuerySql, /SUM\(sold_value\)/);
  assert.match(reportQuerySql, /s\.total_price AS actual_sale_value/);
  assert.match(reportQuerySql, /deposit_status = 'deposited_regional'/);
  assert.match(reportQuerySql, /'income'::text AS row_type/);
  assert.match(reportQuerySql, /SUM\(quantity_sold\)::int AS quantity_sold/);
  assert.match(reportQuerySql, /GROUP BY branch_id, branch_name, asset_id, asset_name, sale_date/);
  const data = await response.json();
  assert.equal(data.region, "Regional 1 Jawa Barat");
  assert.equal(data.branchLabel, "Kantor Cabang Bekasi");
  assert.deepEqual(data.totals, { transactionCount: 3, totalQuantity: 6, totalValue: "300000.00" });
  assert.deepEqual(data.financial, {
    proceeds: "350000.00",
    deductions_total: "20000.00",
    ending_balance: "330000.00",
    categories: {
      not_deposited: {
        proceeds: "100000.00",
        deductions: "0.00",
        ending_balance: "100000.00"
      },
      deposited_regional: {
        proceeds: "200000.00",
        deductions: "20000.00",
        ending_balance: "180000.00"
      },
      deposited_hq: {
        proceeds: "50000.00",
        deductions: "0.00",
        ending_balance: "50000.00"
      }
    }
  });
  assert.equal(data.deductions[0].description, "Biaya angkut");
  assert.deepEqual(deductionQueryValues, ["2026-01-01", "2026-12-31", 1]);
  assert.deepEqual(data.rows.map((row) => row.asset_name), ["Regulator Gas", "Kompor Gas", "Lemari Pakaian"]);
  assert.equal(data.rows[0].sold_date, "2026-06-02");
  assert.equal(data.rows[0].quantity_sold, 2);
  assert.deepEqual(data.incomeRows.map((row) => [row.actual_sale_total, row.deposit_status]), [
    ["100000.00", "not_deposited"],
    ["200000.00", "deposited_regional"],
    ["50000.00", "deposited_hq"]
  ]);
  assert.equal(data.incomeRows.reduce((total, row) => total + Number(row.actual_sale_total), 0), 350000);
  assert.equal(data.lastUpdatedAt, reportTotals.last_updated_at);
});

test("auction deductions require the regional PIN and update the branch-filtered ending balance", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const endpoint = `${origin}/api/auction-deductions`;
  const denied = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      branchId: 1,
      deductionDate: "2026-06-03",
      description: "Biaya administrasi",
      amount: "25000"
    })
  });
  assert.equal(denied.status, 401);

  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const invalid = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      branchId: 1,
      deductionDate: "2026-06-03",
      description: "Biaya administrasi",
      amount: "0"
    })
  });
  assert.equal(invalid.status, 400);

  const unauthenticatedUpdate = await fetch(`${endpoint}/6`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      branchId: 1,
      deductionDate: "2026-06-04",
      description: "Biaya diperbarui",
      amount: "30000"
    })
  });
  assert.equal(unauthenticatedUpdate.status, 401);

  const created = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      branchId: 1,
      deductionDate: "2026-06-03",
      description: "Biaya administrasi",
      amount: "25000"
    })
  });
  assert.equal(created.status, 201);
  assert.deepEqual(deductionInsertValues, [1, "2026-06-03", "Biaya administrasi", "25000.00"]);

  const invalidUpdate = await fetch(`${endpoint}/6`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      branchId: 1,
      deductionDate: "2026-06-04",
      description: "Biaya diperbarui",
      amount: "0"
    })
  });
  assert.equal(invalidUpdate.status, 400);

  const updated = await fetch(`${endpoint}/6`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      branchId: 1,
      deductionDate: "2026-06-04",
      description: "Biaya administrasi diperbarui",
      amount: "30000"
    })
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(deductionUpdateValues, [
    1, "2026-06-04", "Biaya administrasi diperbarui", "30000.00", 6
  ]);

  const reportResponse = await fetch(
    `${origin}/api/reports/sold-assets?fromDate=2026-06-01&toDate=2026-06-30&branchId=1`,
    { headers: { Cookie: cookie } }
  );
  const report = await reportResponse.json();
  assert.equal(report.deductions.find((deduction) => deduction.id === "6").description,
    "Biaya administrasi diperbarui");
  assert.deepEqual(report.financial, {
    proceeds: "350000.00",
    deductions_total: "50000.00",
    ending_balance: "300000.00",
    categories: {
      not_deposited: {
        proceeds: "100000.00",
        deductions: "0.00",
        ending_balance: "100000.00"
      },
      deposited_regional: {
        proceeds: "200000.00",
        deductions: "50000.00",
        ending_balance: "150000.00"
      },
      deposited_hq: {
        proceeds: "50000.00",
        deductions: "0.00",
        ending_balance: "50000.00"
      }
    }
  });

  const deleted = await fetch(`${endpoint}/6`, { method: "DELETE", headers: { Cookie: cookie } });
  assert.equal(deleted.status, 204);
  assert.deepEqual(deductionDeleteValues, [6]);
});

test("sales record one of the three deposit categories", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const body = {
    auctionEntryId: 1,
    quantitySold: 1,
    unitPrice: "1000",
    totalPrice: "1000",
    saleDate: "2026-06-03",
    depositStatus: "deposited_hq"
  };
  const rejected = await fetch(`${origin}/api/sales`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, depositStatus: "unknown" })
  });
  assert.equal(rejected.status, 400);

  const response = await fetch(`${origin}/api/sales`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  assert.equal(response.status, 201);
  assert.deepEqual(saleInsertValues, [1, 1, "1000.00", "1000.00", "deposited_hq", "2026-06-03", ""]);
});

test("auction input saves the selected deposit category with its sale", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const response = await fetch(`${origin}/api/auctions`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      assetId: 1,
      quantityListed: 1,
      unitPrice: "700",
      totalPrice: "700",
      auctionDate: "2026-06-03",
      quantitySold: 1,
      saleUnitPrice: "500",
      saleTotalPrice: "500",
      saleDate: "2026-06-03",
      depositStatus: "deposited_regional"
    })
  });
  assert.equal(response.status, 201);
  assert.deepEqual(saleInsertValues, [44, 1, "500.00", "500.00", "deposited_regional", "2026-06-03", ""]);
});

test("sold-asset reports export valid PDF, Excel, and Word documents", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];

  const portal = await fetch(origin);
  const portalHtml = await portal.text();
  const soldAssetsHeading = portalHtml.indexOf("Rincian Aset Terjual");
  assert.ok(soldAssetsHeading >= 0);
  assert.ok(portalHtml.indexOf("Tanggal Terjual</th>", soldAssetsHeading)
    < portalHtml.indexOf("Nama Produk</th>", soldAssetsHeading));
  const portalCss = await fetch(`${origin}/portal.css`).then((response) => response.text());
  assert.match(portalCss, /@page\s*\{\s*size:\s*330mm 210mm;/);

  const pdf = await fetch(`${origin}/api/reports/sold-assets.pdf`, { headers: { Cookie: cookie } });
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get("content-type"), /application\/pdf/);
  const pdfDocument = Buffer.from(await pdf.arrayBuffer());
  assert.match(pdfDocument.toString("ascii", 0, 4), /%PDF/);
  assert.match(pdfDocument.toString("ascii"), /\/MediaBox\s+\[0\s+0\s+935\.\d+\s+595\.\d+\]/);

  const excel = await fetch(`${origin}/api/reports/sold-assets.xlsx`, { headers: { Cookie: cookie } });
  assert.equal(excel.status, 200);
  const excelZip = await JSZip.loadAsync(await excel.arrayBuffer());
  assert.ok(excelZip.file("xl/worksheets/sheet1.xml"));
  const excelSheet = await excelZip.file("xl/worksheets/sheet1.xml").async("string");
  assert.match(excelSheet, /Hasil penjualan aktual/);
  assert.match(excelSheet, /Total pengeluaran/);
  assert.match(excelSheet, /Saldo akhir/);
  assert.match(excelSheet, /Uang belum disetor/);
  assert.match(excelSheet, /Uang disetor Regional/);
  assert.match(excelSheet, /Uang disetor kantor pusat/);
  assert.match(excelSheet, /Tanggal Keluar/);
  assert.match(excelSheet, /RINCIAN UANG MASUK HASIL LELANG/);
  assert.match(excelSheet, /Uang Masuk \(Rp\)/);
  assert.match(excelSheet, /Biaya angkut/);
  assert.match(excelSheet, /Nama Produk/);
  assert.match(excelSheet, /QTY Terjual/);
  assert.match(excelSheet, /A1:F/);
  assert.match(excelSheet, /<v>6<\/v>/);
  assert.ok(excelSheet.indexOf("Tanggal Terjual") < excelSheet.indexOf("Nama Produk"));
  assert.match(excelSheet, /<pageSetup orientation="landscape" paperSize="14"/);
  assert.match(excelSheet, /Lemari Pakaian/);
  assert.ok(excelZip.file("xl/media/cms-maju-logo.jpg"));
  assert.ok(excelZip.file("xl/drawings/drawing1.xml"));

  const word = await fetch(`${origin}/api/reports/sold-assets.docx`, { headers: { Cookie: cookie } });
  assert.equal(word.status, 200);
  const wordZip = await JSZip.loadAsync(await word.arrayBuffer());
  const wordDocument = await wordZip.file("word/document.xml").async("string");
  assert.match(wordDocument, /FORM LAPORAN ASET CABANG TERJUAL/);
  assert.match(wordDocument, /Hasil penjualan aktual/);
  assert.match(wordDocument, /Saldo akhir/);
  assert.match(wordDocument, /Uang disetor Regional/);
  assert.match(wordDocument, /Uang disetor kantor pusat/);
  assert.match(wordDocument, /Tanggal Keluar/);
  assert.match(wordDocument, /RINCIAN UANG MASUK HASIL LELANG/);
  assert.match(wordDocument, /Uang Masuk \(Rp\)/);
  assert.match(wordDocument, /Biaya angkut/);
  assert.match(wordDocument, /Nama Produk/);
  assert.match(wordDocument, /QTY Terjual/);
  assert.ok(wordDocument.indexOf("Tanggal Terjual") < wordDocument.indexOf("Nama Produk"));
  assert.match(wordDocument, /w:pgSz w:w="18709" w:h="11906" w:orient="landscape"/);
  assert.match(wordDocument, /Lemari Pakaian/);
  assert.match(wordDocument, /r:embed="rId1"/);
  assert.ok(wordZip.file("word/media/cms-maju-logo.jpg"));
  assert.doesNotMatch(wordDocument, /\bTTD\b/);
});

test("Regional 01 remains available through its dashboard route", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const redirect = await fetch(`${origin}/regional1`, { redirect: "manual" });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("location"), "/regional1/");

  const response = await fetch(`${origin}/regional1/`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<h1>Masuk ke Regional1-Jabar<\/h1>/);
  assert.match(html, /id="stock-stack"/);
  assert.doesNotMatch(html, /simulator|sim-initial|simulation-results/i);
  const assetPage = html.match(/<section class="page" data-page="assets" hidden>([\s\S]*?)<\/section>/)?.[1];
  const inventoryPage = html.match(/<section class="page" data-page="inventory-list" hidden>([\s\S]*?)<\/section>/)?.[1];
  const expensesPage = html.match(/<section class="page" data-page="expenses" hidden>([\s\S]*?)<\/section>/)?.[1];
  assert.match(assetPage, /id="asset-form"/);
  assert.match(assetPage, /name="code"[^>]*readonly/);
  assert.doesNotMatch(assetPage.match(/name="code"[^>]*>/)?.[0] || "", /required/);
  assert.match(assetPage, /<select name="category" required>/);
  for (const category of ["Inventaris Kantor", "Perlengkapan Tidur", "Elektronik", "Furniture", "Keamanan", "Peralatan Dapur"]) {
    assert.ok(assetPage.includes(`<option>${category}</option>`));
  }
  assert.match(assetPage, /name="photo" type="file" accept="image\/jpeg,image\/png,image\/webp"/);
  assert.doesNotMatch(assetPage, /Foto \(URL\)/);
  assert.doesNotMatch(assetPage, /id="asset-table"/);
  assert.match(inventoryPage, /id="inventory-branch"/);
  assert.match(inventoryPage, /id="inventory-export-pdf"/);
  assert.match(inventoryPage, /id="inventory-export-xlsx"/);
  assert.match(inventoryPage, /<colgroup>(?:<col>){7}<col class="inventory-unsold-column"><col><col><\/colgroup>/);
  assert.doesNotMatch(inventoryPage, /<th>Cabang<\/th>/);
  assert.match(inventoryPage, /id="asset-table"/);
  assert.match(inventoryPage, /id="inventory-totals"/);
  assert.match(inventoryPage, /<th class="inventory-unsold-column">Lelang belum terjual<\/th>/);
  assert.match(expensesPage, /id="expense-form"/);
  assert.match(expensesPage, /name="deductionDate" type="date"/);
  assert.match(expensesPage, /name="description" type="text"/);
  assert.match(expensesPage, /name="amount" type="number"/);
  for (const condition of ["Baik", "Rusak ringan", "Rusak berat", "Lainnya"]) {
    assert.ok(inventoryPage.includes(`<th>${condition}</th>`));
  }
  assert.doesNotMatch(inventoryPage, /<th>Kondisi<\/th>/);
  const links = [...html.matchAll(/<a class="nav-item" data-view="([^"]+)" href="#([^"]+)"/g)];
  assert.equal(links.length, 10);
  for (const [, view, destination] of links) assert.equal(destination, view);
  assert.match(html, /data-view="expenses" href="#expenses"><span>↘<\/span>Pengeluaran/);
  assert.match(html, /href="\/regional1\/"/);
});

test("Regional 1 does not serve its app under the Regional 2 URL", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${origin}/regional2/`);
  assert.equal(response.status, 503);
  assert.equal(await response.text(), "Regional 02 belum tersedia.");
});

test("internal users can upload a compressed JPG for an asset", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0xff, 0xd9]);

  for (const [category, expectedError] of [
    ["", "Kategori wajib diisi."],
    ["Kategori lain", "Kategori harus dipilih dari daftar yang tersedia."]
  ]) {
    const rejected = await fetch(`${origin}/api/assets`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        branchId: "1",
        name: "Aset tanpa kategori valid",
        category,
        quantityInitial: "1",
        assetValuePerUnit: "0",
        condition: "Baik"
      })
    });
    assert.equal(rejected.status, 400);
    assert.deepEqual(await rejected.json(), { error: expectedError });
  }
  assert.equal(insertedAssetValues, undefined);

  const invalid = await fetch(`${origin}/api/assets`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      branchId: "1",
      code: "UPLOAD-BAD",
      name: "Aset foto",
      category: "Furniture",
      photoData: Buffer.from("not a jpg").toString("base64"),
      quantityInitial: "1",
      assetValuePerUnit: "0",
      condition: "Baik"
    })
  });
  assert.equal(invalid.status, 400);
  assert.equal(insertedAssetValues, undefined);

  const response = await fetch(`${origin}/api/assets`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      branchId: "1",
      code: "MANUAL-CODE-MUST-BE-IGNORED",
      name: "Aset foto",
      category: "Furniture",
      photoData: image.toString("base64"),
      quantityInitial: "1",
      assetValuePerUnit: "0",
      condition: "Baik"
    })
  });
  assert.equal(response.status, 201);
  const asset = await response.json();
  assert.equal(asset.code, "AST-000001");
  assert.match(insertedAssetSql, /nextval\(pg_get_serial_sequence\('assets', 'id'\)::regclass\)/);
  assert.match(insertedAssetSql, /'AST-' \|\| LPAD\(id::text, 6, '0'\)/);
  assert.ok(!insertedAssetValues.includes("MANUAL-CODE-MUST-BE-IGNORED"));
  assert.match(asset.photo_url, /^\/uploads\/[a-f0-9]{32}\.jpg$/);
  assert.equal(insertedAssetValues[3], asset.photo_url);

  const uploadedPhoto = await fetch(`${origin}${asset.photo_url}`);
  assert.equal(uploadedPhoto.status, 200);
  assert.match(uploadedPhoto.headers.get("content-type"), /image\/jpeg/);
  assert.deepEqual(Buffer.from(await uploadedPhoto.arrayBuffer()), image);

  const withoutManualCode = await fetch(`${origin}/api/assets`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      branchId: "1",
      name: "Aset tanpa kode manual",
      category: "Furniture",
      quantityInitial: "1",
      assetValuePerUnit: "0",
      condition: "Baik"
    })
  });
  assert.equal(withoutManualCode.status, 201);
  assert.equal((await withoutManualCode.json()).code, "AST-000001");
});
