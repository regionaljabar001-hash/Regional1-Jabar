const fs = require("node:fs/promises");
const path = require("node:path");

const LOGO_PATH = path.join(__dirname, "cms-maju-logo.jpg");
const F4_LANDSCAPE = [330 * 72 / 25.4, 210 * 72 / 25.4];

function escapeXml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;"
  })[character]);
}

function formatRupiah(value) {
  return `Rp ${Number(value || 0).toLocaleString("id-ID", { maximumFractionDigits: 2 })}`;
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

async function getSoldAssetsReport(pool, { fromDate, toDate, branchId }) {
  const values = [fromDate, toDate, branchId];
  const { rows } = await pool.query(`
    WITH filtered_sales AS (
      SELECT s.id, s.sale_date, s.quantity_sold,
             ae.total_price * s.quantity_sold / ae.quantity_listed AS sold_value,
             s.total_price AS actual_sale_value,
             s.deposit_status,
             s.updated_at, b.id AS branch_id, b.name AS branch_name,
             a.id AS asset_id, a.name AS asset_name
      FROM sales s
      JOIN auction_entries ae ON ae.id = s.auction_entry_id
      JOIN assets a ON a.id = ae.asset_id
      JOIN branches b ON b.id = a.branch_id
      WHERE ($1::date IS NULL OR s.sale_date >= $1::date)
        AND ($2::date IS NULL OR s.sale_date <= $2::date)
        AND ($3::bigint IS NULL OR b.id = $3::bigint)
    )
    SELECT 'detail'::text AS row_type, branch_name, asset_name, sale_date::text AS sold_date,
           COUNT(id)::int AS transaction_count,
           SUM(quantity_sold)::int AS quantity_sold,
           COALESCE(SUM(sold_value), 0)::text AS sold_value,
           NULL::text AS total_value,
           COALESCE(SUM(actual_sale_value), 0)::text AS actual_sale_total,
           NULL::text AS not_deposited_total,
           NULL::text AS deposited_regional_total,
           NULL::text AS deposited_hq_total,
           NULL::timestamptz AS last_updated_at,
           NULL::text AS deposit_status,
           NULL::text AS sale_id
    FROM filtered_sales
    GROUP BY branch_id, branch_name, asset_id, asset_name, sale_date
    UNION ALL
    SELECT 'income'::text AS row_type, branch_name, asset_name, sale_date::text AS sold_date,
           1::int AS transaction_count,
           quantity_sold::int,
           NULL::text AS sold_value,
           NULL::text AS total_value,
           actual_sale_value::text AS actual_sale_total,
           NULL::text AS not_deposited_total,
           NULL::text AS deposited_regional_total,
           NULL::text AS deposited_hq_total,
           NULL::timestamptz AS last_updated_at,
           deposit_status,
           id::text AS sale_id
    FROM filtered_sales
    UNION ALL
    SELECT 'total'::text AS row_type, NULL::text AS branch_name, NULL::text AS asset_name,
           NULL::text AS sold_date,
           COUNT(id)::int AS transaction_count,
           COALESCE(SUM(quantity_sold), 0)::int AS quantity_sold,
           NULL::text AS sold_value,
           COALESCE(SUM(sold_value), 0)::text AS total_value,
           COALESCE(SUM(actual_sale_value), 0)::text AS actual_sale_total,
           COALESCE(SUM(actual_sale_value) FILTER (WHERE deposit_status = 'not_deposited'), 0)::text
             AS not_deposited_total,
           COALESCE(SUM(actual_sale_value) FILTER (WHERE deposit_status = 'deposited_regional'), 0)::text
             AS deposited_regional_total,
           COALESCE(SUM(actual_sale_value) FILTER (WHERE deposit_status = 'deposited_hq'), 0)::text
             AS deposited_hq_total,
           MAX(updated_at) AS last_updated_at,
           NULL::text AS deposit_status,
           NULL::text AS sale_id
    FROM filtered_sales
    ORDER BY row_type, sold_date DESC, branch_name, asset_name, sale_id DESC
  `, values);
  const totalsRow = rows.find((row) => row.row_type === "total");
  return {
    rows: rows.filter((row) => row.row_type === "detail"),
    incomeRows: rows.filter((row) => row.row_type === "income").map((row) => ({
      branch_name: row.branch_name,
      asset_name: row.asset_name,
      sold_date: row.sold_date,
      quantity_sold: row.quantity_sold,
      actual_sale_total: row.actual_sale_total,
      deposit_status: row.deposit_status
    })),
    totals: {
      transaction_count: totalsRow.transaction_count,
      total_quantity: totalsRow.quantity_sold,
      total_value: totalsRow.total_value,
      actual_sale_total: totalsRow.actual_sale_total,
      not_deposited_total: totalsRow.not_deposited_total,
      deposited_regional_total: totalsRow.deposited_regional_total,
      deposited_hq_total: totalsRow.deposited_hq_total,
      last_updated_at: totalsRow.last_updated_at
    }
  };
}

async function getAuctionDeductions(pool, { fromDate, toDate, branchId }) {
  const { rows } = await pool.query(`
    SELECT d.id, d.branch_id, b.name AS branch_name,
           d.deduction_date::text AS deduction_date, d.description,
           d.amount::text AS amount
    FROM auction_deductions d
    JOIN branches b ON b.id = d.branch_id
    WHERE ($1::date IS NULL OR d.deduction_date >= $1::date)
      AND ($2::date IS NULL OR d.deduction_date <= $2::date)
      AND ($3::bigint IS NULL OR d.branch_id = $3::bigint)
    ORDER BY d.deduction_date DESC, d.id DESC
  `, [fromDate, toDate, branchId]);
  return rows;
}

function moneyToCents(value) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? "0"));
  if (!match) throw new Error("Invalid monetary value in auction report.");
  const cents = BigInt(match[2]) * 100n + BigInt((match[3] || "").padEnd(2, "0") || "0");
  return match[1] === "-" ? -cents : cents;
}

