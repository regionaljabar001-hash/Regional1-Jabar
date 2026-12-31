# Regional 01 Jabar

Aplikasi monitoring aset cabang dan penjualan lelang dengan katalog publik baca-saja dan area internal berbagi PIN.

URL utama menampilkan portal pemilihan dashboard:

- `/regional1/` untuk Regional 01 Jabar.
- `/regional2/` untuk Regional 02 Jabar.

PIN internal dan data setiap regional tetap terpisah.

## Menjalankan secara lokal

Persyaratan: Node.js 20+ dan Docker Desktop.

1. Salin `.env.example` menjadi `.env`.
2. Isi `INTERNAL_PIN` dengan PIN minimal 6 karakter.
3. Isi `COOKIE_SECRET` dengan secret acak minimal 32 karakter. Untuk membuatnya:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

4. Jalankan PostgreSQL:

   ```powershell
   docker compose up -d db
   ```

5. Pasang dependensi dan jalankan aplikasi:

   ```powershell
   npm install
   npm start
   ```

6. Buka `http://localhost:3000`.

Tabel database dibuat saat server pertama kali berjalan. Daftar 17 cabang Regional 01 Jabar dimasukkan otomatis dan tidak diduplikasi saat restart.

## Aturan stok

- **Tersedia** = qty awal − qty yang benar-benar terjual.
- **Belum dilelang** = qty awal − total qty yang masuk daftar lelang.
- **Lelang belum terjual** = total qty lelang − qty yang terjual.
- Barang yang didaftarkan ke lelang tidak mengurangi stok.
- Hasil lelang dicatat bertahap sebagai transaksi penjualan; server menolak jumlah yang melebihi sisa daftar lelang.
- Harga aset per unit, harga satuan lelang, harga total lelang, dan nilai penjualan dicatat manual.

## Akses dan data

- Katalog publik dapat dilihat tanpa PIN dan tidak menyediakan transaksi online.
- Semua endpoint pengelolaan internal memerlukan sesi PIN bersama yang berlaku selama 30 hari. PIN tidak membuat akun atau identitas per petugas.
- Menu **Laporan Aset Terjual** memiliki laporan Regional 1 dan Regional 2 yang terpisah. Setiap laporan hanya membaca database regionalnya sendiri dan memerlukan PIN regional yang sesuai; tersedia filter tanggal/cabang, cetak, serta unduhan PDF, Excel, dan Word. Catatan pengeluaran pada rincian laporan dapat diedit atau dihapus.
- Menu **Pengeluaran** pada navigasi aplikasi internal membuka form pencatatan uang keluar berdasarkan cabang, tanggal, keterangan, dan jumlah.
- Setiap transaksi penjualan memiliki kategori **belum disetor**, **disetor Regional**, atau **disetor kantor pusat**. Laporan memuat rincian aset terjual, uang masuk per transaksi dan kategori setoran, pengeluaran, serta saldo per kategori. Pengeluaran dicatat per cabang dengan tanggal keluar dan keterangan, lalu hanya mengurangi saldo setoran Regional.
- Transaksi penjualan lama otomatis dianggap belum disetor setelah skema diperbarui. Data pengeluaran dan kategori setoran Regional 1/2 disimpan terpisah di database masing-masing.
- Waktu perubahan terakhir transaksi penjualan dicatat pada `sales.updated_at`; data lama diisi dari waktu pembuatan saat skema dijalankan.
- Untuk deployment, gunakan HTTPS, secret yang kuat, database PostgreSQL terkelola, backup terjadwal, serta pembatasan jaringan/VPN jika halaman internal hanya boleh diakses petugas. Jangan gunakan konfigurasi pengembangan PostgreSQL pada produksi.
- Form tambah aset menerima unggahan foto JPG, PNG, atau WebP dan mengompresnya otomatis menjadi JPG hingga maksimal 600 KB. File foto disimpan di direktori persisten terpisah dari rilis aplikasi; input aset massal CSV tetap menggunakan URL foto.

## Validasi

Jalankan tes yang tersedia dengan `npm test`.
