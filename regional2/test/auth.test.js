const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");
const JSZip = require("jszip");
const { addCalendarMonths, createApp } = require("../server/app");

const branches = [{ id: "1", name: "Kantor Cabang Bekasi" }];
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "regional2-photo-test-"));
let insertedAssetValues;
let insertedAssetSql;
let salesQueryValues;
let reportQueryValues;
const reportRows = [{
  branch_name: "Kantor Cabang Bekasi",
  asset_name: "Laptop",
  sold_date: "2026-06-02",
  transaction_count: 1,
  quantity_sold: 2,
  sold_value: "30000.00"
}];
const reportTotals = {
  transaction_count: 1,
  total_quantity: 2,
  total_value: "30000.00",
  last_updated_at: "2026-06-02T09:00:00.000Z"
};
const pool = {
  async query(sql, values) {
    if (sql.includes("WITH filtered_sales AS")) {
      reportQueryValues = values;
      return {
        rows: [
          ...reportRows.map((row) => ({ ...row, row_type: "detail" })),
          { row_type: "total", quantity_sold: reportTotals.total_quantity, ...reportTotals }
        ]
      };
    }
    if (sql.includes("SELECT name FROM branches")) {
      const branch = branches.find((item) => item.id === String(values[0]));
      return { rows: branch ? [branch] : [], rowCount: branch ? 1 : 0 };
    }
    if (sql.includes("FROM sales s")) {
      salesQueryValues = values;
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
  basePath: "/regional2",
  uploadDir
}).listen(0, "127.0.0.1");
const ready = new Promise((resolve) => server.once("listening", resolve));

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

test("public catalog is readable and the internal PIN session lasts five calendar months", async () => {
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

  const loginStartedAt = Date.now();
  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get("set-cookie");
  assert.match(setCookie, /^regional02_internal=/);
  assert.match(setCookie, /Path=\/regional2/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  const cookie = setCookie.split(";")[0];
  const expires = Number(decodeURIComponent(cookie.split("=")[1]).split(".")[0]);
  const expectedExpiry = Math.floor(addCalendarMonths(new Date(loginStartedAt), 5).getTime() / 1000);
  const maxAge = Number(setCookie.match(/Max-Age=(\d+)/)[1]);
  assert.ok(Math.abs(expires - expectedExpiry) <= 1);
  assert.ok(Math.abs(maxAge - (expires - Math.floor(loginStartedAt / 1000))) <= 1);

  const allowed = await fetch(`${origin}/api/branches`, { headers: { Cookie: cookie } });
  assert.equal(allowed.status, 200);
  assert.deepEqual(await allowed.json(), branches);

  const sales = await fetch(
    `${origin}/api/sales?fromDate=2026-01-01&toDate=2026-12-31`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(sales.status, 200);
  assert.deepEqual(await sales.json(), []);
  assert.deepEqual(salesQueryValues, ["2026-01-01", "2026-12-31"]);
});

test("calendar month expiry clamps to the last day of shorter months", () => {
  assert.equal(
    addCalendarMonths(new Date("2026-01-31T12:00:00.000Z"), 5).toISOString(),
    "2026-06-30T12:00:00.000Z"
  );
});

test("sold-asset reports require the Regional 2 session and only query the Regional 2 database", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  reportQueryValues = undefined;
  const denied = await fetch(`${origin}/api/reports/sold-assets?branchId=1`);
  assert.equal(denied.status, 401);
  assert.equal(reportQueryValues, undefined);

  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const response = await fetch(
    `${origin}/api/reports/sold-assets?fromDate=2026-01-01&toDate=2026-12-31&branchId=1`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(response.status, 200);
  assert.deepEqual(reportQueryValues, ["2026-01-01", "2026-12-31", 1]);
  const data = await response.json();
  assert.equal(data.region, "Regional 2");
  assert.equal(data.branchLabel, "Kantor Cabang Bekasi");
  assert.deepEqual(data.totals, { transactionCount: 1, totalQuantity: 2, totalValue: "30000.00" });
  assert.equal(data.rows[0].sold_date, "2026-06-02");
  assert.equal(data.rows[0].quantity_sold, 2);

  const word = await fetch(`${origin}/api/reports/sold-assets.docx`, {
    headers: { Cookie: cookie }
  });
  assert.equal(word.status, 200);
  const wordZip = await JSZip.loadAsync(await word.arrayBuffer());
  const document = await wordZip.file("word/document.xml").async("string");
  assert.match(document, /II Yulianto/);
  assert.match(document, /Manager Ops/);
  assert.doesNotMatch(document, /Manager Ops II/);
});

test("each menu item is a navigable link", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(origin);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<h1>Masuk ke Regional2-Jabar<\/h1>/);
  assert.match(html, /href="styles\.css"/);
  assert.match(html, /src="asset-csv\.js"/);
  assert.match(html, /src="app\.js"/);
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
  assert.match(assetPage, /id="asset-bulk-form"/);
  assert.match(assetPage, /id="asset-bulk-template"/);
  assert.doesNotMatch(assetPage, /id="asset-table"/);
  assert.match(inventoryPage, /id="inventory-branch"/);
  assert.match(inventoryPage, /id="inventory-export-pdf"/);
  assert.match(inventoryPage, /id="inventory-export-xlsx"/);
  assert.match(inventoryPage, /<colgroup>(?:<col>){7}<col class="inventory-unsold-column"><col><col><col class="inventory-action-column"><\/colgroup>/);
  assert.match(inventoryPage, /<th class="inventory-action-column">Aksi<\/th>/);
  assert.match(inventoryPage, /<th class="inventory-unsold-column">Lelang belum terjual<\/th>/);
  assert.doesNotMatch(inventoryPage, /<th>Cabang<\/th>/);
  assert.match(inventoryPage, /id="asset-table"/);
  assert.match(inventoryPage, /id="inventory-totals"/);
  assert.match(html, /id="asset-edit-form"/);
  for (const condition of ["Baik", "Rusak ringan", "Rusak berat", "Lainnya"]) {
    assert.ok(inventoryPage.includes(`<th>${condition}</th>`));
  }
  assert.doesNotMatch(inventoryPage, /<th>Kondisi<\/th>/);
  const links = [...html.matchAll(/<a class="nav-item" data-view="([^"]+)" href="#([^"]+)"/g)];
  assert.equal(links.length, 9);
  for (const [, view, destination] of links) assert.equal(destination, view);
});

test("Regional 2 uploaded photos use the regional URL prefix", async () => {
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
  assert.match(asset.photo_url, /^\/regional2\/uploads\/[a-f0-9]{32}\.jpg$/);
  assert.equal(insertedAssetValues[3], asset.photo_url);

  const uploadedPhoto = await fetch(`${origin}${asset.photo_url.replace("/regional2", "")}`);
  assert.equal(uploadedPhoto.status, 200);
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
