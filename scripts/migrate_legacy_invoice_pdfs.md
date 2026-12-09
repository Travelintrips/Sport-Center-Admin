# Migrasi privasi PDF invoice lama

API tiket melindungi pembacaan booking dan invoice. Nama UUID untuk PDF baru tidak mencabut objek lama dengan alamat berdasarkan nomor order. Skrip ini menyiapkan inventaris lengkap bucket `invoice-pdfs`, lalu memindahkan dan mencabut objek legacy yang tercantum pada rencana yang ditinjau.

## Ruang lingkup dan batas

Mode standar adalah `--plan` dan tidak mengubah lingkungan hosted. Skrip tidak mengubah visibilitas bucket, akun pelanggan, pembayaran, status booking, atau bukti transfer, dan tidak mengirim notifikasi. Seluruh operasi salin/hapus memakai native Storage API; tidak ada SQL DELETE terhadap metadata Storage.

Inventaris mencakup seluruh halaman dan folder dalam bucket. Rencana membandingkannya dengan nomor order serta referensi grup dari seluruh booking dan `booking_groups`, termasuk booking yang URL PDF-nya sudah berubah menjadi UUID. Objek root dengan format legacy `invoice-{order}.pdf` atau `invoice-group-{groupRef}.pdf` dilaporkan, termasuk unggahan lama yang sudah tidak dirujuk. Nama historis yang diketahui tetap dianggap legacy walaupun referensi grupnya berbentuk UUID.

Objek dengan nama lain, objek dalam folder yang tidak dikenal, URL invoice yang tidak didukung, serta sumber legacy yang hilang tetapi masih dirujuk, dilaporkan sebagai penghalang. Skrip tidak otomatis menghapus objek yang tidak dikenal. Rencana tersebut keluar dengan kode 2 dan tidak dapat diterapkan. Selesaikan klasifikasi atau kerusakan sumber, kemudian buat rencana baru; jangan menghapus penghalang secara manual dari manifest.

Untuk orphan legacy yang ditinjau, PDF disalin dan diverifikasi di lokasi UUID sebelum lokasi lama dicabut. Tidak ada booking baru atau tautan booking yang dibuat untuk orphan. Manifest menjadi indeks salinan pemulihannya.

## Prasyarat lingkungan

Deploy dan verifikasi bahwa seluruh penulis invoice sudah memakai UUID. Selesaikan atau hentikan permintaan penulis versi lama yang masih berlangsung sebelum migrasi. Pengecekan hash dan inventaris mendeteksi perubahan, tetapi tidak menggantikan penghentian penulis lama yang dapat membuat ulang objek setelah pemeriksaan terakhir.

Pastikan kebijakan Storage tidak membolehkan pihak anonim membuat daftar nama PDF dalam bucket. Nama UUID tidak melindungi dokumen jika daftar nama tersebut terbuka. Skrip ini tidak mengubah kebijakan Storage dan hasil uji lokal tidak membuktikan kebijakan hosted.

Gunakan Node 22 yang dipatok pada project. Pasang environment proses melalui mekanisme rahasia yang diotorisasi:

- `INVOICE_PRIVACY_DATABASE_URL`
- `INVOICE_PRIVACY_SUPABASE_URL`
- `INVOICE_PRIVACY_SERVICE_ROLE_KEY`

Jangan menaruh kredensial dalam argumen command line, commit, chat, atau log. Tidak ada target atau kredensial bawaan. URL Storage harus tepat `https://PROJECT_REF.supabase.co`. Database harus menunjuk host direct yang tepat, atau host Supabase pooler dengan akhiran username project yang tepat. Query koneksi selain sslmode, parameter duplikat, dan fragment ditolak agar driver tidak dapat mengganti host/user/port/database yang telah diperiksa. sslmode yang diizinkan dibuang dari URL dan TLS terverifikasi dipasang secara eksplisit; koneksi yang meminta TLS lemah ditolak. Akun pemeliharaan harus dapat melihat seluruh referensi: transaksi memakai `row_security=off` sehingga pembacaan yang akan disaring oleh RLS gagal.

