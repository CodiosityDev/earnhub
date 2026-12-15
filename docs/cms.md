# CMS SpawnVault

CMS dapat menambah, mengedit, memindahkan kategori, dan menghapus kartu platform. Konten awal berisi 27 kartu dalam delapan kategori. Top Picks memilih kartu yang sudah ada dan tetap memakai data serta kategori asal kartu tersebut. CMS juga mengedit teks halaman utama dalam bahasa Indonesia dan Inggris serta mengelola beberapa bukti pembayaran berupa foto atau link untuk kartu dan kategori. Bukti AI Trainer sebelumnya, `https://vt.tiktok.com/ZSpKY6vhf/`, tetap tersedia sebagai entri awal.

## Lokal

Jalankan dari root repository:

```bash
php scripts/setup-cms.php --username=spawnvault_admin
php -S 127.0.0.1:8786 -t .
```

Simpan username/password yang ditampilkan setup di password manager. Password tidak ditulis sebagai teks biasa ke file. Jika akun sudah dibuat, perintah setup menolak menimpanya. Login melalui `http://127.0.0.1:8786/admin/`.

## Aktivasi di VPS

Syarat: PHP 8+ dengan ekstensi mbstring, session, dan fileinfo, PHP aktif untuk domain ini, serta HTTPS. Workflow mengecek versi PHP CLI dan sintaks sebelum menyalin website. PHP-FPM/Apache pada domain harus menggunakan versi yang sesuai juga; pemeriksaan CLI tidak membuktikan pengaturan web server.

Workflow mendukung aktivasi sekali melalui repository secret `SPAWNVAULT_CMS_ACCOUNT_JSON`. Isinya berupa objek akun privat dengan `username` dan `password_hash` bcrypt yang sudah dibuat secara lokal. Kirim melalui GitHub Secrets dengan enkripsi public key GitHub; jangan masukkan nilai secret ke source, argumen shell, atau log. Workflow meneruskannya melalui stdin ke `setup-cms.php --account-stdin`, yang memvalidasi username, format hash, dan rentang cost bcrypt sebelum menulis konfigurasi. Password lokal tetap dapat dipakai di VPS jika hash yang sama dipindahkan melalui jalur ini. Konfigurasi server yang sudah ada selalu dipertahankan; aktivasi otomatis tidak mereset password atau konten.

Pada hosting yang menyediakan folder `private/` di sebelah `public_html`, CMS memakai `private/.spawnvault-cms` agar dapat dibaca PHP web yang dibatasi `open_basedir`. Workflow menyalin data dari lokasi lama `.spawnvault-cms` ketika lokasi baru belum ada, sambil mempertahankan sumber lama sebagai cadangan. Lokasi baru yang sudah ada tidak ditimpa. Tanpa folder `private/`, seperti checkout lokal, lokasi bawaan tetap `.spawnvault-cms` di sebelah folder website.

Untuk aktivasi manual setelah kode tersedia di repository VPS, jalankan setup sebagai user yang menjalankan PHP untuk website, misalnya user `el`:

```bash
cd /home/el/web/spawnvault.respawnsociety.web.id/repo
sudo -u el php scripts/setup-cms.php --username=spawnvault_admin
```

Setup menghasilkan password acak baru pada mesin tersebut. Jika ingin memakai password pilihan sendiri, gunakan `--password-stdin` dan kirimkan password lewat stdin; jangan masukkan password ke argumen shell, source code, atau Git. Akun lokal tidak otomatis menjadi akun produksi.

Folder default untuk akun dan data adalah:

```text
/home/el/web/spawnvault.respawnsociety.web.id/private/.spawnvault-cms/
  config.json     # username dan hash password
  content.json    # konten hasil edit, muncul setelah penyimpanan pertama
  proof-images/   # foto bukti asli; dibaca melalui endpoint publik yang dibatasi
  sessions/       # sesi server
  login-*.json    # pembatasan percobaan login
  write.lock      # kunci penyimpanan
  codiosity-works.json  # salinan karya terbaru Codiosity untuk banner (dibuat otomatis)
  codiosity.lock        # kunci pembaruan banner
```

