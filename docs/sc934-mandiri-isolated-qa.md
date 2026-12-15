# Sport Center #934 · Uji Gym di DELL

Pengujian ini memakai source aplikasi di worktree yang sama dengan hasil build web.
Pengujian tidak mengubah daftar rute staging. Jalankan dari checkout bersih di
Windows dengan Node.js 22, pnpm 10.33.0, Chrome, serta PostgreSQL 17 di lokasi
instalasi standar. Gunakan cache dependensi lokal dan port 55445 yang kosong.
Jika port terpakai, biarkan layanan tersebut berjalan dan tunggu sampai tersedia.

## Cara menjalankan

Di PowerShell dari root repositori, gunakan shell yang tidak memuat konfigurasi
layanan eksternal. Jangan menyalin file konfigurasi DEV atau PROD ke worktree.

```powershell
pnpm.cmd install --offline --frozen-lockfile --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw "Gagal menyiapkan dependensi" }
pnpm.cmd exec tsc --build
if ($LASTEXITCODE -ne 0) { throw "Gagal membangun pustaka" }
$env:VITE_API_BASE_URL = '/api'
$env:VITE_SC_BOOKING_QA = 'true'
$env:BASE_PATH = '/'
pnpm.cmd --filter @workspace/sport-center exec vite build --mode test
if ($LASTEXITCODE -ne 0) { throw "Build web gagal" }
node scripts/sc934-mandiri-local.cjs
```

Skrip membuat klaster kosong miliknya sendiri di direktori sementara, memverifikasi
lokasi klaster dan menjalankan pengujian dengan peran aplikasi lokal. Skrip
menghentikan klaster dan menghapus direktori uji miliknya saat selesai. Periksa
kode keluar 0, `SC934_RESULT=PASS`, dan `DISPOSABLE_POSTGRES_REMOVED=true`.

## Ruang lingkup

- Dua skenario Chrome menjalankan halaman pilih fasilitas, formulir mandiri, unggah
  bukti sintetis dan status booking melalui HTTP di loopback. Nama pengguna,
  nomor kontak, gambar, dan data fasilitas berasal dari data uji. Nominal yang
  tidak sesuai harus memblokir pengiriman sebelum booking dibuat.
- Empat skenario HTTP menjalankan Admin dan Admin Lapangan dengan PIN serta VIS.
  Admin Lapangan masuk melalui API login uji. Finance mengonfirmasi
  bukti untuk jalur yang memerlukannya. Pembatalan biasa harus ditolak jika
  pembayaran sudah dikonfirmasi. Setiap alur memeriksa check-in, kedaluwarsa
  dan pengembalian kartu bila berlaku.
- Enam skenario pembatalan memeriksa penolakan selama verifikasi, keputusan
  Finance, dan pembatalan tanpa pengembalian dana. Booking ulang PIN harus
  menghasilkan ID baru dan tetap menunggu verifikasi bukti baru.
- Dua uji memastikan pembatalan yang gagal tidak melepaskan PIN dan adanya
  riwayat perintah mencegah pelepasan otomatis. Satu regresi pembatalan yang
  sudah ada juga memeriksa pemesanan ulang pada rangkaian CI standar.

## Isolasi dan batas bukti

Rute browser berasal dari aplikasi Express yang dipakai oleh rangkaian uji
PostgreSQL. Browser hanya menerima aset build dan permintaan tamu yang diperlukan
pada 127.0.0.1. Tidak ada pengalihan ke sistem lain. Profil Chrome bersifat
sementara. Kebijakan konten memblokir pemuatan layanan eksternal. Runner Node
membatasi koneksi jaringan pada loopback.

OCR, penyimpanan eksternal, notifikasi, proyeksi akuntansi masuk, respons mesin
dan pemindaian menggunakan simulasi. Bukti HTTP dan SQL ini tidak mengesahkan
penerimaan bank, scanner fisik, kesiapan origin DEV bersama, maupun rilis PROD.

Setelah pengujian, tangkapan layar kartu sintetis tersimpan di akar worktree
sebagai `SC934-VIS-fixed.png`. Jangan menyertakannya dalam commit source.
