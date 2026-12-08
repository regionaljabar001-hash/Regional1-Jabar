const assert = require("node:assert/strict");
const { after, test } = require("node:test");
const JSZip = require("jszip");
const { createApp } = require("../server/app");

const assets = [
  {
    id: 1,
    branch_id: 1,
    branch_name: "Kantor Cabang Bekasi",
    code: "BKS-001",
    name: "Meja Kerja",
    category: "Furniture",
    photo_url: "",
    quantity_initial: 2,
    asset_value_per_unit: "0.00",
    condition: "Baik",
    notes: "",
    auctioned_units: 1,
    sold_units: 0
  },
  {
    id: 2,
    branch_id: 2,
    branch_name: "Kantor Cabang Tangerang",
    code: "TNG-001",
    name: "Monitor",
    category: "Elektronik",
    photo_url: "",
    quantity_initial: 3,
    asset_value_per_unit: "0.00",
    condition: "Rusak ringan",
    notes: "",
    auctioned_units: 2,
    sold_units: 1
  }
];

const pool = {
  async query(sql, values = []) {
    if (sql.includes("SELECT name FROM branches")) {
      const branch = assets.find((asset) => asset.branch_id === values[0]);
      return { rows: branch ? [{ name: branch.branch_name }] : [] };
    }
    if (sql.includes("WITH auction_totals")) {
      const rows = values.length
        ? assets.filter((asset) => asset.branch_id === values[0])
        : assets;
      return { rows };
    }
    throw new Error(`Unexpected query in test: ${sql}`);
  }
};

const server = createApp({
  pool,
  pin: "regional-pin-123",
  cookieSecret: "test-cookie-secret-that-is-long-enough-1234567890"
}).listen(0, "127.0.0.1");
const ready = new Promise((resolve) => server.once("listening", resolve));

after(() => new Promise((resolve, reject) => {
  server.close((error) => error ? reject(error) : resolve());
}));

function getCellValue(xml, reference) {
  const body = xml.match(new RegExp(`<c r="${reference}"[^>]*>([\\s\\S]*?)</c>`))?.[1];
  assert.ok(body, `missing cell ${reference}`);
  const numeric = body.match(/<v>([^<]+)<\/v>/);
  if (numeric) return Number(numeric[1]);
  return body.match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1]
    ?.replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

test("XLSX inventory export requires PIN and respects the selected branch", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const denied = await fetch(`${origin}/api/assets/export.xlsx?branch_id=2`);
  assert.equal(denied.status, 401);

  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const response = await fetch(`${origin}/api/assets/export.xlsx?branch_id=2`, {
    headers: { Cookie: cookie }
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /spreadsheetml\.sheet/);
  assert.match(response.headers.get("content-disposition"), /filename="daftar-inventaris-/);

  const zip = await JSZip.loadAsync(Buffer.from(await response.arrayBuffer()));
  const xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  const workbookXml = await zip.file("xl/workbook.xml").async("string");
  assert.match(xml, /<pageSetup orientation="portrait"/);
  assert.match(xml, /<dimension ref="A1:J\d+"/);
  assert.match(workbookXml, /<sheet name="Daftar Inventaris"/);
  assert.equal(getCellValue(xml, "A5"), "Kantor Cabang Tangerang");
  assert.equal(getCellValue(xml, "A6"), "Monitor");
  assert.equal(getCellValue(xml, "B6"), 0);
  assert.equal(getCellValue(xml, "C6"), 2);
  assert.equal(getCellValue(xml, "F6"), 3);
  assert.equal(getCellValue(xml, "G6"), 1);
  assert.equal(getCellValue(xml, "H6"), 1);
  assert.equal(getCellValue(xml, "I6"), 1);
  assert.equal(getCellValue(xml, "J6"), 2);
  assert.equal(getCellValue(xml, "A7"), "SUBTOTAL Kantor Cabang Tangerang · 1 jenis barang");
  assert.equal(getCellValue(xml, "C7"), 2);
  assert.equal(getCellValue(xml, "J7"), 2);
  assert.equal(getCellValue(xml, "A8"), "TOTAL · 1 jenis barang");
  assert.equal(getCellValue(xml, "C8"), 2);
  assert.equal(getCellValue(xml, "J8"), 2);
  assert.equal((xml.match(/SUBTOTAL /g) || []).length, 1);

  const allResponse = await fetch(`${origin}/api/assets/export.xlsx`, {
    headers: { Cookie: cookie }
  });
  assert.equal(allResponse.status, 200);
  const allZip = await JSZip.loadAsync(Buffer.from(await allResponse.arrayBuffer()));
  const allXml = await allZip.file("xl/worksheets/sheet1.xml").async("string");
  assert.equal(getCellValue(allXml, "A5"), "Kantor Cabang Bekasi");
  assert.match(getCellValue(allXml, "A7"), /^SUBTOTAL Kantor Cabang Bekasi/);
  assert.equal(getCellValue(allXml, "A8"), "Kantor Cabang Tangerang");
  assert.match(getCellValue(allXml, "A10"), /^SUBTOTAL Kantor Cabang Tangerang/);
  assert.equal(getCellValue(allXml, "A11"), "TOTAL · 2 jenis barang");
  assert.equal(getCellValue(allXml, "J11"), 4);
  assert.equal((allXml.match(/SUBTOTAL /g) || []).length, 2);
});