## Banner karya Codiosity dan Saweria

Banner di atas Filter menampilkan dua karya terbaru Codiosity, slot "Pasang iklan", dan tombol Saweria "Traktir kopi". Kartu di `index.html` adalah cadangan statis. `promo.js` memanggil `/api/codiosity-works/`, yang membaca `https://codiosity.com/feed.xml` di server (item dengan kategori pertama `Produk`; nama produk dari kategori kedua), teks Inggris dari `og:description` halaman `/en/...`, dan gambar banner produk dari `https://codiosity.com/work`. Hasilnya disimpan di folder CMS privat dan diperbarui paling cepat setiap 6 jam (30 menit setelah gagal). Setiap kartu karya memakai gambar, teks, dan link langsung dari Codiosity, jadi produk baru maupun gambar banner yang diganti di Codiosity ikut tampil tanpa deploy. Satu produk hanya muncul sekali walaupun Codiosity membuat beberapa postingan tentangnya. Kartu cadangan dan gambar di `assets/promo/` hanya terlihat kalau Codiosity tidak bisa dihubungi.

Endpoint hanya menghubungi `codiosity.com`, tanpa redirect, dengan batas waktu dan ukuran. Bila PHP, folder CMS, cURL/allow_url_fopen, atau SimpleXML tidak tersedia, endpoint menjawab 503 dan kartu cadangan tetap tampil. Untuk memperbarui kartu cadangan, ganti dua slide `data-work` di `index.html`, gambar di `assets/promo/`, dan teks `promo-*` di `index.html` serta `data/content.default.json`. Link slot iklan dan Saweria juga ada di `index.html`.

Folder ini berada di luar `public_html` dan `repo`, sehingga tidak ikut `rsync --delete`. User PHP harus memiliki akses baca/tulis ke folder privat; gunakan permission 700 untuk folder dan 600 untuk file privat. `SPAWNVAULT_CMS_DIR` dapat mengubah lokasi, tetapi harus tetap di luar document root dan diizinkan oleh `open_basedir` PHP web. Pastikan folder privat tidak dipublikasikan lewat alias web server.

Buka `https://spawnvault.respawnsociety.web.id/admin/`. CMS menolak HTTP selain server development lokal. Bila memakai reverse proxy, atur web server agar PHP menerima status HTTPS yang benar. CMS tidak mempercayai header forwarded dari pengunjung sebagai bukti HTTPS.

`scripts/`, `tests/`, `.env*`, folder sementara, dan file pengembangan dikecualikan dari deployment. Jalankan setup dari checkout privat. Tidak ada endpoint pendaftaran atau setup lewat browser.

## Mengedit

- **Platform:** pilih kategori dan kartu, lalu edit nama, deskripsi, pembayaran, kode referral, filter, dan link. Perubahan kartu yang dipilih sebagai Top Picks juga tampil di Top Picks.
- **Tambah kartu:** klik tombol ini pada daftar platform, pilih kategori, lalu isi nama dan deskripsi dua bahasa, pembayaran, serta link platform. Setelah tersimpan, kartu dapat dilihat dan diedit seperti kartu lain.
- **Pindah kategori:** buka kartu yang sudah ada, ubah pilihan **Kategori**, lalu simpan. Kartu berpindah ke kategori tujuan dan tetap menyimpan deskripsi, referral, serta linknya.
- **Top Picks:** buka tab ini, centang kartu yang ingin ditampilkan, lalu simpan. Kartu tetap berada di kategori asal; nama, deskripsi, pembayaran, referral, dan link mengikuti kartu yang sama. Kosongkan semua pilihan untuk menyembunyikan bagian Top Picks. Top Picks tidak tersedia sebagai kategori pada editor kartu.
- **Pembayaran:** pada **Pembayaran yang tampil di kartu**, pilih saran atau ketik sendiri, misalnya `PayPal / Dana`. Teks ini tampil di kanan atas kartu dan dibatasi 150 karakter. Checkbox **Metode pembayaran untuk filter** mengatur kecocokan dengan filter pengunjung secara terpisah; memilih checkbox tidak mengganti teks kartu.
- **Hapus kartu:** klik **Hapus kartu ini** pada editor, lalu konfirmasi dengan tombol **Hapus kartu**. Membuka halaman konfirmasi saja tidak menghapus kartu. Penghapusan hanya berlaku untuk kartu yang dipilih.
- **Bukti pembayaran:** buka tab ini, pilih **Tambah bukti**, lalu isi judul, keterangan, dan pilih **Link** atau **Foto**. Link wajib memakai HTTPS. Foto mendukung JPG, PNG, dan WebP maksimal 2 MiB, 12 megapiksel, dan 12.000 piksel pada setiap sisi. Pilih minimal satu kartu atau kategori; keduanya boleh dipilih sekaligus. Satu kartu atau kategori dapat memiliki beberapa bukti. Gunakan **Edit** untuk mengganti isian atau foto, dan **Hapus** untuk membuka konfirmasi penghapusan.
- **Teks halaman:** pilih teks halaman utama, lalu edit versi Indonesia dan Inggris. Format yang didukung adalah `<strong>`, `<em>`, `<b>`, dan `<br>` tanpa atribut.
- **Ganti password:** masukkan password sekarang dan password baru minimal 16 karakter. Semua sesi lama menjadi tidak berlaku.

