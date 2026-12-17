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
const reportTotals = {
  transaction_count: 3,
  total_quantity: 6,
  total_value: "300000.00",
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
          {
            row_type: "total",
            transaction_count: reportTotals.transaction_count,
            quantity_sold: reportTotals.total_quantity,
            total_value: reportTotals.total_value,
            last_updated_at: reportTotals.last_updated_at
          }
        ]
      };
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
  assert.match(html, /src="\/assets\/cms-maju-logo\.jpg"/);
  assert.match(html, /Download Word/);
  assert.match(html, /PIN dikelola terpisah/);

  const portalScript = await fetch(`${origin}/portal.js`);
  assert.equal(portalScript.status, 200);
  const script = await portalScript.text();
  assert.match(script, /\["II Yulianto", "Manager Ops"\]/);
  assert.doesNotMatch(script, /\["Yulianto", "Manager Ops II"\]/);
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
  assert.match(reportQuerySql, /SUM\(quantity_sold\)::int AS quantity_sold/);
  assert.match(reportQuerySql, /GROUP BY branch_id, branch_name, asset_id, asset_name, sale_date/);
  const data = await response.json();
  assert.equal(data.region, "Regional 1 Jawa Barat");
  assert.equal(data.branchLabel, "Kantor Cabang Bekasi");
  assert.deepEqual(data.totals, { transactionCount: 3, totalQuantity: 6, totalValue: "300000.00" });
  assert.deepEqual(data.rows.map((row) => row.asset_name), ["Regulator Gas", "Kompor Gas", "Lemari Pakaian"]);
  assert.equal(data.rows[0].sold_date, "2026-06-02");
  assert.equal(data.rows[0].quantity_sold, 2);
  assert.equal(data.lastUpdatedAt, reportTotals.last_updated_at);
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
  assert.ok(portalHtml.indexOf("Tanggal Terjual</th>") < portalHtml.indexOf("Nama Produk</th>"));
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
  for (const condition of ["Baik", "Rusak ringan", "Rusak berat", "Lainnya"]) {
    assert.ok(inventoryPage.includes(`<th>${condition}</th>`));
  }
  assert.doesNotMatch(inventoryPage, /<th>Kondisi<\/th>/);
  const links = [...html.matchAll(/<a class="nav-item" data-view="([^"]+)" href="#([^"]+)"/g)];
  assert.equal(links.length, 9);
  for (const [, view, destination] of links) assert.equal(destination, view);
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
