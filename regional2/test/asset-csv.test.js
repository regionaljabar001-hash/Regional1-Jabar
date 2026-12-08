const assert = require("node:assert/strict");
const { test } = require("node:test");
const AssetCsv = require("../public/asset-csv");

const branches = [{ id: 12, name: "Kantor Cabang Bekasi" }];

test("asset CSV parser handles UTF-8 BOM, escaped quotes, and embedded commas", () => {
  const csv = [
    "\uFEFFcabang,kode,nama,kategori,urlFoto,jumlahAwal,nilaiAsetPerUnit,kondisi,catatan",
    'Kantor Cabang Bekasi,A-1,"Meja, besar",Furniture,,2,1250.50,Baik,"Catatan dengan ""kutip"""'
  ].join("\r\n");
  assert.deepEqual(AssetCsv.parseAssetCsv(csv, branches), [{
    branchId: 12,
    code: "A-1",
    name: "Meja, besar",
    category: "Furniture",
    photoUrl: "",
    quantityInitial: "2",
    assetValuePerUnit: "1250.50",
    condition: "Baik",
    notes: 'Catatan dengan "kutip"'
  }]);
});

test("asset CSV parser accepts semicolon-delimited Indonesian decimal values", () => {
  const csv = [
    "cabang;kode;nama;kategori;urlFoto;jumlahAwal;nilaiAsetPerUnit;kondisi;catatan",
    "Kantor Cabang Bekasi;A-2;Kursi;Furniture;;2;1.250,50;Baik;"
  ].join("\n");
  const [asset] = AssetCsv.parseAssetCsv(csv, branches);
  assert.equal(asset.assetValuePerUnit, "1250.50");
});

test("asset CSV parser rejects unknown branches and malformed quoted fields", () => {
  const unknownBranch = [
    AssetCsv.headers.join(","),
    "Cabang Tidak Ada,A-3,Kursi,Furniture,,1,0,Baik,"
  ].join("\n");
  assert.throws(() => AssetCsv.parseAssetCsv(unknownBranch, branches), /Baris 2: cabang/);

  const malformed = `${AssetCsv.headers.join(",")}\n"Kantor Cabang Bekasi,A-4`;
  assert.throws(() => AssetCsv.parseAssetCsv(malformed, branches), /tanda kutip belum ditutup/);
});