Klik **Simpan bukti** untuk bukti pembayaran atau **Simpan perubahan** untuk konten lainnya, kemudian muat ulang halaman publik. Jika dua tab menyimpan versi berbeda, penyimpanan kedua ditolak agar perubahan pertama tidak tertimpa. Salin isian yang belum tersimpan sebelum memuat ulang editor.

Untuk mengelola bukti dari sebuah kartu, buka kartu lalu pilih **Kelola bukti pembayaran kartu ini**. Tombol **Prove** di sudut kartu pada website membuka bukti yang ditautkan langsung ke kartu itu dan bukti dari kategorinya. Bukti kategori berlaku juga untuk kartu lain dalam kategori tersebut. Menghapus kartu ikut menghapus bukti yang hanya terkait kartu itu; bukti yang juga terkait kategori tetap tersedia untuk kategorinya.

Foto bukti yang disimpan akan ditampilkan kepada pengunjung website.

Kartu baru, perpindahan kategori, dan penghapusan diterapkan pada halaman publik setelah dimuat ulang. Kategori kosong disembunyikan dan jumlah hasil filter diperbarui. Pilihan kategori mengikuti delapan kategori yang sudah ada; penambahan kategori dan pengubahan struktur halaman dilakukan melalui source code. Halaman About/FAQ tidak termasuk editor ini. Nama dan deskripsi yang dikelola CMS dimuat setelah HTML; metadata SEO dan JSON-LD bawaan tetap dikelola dalam source.

Data lama dengan lima salinan kartu bawaan di kategori Top Picks digabung ke kartu kategori asal. Edit pada kartu kategori asal dipertahankan bila bertentangan dengan salinan lama; varian lama yang tersimpan tetap diarsipkan dalam `legacyTopPickCards` untuk pemulihan. Kartu lama yang sudah dipindah ke kategori lain tetap berdiri sendiri. Kartu tambahan yang sebelumnya hanya berada di Top Picks tetap dipilih, tetapi muncul di kelompok **Kategori belum dipilih** pada CMS; buka kartu tersebut dan pilih kategori asal sebelum menyimpan editnya.

## Penyimpanan dan keamanan

