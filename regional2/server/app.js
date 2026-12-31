const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const express = require("express");
const JSZip = require("jszip");
const PDFDocument = require("pdfkit");
const sharedReportModule = path.resolve(__dirname, "../shared/sold-assets-report");
const reportModule = fsSync.existsSync(`${sharedReportModule}.js`)
  ? sharedReportModule
  : path.resolve(__dirname, "../../shared/sold-assets-report");
const {
  createSoldAssetsExcel,
  createSoldAssetsPdf,
  createSoldAssetsWord,
  getAuctionDeductions,
  getSoldAssetsReport,
  summarizeAuctionFinances
} = require(reportModule);

const MAX_PHOTO_BYTES = 600 * 1024;
const SESSION_COOKIE = "regional02_internal";
const SESSION_MONTHS = 5;
const PIN_SALT = "regional-02-jabar-internal-pin-v1";
const INVENTORY_CONDITIONS = ["Baik", "Rusak ringan", "Rusak berat", "Lainnya"];
const ASSET_CATEGORIES = [
  "Inventaris Kantor",
  "Perlengkapan Tidur",
  "Elektronik",
  "Furniture",
  "Keamanan",
  "Peralatan Dapur"
];

function addCalendarMonths(value, months) {
  const date = new Date(value);
  const originalDay = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(originalDay, lastDay));
  return date;
}