function formatCents(cents) {
  const sign = cents < 0n ? "-" : "";
  const absolute = cents < 0n ? -cents : cents;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

function summarizeAuctionFinances(totals, deductions) {
  const deductionTotal = deductions.reduce(
    (total, deduction) => total + moneyToCents(deduction.amount),
    0n
  );
  const proceedsCents = moneyToCents(totals.actual_sale_total);
  const notDeposited = moneyToCents(totals.not_deposited_total);
  const depositedRegional = moneyToCents(totals.deposited_regional_total);
  const depositedHq = moneyToCents(totals.deposited_hq_total);
  const regionalBalance = depositedRegional - deductionTotal;
  return {
    proceeds: formatCents(proceedsCents),
    deductions_total: formatCents(deductionTotal),
    ending_balance: formatCents(proceedsCents - deductionTotal),
    categories: {
      not_deposited: {
        proceeds: formatCents(notDeposited),
        deductions: "0.00",
        ending_balance: formatCents(notDeposited)
      },
      deposited_regional: {
        proceeds: formatCents(depositedRegional),
        deductions: formatCents(deductionTotal),
        ending_balance: formatCents(regionalBalance)
      },
      deposited_hq: {
        proceeds: formatCents(depositedHq),
        deductions: "0.00",
        ending_balance: formatCents(depositedHq)
      }
    }
  };
}

function depositStatusLabel(status) {
  const labels = {
    not_deposited: "Uang belum disetor",
    deposited_regional: "Uang disetor Regional",
    deposited_hq: "Uang disetor kantor pusat"
  };
  const label = labels[status];
  if (!label) throw new Error("Invalid deposit status in auction report.");
  return label;
}

function excelCell(value, reference, style = 0, numberStyle = 3) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "number") {
    return `<c r="${reference}" s="${numberStyle}"><v>${value}</v></c>`;
  }
  return `<c r="${reference}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

async function createSoldAssetsExcel(report, metadata, JSZipImplementation) {
  const financial = report.financial || {
    proceeds: "0.00",
    deductions_total: "0.00",
    ending_balance: "0.00"
  };
  const deductions = report.deductions || [];
  const rows = [
    { values: [] },
    { values: [] },
    { values: [] },
    { values: [] },
    { values: ["FORM LAPORAN ASET CABANG TERJUAL"], style: 6, merge: true },
    { values: [metadata.region], merge: true },
    { values: [`Periode laporan: ${metadata.period}`], merge: true },
    { values: [`Cabang: ${metadata.branchLabel}`], merge: true },
    { values: [`Jumlah transaksi aset terjual: ${report.totals.transaction_count}`], merge: true },
    { values: [`Hasil penjualan aktual: ${formatRupiah(financial.proceeds)}`], merge: true },
    { values: [`Total pengeluaran: ${formatRupiah(financial.deductions_total)}`], merge: true },
    { values: [`Saldo akhir: ${formatRupiah(financial.ending_balance)}`], style: 4, merge: true },
    { values: [`Data diperbarui: ${formatTimestamp(report.totals.last_updated_at)}`], merge: true },
    { values: [] },
    { values: ["No.", "Cabang", "Tanggal Terjual", "Nama Produk", "QTY Terjual", "Nilai Lelang Terjual (Rp)"], style: 2 }
  ];
  report.rows.forEach((row, index) => {
    rows.push({
      values: [
        index + 1,
        row.branch_name,
        formatDate(row.sold_date),
        row.asset_name,
        Number(row.quantity_sold),
        Number(row.sold_value)
      ]
    });
  });
  rows.push({
    values: ["", "TOTAL", "", "", Number(report.totals.total_quantity), Number(report.totals.total_value)],
    style: 4,
    numberStyles: { 4: 0, 5: 5 }
  });
  rows.push({ values: [] });
  rows.push({ values: ["RINCIAN UANG MASUK HASIL LELANG"], style: 1, merge: true });
  rows.push({
    values: ["No.", "Cabang", "Tanggal Transaksi", "Nama Produk", "Kategori Setoran", "Uang Masuk (Rp)"],
    style: 2
  });
  (report.incomeRows || []).forEach((row, index) => {
    rows.push({
      values: [
        index + 1,
        row.branch_name,
        formatDate(row.sold_date),
        row.asset_name,
        depositStatusLabel(row.deposit_status),
        Number(row.actual_sale_total)
      ]
    });
  });
  rows.push({
    values: ["", "TOTAL UANG MASUK", "", "", "", Number(financial.proceeds)],
    style: 4,
    numberStyles: { 5: 5 }
  });
  rows.push({ values: [] });
  rows.push({ values: ["SALDO PER KATEGORI SETORAN"], style: 1, merge: true });
  rows.push({
    values: ["Kategori setoran", "Hasil penjualan (Rp)", "", "Pengeluaran (Rp)", "", "Saldo akhir (Rp)"],
    style: 2
  });
  for (const [label, category] of [
    ["Uang belum disetor", financial.categories.not_deposited],
    ["Uang disetor Regional", financial.categories.deposited_regional],
    ["Uang disetor kantor pusat", financial.categories.deposited_hq]
  ]) {
    rows.push({
      values: [
        label,
        Number(category.proceeds),
        "",
        Number(category.deductions),
        "",
        Number(category.ending_balance)
      ]
    });
  }
  rows.push({
    values: [
      "TOTAL",
      Number(financial.proceeds),
      "",
      Number(financial.deductions_total),
      "",
      Number(financial.ending_balance)
    ],
    style: 4,
    numberStyles: { 1: 5, 3: 5, 5: 5 }
  });
  rows.push({ values: [] });
  rows.push({ values: ["RINCIAN PENGELUARAN UANG LELANG"], style: 1, merge: true });
  rows.push({
    values: ["No.", "Cabang", "Tanggal Keluar", "Keterangan", "", "Jumlah Pengeluaran (Rp)"],
    style: 2
  });
  deductions.forEach((deduction, index) => {
    rows.push({
      values: [
        index + 1,
        deduction.branch_name,
        formatDate(deduction.deduction_date),
        deduction.description,
        "",
        Number(deduction.amount)
      ]
    });
  });
  rows.push({
    values: ["", "", "", "TOTAL PENGELUARAN", "", Number(financial.deductions_total)],
    style: 4,
    numberStyles: { 5: 5 }
  });

  const merges = [];
  const xmlRows = rows.map((row, rowIndex) => {
    const rowNumber = rowIndex + 1;
    if (row.merge) merges.push(`A${rowNumber}:F${rowNumber}`);
    const cells = row.values.map((value, columnIndex) =>
      excelCell(
        value,
        `${"ABCDEF"[columnIndex]}${rowNumber}`,
        row.style || 0,
        row.numberStyles?.[columnIndex] ?? (columnIndex === 5 ? row.numberStyle || 3 : 0)
      )
    ).join("");
    return `<row r="${rowNumber}">${cells}</row>`;
  }).join("");
  const worksheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <dimension ref="A1:F${rows.length}"/>
  <sheetViews><sheetView workbookViewId="0"/></sheetViews>
  <sheetFormatPr defaultRowHeight="20"/>
  <cols><col min="1" max="1" width="8" customWidth="1"/><col min="2" max="2" width="38" customWidth="1"/><col min="3" max="3" width="22" customWidth="1"/><col min="4" max="4" width="28" customWidth="1"/><col min="5" max="5" width="14" customWidth="1"/><col min="6" max="6" width="25" customWidth="1"/></cols>
  <sheetData>${xmlRows}</sheetData>
  <mergeCells count="${merges.length}">${merges.map((merge) => `<mergeCell ref="${merge}"/>`).join("")}</mergeCells>
  <pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>
  <pageSetup orientation="landscape" paperSize="14" fitToWidth="1" fitToHeight="0"/>
  <drawing r:id="rId1"/>
</worksheet>`;
  const zip = new JSZipImplementation();
  const logo = await fs.readFile(LOGO_PATH);
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>
</Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`);
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Aset Terjual" sheetId="1" r:id="rId1"/></sheets>
</workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);
  zip.file("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="165" formatCode="&quot;Rp&quot; #,##0.00"/></numFmts>
  <fonts count="4">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="15"/><color rgb="FF176B50"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF153F35"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF176B50"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEAF5EF"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FFB7C8BD"/></left><right style="thin"><color rgb="FFB7C8BD"/></right><top style="thin"><color rgb="FFB7C8BD"/></top><bottom style="thin"><color rgb="FFB7C8BD"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="165" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment horizontal="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`);
  zip.file("xl/worksheets/sheet1.xml", worksheet);
  zip.file("xl/worksheets/_rels/sheet1.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`);
  zip.file("xl/drawings/drawing1.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <xdr:oneCellAnchor>
    <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:ext cx="1016000" cy="1016000"/>
    <xdr:pic>
      <xdr:nvPicPr><xdr:cNvPr id="1" name="CMS Maju Sejahtera"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>
      <xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
      <xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1016000" cy="1016000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>
    </xdr:pic>
    <xdr:clientData/>
  </xdr:oneCellAnchor>
</xdr:wsDr>`);
  zip.file("xl/drawings/_rels/drawing1.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/cms-maju-logo.jpg"/>
</Relationships>`);
  zip.file("xl/media/cms-maju-logo.jpg", logo);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

function wordParagraph(text, { align = "left", bold = false, size = 22, color = "1D2B27" } = {}) {
  const formatting = `${bold ? "<w:b/>" : ""}<w:color w:val="${color}"/><w:sz w:val="${size}"/>`;
  return `<w:p><w:pPr><w:jc w:val="${align}"/></w:pPr><w:r><w:rPr>${formatting}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function wordLogoParagraph() {
  return `<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:drawing>
    <wp:inline distT="0" distB="0" distL="0" distR="0">
      <wp:extent cx="1000000" cy="1000000"/>
      <wp:docPr id="1" name="CMS Maju Sejahtera"/>
      <wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
        <pic:pic>
          <pic:nvPicPr><pic:cNvPr id="0" name="cms-maju-logo.jpg"/><pic:cNvPicPr><a:picLocks noChangeAspect="1"/></pic:cNvPicPr></pic:nvPicPr>
          <pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
          <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="1000000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
        </pic:pic>
      </a:graphicData></a:graphic>
    </wp:inline>
  </w:drawing></w:r></w:p>`;
}

function wordCell(text, width, { align = "left", bold = false, fill = null, size = 20 } = {}) {
  const shading = fill ? `<w:shd w:fill="${fill}"/>` : "";
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shading}</w:tcPr>${wordParagraph(text, { align, bold, size, color: bold ? "153F35" : "1D2B27" })}</w:tc>`;
}

function wordTable(rows, widths, { header = false, total = false, rightAlignFrom = 4 } = {}) {
  const borders = `<w:tblBorders>
    <w:top w:val="single" w:sz="6" w:color="AEBDB4"/><w:left w:val="single" w:sz="6" w:color="AEBDB4"/>
    <w:bottom w:val="single" w:sz="6" w:color="AEBDB4"/><w:right w:val="single" w:sz="6" w:color="AEBDB4"/>
    <w:insideH w:val="single" w:sz="4" w:color="CFD9D3"/><w:insideV w:val="single" w:sz="4" w:color="CFD9D3"/>
  </w:tblBorders>`;
  const tableRows = rows.map((row, rowIndex) => {
    const isHeader = header && rowIndex === 0;
    const isTotal = total && rowIndex === rows.length - 1;
    return `<w:tr>${row.map((value, index) => wordCell(
      value,
      widths[index],
      {
        align: index >= rightAlignFrom ? "right" : "left",
        bold: isHeader || isTotal,
        fill: isHeader ? "176B50" : isTotal ? "EAF5EF" : null,
        size: isHeader ? 18 : 20
      }
    )).join("")}</w:tr>`;
  }).join("");
  const grid = widths.map((width) => `<w:gridCol w:w="${width}"/>`).join("");
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/>${borders}</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${tableRows}</w:tbl>`;
}

async function createSoldAssetsWord(report, metadata, JSZipImplementation) {
  const financial = report.financial || {
    proceeds: "0.00",
    deductions_total: "0.00",
    ending_balance: "0.00"
  };
  const deductions = report.deductions || [];
  const tableRows = [["No.", "Cabang", "Tanggal Terjual", "Nama Produk", "QTY Terjual", "Nilai Lelang Terjual (Rp)"]];
  report.rows.forEach((row, index) => tableRows.push([
    String(index + 1),
    row.branch_name,
    formatDate(row.sold_date),
    row.asset_name,
    String(row.quantity_sold),
    formatRupiah(row.sold_value)
  ]));
  tableRows.push(["", "TOTAL", "", "", String(report.totals.total_quantity), formatRupiah(report.totals.total_value)]);
  const widths = [650, 3300, 2100, 3200, 1300, 3200];
  const incomeTableRows = [["No.", "Cabang", "Tanggal Transaksi", "Nama Produk", "Kategori Setoran", "Uang Masuk (Rp)"]];
  (report.incomeRows || []).forEach((row, index) => incomeTableRows.push([
    String(index + 1),
    row.branch_name,
    formatDate(row.sold_date),
    row.asset_name,
    depositStatusLabel(row.deposit_status),
    formatRupiah(row.actual_sale_total)
  ]));
  incomeTableRows.push(["", "TOTAL UANG MASUK", "", "", "", formatRupiah(financial.proceeds)]);
  const incomeWidths = [650, 3000, 2100, 3200, 3800, 3500];
  const deductionRows = [["No.", "Cabang", "Tanggal Keluar", "Keterangan", "Jumlah Pengeluaran (Rp)"]];
  deductions.forEach((deduction, index) => deductionRows.push([
    String(index + 1),
    deduction.branch_name,
    formatDate(deduction.deduction_date),
    deduction.description,
    formatRupiah(deduction.amount)
  ]));
  deductionRows.push(["", "", "", "TOTAL PENGELUARAN", formatRupiah(financial.deductions_total)]);
  const deductionWidths = [700, 3000, 2100, 5000, 3500];
  const categoryRows = [
    ["Kategori setoran", "Hasil penjualan (Rp)", "Pengeluaran (Rp)", "Saldo akhir (Rp)"],
    ["Uang belum disetor", formatRupiah(financial.categories.not_deposited.proceeds),
      formatRupiah(financial.categories.not_deposited.deductions),
      formatRupiah(financial.categories.not_deposited.ending_balance)],
    ["Uang disetor Regional", formatRupiah(financial.categories.deposited_regional.proceeds),
      formatRupiah(financial.categories.deposited_regional.deductions),
      formatRupiah(financial.categories.deposited_regional.ending_balance)],
    ["Uang disetor kantor pusat", formatRupiah(financial.categories.deposited_hq.proceeds),
      formatRupiah(financial.categories.deposited_hq.deductions),
      formatRupiah(financial.categories.deposited_hq.ending_balance)],
    ["TOTAL", formatRupiah(financial.proceeds), formatRupiah(financial.deductions_total),
      formatRupiah(financial.ending_balance)]
  ];
  const signatures = metadata.signatories.map((person) =>
    `<w:tc><w:tcPr><w:tcW w:w="3825" w:type="dxa"/></w:tcPr>
      <w:p><w:pPr><w:spacing w:after="1200"/></w:pPr><w:r><w:t></w:t></w:r></w:p>
      ${wordParagraph(person.name, { align: "center", bold: true, size: 22 })}
      ${wordParagraph(person.role, { align: "center", size: 18 })}
    </w:tc>`
  ).join("");
  const signatureGrid = metadata.signatories.map(() => '<w:gridCol w:w="3825"/>').join("");
  const logo = await fs.readFile(LOGO_PATH);
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${wordLogoParagraph()}
    ${wordParagraph("FORM LAPORAN ASET CABANG TERJUAL", { align: "center", bold: true, size: 30 })}
    ${wordParagraph(metadata.region, { align: "center", bold: true, size: 24, color: "176B50" })}
    ${wordParagraph(`Periode laporan: ${metadata.period}`)}
    ${wordParagraph(`Cabang: ${metadata.branchLabel}`)}
    ${wordParagraph(`Jumlah transaksi aset terjual: ${report.totals.transaction_count}`)}
    ${wordParagraph(`Hasil penjualan aktual: ${formatRupiah(financial.proceeds)}`)}
    ${wordParagraph(`Total pengeluaran: ${formatRupiah(financial.deductions_total)}`)}
    ${wordParagraph(`Saldo akhir: ${formatRupiah(financial.ending_balance)}`, { bold: true })}
    ${wordParagraph(`Data diperbarui: ${formatTimestamp(report.totals.last_updated_at)}`)}
    ${wordTable(tableRows, widths, { header: true, total: true })}
    ${wordParagraph("RINCIAN UANG MASUK HASIL LELANG", { bold: true, size: 24, color: "176B50" })}
    ${wordTable(incomeTableRows, incomeWidths, { header: true, total: true, rightAlignFrom: 5 })}
    ${wordParagraph("SALDO PER KATEGORI SETORAN", { bold: true, size: 24, color: "176B50" })}
    ${wordTable(categoryRows, [5000, 3500, 3500, 3800], {
      header: true,
      total: true,
      rightAlignFrom: 1
    })}
    ${wordParagraph("RINCIAN PENGELUARAN UANG LELANG", { bold: true, size: 24, color: "176B50" })}
    ${wordTable(deductionRows, deductionWidths, { header: true, total: true })}
    <w:p><w:pPr><w:spacing w:before="600"/></w:pPr><w:r><w:t></w:t></w:r></w:p>
    <w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>
      <w:tblGrid>${signatureGrid}</w:tblGrid>
      <w:tr>${signatures}</w:tr>
    </w:tbl>
    <w:sectPr><w:pgSz w:w="18709" w:h="11906" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>
  </w:body>
</w:document>`;
  const zip = new JSZipImplementation();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/cms-maju-logo.jpg"/>
</Relationships>`);
  zip.file("word/document.xml", documentXml);
  zip.file("word/media/cms-maju-logo.jpg", logo);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

async function createSoldAssetsPdf(report, metadata, PDFDocumentImplementation) {
  return new Promise((resolve, reject) => {
    const financial = report.financial || {
      proceeds: "0.00",
      deductions_total: "0.00",
      ending_balance: "0.00"
    };
    const deductions = report.deductions || [];
    const document = new PDFDocumentImplementation({ size: [...F4_LANDSCAPE], margin: 36 });
    const chunks = [];
    document.on("data", (chunk) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);

    const pageWidth = document.page.width;
    const pageHeight = document.page.height;
    const left = 36;
    const tableWidth = pageWidth - left * 2;
    const columns = [34, 150, 90, 155, 68, tableWidth - 497];
    const incomeColumns = [34, 120, 90, 145, 210, tableWidth - 599];
    const deductionColumns = [34, 132, 82, tableWidth - 34 - 132 - 82 - 105, 105];
    const balanceColumns = [
      tableWidth * 0.32,
      tableWidth * 0.24,
      tableWidth * 0.22,
      tableWidth * 0.22
    ];
    const drawLogo = () => {
      document.image(LOGO_PATH, left, 20, { fit: [90, 80], align: "center", valign: "center" });
    };
    const drawTableHeader = (top) => {
      const height = 25;
      document.rect(left, top, tableWidth, height).fillAndStroke("#176b50", "#176b50");
      const labels = ["No.", "Cabang", "Tanggal Terjual", "Nama Produk", "QTY Terjual", "Nilai Lelang Terjual (Rp)"];
      let x = left;
      document.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9);
      labels.forEach((label, index) => {
        const align = index >= 4 ? "right" : "left";
        document.text(label, x + 6, top + 8, { width: columns[index] - 12, align });
        x += columns[index];
      });
      document.fillColor("#1d2b27");
      return top + height;
    };
    const drawRow = (values, top, bold = false) => {
      const height = 24;
      let x = left;
      document.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9);
      values.forEach((value, index) => {
        document.rect(x, top, columns[index], height).stroke("#b7c8bd");
        document.text(String(value ?? ""), x + 6, top + 7, {
          width: columns[index] - 12,
          align: index >= 4 ? "right" : "left",
          ellipsis: true
        });
        x += columns[index];
      });
      return top + height;
    };
    const drawIncomeHeader = (top) => {
      const height = 25;
      document.rect(left, top, tableWidth, height).fillAndStroke("#176b50", "#176b50");
      const labels = ["No.", "Cabang", "Tanggal Transaksi", "Nama Produk", "Kategori Setoran", "Uang Masuk (Rp)"];
      let x = left;
      document.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9);
      labels.forEach((label, index) => {
        document.text(label, x + 6, top + 8, {
          width: incomeColumns[index] - 12,
          align: index === labels.length - 1 ? "right" : "left"
        });
        x += incomeColumns[index];
      });
      document.fillColor("#1d2b27");
      return top + height;
    };
    const drawIncomeRow = (values, top, bold = false) => {
      const height = 24;
      let x = left;
      document.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9);
      values.forEach((value, index) => {
        document.rect(x, top, incomeColumns[index], height).stroke("#b7c8bd");
        document.text(String(value ?? ""), x + 6, top + 7, {
          width: incomeColumns[index] - 12,
          align: index === values.length - 1 ? "right" : "left",
          ellipsis: true
        });
        x += incomeColumns[index];
      });
      return top + height;
    };
    const drawDeductionHeader = (top) => {
      const height = 25;
      document.rect(left, top, tableWidth, height).fillAndStroke("#176b50", "#176b50");
      const labels = ["No.", "Cabang", "Tanggal Keluar", "Keterangan", "Jumlah (Rp)"];
      let x = left;
      document.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9);
      labels.forEach((label, index) => {
        document.text(label, x + 6, top + 8, {
          width: deductionColumns[index] - 12,
          align: index === labels.length - 1 ? "right" : "left"
        });
        x += deductionColumns[index];
      });
      document.fillColor("#1d2b27");
      return top + height;
    };
    const drawDeductionRow = (values, top, bold = false) => {
      const height = 24;
      let x = left;
      document.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9);
      values.forEach((value, index) => {
        document.rect(x, top, deductionColumns[index], height).stroke("#b7c8bd");
        document.text(String(value ?? ""), x + 6, top + 7, {
          width: deductionColumns[index] - 12,
          align: index === values.length - 1 ? "right" : "left",
          ellipsis: true
        });
        x += deductionColumns[index];
      });
      return top + height;
    };
    const drawBalanceTableRow = (values, top, header = false, bold = false) => {
      const height = 25;
      let x = left;
      document.font(header || bold ? "Helvetica-Bold" : "Helvetica").fontSize(9);
      if (header) document.rect(left, top, tableWidth, height).fillAndStroke("#176b50", "#176b50");
      values.forEach((value, index) => {
        if (!header) document.rect(x, top, balanceColumns[index], height).stroke("#b7c8bd");
        document.fillColor(header ? "#ffffff" : "#1d2b27").text(String(value ?? ""), x + 6, top + 8, {
          width: balanceColumns[index] - 12,
          align: index > 0 ? "right" : "left",
          ellipsis: true
        });
        x += balanceColumns[index];
      });
      document.fillColor("#1d2b27");
      return top + height;
    };
    const drawSignatures = (top) => {
      const columnWidth = tableWidth / metadata.signatories.length;
      metadata.signatories.forEach((person, index) => {
        const center = left + columnWidth * index + columnWidth / 2;
        document.moveTo(center - 75, top + 58).lineTo(center + 75, top + 58).stroke("#71807a");
        document.font("Helvetica-Bold").fontSize(10).text(person.name, center - 120, top + 66, { width: 240, align: "center" });
        document.font("Helvetica").fontSize(9).text(person.role, center - 120, top + 81, { width: 240, align: "center" });
      });
    };

    drawLogo();
    document.font("Helvetica-Bold").fontSize(15).text("FORM LAPORAN ASET CABANG TERJUAL", left, 78, { width: tableWidth, align: "center" });
    document.fontSize(11).fillColor("#176b50").text(metadata.region, left, 101, { width: tableWidth, align: "center" });
    document.fillColor("#1d2b27").font("Helvetica").fontSize(9);
    document.text(`Periode laporan: ${metadata.period}`, left, 124);
    document.text(`Cabang: ${metadata.branchLabel}`, left, 139);
    document.text(`Jumlah transaksi aset terjual: ${report.totals.transaction_count}`, left, 154);
    document.text(`Hasil penjualan aktual: ${formatRupiah(financial.proceeds)}`, left, 169);
    document.text(`Total pengeluaran: ${formatRupiah(financial.deductions_total)}`, left, 184);
    document.font("Helvetica-Bold").text(`Saldo akhir: ${formatRupiah(financial.ending_balance)}`, left, 199);
    document.font("Helvetica").text(`Data diperbarui: ${formatTimestamp(report.totals.last_updated_at)}`, left + 350, 199);
    let y = drawTableHeader(220);
    if (report.rows.length) {
      report.rows.forEach((row, index) => {
        if (y + 24 > pageHeight - 130) {
          document.addPage({ size: [...F4_LANDSCAPE], margin: 36 });
          y = drawTableHeader(45);
        }
        y = drawRow([
          index + 1,
          row.branch_name,
          formatDate(row.sold_date),
          row.asset_name,
          row.quantity_sold,
          formatRupiah(row.sold_value)
        ], y);
      });
    } else {
      y = drawRow(["", "Data transaksi belum tersedia", "", "", "", ""], y);
    }
    if (y + 70 > pageHeight - 36) {
      document.addPage({ size: [...F4_LANDSCAPE], margin: 36 });
      y = 45;
    }
    y = drawRow(["", "TOTAL", "", "", report.totals.total_quantity, formatRupiah(report.totals.total_value)], y, true);
    if (y + 90 > pageHeight - 36) {
      document.addPage({ size: [...F4_LANDSCAPE], margin: 36 });
      y = 45;
    }
    y += 14;
    document.font("Helvetica-Bold").fontSize(10).text("RINCIAN UANG MASUK HASIL LELANG", left, y);
    y += 18;
    y = drawIncomeHeader(y);
    const incomeRows = report.incomeRows || [];
    if (incomeRows.length) {
      incomeRows.forEach((row, index) => {
        if (y + 24 > pageHeight - 90) {
          document.addPage({ size: [...F4_LANDSCAPE], margin: 36 });
          y = drawIncomeHeader(45);
        }
        y = drawIncomeRow([
          index + 1,
          row.branch_name,
          formatDate(row.sold_date),
          row.asset_name,
          depositStatusLabel(row.deposit_status),
          formatRupiah(row.actual_sale_total)
        ], y);
      });
    } else {
      y = drawIncomeRow(["", "Belum ada transaksi uang masuk", "", "", "", ""], y);
    }
    if (y + 90 > pageHeight - 36) {
      document.addPage({ size: [...F4_LANDSCAPE], margin: 36 });
      y = 45;
    }
    y = drawIncomeRow(["", "TOTAL UANG MASUK", "", "", "", formatRupiah(financial.proceeds)], y, true);
    if (y + 180 > pageHeight - 36) {
      document.addPage({ size: [...F4_LANDSCAPE], margin: 36 });
      y = 45;
    }
    y += 14;
    document.font("Helvetica-Bold").fontSize(10).text("SALDO PER KATEGORI SETORAN", left, y);
    y += 18;
    y = drawBalanceTableRow(
      ["Kategori setoran", "Hasil penjualan (Rp)", "Pengeluaran (Rp)", "Saldo akhir (Rp)"],
      y,
      true
    );
    const categories = report.financial.categories;
    for (const [label, category] of [
      ["Uang belum disetor", categories.not_deposited],
      ["Uang disetor Regional", categories.deposited_regional],
      ["Uang disetor kantor pusat", categories.deposited_hq]
    ]) {
      y = drawBalanceTableRow([
        label,
        formatRupiah(category.proceeds),
        formatRupiah(category.deductions),
        formatRupiah(category.ending_balance)
      ], y);
    }
    y = drawBalanceTableRow([
      "TOTAL",
      formatRupiah(financial.proceeds),
      formatRupiah(financial.deductions_total),
      formatRupiah(financial.ending_balance)
    ], y, false, true);
    y += 14;
    document.font("Helvetica-Bold").fontSize(10).text("RINCIAN PENGELUARAN UANG LELANG", left, y);
    y += 18;
    y = drawDeductionHeader(y);
    if (deductions.length) {
      deductions.forEach((deduction, index) => {
        if (y + 24 > pageHeight - 90) {
          document.addPage({ size: [...F4_LANDSCAPE], margin: 36 });
          y = drawDeductionHeader(45);
        }
        y = drawDeductionRow([
          index + 1,
          deduction.branch_name,
          formatDate(deduction.deduction_date),
          deduction.description,
          formatRupiah(deduction.amount)
        ], y);
      });
    } else {
      y = drawDeductionRow(["", "", "", "Belum ada pengeluaran", ""], y);
    }
    if (y + 115 > pageHeight - 36) {
      document.addPage({ size: [...F4_LANDSCAPE], margin: 36 });
      y = 45;
    }
    drawDeductionRow(["", "", "", "TOTAL PENGELUARAN", formatRupiah(financial.deductions_total)], y, true);
    drawSignatures(y + 45);
    document.end();
  });
}

module.exports = {
  createSoldAssetsExcel,
  createSoldAssetsPdf,
  createSoldAssetsWord,
  formatDate,
  formatRupiah,
  formatTimestamp,
  getAuctionDeductions,
  getSoldAssetsReport,
  summarizeAuctionFinances
};
