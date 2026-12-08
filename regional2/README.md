# Regional 02 Jabar

Aplikasi monitoring aset cabang dan penjualan lelang dengan katalog publik baca-saja dan area internal berbagi PIN.
Source code, database, cookie sesi, dan konfigurasi deployment Regional 02 terpisah dari Regional 01.

## Menjalankan secara lokal

Persyaratan: Node.js 20+ dan Docker Desktop.

1. Salin `.env.example` menjadi `.env`.
2. Isi `REGIONAL2_INTERNAL_PIN` dengan PIN Regional 02 minimal 6 karakter dan pastikan nilainya berbeda dari PIN Regional 01.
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

6. Buka `http://localhost:3011`.

Tabel database dibuat saat server pertama kali berjalan. Database baru tidak diisi dengan cabang atau data Regional 01. Tambahkan cabang Regional 02 melalui menu **Data Cabang** setelah masuk ke area internal.
Untuk akses lokal langsung di port 3011, biarkan `APP_BASE_PATH` kosong. Di VPS, isi `/regional2` karena aplikasi diakses melalui reverse proxy.

## Input aset massal

Menu **Inventaris Aset** menyediakan template dan unggah CSV, hingga 500 aset per proses. Isi cabang dengan nama yang sudah terdaftar; unggahan bersifat transaksional sehingga semua baris dibatalkan bila ada data yang tidak valid atau kode barang duplikat. CSV dipisahkan koma atau titik koma; gunakan titik sebagai desimal untuk pemisah koma dan koma sebagai desimal untuk pemisah titik koma.

## Deployment

Workflow `.github/workflows/deploy-regional2.yml` melakukan test, provisioning, dan deploy terpisah ke `/opt/regional2-jabar`. Atur secret GitHub Actions `REGIONAL2_INTERNAL_PIN` ke PIN Regional 02 yang berbeda dari `INTERNAL_PIN` di `/etc/regional1-jabar.env`. Provisioning pertama membutuhkan akses Bash `sudo` non-interaktif sementara untuk membuat database PostgreSQL terpisah, file environment, service `regional2-jabar.service`, dan route HTTPS Nginx `/regional2/`. Setelah URL dan PIN terverifikasi, workflow menghapus aturan provisioning sementara dan menyisakan izin terbatas untuk restart/status service pada deploy berikutnya. Workflow tidak mencetak nilai rahasia.

Jangan menyimpan kredensial produksi di repository.

## Aturan stok

- **Tersedia** = qty awal − qty yang benar-benar terjual.
- **Belum dilelang** = qty awal − total qty yang masuk daftar lelang.
- **Lelang belum terjual** = total qty lelang − qty yang terjual.
- Barang yang didaftarkan ke lelang tidak mengurangi stok.
- Hasil lelang dicatat bertahap sebagai transaksi penjualan; server menolak jumlah yang melebihi sisa daftar lelang.
- Harga aset per unit, harga satuan lelang, harga total lelang, dan nilai penjualan dicatat manual.

## Akses dan data

- Katalog publik dapat dilihat tanpa PIN dan tidak menyediakan transaksi online.
- Semua endpoint pengelolaan internal memerlukan sesi PIN bersama yang berlaku selama 5 bulan kalender sejak login. PIN tidak membuat akun atau identitas per petugas.
- Menu **Laporan Aset Terjual → Regional 2** hanya membaca database Regional 2 dan memerlukan PIN Regional 2. Laporan mendukung filter tanggal/cabang, cetak, serta unduhan PDF, Excel, dan Word.
- Waktu perubahan terakhir transaksi penjualan dicatat pada `sales.updated_at`; data lama diisi dari waktu pembuatan saat skema dijalankan.
- Untuk deployment, gunakan HTTPS, secret yang kuat, database PostgreSQL terkelola, backup terjadwal, serta pembatasan jaringan/VPN jika halaman internal hanya boleh diakses petugas. Jangan gunakan konfigurasi pengembangan PostgreSQL pada produksi.
- Form tambah aset menerima unggahan foto JPG, PNG, atau WebP dan mengompresnya otomatis menjadi JPG hingga maksimal 600 KB. File foto disimpan di direktori persisten terpisah dari rilis aplikasi; input aset massal CSV tetap menggunakan URL foto.

## Validasi

Jalankan tes yang tersedia dengan `npm test`.