## Rencana tanpa perubahan hosted

    node scripts/migrate_legacy_invoice_pdfs.mjs --plan --expected-project-ref PROJECT_REF --manifest ABSOLUTE_PRIVATE_MANIFEST_PATH

Manifest wajib di luar repository. Isinya mencakup ID booking dan kapabilitas objek; gunakan direktori privat dengan ACL yang sesuai pada perangkat, dan jangan membagikan manifest. File dibuat dengan mode privat bila sistem operasi mendukungnya. Terminal hanya menampilkan jumlah agregat dan kode kegagalan.

Rencana membaca seluruh referensi dalam transaksi READ ONLY dengan snapshot konsisten dan timeout statement 15 detik. Inventaris Storage memakai metadata; isi PDF baru dibaca ketika apply. HEAD anonim terhadap lokasi legacy memeriksa akses publik tanpa mengunduh isi dokumen. Mode plan menolak menimpa manifest yang sudah ada.

Tinjau jumlah objek legacy, orphan, referensi, objek tak dikenal, dan sumber yang hilang. Metadata atau tahap rencana belum membuktikan pencabutan.

## Penerapan rencana yang ditinjau

    node scripts/migrate_legacy_invoice_pdfs.mjs --apply --expected-project-ref PROJECT_REF --manifest ABSOLUTE_PRIVATE_MANIFEST_PATH

Sebelum perubahan apa pun, skrip mengulang inventaris dan pemeriksaan referensi. Objek legacy baru atau referensi tambahan yang tidak ada pada rencana menghentikan proses. Perubahan visibilitas bucket juga memerlukan rencana baru.

Untuk setiap objek:

1. Verifikasi awalan PDF dan simpan SHA-256 sumber.
2. Salin ke UUID melalui Storage API dan cocokkan hash salinan.
3. Simpan tahap `linking` sebelum mengganti URL booking. Row lock dan compare-and-swap melindungi seluruh referensi yang ditinjau; pengulangan terhadap URL tujuan yang sama bersifat idempoten.
4. Pastikan sumber belum berubah, salinan tetap benar, dan tidak ada referensi ke URL lama. Simpan `remove_requested` sebelum menghapus objek lama.
5. Verifikasi objek lama tidak ada melalui Storage terautentikasi, HEAD anonim pada URL lama persis maupun URL dengan cache key baru menolak akses, dan tidak ada referensi lama sebelum serta sesudah probe publik. Cache lama yang masih melayani PDF menahan tahap remove_requested; pencabutan belum boleh dilaporkan selesai.
6. Simpan `revoked`. Pada pengulangan, tahap ini diperiksa ulang; tahap yang tersimpan tidak dianggap bukti kondisi saat ini.

Setelah semua entri diproses, inventaris lengkap harus tidak menyisakan objek/referensi legacy atau objek tak dikenal. Seluruh salinan dan pencabutan diperiksa ulang sebelum keluaran `verifiedLegacyRevocation: true`.

## Gangguan proses dan pemulihan

Manifest ditulis melalui file sementara dan rename. File `.lock` mencegah dua proses memakai manifest yang sama. Setelah crash, periksa PID lokal pada lock dan pastikan proses tersebut sudah berhenti sebelum menghapus lock yang tertinggal. Jangan menghapus lock proses yang masih berjalan. Gunakan kembali manifest yang sama untuk melanjutkan; jangan membuat rencana baru untuk menutupi tahap yang belum selesai.

Jika COMMIT URL berhasil tetapi penyimpanan tahap berikutnya terputus, `linking` tetap tersedia dan apply dapat mengulang CAS dengan aman. Jika penghapusan objek berhasil tetapi penyimpanan `revoked` terputus, apply melanjutkan dari `remove_requested` dan memeriksa hasil nyata.

    node scripts/migrate_legacy_invoice_pdfs.mjs --rollback --expected-project-ref PROJECT_REF --manifest ABSOLUTE_PRIVATE_MANIFEST_PATH

