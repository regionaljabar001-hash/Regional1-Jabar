(function (root, factory) {
  const assetCsv = factory();
  if (typeof module === "object" && module.exports) module.exports = assetCsv;
  else root.AssetCsv = assetCsv;
})(globalThis, function () {
  const headers = [
    "cabang", "kode", "nama", "kategori", "urlFoto",
    "jumlahAwal", "nilaiAsetPerUnit", "kondisi", "catatan"
  ];

  function parseRecords(text) {
    let content = text.replace(/^\uFEFF/, "");
    const separator = content.match(/^sep=([;,])\r?\n/i);
    let delimiter = separator ? separator[1] : ",";
    if (separator) content = content.slice(separator[0].length);
    else {
      const firstLine = content.split(/\r?\n/, 1)[0];
      let quoted = false;
      let commas = 0;
      let semicolons = 0;
      for (let index = 0; index < firstLine.length; index += 1) {
        if (firstLine[index] === '"') {
          if (quoted && firstLine[index + 1] === '"') index += 1;
          else quoted = !quoted;
        } else if (!quoted && firstLine[index] === ",") commas += 1;
        else if (!quoted && firstLine[index] === ";") semicolons += 1;
      }
      if (semicolons > commas) delimiter = ";";
    }

    const records = [];
    let record = [];
    let field = "";
    let quoted = false;
    for (let index = 0; index < content.length; index += 1) {
      const character = content[index];
      if (quoted) {
        if (character === '"' && content[index + 1] === '"') {
          field += '"';
          index += 1;
        } else if (character === '"') quoted = false;
        else field += character;
      } else if (character === '"' && field.length === 0) quoted = true;
      else if (character === delimiter) {
        record.push(field);
        field = "";
      } else if (character === "\n" || character === "\r") {
        if (character === "\r" && content[index + 1] === "\n") index += 1;
        record.push(field);
        records.push(record);
        record = [];
        field = "";
      } else field += character;
    }
    if (quoted) throw new Error("Format CSV tidak valid: tanda kutip belum ditutup.");
    if (field.length || record.length) {
      record.push(field);
      records.push(record);
    }
    return { records, delimiter };
  }

  function normalizeNumber(value, delimiter) {
    const number = value.trim();
    if (delimiter !== ";") return number;
    if (!/^\d{1,3}(\.\d{3})*(,\d+)?$/.test(number) && !/^\d+,\d+$/.test(number)) {
      return number;
    }
    return number.replace(/\./g, "").replace(",", ".");
  }

  function parseAssetCsv(text, branches) {
    const { records, delimiter } = parseRecords(text);
    const expectedHeaders = headers.map((header) => header.toLowerCase());
    const actualHeaders = records.shift()?.map((value) =>
      value.trim().toLocaleLowerCase("id-ID").replace(/[^a-z0-9]/g, "")
    );
    if (!actualHeaders || actualHeaders.length !== expectedHeaders.length
      || actualHeaders.some((header, index) => header !== expectedHeaders[index])) {
      throw new Error(`Kolom CSV tidak sesuai template: ${headers.join(", ")}.`);
    }

    const rows = records.map((values, index) => ({ rowNumber: index + 2, values }))
      .filter(({ values }) => values.some((value) => value.trim() !== ""));
    if (!rows.length) throw new Error("File CSV belum memiliki baris data aset.");
    if (rows.length > 500) throw new Error("Maksimal 500 aset dapat diunggah dalam satu proses.");

    return rows.map(({ rowNumber, values }) => {
      if (values.length !== expectedHeaders.length) {
        throw new Error(`Baris ${rowNumber}: jumlah kolom harus ${expectedHeaders.length}.`);
      }
      const branchName = values[0].trim();
      const branch = branches.find((item) =>
        item.name.trim().toLocaleLowerCase("id-ID") === branchName.toLocaleLowerCase("id-ID")
      );
      if (!branch) throw new Error(`Baris ${rowNumber}: cabang "${branchName}" tidak ditemukan.`);
      return {
        branchId: branch.id,
        code: values[1].trim(),
        name: values[2].trim(),
        category: values[3].trim(),
        photoUrl: values[4].trim(),
        quantityInitial: normalizeNumber(values[5], delimiter),
        assetValuePerUnit: normalizeNumber(values[6], delimiter),
        condition: values[7].trim(),
        notes: values[8].trim()
      };
    });
  }

  function createTemplate() {
    return `\uFEFF${headers.join(",")}\r\n`;
  }

  return { createTemplate, headers, parseAssetCsv };
});
