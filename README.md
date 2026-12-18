# Stock Opname IMEI

Aplikasi stock opname per toko dengan React + Vite + Supabase.

## Fitur yang sudah ada
- Login Supabase dengan role Super Admin, TSH, Store Leader, dan Karyawan.
- Profil karyawan baru dibuat otomatis; Super Admin menetapkan toko dan hak akses sebelum mereka dapat beroperasi.
- Import stok IMEI dari CSV atau template Excel: serial dipilih berurutan dari `ManufSerialNumber`, `SN Fisik`, lalu `Serial Number`; penanda apostrof Excel di depan serial diabaikan agar cocok dengan barcode/QR. Header dapat berada setelah baris judul; CSV dengan BOM dan pemisah koma/titik koma didukung. Notifikasi impor merangkum jumlah baris, serial kosong, dan duplikat. Data barang non-IMEI dibaca dari sheet `master data non imei` dengan `Actual Inventory` sebagai jumlah stok sistem.
- Upload stok baru mengganti daftar stok aktif dan menghapus file sumber unggahan sebelumnya untuk toko tersebut setelah impor berhasil; riwayat dan snapshot sesi lama tetap utuh. Sesi yang belum lengkap dapat dilanjutkan dari riwayat; sesi yang mencapai 100% ditandai hijau.
- File stok baru hanya dapat diimpor dan master stok hanya dapat dihapus setelah semua sesi opname sebelumnya selesai 100%. Validasi ini diterapkan di aplikasi dan fungsi database.
- Daftar stok aktif dan snapshot sesi dimuat dengan paginasi, jadi hasil di atas 1.000 baris tidak terpotong. Store Leader dapat menghapus master stok IMEI/non-IMEI setelah semua opname sebelumnya lengkap. Super Admin dapat menghapus master stok beserta seluruh sesi, hasil scan, dan file arsip unggahan toko tanpa syarat opname selesai; tabelnya menampilkan toko yang masih memiliki master, riwayat sesi, atau arsip unggahan.
- Banyak toko dan pengguna tanpa batas jumlah toko secara desain. Super Admin dapat menambah toko, melihat semua toko, serta menetapkan role dan toko kepada pengguna.
- Super Admin dapat mendaftarkan akun baru; TSH tidak perlu ditetapkan ke toko, sementara Store Leader dan Karyawan wajib memiliki toko. Supabase mengirim email undangan aktivasi.
- Super Admin dapat mengunduh template akun kosong atau mengimpor daftar akun dari sheet `DAFTAR AKUN`. Password default digunakan sekali dan pengguna wajib menggantinya saat login pertama.
- Pengguna dapat mengganti password sendiri setelah memverifikasi password saat ini; lupa password mengirim tautan pemulihan ke email akun.
- Sesi opname aktif yang dapat diikuti dari beberapa perangkat.
- Saat tidak ada sesi aktif, panel stok sesi, scan, dan hitungan non-IMEI disembunyikan; hasil dan kekurangan sesi tertutup tetap tersedia di riwayat.
- Sesi tertutup yang masih memiliki kekurangan IMEI/non-IMEI atau barang non-IMEI belum dihitung dapat dilanjutkan kembali oleh Store Leader toko tersebut.
- Riwayat dan seluruh data scan sesi otomatis dihapus setelah 12 bulan sejak sesi dimulai, termasuk sesi aktif. Sesi tertutup yang belum lengkap hanya dapat dilanjutkan dalam satu bulan pertama.
- Super Admin memilih retensi file sumber terbaru: hapus manual atau hapus otomatis satu bulan setelah tanggal unggah. Unggahan lama dihapus saat file stok baru berhasil diimpor. File hasil ekspor yang sudah diunduh tetap berada di perangkat pengguna.
- Super Admin dapat menghapus file sumber akun serta satu sesi beserta semua data scan terkait.
- Input IMEI manual dan dukungan scanner USB.
- Opname barang non-IMEI dengan input jumlah fisik per material, petugas pencatat, dan selisih terhadap stok sistem.
- Scan barcode dan QR melalui seluruh area kamera HP tanpa harus tepat di tengah; laptop dapat memakai scanner USB atau input manual.
- Kode scan yang tidak ditemukan di stok hanya menampilkan notifikasi dan tidak membuat riwayat scan.
- Daftar IMEI menampilkan hasil terscan terlebih dahulu; pilih `Semua` untuk melihat stok yang belum terscan.
- Hasil dan rekap IMEI dapat diunduh sebagai satu file Excel dengan sheet terpisah; catatan scan duplikat tetap ada di riwayat sesi tetapi tidak dimasukkan sebagai baris hasil unduhan.
- Hasil scan dibagikan secara realtime antarpengguna pada sesi yang sama.
- Anti-duplikat atomik di database, termasuk ketika beberapa perangkat scan IMEI yang sama bersamaan.
- Bunyi serta indikator warna untuk hasil terdaftar, duplikat, dan tidak terdaftar; log scan menampilkan nama karyawan.
- Rekonsiliasi stok sistem dengan hasil fisik, riwayat sesi, dan rekap status SO toko.
- Dashboard TSH menganalisis seluruh sesi yang masih tersimpan dengan rekap status, progress, selisih, tren mingguan, filter, dan rincian laporan per sesi.
- Export hasil opname ke workbook Excel tiga sheet: `Master Data` (bagian IMEI dan non-IMEI), `Hasil SO`, dan `Berita Acara`.
- Penyimpanan terpusat di Supabase dengan RLS berdasarkan role dan toko.