- Cloudflare memblokir alamat yang berakhiran `.php`, jadi halaman publik memanggil alamat folder: `/api/content/`, `/api/codiosity-works/`, dan `/api/proof-image/?file=...`. Masing-masing hanya memuat file `.php` dengan nama yang sama di `api/`. URL foto tetap disimpan dalam bentuk `/api/proof-image.php?file=...`; `content.js` dan admin menampilkannya lewat alamat folder.
- `/api/content/` hanya membaca konten publik. Data akun, hash password, dan sesi tidak masuk respons ini.
- Foto asli disimpan di `proof-images/` dalam folder CMS privat. `/api/proof-image/?file=...` melayani GET/HEAD hanya untuk nama file valid yang masih dirujuk bukti aktif. Nama unggahan tidak dipakai sebagai nama penyimpanan; jenis foto diperiksa dari isi file. Foto yang diganti atau dihapus dibersihkan setelah konten berhasil disimpan, kecuali masih dipakai bukti lain.
- Semua aksi penyimpanan memerlukan sesi login di server dan token CSRF. Cookie sesi memakai HttpOnly, SameSite Strict, dan Secure pada HTTPS. Sesi berakhir setelah satu jam tanpa aktivitas.
- Password diverifikasi dengan `password_verify`; setup dan penggantian password memakai `password_hash(PASSWORD_DEFAULT)`. Lima kegagalan login dari satu alamat IP membatasi percobaan selama 15 menit, termasuk ketika cookie browser dihapus.
- URL yang disimpan harus `https://`. Nama, kode, dan label ditampilkan sebagai teks; deskripsi dibatasi pada format yang didukung.
- Penulisan data dikunci dan dilakukan melalui file sementara sebelum rename. Data rusak tidak ditimpa diam-diam dengan default.
- `data/content.default.json` berisi konten publik bawaan. Browser memakai data bawaan dan HTML jika PHP tidak tersedia, sehingga direktori masih dapat dibuka sebagai situs statis. Penyimpanan CMS tetap memerlukan PHP.
- Kartu baru disimpan dengan ID unik dan deskripsi masing-masing. Penghapusan menyimpan penanda `deletedCards`, sehingga kartu bawaan yang sudah dihapus tidak muncul kembali ketika data digabung dengan default source pada deployment berikutnya. Jangan menghapus penanda ini saat merawat backup.

Backup `config.json`, `content.json`, dan folder `proof-images/` bersama-sama dari folder privat ke tempat privat. Jangan memasukkannya ke Git atau folder publik. Konten tersimpan diprioritaskan terhadap default source ketika deployment berikutnya menambahkan field. Daftar bukti yang sengaja dikosongkan tetap kosong setelah penyimpanan atau deployment berikutnya.

## Reset password

Melalui terminal privat dengan user PHP yang sama:

```bash
php scripts/setup-cms.php --username=spawnvault_admin --reset-password
```

Perintah menghasilkan password baru dan membatalkan sesi dengan hash lama tanpa menghapus konten.

## Pemeriksaan

```bash
node --test tests/cms.test.cjs tests/proofs-public.test.cjs tests/top-picks-migration.test.cjs
php -l admin/cms.php
php -l admin/index.php
php -l api/content.php
php -l api/proof-image.php
php -l api/codiosity-works.php
php -l api/content/index.php
php -l api/codiosity-works/index.php
php -l api/proof-image/index.php
node --check content.js
node --check promo.js
```

Test memakai server PHP dan folder privat sementara terisolasi. Cakupannya meliputi login, cookie, CSRF, akses anonim, penyimpanan publik, validasi URL/HTML/kategori, konflik edit, referral, tambah/pindah/hapus kartu, penanda penghapusan setelah default dimuat ulang, kondisi semua kartu dihapus, rotasi password, logout, serta pembatasan login lintas sesi. Test Top Picks memeriksa pilihan kartu, pilihan kosong, penghapusan kartu, dan migrasi edit serta target bukti lama. Pembayaran diuji dengan saran pilihan, teks bebas, dan isian yang bertahan saat validasi gagal. Bukti pembayaran diuji dengan unggahan multipart nyata, validasi format/ukuran/dimensi, target kartu dan kategori, penolakan unggahan tanpa izin atau revisi terbaru, endpoint foto, pembersihan foto bersama, dan penghapusan bukti lama tanpa muncul kembali. Test DOM tiruan menjalankan `content.js` untuk memeriksa penambahan, pemindahan, penghapusan, Top Picks yang mengikuti kartu asal, dan pergantian bahasa tanpa kartu ganda. Test tersebut tidak menggantikan pemeriksaan visual browser. Hasil lokal tidak membuktikan bahwa PHP/HTTPS dan permission pada VPS sudah dikonfigurasi.
