const assert = require("node:assert/strict");
const { after, test } = require("node:test");
const { createApp } = require("../server/app");

const branches = [{ id: 1, name: "Kantor Cabang Bekasi" }];
const transactions = [];
let duplicateCode = "";

const pool = {
  async query(sql) {
    throw new Error(`Unexpected pool query in bulk test: ${sql}`);
  },
  async connect() {
    const calls = [];
    transactions.push(calls);
    return {
      async query(sql, values = []) {
        const statement = sql.trim();
        calls.push(statement.split(/\s+/, 1)[0].toUpperCase());
        if (statement === "BEGIN" || statement === "COMMIT" || statement === "ROLLBACK") {
          return { rows: [] };
        }
        if (statement.startsWith("SELECT id FROM branches")) {
          return {
            rows: branches.filter((branch) => String(branch.id) === String(values[0]))
          };
        }
        if (statement.startsWith("INSERT INTO assets")) {
          if (values[1] === duplicateCode) {
            const error = new Error("Duplicate asset code");
            error.code = "23505";
            throw error;
          }
          return { rows: [] };
        }
        throw new Error(`Unexpected client query in bulk test: ${sql}`);
      },
      release() {
        calls.push("RELEASE");
      }
    };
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

function asset(code) {
  return {
    branchId: 1,
    code,
    name: `Barang ${code}`,
    category: "Furniture",
    photoUrl: "",
    quantityInitial: "2",
    assetValuePerUnit: "1000",
    condition: "Baik",
    notes: ""
  };
}

test("bulk asset import is PIN-protected and rolls back all rows on duplicate codes", async () => {
  await ready;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const denied = await fetch(`${origin}/api/assets/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ assets: [asset("A-1")] })
  });
  assert.equal(denied.status, 401);
  assert.equal(transactions.length, 0);

  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const valid = await fetch(`${origin}/api/assets/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ assets: [asset("A-1"), asset("A-2")] })
  });
  assert.equal(valid.status, 201);
  assert.deepEqual(await valid.json(), { imported: 2 });
  assert.ok(transactions[0].includes("COMMIT"));
  assert.ok(transactions[0].includes("RELEASE"));

  duplicateCode = "DUP-2";
  const duplicate = await fetch(`${origin}/api/assets/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ assets: [asset("DUP-1"), asset("DUP-2")] })
  });
  assert.equal(duplicate.status, 409);
  assert.match((await duplicate.json()).error, /Baris 3/);
  assert.ok(transactions[1].includes("ROLLBACK"));
  assert.ok(!transactions[1].includes("COMMIT"));
  assert.ok(transactions[1].includes("RELEASE"));

  const missingBranchAsset = asset("A-3");
  missingBranchAsset.branchId = 999;
  const missingBranch = await fetch(`${origin}/api/assets/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ assets: [missingBranchAsset] })
  });
  assert.equal(missingBranch.status, 400);
  assert.match((await missingBranch.json()).error, /Baris 2: cabang tidak ditemukan/);
  assert.ok(transactions[2].includes("ROLLBACK"));
  assert.ok(!transactions[2].includes("COMMIT"));
});

test("bulk asset import rejects empty or oversized batches before opening a transaction", async () => {
  await ready;
  const previousTransactions = transactions.length;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${origin}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: "regional-pin-123" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const empty = await fetch(`${origin}/api/assets/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ assets: [] })
  });
  assert.equal(empty.status, 400);
  const oversized = await fetch(`${origin}/api/assets/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ assets: Array.from({ length: 501 }, () => asset("A")) })
  });
  assert.equal(oversized.status, 400);
  assert.equal(transactions.length, previousTransactions);
});