## Penyiapan database Supabase
Project Supabase yang digunakan: `dlignzoahzlpudncotex`.

1. Untuk project yang sudah memakai schema sebelumnya, jalankan `supabase/session-management-migration.sql`, `supabase/upload-archive-migration.sql`, `supabase/scan-unlisted-no-history-migration.sql`, `supabase/stock-replacement-and-imei-match-migration.sql`, `supabase/stock-clear-migration.sql`, `supabase/replace-opname-uploads-on-import-migration.sql`, `supabase/stock-change-requires-complete-opname-migration.sql`, `supabase/super-admin-stock-management-migration.sql`, `supabase/tsh-incomplete-store-overview-migration.sql`, `supabase/tsh-opname-history-dashboard-migration.sql`, `supabase/super-admin-clear-store-history-migration.sql`, dan `supabase/stock-master-replacement-migration.sql` di SQL Editor. Untuk project baru, jalankan seluruh `supabase/schema.sql`.
   Migrasi `super-admin-clear-store-history-migration.sql` membuat RPC `public.clear_opname_stock(text)` yang dibutuhkan tombol hapus Super Admin, lalu meminta PostgREST memuat ulang schema. Jika error schema cache masih muncul, jalankan migrasi tersebut kembali di SQL Editor dan pastikan berhasil sampai `commit`.
   Migrasi `tsh-opname-history-dashboard-migration.sql` membuat RPC `public.get_store_so_history()` untuk laporan mingguan per toko pada dashboard TSH dan mengubah retensi data sesi menjadi 12 bulan. Data sesi yang sudah terhapus sebelum migrasi tidak dapat dipulihkan.
2. Salin `.env.example` menjadi `.env`.
3. Ambil anon/publishable key dari Project Settings → API Keys, lalu isi `VITE_SUPABASE_ANON_KEY`.
4. Jangan gunakan `service_role` key di aplikasi browser.
5. Hanya Super Admin yang mendaftarkan akun melalui bagian Pengelolaan toko dan pengguna (undangan email atau impor template). Script migrasi menetapkan `opnamearea@gmail.com` sebagai `super_admin`.
6. Deploy Supabase Edge Function untuk undangan, impor/penghapusan akun, dan penghapusan file kedaluwarsa:

   ```bash
   npx supabase login
   npx supabase functions deploy admin-create-user --project-ref dlignzoahzlpudncotex --use-api
   npx supabase functions deploy admin-delete-user --project-ref dlignzoahzlpudncotex --use-api
   npx supabase functions deploy purge-opname-uploads --project-ref dlignzoahzlpudncotex --use-api
   ```

   `admin-create-user` dan `admin-delete-user` memeriksa JWT dan role Super Admin di server. Penghapusan akun mencabut akses login dan menghapus profil dari daftar, tetapi mempertahankan identitas Auth serta riwayat terkait untuk audit; Super Admin tidak dapat menghapus dirinya sendiri atau Super Admin terakhir. Function purge memakai `SUPABASE_SERVICE_ROLE_KEY` hanya di lingkungan Edge Function dan tetap memverifikasi JWT di gateway. Untuk mengaktifkan purge harian, buat secret bernama `project_url` dan `service_role_key` di Supabase Dashboard → Integrations → Vault; isikan URL project dan `service_role` key project. Jangan kirim atau commit key tersebut. Lalu jalankan `supabase/upload-archive-schedule.sql` di SQL Editor. Job memeriksa file kedaluwarsa setiap hari pukul 03.00 UTC, menggunakan service-role key dari Vault untuk autentikasi ke function. Pastikan URL situs tercantum di Supabase Authentication → URL Configuration sebagai Site URL dan Redirect URL untuk aktivasi maupun pemulihan password. Untuk domain tambahan, atur secret `APP_ALLOWED_ORIGINS` sebagai daftar origin dipisahkan koma dan `APP_SITE_URL` sebagai alamat tujuan aktivasi.
7. Untuk menutup pendaftaran langsung lewat Supabase Auth API, buka Authentication → Settings → User Signups dan matikan **Enable new user signups**. Pendaftaran melalui fungsi admin tetap tersedia.

File `.env` tidak boleh dimasukkan ke Git. Deploy juga memerlukan `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY` sebagai environment variables.

