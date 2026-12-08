const assert = require("node:assert/strict");
const { after, test } = require("node:test");
const { addCalendarMonths, createApp } = require("../server/app");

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
  cookieSecret: "test-cookie-secret-that-is-long-enough-1234567890",
  basePath: "/regional2"
}).listen(0, "127.0.0.1");
const ready = new Promise((resolve) => server.once("listening", resolve));

after(() => new Promise((resolve, reject) => {
  server.close((error) => error ? reject(error) : resolve());
}));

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
});

test("calendar month expiry clamps to the last day of shorter months", () => {
  assert.equal(
    addCalendarMonths(new Date("2026-01-31T12:00:00.000Z"), 5).toISOString(),
    "2026-06-30T12:00:00.000Z"
  );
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
  assert.match(assetPage, /id="asset-bulk-form"/);
  assert.match(assetPage, /id="asset-bulk-template"/);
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
});