Rollback adalah pemulihan layanan yang mengembalikan kelemahan nama publik lama. Gunakan hanya saat pemulihan tersebut diotorisasi. Skrip menyimpan `rollback_requested` sebelum menyalin kembali objek, memverifikasi hash, lalu mengembalikan URL database dengan CAS. Tahap `copied` dan `linking` ikut ditangani karena transaksi database mungkin sudah commit. Salinan UUID tidak dihapus.

Crash setelah lokasi publik dipulihkan tetap tercatat sebagai rollback yang belum selesai. Apply menolak tahap tersebut; lanjutkan rollback untuk menyelesaikan pemulihan. Tahap `rolled_back` memerlukan rencana baru sebelum migrasi berikutnya. Jika lokasi lama muncul lagi saat tahap tersimpan masih `revoked`, verifikasi gagal dan tidak melaporkan selesai.

## Validasi dan bukti rilis

Uji lokal memakai penyimpanan/database terisolasi dalam memori serta manifest nyata di direktori sementara untuk menyimulasikan crash dan memuat ulang tahap yang tersimpan. Cakupan mencakup urutan salin/hash/CAS/hapus, sumber/salinan berubah, orphan, inventaris tambahan atau hilang, project yang salah, kegagalan penulisan tahap setelah COMMIT, rollback setelah salinan publik dipulihkan, dan resume setelah penghapusan. Uji tersebut tidak menghubungi DEV/PROD.

Bukti hosted tetap diperlukan: target project, runtime UUID yang aktif, kebijakan listing, rencana tanpa penghalang, salinan/tautan yang benar, inventaris akhir bersih, dan hasil HEAD lokasi lama yang menolak akses. Simpan manifest privat dan ringkasan agregat beserta waktu. Skrip belum dijalankan terhadap DEV maupun PROD sebagai bagian perubahan kode lokal ini.


## Temuan inventaris PROD saat persiapan 10 Desember 2026 WIB

Pemeriksaan hanya membaca metadata dan menghasilkan agregat, tanpa membuka PDF, menampilkan nama objek lengkap/data pelanggan, atau mengubah hosted Storage. Bucket berisi 23 objek: 4 objek root dengan pola invoice lama dan 19 PDF bertingkat. Dari 4 objek root, 2 cocok dengan URL invoice booking yang tersimpan. Ke-19 objek bertingkat terbagi menjadi prefix `invoice-CST/` sebanyak 4 dan `invoice-ERA/` sebanyak 15; semuanya mempunyai 3 segmen path. Rentang tanggal pembuatan metadata masing-masing 20 Juli–4 Desember 2026 dan 3 Juli–21 September 2026.

Tidak satu pun dari 19 path bertingkat cocok tepat dengan `invoice-` + `invoice_number` + `.pdf` pada `sport_center.company_invoices` atau `sport_center.sport_invoices`, dan tidak ada yang menjadi URL invoice booking saat pemeriksaan. Pencocokan terbatas yang sama terhadap sumber invoice publik terkait juga tidak memberikan kecocokan. Ketiadaan kecocokan tidak membuktikan bahwa dokumen tersebut aman dihapus atau berasal dari aplikasi lain.

Pemeriksaan penulis dan riwayat sumber yang dilacak menemukan penulis booking dengan nama root yang disanitasi, kini diganti UUID, serta helper PDF umum yang menerima nama dari pemanggil. Alur `uploadFile` yang dipakai penulis booking meneruskan nama PDF tanpa menambah timestamp. Belum ada bukti sumber yang cukup untuk mengatribusikan 19 path bertingkat tersebut. Karena itu format bersarang tidak ditambahkan ke daftar migrasi dan tidak diabaikan: inventaris tetap mempunyai 19 penghalang klasifikasi. Uji sintetis dengan komposisi 4+4+15 memastikan penghalang tersebut menghentikan migrasi parsial dan klaim penyelesaian.

Skrip plan/apply belum dijalankan pada hosted Storage. Pencabutan seluruh PDF historis tetap terbuka sampai asal objek dan ruang lingkupnya terbukti, rencana tanpa penghalang ditinjau, akses pemeliharaan tersedia, dan verifikasi hosted sesudah penerapan berhasil. Perubahan API/UUID serta hasil uji lokal tidak menjadi bukti bahwa alamat PDF lama sudah dicabut.
