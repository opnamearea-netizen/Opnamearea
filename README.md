# Stock Opname IMEI

Aplikasi stock opname per toko dengan React + Vite + Supabase.

## Fitur yang sudah ada
- Login email/password Supabase (akun dibuat lewat Supabase Authentication).
- Import daftar stok IMEI melalui CSV.
- Pemilihan toko berdasarkan profil pengguna.
- Sesi opname aktif, penyimpanan hasil, dan riwayat sesi.
- Input IMEI manual dan dukungan scanner USB.
- Scan barcode melalui kamera HP dengan izin browser.
- Deteksi IMEI ditemukan, belum ditemukan, tidak terdaftar, dan duplikat.
- Rekap brand/tipe serta filter dan pencarian daftar IMEI.
- Export hasil opname dan rekap ke CSV.
- Penyimpanan stok, sesi, dan audit event scan ke Supabase.

## Penyiapan database Supabase
Project Supabase yang digunakan: `dlignzoahzlpudncotex`.

1. Buka SQL Editor pada project tersebut dan jalankan `supabase/schema.sql`.
2. Salin `.env.example` menjadi `.env`.
3. Ambil anon/publishable key dari Project Settings → API Keys, lalu isi `VITE_SUPABASE_ANON_KEY`.
4. Jangan gunakan `service_role` key di aplikasi browser.
5. Buat akun melalui Supabase Authentication, lalu buat baris `profiles` dan pastikan `store_id` sudah ada di tabel `stores`. Contoh SQL tersedia di bagian akhir `supabase/schema.sql`.

File `.env` tidak boleh dimasukkan ke Git. Deploy juga memerlukan `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY` sebagai environment variables.

## Keterbatasan saat ini
- Profil pengguna dan pembuatan toko masih diprovisikan administrator melalui Supabase.
- Impor CSV membutuhkan role admin atau manager sesuai kebijakan RLS.
- Riwayat mencatat sesi dan event scan; fitur laporan lintas toko dan approval belum tersedia.
- Uji RLS antar-user/toko sebelum memakai data operasional.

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
- Contoh RLS membatasi akses berdasarkan `profiles.store_id`, tetapi provisioning user dan kebijakan role perlu disempurnakan sebelum produksi.
- Untuk pemakaian lintas toko, jangan mengandalkan kolom `store_id` yang diketik bebas di UI sebagai otorisasi; server/database tetap menjadi sumber otorisasi.
- Lakukan uji akses antar-user dan antar-toko sebelum memasukkan data operasional.