async function getAssets(pool, branchId) {
  const values = branchId ? [branchId] : [];
  const branchFilter = branchId ? "WHERE a.branch_id = $1" : "";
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
    ${branchFilter}
    ORDER BY b.name, a.name
  `, values);
  return rows.map((asset) => ({
    ...asset,
    available_units: asset.quantity_initial - asset.sold_units,
    unauctioned_units: asset.quantity_initial - asset.auctioned_units,
    auction_unsold_units: asset.auctioned_units - asset.sold_units
  }));
}

function summarizeAssets(assets) {
  const totals = {
    initial: 0,
    unauctioned: 0,
    auctionUnsold: 0,
    sold: 0,
    available: 0,
    conditions: { "Baik": 0, "Rusak ringan": 0, "Rusak berat": 0, "Lainnya": 0 }
  };
  for (const asset of assets) {
    const condition = INVENTORY_CONDITIONS.includes(asset.condition) ? asset.condition : "Lainnya";
    totals.initial += Number(asset.quantity_initial);
    totals.unauctioned += Number(asset.unauctioned_units);
    totals.auctionUnsold += Number(asset.auction_unsold_units);
    totals.sold += Number(asset.sold_units);
    totals.available += Number(asset.available_units);
    totals.conditions[condition] += Number(asset.available_units);
  }
  return totals;
}

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;"
  })[character]);
}

function columnName(index) {
  let name = "";
  while (index > 0) {
    const remainder = (index - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    index = Math.floor((index - 1) / 26);
  }
  return name;
}

function worksheetCell(value, reference, rowStyle = 0) {
  if (value === null || value === undefined || value === "") return "";
  const style = typeof value === "number" ? 3 : rowStyle;
  const styleAttribute = style ? ` s="${style}"` : "";
  if (typeof value === "number") {
    return `<c r="${reference}"${styleAttribute}><v>${value}</v></c>`;
  }
  return `<c r="${reference}"${styleAttribute} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

async function createInventoryWorkbook(assets, branchLabel) {
  const totals = summarizeAssets(assets);
  const groups = new Map();
  const rows = [
    { values: ["Daftar Inventaris Aset"], style: 1, merge: true },
    {
      values: [`Tanggal ekspor: ${new Date().toISOString().slice(0, 10)} · Filter cabang: ${branchLabel}`],
      merge: true
    },
    { values: [] },
    {
      values: [
        "Barang", "Baik (unit)", "Rusak ringan (unit)", "Rusak berat (unit)",
        "Lainnya (unit)", "Aset awal (unit)", "Belum dilelang (unit)",
        "Lelang belum terjual (unit)", "Terjual (unit)", "Tersedia (unit)"
      ],
      style: 2
    }
  ];
  for (const asset of assets) {
    if (!groups.has(asset.branch_name)) groups.set(asset.branch_name, []);
    groups.get(asset.branch_name).push(asset);
  }

  for (const [branchName, branchAssets] of groups) {
    const branchTotals = summarizeAssets(branchAssets);
    rows.push({
      values: [branchName],
      style: 2,
      merge: true
    });
    for (const asset of branchAssets) {
      const condition = INVENTORY_CONDITIONS.includes(asset.condition) ? asset.condition : "Lainnya";
      const conditionUnits = INVENTORY_CONDITIONS.map((label) =>
        label === condition ? Number(asset.available_units) : 0
      );
      rows.push({ values: [
        asset.name,
        ...conditionUnits,
        Number(asset.quantity_initial),
        Number(asset.unauctioned_units),
        Number(asset.auction_unsold_units),
        Number(asset.sold_units),
        Number(asset.available_units)
      ] });
    }
    rows.push({
      values: [
        `SUBTOTAL ${branchName} · ${branchAssets.length} jenis barang`,
        branchTotals.conditions["Baik"],
        branchTotals.conditions["Rusak ringan"],
        branchTotals.conditions["Rusak berat"],
        branchTotals.conditions["Lainnya"],
        branchTotals.initial,
        branchTotals.unauctioned,
        branchTotals.auctionUnsold,
        branchTotals.sold,
        branchTotals.available
      ],
      style: 2
    });
  }

  rows.push({
    values: [
      `TOTAL · ${assets.length} jenis barang`,
      totals.conditions["Baik"],
      totals.conditions["Rusak ringan"],
      totals.conditions["Rusak berat"],
      totals.conditions["Lainnya"],
      totals.initial,
      totals.unauctioned,
      totals.auctionUnsold,
      totals.sold,
      totals.available
    ],
    style: 2
  });

  const merges = [];
  const xmlRows = rows.map((row, rowIndex) => {
    const rowNumber = rowIndex + 1;
    if (row.merge) merges.push(`A${rowNumber}:J${rowNumber}`);
    const cells = row.values.map((value, columnIndex) =>
      worksheetCell(value, `${columnName(columnIndex + 1)}${rowNumber}`, row.style)
    ).join("");
    return `<row r="${rowNumber}">${cells}</row>`;
  }).join("");
  const worksheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:J${rows.length}"/>
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  <cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="2" width="13" customWidth="1"/><col min="3" max="4" width="16" customWidth="1"/><col min="5" max="5" width="13" customWidth="1"/><col min="6" max="7" width="16" customWidth="1"/><col min="8" max="8" width="22" customWidth="1"/><col min="9" max="10" width="14" customWidth="1"/></cols>
  <sheetData>${xmlRows}</sheetData>
  <mergeCells count="${merges.length}">${merges.map((merge) => `<mergeCell ref="${merge}"/>`).join("")}</mergeCells>
  <pageMargins left="0.25" right="0.25" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>
  <pageSetup orientation="portrait" paperSize="9" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`);
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <bookViews><workbookView/></bookViews>
  <sheets><sheet name="Daftar Inventaris" sheetId="1" r:id="rId1"/></sheets>
</workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);
  zip.file("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts>
  <fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="16"/><color rgb="FF153F35"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF153F35"/><name val="Calibri"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF0F6F2"/><bgColor indexed="64"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`);
  zip.file("xl/worksheets/sheet1.xml", worksheet);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

function createApp({
  pool,
  pin,
  cookieSecret,
  production = false,
  basePath = "",
  uploadDir = path.join(__dirname, "..", "uploads")
}) {
  const app = express();
  const photoDirectory = path.resolve(uploadDir);
  const pinHash = crypto.scryptSync(pin, PIN_SALT, 32);
  const failedAttempts = new Map();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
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

  function requireAssetCategory(value) {
    const category = requireValue(value, "Kategori");
    if (!ASSET_CATEGORIES.includes(category)) {
      const error = new Error("Kategori harus dipilih dari daftar yang tersedia.");
      error.status = 400;
      throw error;
    }
    return category;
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

  function requireDepositStatus(value, defaultValue = "not_deposited") {
    const status = value === undefined || value === null || value === ""
      ? defaultValue
      : String(value);
    if (!["not_deposited", "deposited_regional", "deposited_hq"].includes(status)) {
      const error = new Error("Kategori setoran hasil lelang tidak valid.");
      error.status = 400;
      throw error;
    }
    return status;
  }

  async function getAssetFields(body, { requireCode = true } = {}) {
    return {
      branchId: requireInteger(body.branchId, "Cabang", { minimum: 1 }),
      code: requireCode ? requireValue(body.code, "Kode barang") : null,
      name: requireValue(body.name, "Nama barang"),
      category: requireAssetCategory(body.category),
      photoUrl: String(body.photoUrl || "").trim(),
      quantityInitial: requireInteger(body.quantityInitial, "Qty awal", { minimum: 1 }),
      assetValuePerUnit: requireMoney(body.assetValuePerUnit, "Nilai aset per unit"),
      condition: requireValue(body.condition, "Kondisi barang"),
      notes: String(body.notes || "").trim()
    };
  }

  async function saveUploadedPhoto(photoData) {
    const maxBase64Length = Math.ceil(MAX_PHOTO_BYTES / 3) * 4;
    if (typeof photoData !== "string"
      || photoData.length > maxBase64Length
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(photoData)) {
      const error = new Error("Format atau ukuran foto tidak valid.");
      error.status = 400;
      throw error;
    }
    const image = Buffer.from(photoData, "base64");
    if (image.length > MAX_PHOTO_BYTES
      || image.length < 4
      || image[0] !== 0xff
      || image[1] !== 0xd8
      || image[2] !== 0xff
      || image[image.length - 2] !== 0xff
      || image[image.length - 1] !== 0xd9) {
      const error = new Error("Foto harus berupa gambar JPG yang valid dengan ukuran maksimal 600 KB.");
      error.status = 400;
      throw error;
    }

    await fs.mkdir(photoDirectory, { recursive: true });
    const filename = `${crypto.randomBytes(16).toString("hex")}.jpg`;
    const filePath = path.join(photoDirectory, filename);
    await fs.writeFile(filePath, image, { flag: "wx", mode: 0o644 });
    const prefix = "/uploads/";
    const publicPath = `${basePath.replace(/\/+$/, "")}${prefix}${filename}`;
    return { filePath, photoUrl: publicPath };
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
    const expiresAt = addCalendarMonths(new Date(now), SESSION_MONTHS).getTime();
    const expires = String(Math.floor(expiresAt / 1000));
    const maxAge = Math.floor((expiresAt - now) / 1000);
    const token = `${expires}.${sign(expires)}`;
    res.setHeader("Set-Cookie",
      `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=${basePath || "/"}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${production ? "; Secure" : ""}`);
    return res.json({ authenticated: true });
  });

  app.delete("/api/auth", (req, res) => {
    res.setHeader("Set-Cookie",
      `${SESSION_COOKIE}=; Path=${basePath || "/"}; HttpOnly; SameSite=Strict; Max-Age=0${production ? "; Secure" : ""}`);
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

  app.get("/api/assets/export.xlsx", requireInternal, asyncRoute(async (req, res) => {
    const branchId = req.query.branch_id
      ? requireInteger(req.query.branch_id, "Cabang", { minimum: 1 })
      : null;
    let branchLabel = "Semua cabang";
    if (branchId) {
      const { rows } = await pool.query("SELECT name FROM branches WHERE id = $1", [branchId]);
      if (!rows.length) {
        const error = new Error("Cabang tidak ditemukan.");
        error.status = 404;
        throw error;
      }
      branchLabel = rows[0].name;
    }
    const assets = await getAssets(pool, branchId);
    const buffer = await createInventoryWorkbook(assets, branchLabel);
    res.set({
      "Cache-Control": "private, no-store",
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="daftar-inventaris-${new Date().toISOString().slice(0, 10)}.xlsx"`
    });
    res.send(Buffer.from(buffer));
  }));

  app.get("/api/assets", requireInternal, asyncRoute(async (req, res) => {
    const branchId = req.query.branch_id
      ? requireInteger(req.query.branch_id, "Cabang", { minimum: 1 })
      : null;
    res.json(await getAssets(pool, branchId));
  }));

  app.post("/api/assets", requireInternal, asyncRoute(async (req, res) => {
    const asset = await getAssetFields(req.body, { requireCode: false });
    const uploadedPhoto = req.body.photoData ? await saveUploadedPhoto(req.body.photoData) : null;
    if (uploadedPhoto) asset.photoUrl = uploadedPhoto.photoUrl;
    try {
      const { rows } = await pool.query(`
        WITH next_asset_id AS (
          SELECT nextval(pg_get_serial_sequence('assets', 'id')::regclass) AS id
        )
        INSERT INTO assets (id, branch_id, code, name, category, photo_url, quantity_initial,
                            asset_value_per_unit, condition, notes)
        SELECT id, $1, 'AST-' || LPAD(id::text, 6, '0'), $2, $3, $4, $5, $6, $7, $8
        FROM next_asset_id
        RETURNING *
      `, [
        asset.branchId, asset.name, asset.category, asset.photoUrl,
        asset.quantityInitial, asset.assetValuePerUnit, asset.condition, asset.notes
      ]);
      res.status(201).json(rows[0]);
    } catch (error) {
      if (uploadedPhoto) {
        await fs.unlink(uploadedPhoto.filePath).catch((cleanupError) => {
          console.error("Unable to remove unused uploaded photo:", cleanupError);
        });
      }
      throw error;
    }
  }));

  app.post("/api/assets/bulk", requireInternal, asyncRoute(async (req, res) => {
    const rows = req.body && req.body.assets;
    if (!Array.isArray(rows) || rows.length === 0) {
      const error = new Error("Pilih setidaknya satu aset untuk diimpor.");
      error.status = 400;
      throw error;
    }
    if (rows.length > 500) {
      const error = new Error("Maksimal 500 aset dapat diimpor dalam satu proses.");
      error.status = 400;
      throw error;
    }

    const assets = [];
    for (const [index, row] of rows.entries()) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        const error = new Error(`Baris ${index + 2}: data aset tidak valid.`);
        error.status = 400;
        throw error;
      }
      try {
        assets.push(await getAssetFields(row));
      } catch (error) {
        error.message = `Baris ${index + 2}: ${error.message}`;
        throw error;
      }
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const [index, asset] of assets.entries()) {
        const branch = await client.query("SELECT id FROM branches WHERE id = $1", [asset.branchId]);
        if (!branch.rows.length) {
          const error = new Error(`Baris ${index + 2}: cabang tidak ditemukan.`);
          error.status = 400;
          throw error;
        }
        try {
          await client.query(`
            INSERT INTO assets (branch_id, code, name, category, photo_url, quantity_initial,
                                asset_value_per_unit, condition, notes)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          `, [
            asset.branchId, asset.code, asset.name, asset.category, asset.photoUrl,
            asset.quantityInitial, asset.assetValuePerUnit, asset.condition, asset.notes
          ]);
        } catch (error) {
          if (error.code === "23505") {
            const duplicate = new Error(`Baris ${index + 2}: kode barang sudah terdaftar di cabang ini.`);
            duplicate.status = 409;
            throw duplicate;
          }
          throw error;
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    res.status(201).json({ imported: assets.length });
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
    const quantitySold = req.body.quantitySold === undefined || req.body.quantitySold === ""
      ? 0
      : requireInteger(req.body.quantitySold, "Jumlah terjual", { minimum: 0 });
    const saleUnitPrice = req.body.saleUnitPrice === undefined || req.body.saleUnitPrice === ""
      ? "0.00"
      : requireMoney(req.body.saleUnitPrice, "Harga satuan terjual");
    const saleTotalPrice = req.body.saleTotalPrice === undefined || req.body.saleTotalPrice === ""
      ? "0.00"
      : requireMoney(req.body.saleTotalPrice, "Harga total terjual");
    const saleDate = quantitySold > 0
      ? requireDate(req.body.saleDate, "Tanggal penjualan")
      : null;
    const depositStatus = requireDepositStatus(req.body.depositStatus);
    const notes = String(req.body.notes || "").trim();
    if (quantitySold > quantity) {
      const error = new Error("Jumlah terjual tidak boleh melebihi jumlah masuk lelang.");
      error.status = 400;
      throw error;
    }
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
      if (quantitySold > 0) {
        await client.query(`
          INSERT INTO sales (
            auction_entry_id, quantity_sold, unit_price, total_price,
            deposit_status, sale_date, notes
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7)
        `, [rows[0].id, quantitySold, saleUnitPrice, saleTotalPrice, depositStatus, saleDate, notes]);
      }
      await client.query("COMMIT");
      res.status(201).json(rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  app.put("/api/auctions/:id", requireInternal, asyncRoute(async (req, res) => {
    const id = requireInteger(req.params.id, "ID daftar lelang", { minimum: 1 });
    const quantity = requireInteger(req.body.quantityListed, "Jumlah masuk lelang", { minimum: 1 });
    const unitPrice = requireMoney(req.body.unitPrice, "Harga satuan lelang");
    const totalPrice = requireMoney(req.body.totalPrice, "Harga total lelang");
    const auctionDate = requireDate(req.body.auctionDate, "Tanggal lelang");
    const notes = String(req.body.notes || "").trim();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT ae.asset_id, ae.quantity_listed FROM auction_entries ae WHERE ae.id = $1 FOR UPDATE",
        [id]
      );
      if (!current.rowCount) {
        const error = new Error("Daftar lelang tidak ditemukan.");
        error.status = 404;
        throw error;
      }
      const sold = await client.query(
        "SELECT COALESCE(SUM(quantity_sold), 0)::int AS quantity FROM sales WHERE auction_entry_id = $1",
        [id]
      );
      if (quantity < sold.rows[0].quantity) {
        const error = new Error("Jumlah masuk lelang tidak boleh lebih kecil dari jumlah yang sudah terjual.");
        error.status = 409;
        throw error;
      }
      const listed = await client.query(
        "SELECT COALESCE(SUM(quantity_listed), 0)::int AS quantity FROM auction_entries WHERE asset_id = $1",
        [current.rows[0].asset_id]
      );
      const otherListed = listed.rows[0].quantity - current.rows[0].quantity_listed;
      const asset = await client.query(
        "SELECT quantity_initial FROM assets WHERE id = $1",
        [current.rows[0].asset_id]
      );
      if (otherListed + quantity > asset.rows[0].quantity_initial) {
        const error = new Error("Jumlah masuk lelang melebihi stok aset.");
        error.status = 409;
        throw error;
      }
      const { rows } = await client.query(`
        UPDATE auction_entries
        SET quantity_listed = $1, unit_price = $2, total_price = $3, auction_date = $4, notes = $5
        WHERE id = $6 RETURNING *
      `, [quantity, unitPrice, totalPrice, auctionDate, notes, id]);
      await client.query("COMMIT");
      res.json(rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  app.get("/api/sales", requireInternal, asyncRoute(async (req, res) => {
    const fromDate = req.query.fromDate ? requireDate(req.query.fromDate, "Tanggal mulai") : null;
    const toDate = req.query.toDate ? requireDate(req.query.toDate, "Tanggal akhir") : null;
    if (fromDate && toDate && fromDate > toDate) {
      const error = new Error("Tanggal mulai tidak boleh melewati tanggal akhir.");
      error.status = 400;
      throw error;
    }
    const { rows } = await pool.query(`
      SELECT s.id, s.auction_entry_id, b.id AS branch_id, b.name AS branch_name,
             a.code, a.name AS asset_name, s.quantity_sold, s.unit_price,
             s.total_price, s.deposit_status, s.sale_date, s.notes
      FROM sales s
      JOIN auction_entries ae ON ae.id = s.auction_entry_id
      JOIN assets a ON a.id = ae.asset_id
      JOIN branches b ON b.id = a.branch_id
      WHERE ($1::date IS NULL OR s.sale_date >= $1::date)
        AND ($2::date IS NULL OR s.sale_date <= $2::date)
      ORDER BY s.sale_date DESC, s.id DESC
    `, [fromDate, toDate]);
    res.json(rows);
  }));

  const soldAssetsMetadata = {
    region: "Regional 2",
    slug: "regional-2",
    signatories: [
      { name: "Irwan", role: "Supervisor Admin" },
      { name: "Asep Juhara", role: "Audit Regional" },
      { name: "II Yulianto", role: "Manager Ops" },
      { name: "Andi Oktora", role: "Regional Manager" }
    ]
  };
  async function getSoldAssetsContext(req) {
    const fromDate = req.query.fromDate ? requireDate(req.query.fromDate, "Tanggal mulai") : null;
    const toDate = req.query.toDate ? requireDate(req.query.toDate, "Tanggal akhir") : null;
    if (fromDate && toDate && fromDate > toDate) {
      const error = new Error("Tanggal mulai tidak boleh melewati tanggal akhir.");
      error.status = 400;
      throw error;
    }
    const branchId = req.query.branchId
      ? requireInteger(req.query.branchId, "Cabang", { minimum: 1 })
      : null;
    let branchLabel = "Semua cabang";
    if (branchId) {
      const branchResult = await pool.query("SELECT name FROM branches WHERE id = $1", [branchId]);
      if (!branchResult.rowCount) {
        const error = new Error("Cabang tidak ditemukan.");
        error.status = 404;
        throw error;
      }
      branchLabel = branchResult.rows[0].name;
    }
    const report = await getSoldAssetsReport(pool, { fromDate, toDate, branchId });
    report.deductions = await getAuctionDeductions(pool, { fromDate, toDate, branchId });
    report.financial = summarizeAuctionFinances(report.totals, report.deductions);
    const period = fromDate || toDate
      ? `${fromDate || "Awal data"} s.d. ${toDate || "Hari ini"}`
      : "Seluruh periode";
    return {
      report,
      metadata: { ...soldAssetsMetadata, period, branchLabel }
    };
  }
  async function sendSoldAssetsExport(req, res, format) {
    const { report, metadata } = await getSoldAssetsContext(req);
    const exports = {
      pdf: {
        contentType: "application/pdf",
        extension: "pdf",
        create: (report, metadata) => createSoldAssetsPdf(report, metadata, PDFDocument)
      },
      xlsx: {
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        extension: "xlsx",
        create: (report, metadata) => createSoldAssetsExcel(report, metadata, JSZip)
      },
      docx: {
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        extension: "docx",
        create: (report, metadata) => createSoldAssetsWord(report, metadata, JSZip)
      }
    };
    const selectedExport = exports[format];
    const buffer = await selectedExport.create(report, metadata);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", selectedExport.contentType);
    res.setHeader("Content-Disposition",
      `attachment; filename="laporan-aset-terjual-${metadata.slug}.${selectedExport.extension}"`);
    res.send(buffer);
  }
  app.get("/api/reports/sold-assets", requireInternal, asyncRoute(async (req, res) => {
    const { report, metadata } = await getSoldAssetsContext(req);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      region: metadata.region,
      period: metadata.period,
      branchLabel: metadata.branchLabel,
      rows: report.rows,
      incomeRows: report.incomeRows,
      totals: {
        transactionCount: Number(report.totals.transaction_count),
        totalQuantity: Number(report.totals.total_quantity),
        totalValue: report.totals.total_value
      },
      financial: report.financial,
      deductions: report.deductions,
      lastUpdatedAt: report.totals.last_updated_at
    });
  }));
  app.get("/api/reports/sold-assets.pdf", requireInternal,
    asyncRoute(async (req, res) => sendSoldAssetsExport(req, res, "pdf")));
  app.get("/api/reports/sold-assets.xlsx", requireInternal,
    asyncRoute(async (req, res) => sendSoldAssetsExport(req, res, "xlsx")));
  app.get("/api/reports/sold-assets.docx", requireInternal,
    asyncRoute(async (req, res) => sendSoldAssetsExport(req, res, "docx")));

  function parseAuctionDeductionInput(body) {
    const branchId = requireInteger(body.branchId, "Cabang", { minimum: 1 });
    const deductionDate = requireDate(body.deductionDate, "Tanggal keluar");
    const description = requireValue(body.description, "Keterangan");
    if (description.length > 250) {
      const error = new Error("Keterangan maksimal 250 karakter.");
      error.status = 400;
      throw error;
    }
    const amount = requireMoney(body.amount, "Jumlah pengeluaran");
    if (Number(amount) <= 0) {
      const error = new Error("Jumlah pengeluaran harus lebih besar dari nol.");
      error.status = 400;
      throw error;
    }
    return { branchId, deductionDate, description, amount };
  }

  app.post("/api/auction-deductions", requireInternal, asyncRoute(async (req, res) => {
    const { branchId, deductionDate, description, amount } =
      parseAuctionDeductionInput(req.body);
    const branch = await pool.query("SELECT id FROM branches WHERE id = $1", [branchId]);
    if (!branch.rowCount) {
      const error = new Error("Cabang tidak ditemukan.");
      error.status = 404;
      throw error;
    }
    const { rows } = await pool.query(`
      INSERT INTO auction_deductions (branch_id, deduction_date, description, amount)
      VALUES ($1, $2, $3, $4)
      RETURNING id, branch_id, deduction_date, description, amount
    `, [branchId, deductionDate, description, amount]);
    res.status(201).json(rows[0]);
  }));

  app.put("/api/auction-deductions/:id", requireInternal, asyncRoute(async (req, res) => {
    const id = requireInteger(req.params.id, "ID pengeluaran", { minimum: 1 });
    const { branchId, deductionDate, description, amount } =
      parseAuctionDeductionInput(req.body);
    const branch = await pool.query("SELECT id FROM branches WHERE id = $1", [branchId]);
    if (!branch.rowCount) {
      const error = new Error("Cabang tidak ditemukan.");
      error.status = 404;
      throw error;
    }
    const result = await pool.query(`
      UPDATE auction_deductions
      SET branch_id = $1, deduction_date = $2, description = $3, amount = $4
      WHERE id = $5
      RETURNING id, branch_id, deduction_date, description, amount
    `, [branchId, deductionDate, description, amount, id]);
    if (!result.rowCount) {
      const error = new Error("Data pengeluaran tidak ditemukan.");
      error.status = 404;
      throw error;
    }
    res.json(result.rows[0]);
  }));

  app.delete("/api/auction-deductions/:id", requireInternal, asyncRoute(async (req, res) => {
    const id = requireInteger(req.params.id, "ID pengeluaran", { minimum: 1 });
    const result = await pool.query(
      "DELETE FROM auction_deductions WHERE id = $1 RETURNING id",
      [id]
    );
    if (!result.rowCount) {
      const error = new Error("Data pengeluaran tidak ditemukan.");
      error.status = 404;
      throw error;
    }
    res.status(204).end();
  }));

  app.post("/api/sales", requireInternal, asyncRoute(async (req, res) => {
    const auctionId = requireInteger(req.body.auctionEntryId, "Daftar lelang", { minimum: 1 });
    const quantity = requireInteger(req.body.quantitySold, "Jumlah terjual", { minimum: 1 });
    const unitPrice = requireMoney(req.body.unitPrice, "Harga satuan terjual");
    const totalPrice = requireMoney(req.body.totalPrice, "Harga total terjual");
    const saleDate = requireDate(req.body.saleDate, "Tanggal penjualan");
    const depositStatus = requireDepositStatus(req.body.depositStatus);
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
        INSERT INTO sales (
          auction_entry_id, quantity_sold, unit_price, total_price,
          deposit_status, sale_date, notes
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *
      `, [auctionId, quantity, unitPrice, totalPrice, depositStatus, saleDate, notes]);
      await client.query("COMMIT");
      res.status(201).json(rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  app.put("/api/sales/:id", requireInternal, asyncRoute(async (req, res) => {
    const id = requireInteger(req.params.id, "ID penjualan", { minimum: 1 });
    const quantity = requireInteger(req.body.quantitySold, "Jumlah terjual", { minimum: 1 });
    const unitPrice = requireMoney(req.body.unitPrice, "Harga satuan terjual");
    const totalPrice = requireMoney(req.body.totalPrice, "Harga total terjual");
    const saleDate = requireDate(req.body.saleDate, "Tanggal penjualan");
    const notes = String(req.body.notes || "").trim();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT s.auction_entry_id, s.deposit_status FROM sales s WHERE s.id = $1 FOR UPDATE",
        [id]
      );
      if (!current.rowCount) {
        const error = new Error("Transaksi penjualan tidak ditemukan.");
        error.status = 404;
        throw error;
      }
      const auctionId = current.rows[0].auction_entry_id;
      const depositStatus = requireDepositStatus(req.body.depositStatus, current.rows[0].deposit_status);
      const auction = await client.query(
        "SELECT quantity_listed FROM auction_entries WHERE id = $1",
        [auctionId]
      );
      const sold = await client.query(
        "SELECT COALESCE(SUM(quantity_sold), 0)::int AS quantity FROM sales WHERE auction_entry_id = $1 AND id <> $2",
        [auctionId, id]
      );
      if (quantity + sold.rows[0].quantity > auction.rows[0].quantity_listed) {
        const error = new Error("Jumlah terjual melebihi jumlah yang ada pada daftar lelang.");
        error.status = 409;
        throw error;
      }
      const { rows } = await client.query(`
        UPDATE sales
        SET quantity_sold = $1, unit_price = $2, total_price = $3, sale_date = $4,
            deposit_status = $5, notes = $6, updated_at = NOW()
        WHERE id = $7 RETURNING *
      `, [quantity, unitPrice, totalPrice, saleDate, depositStatus, notes, id]);
      await client.query("COMMIT");
      res.json(rows[0]);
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

  app.use("/uploads", express.static(photoDirectory, {
    fallthrough: false,
    immutable: true,
    maxAge: "1y"
  }));
  app.use("/api", (_req, res) => res.status(404).json({ error: "Endpoint tidak ditemukan." }));
  app.use(express.static(path.join(__dirname, "..", "public"), {
    etag: false,
    maxAge: 0,
    setHeaders: (res) => {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    }
  }));
  app.get(/.*/, (_req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.sendFile(path.join(__dirname, "..", "public", "index.html"));
  });

  return app;
}

module.exports = { addCalendarMonths, createApp };
