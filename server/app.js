const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");

const SESSION_COOKIE = "regional01_internal";
const SESSION_SECONDS = 8 * 60 * 60;
const PIN_SALT = "regional-01-jabar-internal-pin-v1";

function createApp({ pool, pin, cookieSecret, production = false }) {
  const app = express();
  const pinHash = crypto.scryptSync(pin, PIN_SALT, 32);
  const failedAttempts = new Map();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  function sign(value) {
    return crypto.createHmac("sha256", cookieSecret).update(value).digest("base64url");
  }

  function authenticated(req) {
    const cookieHeader = req.headers.cookie || "";
    const raw = cookieHeader.split(";").map((part) => part.trim())
      .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
    if (!raw) return false;
    let token;
    try {
      token = decodeURIComponent(raw.slice(SESSION_COOKIE.length + 1));
    } catch {
      return false;
    }
    const separator = token.indexOf(".");
    if (separator < 1) return false;
    const expires = token.slice(0, separator);
    const signature = token.slice(separator + 1);
    if (!/^\d+$/.test(expires) || Number(expires) <= Math.floor(Date.now() / 1000)) {
      return false;
    }
    const expected = Buffer.from(sign(expires));
    const received = Buffer.from(signature);
    return expected.length === received.length && crypto.timingSafeEqual(expected, received);
  }

  function requireInternal(req, res, next) {
    if (authenticated(req)) return next();
    return res.status(401).json({ error: "PIN diperlukan untuk mengakses fitur internal." });
  }

  function errorResponse(res, error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    if (error.code === "23505") {
      const message = error.constraint === "branches_name_key"
        ? "Nama cabang sudah terdaftar."
        : "Kode barang tersebut sudah digunakan di cabang ini.";
      return res.status(409).json({ error: message });
    }
    if (error.code === "23503") {
      return res.status(400).json({ error: "Data cabang, aset, atau lelang yang dipilih tidak ditemukan." });
    }
    console.error("API request failed:", error);
    return res.status(500).json({ error: "Terjadi kesalahan pada server." });
  }

  function asyncRoute(handler) {
    return (req, res) => Promise.resolve(handler(req, res)).catch((error) => errorResponse(res, error));
  }

  function requireValue(value, label) {
    if (value === undefined || value === null || String(value).trim() === "") {
      const error = new Error(`${label} wajib diisi.`);
      error.status = 400;
      throw error;
    }
    return String(value).trim();
  }

  function requireInteger(value, label, { minimum = 0 } = {}) {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < minimum || number > 2147483647) {
      const error = new Error(`${label} harus berupa bilangan bulat minimal ${minimum}.`);
      error.status = 400;
      throw error;
    }
    return number;
  }

  function requireMoney(value, label) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || !/^\d+(\.\d{1,2})?$/.test(String(value))) {
      const error = new Error(`${label} harus berupa nilai rupiah nol atau lebih, maksimal 2 angka desimal.`);
      error.status = 400;
      throw error;
    }
    return number.toFixed(2);
  }

  function requireDate(value, label) {
    const date = requireValue(value, label);
    const parsed = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
      || Number.isNaN(parsed.getTime())
      || parsed.toISOString().slice(0, 10) !== date) {
      const error = new Error(`${label} harus menggunakan format tanggal yang valid.`);
      error.status = 400;
      throw error;
    }
    return date;
  }

  async function getAssetFields(body) {
    return {
      branchId: requireInteger(body.branchId, "Cabang", { minimum: 1 }),
      code: requireValue(body.code, "Kode barang"),
      name: requireValue(body.name, "Nama barang"),
      category: requireValue(body.category, "Kategori"),
      photoUrl: String(body.photoUrl || "").trim(),
      quantityInitial: requireInteger(body.quantityInitial, "Qty awal", { minimum: 1 }),
      assetValuePerUnit: requireMoney(body.assetValuePerUnit, "Nilai aset per unit"),
      condition: requireValue(body.condition, "Kondisi barang"),
      notes: String(body.notes || "").trim()
    };
  }

  app.get("/api/auth/status", (req, res) => {
    res.json({ authenticated: authenticated(req) });
  });

  app.post("/api/auth", (req, res) => {
    const ip = req.ip;
    const now = Date.now();
    const attempts = (failedAttempts.get(ip) || []).filter((time) => now - time < 10 * 60 * 1000);
    if (attempts.length >= 8) {
      failedAttempts.set(ip, attempts);
      return res.status(429).json({ error: "Terlalu banyak percobaan. Coba lagi dalam 10 menit." });
    }
    const suppliedPin = String(req.body.pin || "");
    const suppliedHash = crypto.scryptSync(suppliedPin, PIN_SALT, 32);
    if (suppliedHash.length !== pinHash.length || !crypto.timingSafeEqual(suppliedHash, pinHash)) {
      attempts.push(now);
      failedAttempts.set(ip, attempts);
      return res.status(401).json({ error: "PIN tidak sesuai." });
    }
    failedAttempts.delete(ip);
    const expires = String(Math.floor(now / 1000) + SESSION_SECONDS);
    const token = `${expires}.${sign(expires)}`;
    res.setHeader("Set-Cookie",
      `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}${production ? "; Secure" : ""}`);
    return res.json({ authenticated: true });
  });

  app.delete("/api/auth", (req, res) => {
    res.setHeader("Set-Cookie",
      `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${production ? "; Secure" : ""}`);
    res.json({ authenticated: false });
  });

  app.get("/api/public/catalog", asyncRoute(async (_req, res) => {
    const { rows } = await pool.query(`
      WITH stock AS (
        SELECT a.id, a.branch_id, a.code, a.name, a.category, a.photo_url,
               a.quantity_initial - COALESCE(SUM(s.quantity_sold), 0)::int AS quantity_available
        FROM assets a
        LEFT JOIN auction_entries ae ON ae.asset_id = a.id
        LEFT JOIN sales s ON s.auction_entry_id = ae.id
        GROUP BY a.id
      ), latest_price AS (
        SELECT DISTINCT ON (asset_id) asset_id, unit_price, auction_date
        FROM auction_entries
        ORDER BY asset_id, auction_date DESC, id DESC
      )
      SELECT st.id, st.branch_id, b.name AS branch_name, st.code, st.name, st.category, st.photo_url,
             st.quantity_available, lp.unit_price, lp.auction_date
      FROM stock st
      JOIN branches b ON b.id = st.branch_id
      LEFT JOIN latest_price lp ON lp.asset_id = st.id
      WHERE st.quantity_available > 0
      ORDER BY b.name, st.name
    `);
    res.json(rows);
  }));

  app.get("/api/public/branches", asyncRoute(async (_req, res) => {
    const { rows } = await pool.query("SELECT id, name FROM branches ORDER BY name");
    res.json(rows);
  }));

  app.get("/api/branches", requireInternal, asyncRoute(async (_req, res) => {
    const { rows } = await pool.query("SELECT id, name FROM branches ORDER BY name");
    res.json(rows);
  }));

  app.post("/api/branches", requireInternal, asyncRoute(async (req, res) => {
    const name = requireValue(req.body.name, "Nama cabang");
    const { rows } = await pool.query(
      "INSERT INTO branches (name) VALUES ($1) RETURNING id, name",
      [name]
    );
    res.status(201).json(rows[0]);
  }));

  app.get("/api/dashboard", requireInternal, asyncRoute(async (_req, res) => {
    const [totals, branchRows] = await Promise.all([
      pool.query(`
        SELECT COALESCE(SUM(a.quantity_initial), 0)::int AS initial_units,
               COALESCE(SUM(a.quantity_initial * a.asset_value_per_unit), 0)::text AS asset_value,
               COALESCE((SELECT SUM(quantity_listed) FROM auction_entries), 0)::int AS auctioned_units,
               COALESCE((SELECT SUM(quantity_sold) FROM sales), 0)::int AS sold_units,
               COALESCE((SELECT SUM(total_price) FROM auction_entries), 0)::text AS auction_value
        FROM assets a
      `),
      pool.query(`
        SELECT b.id, b.name,
               COALESCE(SUM(a.quantity_initial), 0)::int AS initial_units,
               COALESCE(SUM(a.quantity_initial * a.asset_value_per_unit), 0)::text AS asset_value,
               COALESCE(SUM(au.auctioned), 0)::int AS auctioned_units,
               COALESCE(SUM(au.sold), 0)::int AS sold_units,
               COALESCE(SUM(au.auction_value), 0)::text AS auction_value
        FROM branches b
        LEFT JOIN assets a ON a.branch_id = b.id
        LEFT JOIN LATERAL (
          SELECT ae.asset_id,
                 SUM(ae.quantity_listed)::int AS auctioned,
                 SUM(COALESCE(s.sold, 0))::int AS sold,
                 SUM(ae.total_price) AS auction_value
          FROM auction_entries ae
          LEFT JOIN LATERAL (
            SELECT SUM(quantity_sold)::int AS sold FROM sales WHERE auction_entry_id = ae.id
          ) s ON TRUE
          WHERE ae.asset_id = a.id
          GROUP BY ae.asset_id
        ) au ON au.asset_id = a.id
        GROUP BY b.id
        ORDER BY b.name
      `)
    ]);
    const row = totals.rows[0];
    const branches = branchRows.rows.map((branch) => ({
      ...branch,
      available_units: branch.initial_units - branch.sold_units
    }));
    res.json({
      totals: {
        initial_units: row.initial_units,
        auctioned_units: row.auctioned_units,
        sold_units: row.sold_units,
        available_units: row.initial_units - row.sold_units,
        asset_value: row.asset_value,
        auction_value: row.auction_value
      },
      branches
    });
  }));

  app.get("/api/assets", requireInternal, asyncRoute(async (_req, res) => {
    const { rows } = await pool.query(`
      WITH auction_totals AS (
        SELECT asset_id, SUM(quantity_listed)::int AS quantity
        FROM auction_entries GROUP BY asset_id
      ), sold_totals AS (
        SELECT ae.asset_id, SUM(s.quantity_sold)::int AS quantity
        FROM sales s JOIN auction_entries ae ON ae.id = s.auction_entry_id
        GROUP BY ae.asset_id
      )
      SELECT a.id, a.branch_id, b.name AS branch_name, a.code, a.name, a.category,
             a.photo_url, a.quantity_initial, a.asset_value_per_unit, a.condition, a.notes,
             COALESCE(au.quantity, 0)::int AS auctioned_units,
             COALESCE(st.quantity, 0)::int AS sold_units
      FROM assets a
      JOIN branches b ON b.id = a.branch_id
      LEFT JOIN auction_totals au ON au.asset_id = a.id
      LEFT JOIN sold_totals st ON st.asset_id = a.id
      ORDER BY b.name, a.name
    `);
    res.json(rows.map((asset) => ({
      ...asset,
      available_units: asset.quantity_initial - asset.sold_units,
      unauctioned_units: asset.quantity_initial - asset.auctioned_units,
      auction_unsold_units: asset.auctioned_units - asset.sold_units
    })));
  }));

  app.post("/api/assets", requireInternal, asyncRoute(async (req, res) => {
    const asset = await getAssetFields(req.body);
    const { rows } = await pool.query(`
      INSERT INTO assets (branch_id, code, name, category, photo_url, quantity_initial,
                          asset_value_per_unit, condition, notes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
    `, [
      asset.branchId, asset.code, asset.name, asset.category, asset.photoUrl,
      asset.quantityInitial, asset.assetValuePerUnit, asset.condition, asset.notes
    ]);
    res.status(201).json(rows[0]);
  }));

  app.put("/api/assets/:id", requireInternal, asyncRoute(async (req, res) => {
    const asset = await getAssetFields(req.body);
    const id = requireInteger(req.params.id, "ID aset", { minimum: 1 });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query("SELECT id FROM assets WHERE id = $1 FOR UPDATE", [id]);
      if (!current.rowCount) {
        const error = new Error("Aset tidak ditemukan.");
        error.status = 404;
        throw error;
      }
      const listed = await client.query(
        "SELECT COALESCE(SUM(quantity_listed), 0)::int AS quantity FROM auction_entries WHERE asset_id = $1",
        [id]
      );
      if (asset.quantityInitial < listed.rows[0].quantity) {
        const error = new Error("Qty awal tidak boleh lebih kecil dari jumlah yang sudah masuk daftar lelang.");
        error.status = 409;
        throw error;
      }
      const { rows } = await client.query(`
        UPDATE assets
        SET branch_id = $1, code = $2, name = $3, category = $4, photo_url = $5,
            quantity_initial = $6, asset_value_per_unit = $7, condition = $8, notes = $9
        WHERE id = $10 RETURNING *
      `, [
        asset.branchId, asset.code, asset.name, asset.category, asset.photoUrl,
        asset.quantityInitial, asset.assetValuePerUnit, asset.condition, asset.notes, id
      ]);
      await client.query("COMMIT");
      res.json(rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  app.get("/api/auctions", requireInternal, asyncRoute(async (req, res) => {
    const values = [];
    const filter = req.query.branchId ? (values.push(req.query.branchId), `WHERE b.id = $1`) : "";
    const { rows } = await pool.query(`
      SELECT ae.id, a.id AS asset_id, b.id AS branch_id, b.name AS branch_name,
             a.code, a.name AS asset_name, ae.quantity_listed,
             COALESCE(SUM(s.quantity_sold), 0)::int AS quantity_sold,
             ae.quantity_listed - COALESCE(SUM(s.quantity_sold), 0)::int AS quantity_unsold,
             ae.unit_price, ae.total_price, ae.auction_date, ae.notes
      FROM auction_entries ae
      JOIN assets a ON a.id = ae.asset_id
      JOIN branches b ON b.id = a.branch_id
      LEFT JOIN sales s ON s.auction_entry_id = ae.id
      ${filter}
      GROUP BY ae.id, a.id, b.id
      ORDER BY ae.auction_date DESC, ae.id DESC
    `, values);
    res.json(rows);
  }));

  app.post("/api/auctions", requireInternal, asyncRoute(async (req, res) => {
    const assetId = requireInteger(req.body.assetId, "Barang", { minimum: 1 });
    const quantity = requireInteger(req.body.quantityListed, "Jumlah masuk lelang", { minimum: 1 });
    const unitPrice = requireMoney(req.body.unitPrice, "Harga satuan lelang");
    const totalPrice = requireMoney(req.body.totalPrice, "Harga total lelang");
    const auctionDate = requireDate(req.body.auctionDate, "Tanggal lelang");
    const notes = String(req.body.notes || "").trim();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const asset = await client.query("SELECT id, quantity_initial FROM assets WHERE id = $1 FOR UPDATE", [assetId]);
      if (!asset.rowCount) {
        const error = new Error("Aset tidak ditemukan.");
        error.status = 404;
        throw error;
      }
      const listed = await client.query(
        "SELECT COALESCE(SUM(quantity_listed), 0)::int AS quantity FROM auction_entries WHERE asset_id = $1",
        [assetId]
      );
      if (quantity > asset.rows[0].quantity_initial - listed.rows[0].quantity) {
        const error = new Error("Jumlah masuk lelang melebihi stok yang belum pernah dilelang.");
        error.status = 409;
        throw error;
      }
      const { rows } = await client.query(`
        INSERT INTO auction_entries (asset_id, quantity_listed, unit_price, total_price, auction_date, notes)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING *
      `, [assetId, quantity, unitPrice, totalPrice, auctionDate, notes]);
      await client.query("COMMIT");
      res.status(201).json(rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  app.get("/api/sales", requireInternal, asyncRoute(async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT s.id, s.auction_entry_id, b.id AS branch_id, b.name AS branch_name,
             a.code, a.name AS asset_name, s.quantity_sold, s.unit_price,
             s.total_price, s.sale_date, s.notes
      FROM sales s
      JOIN auction_entries ae ON ae.id = s.auction_entry_id
      JOIN assets a ON a.id = ae.asset_id
      JOIN branches b ON b.id = a.branch_id
      ORDER BY s.sale_date DESC, s.id DESC
    `);
    res.json(rows);
  }));

  app.post("/api/sales", requireInternal, asyncRoute(async (req, res) => {
    const auctionId = requireInteger(req.body.auctionEntryId, "Daftar lelang", { minimum: 1 });
    const quantity = requireInteger(req.body.quantitySold, "Jumlah terjual", { minimum: 1 });
    const unitPrice = requireMoney(req.body.unitPrice, "Harga satuan terjual");
    const totalPrice = requireMoney(req.body.totalPrice, "Harga total terjual");
    const saleDate = requireDate(req.body.saleDate, "Tanggal penjualan");
    const notes = String(req.body.notes || "").trim();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const auction = await client.query(
        "SELECT id, quantity_listed FROM auction_entries WHERE id = $1 FOR UPDATE",
        [auctionId]
      );
      if (!auction.rowCount) {
        const error = new Error("Daftar lelang tidak ditemukan.");
        error.status = 404;
        throw error;
      }
      const sold = await client.query(
        "SELECT COALESCE(SUM(quantity_sold), 0)::int AS quantity FROM sales WHERE auction_entry_id = $1",
        [auctionId]
      );
      if (quantity > auction.rows[0].quantity_listed - sold.rows[0].quantity) {
        const error = new Error("Jumlah terjual melebihi sisa barang pada daftar lelang ini.");
        error.status = 409;
        throw error;
      }
      const { rows } = await client.query(`
        INSERT INTO sales (auction_entry_id, quantity_sold, unit_price, total_price, sale_date, notes)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING *
      `, [auctionId, quantity, unitPrice, totalPrice, saleDate, notes]);
      await client.query("COMMIT");
      res.status(201).json(rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  app.get("/api/reports/branches", requireInternal, asyncRoute(async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT b.id, b.name,
             COALESCE(SUM(a.quantity_initial), 0)::int AS initial_units,
             COALESCE(SUM(a.quantity_initial * a.asset_value_per_unit), 0)::text AS asset_value,
             COALESCE(SUM(au.auctioned), 0)::int AS auctioned_units,
             COALESCE(SUM(au.sold), 0)::int AS sold_units,
             COALESCE(SUM(au.auction_value), 0)::text AS auction_value
      FROM branches b
      LEFT JOIN assets a ON a.branch_id = b.id
      LEFT JOIN LATERAL (
        SELECT ae.asset_id, SUM(ae.quantity_listed)::int AS auctioned,
               SUM(COALESCE(s.sold, 0))::int AS sold,
               SUM(ae.total_price) AS auction_value
        FROM auction_entries ae
        LEFT JOIN LATERAL (
          SELECT SUM(quantity_sold)::int AS sold FROM sales WHERE auction_entry_id = ae.id
        ) s ON TRUE
        WHERE ae.asset_id = a.id
        GROUP BY ae.asset_id
      ) au ON au.asset_id = a.id
      GROUP BY b.id
      ORDER BY b.name
    `);
    res.json(rows.map((branch) => ({
      ...branch,
      available_units: branch.initial_units - branch.sold_units
    })));
  }));

  app.use("/api", (_req, res) => res.status(404).json({ error: "Endpoint tidak ditemukan." }));
  app.use(express.static(path.join(__dirname, "..", "public")));
  app.get(/.*/, (_req, res) => res.sendFile(path.join(__dirname, "..", "public", "index.html")));

  return app;
}

module.exports = { createApp };
