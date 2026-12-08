const assert = require("node:assert/strict");
const { after, test } = require("node:test");
const { createApp } = require("../server/app");

const branches = [{ id: "1", name: "Kantor Cabang Bekasi" }];
const pool = {
  async query(sql) {
    if (sql.includes("FROM branches")) return { rows: branches };
    if (sql.includes("WITH stock")) return { rows: [] };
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
  assert.match(html, /PIN dikelola terpisah/);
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
  assert.doesNotMatch(assetPage, /id="asset-table"/);
  assert.match(inventoryPage, /id="inventory-branch"/);
  assert.match(inventoryPage, /id="inventory-export-pdf"/);
  assert.match(inventoryPage, /id="inventory-export-xlsx"/);
  assert.match(inventoryPage, /<colgroup>(?:<col>){10}<\/colgroup>/);
  assert.doesNotMatch(inventoryPage, /<th>Cabang<\/th>/);
  assert.match(inventoryPage, /id="asset-table"/);
  assert.match(inventoryPage, /id="inventory-totals"/);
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