## Hak akses
- **Super Admin (`opnamearea@gmail.com`):** memantau akun online dan sesi aktif; menghapus master stok per toko beserta sesi, hasil scan, dan arsip unggahan terkait tanpa menunggu opname selesai; menghapus sesi SO dari semua toko atau dari panel akun; menghapus file sumber atau memilih retensi manual/satu bulan sejak unggah; mengelola akun dan toko termasuk mencabut akses serta menghapus profil pengguna. Dashboard operasional opname tidak ditampilkan.
- **TSH:** melihat dashboard analisis seluruh riwayat sesi 12 bulan terakhir, laporan toko per minggu dan bulan, tren mingguan, progress dan selisih stok, rincian per sesi, serta status terbaru setiap toko.
- **Store Leader:** mengelola stok sistem toko, memulai/menutup sesi, scan IMEI yang cocok meski template menambahkan nol di depan, melihat riwayat yang belum lengkap atau selesai, dan mengunduh hasil serta berita acara.
- **Karyawan:** scan dan melihat progres/riwayat sesi pada toko yang ditetapkan.
- Akun yang belum ditetapkan ke toko belum bisa menggunakan data toko.
- Pendaftaran mandiri dari halaman login dinonaktifkan; hanya Super Admin yang dapat membuat akun.
- Pendaftaran akun oleh Super Admin mengirim undangan aktivasi email untuk role TSH, Store Leader, atau Karyawan.
- Saat mengimpor template akun, kolom wajib adalah `NAMA`, `EMAIL`, `PASSWORD DEFAULT`, dan `ROLE`. Role yang diterima: TSH, Store Leader, dan Karyawan/Staff. Store Leader dan Karyawan harus cocok dengan `CODE_STORE` atau `STORE_NAME` pada toko yang sudah dibuat. Password default minimal 6 karakter; simpan sebagai teks jika perlu mempertahankan nol di depan.
- Untuk `.xlsx`, isi kolom IMEI sebagai teks agar Excel tidak membulatkan digit IMEI yang panjang.

## 1. Persiapan Supabase Free
Ikuti instruksi pada bagian **Penyiapan database Supabase** di atas.

## 2. Jalankan di VS Code
Pastikan Node.js versi LTS sudah terpasang. Buka folder ini di VS Code, lalu jalankan di Terminal:

```bash
npm install
cp .env.example .env
# edit .env dan isi kredensial Supabase
npm run dev
```

Buka alamat lokal yang ditampilkan Vite (biasanya `http://localhost:5173`).

Untuk cek build:
```bash
npm run build
```

## 3. Deploy ke Cloudflare Pages
Alamat aplikasi: https://opnamearea.pages.dev/

1. Di Cloudflare Dashboard → Workers & Pages, buat Pages project baru dan pilih **Connect to Git**.
2. Pilih repository `opnamearea-netizen/Opnamearea`, branch `main`, dan preset **Vite**.
3. Isi build command `npm run build` dan output directory `dist`.
4. Tambahkan environment variables `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY` untuk Production (serta Preview jika dipakai). Gunakan URL project dan publishable/anon key, bukan `service_role` atau secret key.
5. Simpan konfigurasi dan deploy. Push berikutnya ke `main` akan memicu deployment otomatis.

## Catatan biaya dan batasan
GitHub Free, Cloudflare Pages Free, Supabase Free, dan VS Code dapat digunakan tanpa biaya langganan selama berada dalam kuota dan ketentuan gratis masing-masing layanan. Kuota, kebijakan, dan ketersediaan layanan dapat berubah. Supabase Free dapat menjeda project yang tidak aktif; cek ketentuan terbaru sebelum dipakai operasional.

## Keamanan dan batasan data
- Database menerapkan unique constraint `(store_id, imei)` sehingga IMEI yang sama tidak dapat disimpan dua kali pada toko yang sama.
- Hanya satu hasil `found` untuk kombinasi sesi dan IMEI yang diterima; keputusan dibuat dalam fungsi database agar aman saat scan bersamaan.
- RLS membatasi Store Leader/Karyawan ke toko penugasannya; TSH hanya menerima ringkasan lintas toko melalui RPC, dan Super Admin dapat memantau presence.
- Penghapusan otomatis data sesi mengikuti `started_at` (12 bulan kalender), termasuk sesi yang masih aktif. Retensi file sumber terbaru dipilih per file; opsi otomatis mengikuti `uploaded_at` dan dijalankan harian melalui Edge Function serta Supabase Vault. Mengganti stok menghapus file sumber lama, bukan riwayat sesi. Excel hasil unduhan lokal tidak termasuk retensi server.
- Database menjadi sumber otorisasi. Jangan menaruh service-role key di aplikasi browser.
- Lakukan uji akses antar-user dan antar-toko sebelum memasukkan data operasional.
