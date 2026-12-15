<?php
declare(strict_types=1);
require __DIR__ . '/cms.php';

header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: same-origin');
header('X-Robots-Tag: noindex, nofollow');
header("Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");

function e(string $value): string { return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); }
// Saved photos keep their /api/proof-image.php address; show them through the folder address Cloudflare allows.
function proofAddress(array $proof): string { return ($proof['type'] ?? '') === 'image' ? str_replace('/api/proof-image.php?', '/api/proof-image/?', (string) $proof['url']) : (string) $proof['url']; }
function field(string $name, string $label, string $value, string $type = 'text', bool $required = true, int $maximum = 0): void
{
    $submitted = $_POST[$name] ?? $value;
    $value = is_string($submitted) ? $submitted : $value;
    echo '<label for="' . e($name) . '">' . e($label) . '</label>';
    if ($type === 'textarea') {
        echo '<textarea id="' . e($name) . '" name="' . e($name) . '" rows="5" maxlength="' . ($maximum ?: 5000) . '"' . ($required ? ' required' : '') . '>' . e($value) . '</textarea>';
    } else {
        $autocomplete = $type === 'password' ? ($name === 'current_password' || $name === 'password' ? 'current-password' : 'new-password') : ($name === 'username' ? 'username' : 'off');
        echo '<input id="' . e($name) . '" name="' . e($name) . '" type="' . e($type) . '" value="' . ($type === 'password' ? '' : e($value)) . '" autocomplete="' . $autocomplete . '" maxlength="' . ($maximum ?: ($type === 'url' ? 2048 : 200)) . '"' . ($required ? ' required' : '') . '>';
    }
}

$error = '';
$unavailable = false;
$authenticated = false;
try {
    if (!is_file(cmsDirectory() . '/config.json')) {
        throw new RuntimeException('CMS belum diaktifkan di server. Hubungi pengelola website untuk mengaktifkannya.');
    }
    cmsStartSession();
    $config = cmsJson(cmsDirectory() . '/config.json');
    $authenticated = isset($_SESSION['authenticated'], $_SESSION['last_active'])
        && hash_equals(hash('sha256', $config['password_hash']), (string) $_SESSION['authenticated'])
        && $_SESSION['last_active'] > time() - 3600;
    if (!$authenticated) unset($_SESSION['authenticated']);
    else $_SESSION['last_active'] = time();

    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $csrf = $_POST['csrf'] ?? '';
        if (!is_string($csrf) || !hash_equals($_SESSION['csrf'], $csrf)) {
            http_response_code(403);
            throw new InvalidArgumentException('Sesi formulir sudah berubah. Muat ulang halaman lalu coba lagi.');
        }
        $action = cmsField($_POST, 'action');
        if ($action === 'login') {
            $valid = cmsLocked(fn () => cmsLogin($config, cmsField($_POST, 'username', 64), cmsPassword($_POST, 'password')));
            if (!$valid) {
                http_response_code(401);
                throw new InvalidArgumentException('Username atau password salah. Periksa lalu coba lagi.');
            }
            header('Location: ./', true, 303);
            exit;
        }
        if (!$authenticated) {
            http_response_code(401);
            throw new InvalidArgumentException('Sesi login berakhir. Masuk kembali untuk menyimpan perubahan.');
        }
        if ($action === 'logout') {
            $_SESSION = [];
            session_destroy();
            setcookie(session_name(), '', ['expires' => time() - 3600, 'path' => '/admin/', 'secure' => session_get_cookie_params()['secure'], 'httponly' => true, 'samesite' => 'Strict']);
            header('Location: ./', true, 303);
            exit;
        }
        if ($action === 'password') {
            $current = cmsPassword($_POST, 'current_password');
            $password = cmsPassword($_POST, 'new_password');
            if (!password_verify($current, $config['password_hash']) || strlen($password) < 16 || $password !== cmsPassword($_POST, 'confirm_password')) {
                throw new InvalidArgumentException('Periksa password saat ini. Password baru minimal 16 karakter dan konfirmasi harus sama.');
            }
            cmsLocked(function () use ($config, $password): void {
                if (cmsJson(cmsDirectory() . '/config.json') !== $config) {
                    throw new InvalidArgumentException('Akun sudah berubah. Masuk kembali lalu coba lagi.');
                }
                cmsWrite(cmsDirectory() . '/config.json', ['username' => $config['username'], 'password_hash' => password_hash($password, PASSWORD_DEFAULT)]);
            });
            $_SESSION = [];
            session_regenerate_id(true);
            $_SESSION['flash'] = 'Password berhasil diganti. Masuk dengan password baru.';
            header('Location: ./', true, 303);
            exit;
        }
        cmsLocked(function (): void {
            $content = cmsContent();
            if (!hash_equals(cmsRevision($content), cmsField($_POST, 'revision'))) {
                http_response_code(409);
                throw new InvalidArgumentException('Konten sudah diubah dari tab lain. Salin perubahanmu, muat ulang, lalu simpan kembali.');
            }
            $updated = cmsUpdate($content, $_POST, $_FILES);
            try {
                cmsWrite(cmsDirectory() . '/content.json', $updated);
            } catch (Throwable $exception) {
                cmsCleanupProofImages($updated, $content);
                throw $exception;
            }
            cmsCleanupProofImages($content, $updated);
        });
        $_SESSION['flash'] = match ($action) {
            'create-card' => 'Kartu baru berhasil ditambahkan.',
            'delete-card' => 'Kartu berhasil dihapus.',
            'save-payment-proof' => 'Bukti pembayaran berhasil disimpan.',
            'delete-payment-proof' => 'Bukti pembayaran berhasil dihapus.',
            default => 'Perubahan tersimpan. Muat ulang website untuk melihat hasilnya.',
        };
        $destination = match ($action) {
            'save-top-picks' => '?view=top-picks',
            'save-proof' => '?view=proof',
            'save-payment-proof' => '?view=proof&proof_key=' . rawurlencode(cmsField($_POST, 'key')),
            'delete-payment-proof' => '?view=proof',
            'save-text' => '?view=texts&key=' . rawurlencode(cmsField($_POST, 'key')),
            'delete-card' => '',
            default => '?key=' . rawurlencode(cmsField($_POST, 'key')),
        };
        header('Location: ./' . $destination, true, 303);
        exit;
    }
    if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
        header('Allow: GET, POST');
        http_response_code(405);
        exit('Method not allowed');
    }
    $content = cmsContent();
} catch (InvalidArgumentException $exception) {
    $error = $exception->getMessage();
    if (http_response_code() === 200) http_response_code(422);
    $content = cmsContent();
} catch (Throwable $exception) {
    error_log('SpawnVault CMS: ' . $exception->getMessage());
    $unavailable = true;
    http_response_code(503);
    $error = 'CMS belum tersedia. Pengelola perlu menyelesaikan pengaturan server.';
}
$flash = $_SESSION['flash'] ?? '';
unset($_SESSION['flash']);
$view = is_string($_GET['view'] ?? null) ? $_GET['view'] : 'platforms';
if (!in_array($view, ['platforms', 'new', 'delete', 'top-picks', 'proof', 'delete-proof', 'texts', 'password'], true)) $view = 'platforms';
$key = is_string($_GET['key'] ?? null) ? $_GET['key'] : '';
$csrf = $_SESSION['csrf'] ?? '';
?>
<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>CMS · SpawnVault</title>
  <link rel="stylesheet" href="cms.css?v=cms-picks-payment-1">
</head>
<body>
<header class="topbar">
  <a class="brand" href="./">SpawnVault <span>CMS</span></a>
  <div class="topbar-actions">
    <a href="/" target="_blank" rel="noopener">Lihat website</a>
    <?php if ($authenticated): ?>
    <form method="post"><input type="hidden" name="csrf" value="<?= e($csrf) ?>"><input type="hidden" name="action" value="logout"><button class="button secondary" type="submit">Keluar</button></form>
    <?php endif ?>
  </div>
</header>
<?php if (!$authenticated || $unavailable): ?>
<main class="login">
  <h1>Masuk ke CMS</h1>
  <p>Edit platform, link, dan konten SpawnVault.</p>
  <?php if ($error): ?><p class="notice error" role="alert"><?= e($error) ?></p><?php endif ?>
  <?php if ($flash): ?><p class="notice" role="status"><?= e($flash) ?></p><?php endif ?>
  <?php if (!$unavailable): ?>
  <form method="post">
    <input type="hidden" name="csrf" value="<?= e($csrf) ?>">
    <input type="hidden" name="action" value="login">
    <?php field('username', 'Username', ''); field('password', 'Password', '', 'password'); ?>
    <button class="button" type="submit">Masuk</button>
  </form>
  <?php endif ?>
</main>
<?php else:
    $cards = $content['cards'];
    $platformSections = $content['sections'];
    if (array_filter($cards, fn ($item) => ($item['section'] ?? '') === '')) $platformSections[''] = 'Kategori belum dipilih';
    $proofSections = $content['sections'] + ['top-picks' => 'Kartu pilihan di Top Picks'];
    $proofs = $content['paymentProofs'] ?? [];
    $proofKey = is_string($_GET['proof_key'] ?? null) ? $_GET['proof_key'] : '';
    $proofCard = is_string($_GET['card'] ?? null) && isset($cards[$_GET['card']]) ? $_GET['card'] : '';
    $proofCreating = $view === 'proof' && $proofKey === 'new';
    if ($proofCreating) {
        $proofKey = ($_SERVER['REQUEST_METHOD'] === 'POST' && is_string($_POST['key'] ?? null)) ? $_POST['key'] : 'proof-' . bin2hex(random_bytes(8));
    } elseif (in_array($view, ['proof', 'delete-proof'], true) && $proofKey !== '' && !isset($proofs[$proofKey])) {
        $error = 'Bukti pembayaran tidak ditemukan. Pilih bukti yang masih tersedia.';
        $view = 'proof';
        $proofKey = '';
    }
    if ($view === 'delete-proof' && $proofKey === '') $view = 'proof';
    $proofEditing = $view === 'proof' && $proofKey !== '';
    $proofItem = $proofs[$proofKey] ?? ['type' => 'link', 'url' => '', 'title' => ['id' => '', 'en' => ''], 'note' => ['id' => '', 'en' => ''], 'card' => $proofCard, 'section' => ''];
    if ($view === 'texts') {
        if (!isset($content['translations']['en'][$key])) $key = 'hero-h1';
    } elseif ($view === 'new') {
        $key = is_string($_POST['key'] ?? null) ? $_POST['key'] : 'custom-' . bin2hex(random_bytes(8));
    } elseif ($view === 'delete' && !isset($cards[$key])) {
        $error = 'Kartu tidak ditemukan. Pilih kartu yang masih tersedia.';
        $view = 'platforms';
        $key = array_key_first($cards) ?? '';
    } elseif (!isset($cards[$key])) $key = array_key_first($cards) ?? '';
    $cardView = in_array($view, ['platforms', 'new', 'delete'], true);
?>
<a class="skip" href="#editor">Lewati ke editor</a>
<nav class="tabs" aria-label="Bagian CMS">
  <?php foreach (['platforms' => 'Platform', 'top-picks' => 'Top Picks', 'proof' => 'Bukti pembayaran', 'texts' => 'Teks halaman', 'password' => 'Ganti password'] as $tab => $label): ?>
  <a href="?view=<?= e($tab) ?>" <?= ($view === $tab || ($tab === 'platforms' && $cardView) || ($tab === 'proof' && $view === 'delete-proof')) ? 'aria-current="page"' : '' ?>><?= e($label) ?></a>
  <?php endforeach ?>
</nav>
<div class="workspace <?= $cardView ? '' : 'single' ?>">
  <?php if ($cardView): ?>
  <nav class="platforms" aria-label="Pilih platform">
    <h2>Platform</h2>
    <p><?= count($cards) ?> kartu di website</p>
    <a class="button secondary add-card" href="?view=new">Tambah kartu</a>
    <?php foreach ($platformSections as $sectionId => $sectionName): ?>
    <details <?= ($cards[$key]['section'] ?? '') === $sectionId ? 'open' : '' ?>>
      <summary><?= e($sectionName) ?></summary>
      <?php foreach ($cards as $id => $item): if ($item['section'] !== $sectionId) continue; ?>
      <a href="?key=<?= e($id) ?>" <?= $key === $id ? 'aria-current="page"' : '' ?>><?= e($item['name']['id']) ?></a>
      <?php endforeach ?>
    </details>
    <?php endforeach ?>
  </nav>
  <?php endif ?>
  <main id="editor" class="editor">
    <?php if ($error): ?><p class="notice error" role="alert"><?= e($error) ?></p><?php endif ?>
    <?php if ($flash): ?><p class="notice" role="status"><?= e($flash) ?></p><?php endif ?>
    <?php if ($view === 'texts'): ?>
    <h1>Teks halaman</h1>
    <p>Edit judul, pengantar, dan teks lain di halaman utama.</p>
    <form method="get" class="chooser">
      <input type="hidden" name="view" value="texts">
      <label for="text-choice">Pilih teks</label>
      <select id="text-choice" name="key">
        <?php foreach ($content['translations']['id'] as $textKey => $value): if (in_array($textKey, ['halo-name', 'halo-cta'], true)) continue; ?>
        <option value="<?= e($textKey) ?>" <?= $key === $textKey ? 'selected' : '' ?>><?= e(mb_strimwidth(strip_tags($value), 0, 95, '…')) ?></option>
        <?php endforeach ?>
      </select><button class="button secondary" type="submit">Buka teks</button>
    </form>
    <?php endif ?>
    <?php if ($view === 'proof' && !$proofEditing): ?>
    <h1>Bukti pembayaran</h1>
    <p><?= $proofCard !== '' ? 'Bukti yang tampil di kartu ' . e($cards[$proofCard]['name']['id']) . ', termasuk bukti dari kategorinya.' : 'Tambahkan foto atau link untuk kartu, kategori, atau keduanya. Pengunjung membukanya lewat tombol Prove di pojok kanan atas kartu.' ?></p>
    <div class="proof-toolbar">
      <a class="button" href="?view=proof&amp;proof_key=new<?= $proofCard !== '' ? '&amp;card=' . e($proofCard) : '' ?>">Tambah bukti</a>
      <?php if ($proofCard !== ''): ?><a href="?view=proof">Lihat semua bukti</a><?php endif ?>
    </div>
    <?php
      $listedProofs = $proofCard === '' ? $proofs : array_filter($proofs, fn (array $item): bool => ($item['card'] ?? '') === $proofCard || (($item['section'] ?? '') !== '' && ($item['section'] ?? '') === $cards[$proofCard]['section']) || (($item['section'] ?? '') === 'top-picks' && in_array($proofCard, $content['topPicks'], true)));
      if (!$listedProofs):
    ?>
    <p class="proof-empty">Belum ada bukti pembayaran<?= $proofCard !== '' ? ' untuk kartu ini' : '' ?>. Pilih Tambah bukti untuk memasang foto atau link pertama.</p>
    <?php else: ?>
    <ul class="proof-list">
      <?php foreach ($listedProofs as $proofId => $item): ?>
      <li class="proof-row">
        <?php if ($item['type'] === 'image'): ?>
        <img class="proof-thumbnail" src="<?= e(proofAddress($item)) ?>" alt="<?= e($item['title']['id']) ?>" width="96" height="72" loading="lazy">
        <?php endif ?>
        <div class="proof-summary">
          <a class="proof-title" href="<?= e(proofAddress($item)) ?>" target="_blank" rel="noopener noreferrer"><?= e($item['title']['id']) ?></a>
          <p><?= $item['type'] === 'image' ? 'Foto' : 'Link' ?><?php if (($item['card'] ?? '') !== ''): ?> · Kartu: <?= e($cards[$item['card']]['name']['id'] ?? 'Kartu sudah dihapus') ?><?php endif ?><?php if (($item['section'] ?? '') !== ''): ?> · Kategori/pilihan: <?= e(str_replace(' — ', ', ', $proofSections[$item['section']] ?? 'Kategori tidak tersedia')) ?><?php endif ?></p>
        </div>
        <div class="proof-actions">
          <a href="?view=proof&amp;proof_key=<?= e($proofId) ?>" aria-label="<?= e('Edit bukti ' . $item['title']['id']) ?>">Edit</a>
        </div>
      </li>
      <?php endforeach ?>
    </ul>
    <?php endif ?>
    <?php elseif ($view === 'platforms' && !$cards): ?>
    <h1>Belum ada kartu</h1>
    <p>Tambahkan platform pertama dan pilih kategorinya.</p>
    <a class="button" href="?view=new">Tambah kartu</a>
    <?php else: ?>
    <form method="post" class="edit-form"<?= $proofEditing ? ' enctype="multipart/form-data"' : '' ?>>
      <input type="hidden" name="csrf" value="<?= e($csrf) ?>">
      <input type="hidden" name="revision" value="<?= e(cmsRevision($content)) ?>">
      <input type="hidden" name="key" value="<?= e($proofEditing || $view === 'delete-proof' ? $proofKey : $key) ?>">
      <?php if ($view === 'top-picks'):
          $pickRetry = $_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'save-top-picks';
          $selectedPicks = $pickRetry ? (is_array($_POST['topPicks'] ?? null) ? $_POST['topPicks'] : []) : ($content['topPicks'] ?? []);
      ?>
      <input type="hidden" name="action" value="save-top-picks">
      <h1>Pilih Top Picks</h1>
      <p>Centang platform yang ingin ditampilkan di Top Picks. Kartu tetap berada di kategori asal. Nama, deskripsi, pembayaran, dan link mengikuti kartu yang sama.</p>
      <div class="pick-list">
        <?php foreach ($platformSections as $sectionId => $sectionName): ?>
        <fieldset><legend><?= e($sectionName) ?></legend>
          <?php foreach ($cards as $cardId => $item): if ($item['section'] !== $sectionId) continue; ?>
          <label><input type="checkbox" name="topPicks[]" value="<?= e($cardId) ?>" <?= in_array($cardId, $selectedPicks, true) ? 'checked' : '' ?>><?= e($item['name']['id']) ?></label>
          <?php endforeach ?>
        </fieldset>
        <?php endforeach ?>
      </div>
      <?php if (!$cards): ?><p class="help">Tambahkan kartu platform terlebih dahulu.</p><?php endif ?>
      <p class="help">Kosongkan semua pilihan untuk menyembunyikan bagian Top Picks.</p>
      <?php if (!empty($content['legacyTopPickCards'])): ?>
      <details>
        <summary>Lihat isian Top Picks lama</summary>
        <p class="help">Isian lama yang berbeda sudah digabung jika isian kartu asal belum diedit. Jika keduanya pernah diedit, isian kartu asal dipakai. Salinan lama di bawah tetap tersedia untuk ditinjau dan disalin melalui editor Platform.</p>
        <?php foreach ($content['legacyTopPickCards'] as $oldCard): ?>
        <h2><?= e($oldCard['name']['id']) ?></h2>
        <p>Pembayaran: <?= e($oldCard['payout']) ?><br>Kode referral: <?= e($oldCard['code'] ?: 'Tidak ada') ?></p>
        <?php foreach (['id' => 'Indonesia', 'en' => 'English'] as $lang => $label): ?>
        <p><strong><?= e($label) ?>:</strong> <?= e($content['translations'][$lang][$oldCard['description']] ?? '') ?></p>
        <?php endforeach ?>
        <?php foreach ($oldCard['links'] as $oldLink): ?><p><?= e($oldLink['label']['id']) ?>: <?= e($oldLink['url']) ?></p><?php endforeach ?>
        <?php endforeach ?>
      </details>
      <?php endif ?>
      <?php elseif ($view === 'proof'): ?>
      <?php
          $proofRetry = $_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'save-payment-proof';
          $selectedType = $proofRetry && is_string($_POST['type'] ?? null) ? $_POST['type'] : $proofItem['type'];
          $selectedCard = $proofRetry && is_string($_POST['card'] ?? null) ? $_POST['card'] : ($proofItem['card'] ?? '');
          $selectedProofSection = $proofRetry && is_string($_POST['section'] ?? null) ? $_POST['section'] : ($proofItem['section'] ?? '');
      ?>
      <input type="hidden" name="action" value="save-payment-proof">
      <h1><?= $proofCreating ? 'Tambah bukti pembayaran' : 'Edit bukti pembayaran' ?></h1>
      <p>Pilih kartu, kategori, atau keduanya. Bukti kategori muncul di semua kartu pada kategori tersebut.</p>
      <div class="columns">
        <div><?php field('title_id', 'Judul bukti (Indonesia)', $proofItem['title']['id'], 'text', true, 160); field('note_id', 'Keterangan (opsional)', $proofItem['note']['id'] ?? '', 'textarea', false, 1000); ?></div>
        <div><?php field('title_en', 'Judul bukti (English, opsional)', $proofItem['title']['en'] ?? '', 'text', false, 160); field('note_en', 'Description (English, optional)', $proofItem['note']['en'] ?? '', 'textarea', false, 1000); ?><p class="help">Jika bahasa Inggris dikosongkan, versi Indonesia akan dipakai.</p></div>
      </div>
      <!-- Native fieldsets and picker options are controls, not repeating content rows. -->
      <fieldset data-slop-allow="overstuffed-row"><legend>Foto atau link</legend>
        <label for="proof-type">Jenis bukti</label>
        <select id="proof-type" name="type">
          <option value="link" <?= $selectedType === 'link' ? 'selected' : '' ?>>Link</option>
          <option value="image" <?= $selectedType === 'image' ? 'selected' : '' ?>>Foto</option>
        </select>
        <?php field('url', 'URL bukti (untuk jenis Link)', $proofItem['type'] === 'link' ? $proofItem['url'] : '', 'url', false); ?>
        <p class="help">Gunakan link https://, misalnya TikTok atau halaman bukti pembayaran.</p>
        <label for="proof-image">Unggah foto (untuk jenis Foto)</label>
        <input id="proof-image" type="file" name="proof_image" accept="image/jpeg,image/png,image/webp" aria-describedby="proof-image-help">
        <p id="proof-image-help" class="help">JPG, PNG, atau WebP, maksimal 2 MB. <?= $proofItem['type'] === 'image' ? 'Biarkan kosong untuk memakai foto saat ini.' : 'Pilih foto jika jenis bukti yang dipakai adalah Foto.' ?> Foto akan dapat dilihat pengunjung.</p>
        <?php if ($proofItem['type'] === 'image'): ?>
        <figure class="proof-preview"><a href="<?= e(proofAddress($proofItem)) ?>" target="_blank" rel="noopener noreferrer"><img src="<?= e(proofAddress($proofItem)) ?>" alt="<?= e($proofItem['title']['id']) ?>" loading="lazy"></a><figcaption>Foto saat ini. Pilih file baru untuk menggantinya.</figcaption></figure>
        <?php endif ?>
      </fieldset>
      <fieldset data-slop-allow="overstuffed-row"><legend>Tampilkan di</legend>
        <p class="help">Isi minimal satu pilihan. Keduanya boleh dipilih untuk memakai bukti yang sama di kartu dan kategori.</p>
        <div class="columns">
          <div data-slop-allow="overstuffed-row">
            <label for="proof-card">Kartu</label>
            <select id="proof-card" name="card">
              <option value="">Tidak dipasang ke kartu tertentu</option>
              <?php foreach ($platformSections as $sectionId => $sectionName): ?>
              <optgroup label="<?= e(str_replace(' — ', ', ', $sectionName)) ?>" data-slop-allow="overstuffed-row">
                <?php foreach ($cards as $cardId => $item): if ($item['section'] !== $sectionId) continue; ?>
                <option value="<?= e($cardId) ?>" <?= $selectedCard === $cardId ? 'selected' : '' ?>><?= e($item['name']['id']) ?></option>
                <?php endforeach ?>
              </optgroup>
              <?php endforeach ?>
            </select>
          </div>
          <div data-slop-allow="overstuffed-row">
            <label for="proof-section">Kategori atau kumpulan pilihan</label>
            <select id="proof-section" name="section">
              <option value="">Tidak dipasang ke seluruh kategori</option>
              <?php foreach ($proofSections as $sectionId => $sectionName): ?>
              <option value="<?= e($sectionId) ?>" <?= $selectedProofSection === $sectionId ? 'selected' : '' ?>><?= e(str_replace(' — ', ', ', $sectionName)) ?></option>
              <?php endforeach ?>
            </select>
          </div>
        </div>
      </fieldset>
      <?php elseif ($view === 'delete-proof'): ?>
      <input type="hidden" name="action" value="delete-payment-proof">
      <input type="hidden" name="confirm" value="yes">
      <h1>Hapus bukti pembayaran?</h1>
      <p><strong><?= e($proofItem['title']['id']) ?></strong> akan dihapus dari semua kartu dan kategori tempat bukti ini dipasang.</p>
      <?php elseif ($view === 'texts'): ?>
      <input type="hidden" name="action" value="save-text">
      <div class="columns">
        <div><?php field('text_id', 'Teks (Indonesia)', $content['translations']['id'][$key], 'textarea'); ?></div>
        <div><?php field('text_en', 'Text (English)', $content['translations']['en'][$key], 'textarea'); ?></div>
      </div>
      <p class="help">Format opsional: &lt;strong&gt;tebal&lt;/strong&gt;, &lt;em&gt;miring&lt;/em&gt;, atau &lt;br&gt; untuk baris baru.</p>
      <?php elseif ($view === 'delete'): ?>
      <input type="hidden" name="action" value="delete-card">
      <input type="hidden" name="confirm" value="yes">
      <h1>Hapus kartu?</h1>
      <p><strong><?= e($cards[$key]['name']['id']) ?></strong> akan dihapus dari kategori <?= e($platformSections[$cards[$key]['section']] ?? 'Kategori belum dipilih') ?> dan halaman publik, termasuk Top Picks jika dipilih.</p>
      <?php elseif ($view === 'password'): ?>
      <input type="hidden" name="action" value="password">
      <h1>Ganti password</h1>
      <p>Gunakan minimal 16 karakter. Setelah disimpan, semua sesi login berakhir.</p>
      <?php field('current_password', 'Password saat ini', '', 'password'); field('new_password', 'Password baru', '', 'password'); field('confirm_password', 'Ulangi password baru', '', 'password'); ?>
      <?php else:
          $creating = $view === 'new';
          $card = $creating ? cmsNewCard($key) : $cards[$key];
          $retry = ($_SERVER['REQUEST_METHOD'] === 'POST' && in_array($_POST['action'] ?? '', ['save-card', 'create-card'], true));
          $selectedEffort = $retry && is_string($_POST['effort'] ?? null) ? $_POST['effort'] : $card['effort'];
          $selectedPayouts = $retry ? (is_array($_POST['payouts'] ?? null) ? $_POST['payouts'] : []) : explode(' ', $card['payouts']);
          $selectedSection = $retry && is_string($_POST['section'] ?? null) ? $_POST['section'] : $card['section'];
      ?>
      <input type="hidden" name="action" value="<?= $creating ? 'create-card' : 'save-card' ?>">
      <h1><?= $creating ? 'Tambah kartu' : e($card['name']['id']) ?></h1>
      <p><?= $creating ? 'Isi detail platform baru dan pilih kategori tempat kartu ditampilkan.' : 'Ubah kategori untuk memindahkan kartu. Kartu di kategori lain diedit masing-masing.' ?></p>
      <label for="section">Kategori</label>
      <select id="section" name="section" required>
        <?php if (!isset($content['sections'][$selectedSection])): ?><option value="" selected disabled>Pilih kategori asal</option><?php endif ?>
        <?php foreach ($content['sections'] as $sectionId => $sectionName): ?>
        <option value="<?= e($sectionId) ?>" <?= $selectedSection === $sectionId ? 'selected' : '' ?>><?= e($sectionName) ?></option>
        <?php endforeach ?>
      </select>
      <div class="columns">
        <div><?php field('name_id', 'Nama platform (Indonesia)', $card['name']['id']); field('description_id', 'Deskripsi (Indonesia)', $content['translations']['id'][$card['description']] ?? '', 'textarea'); ?></div>
        <div><?php field('name_en', 'Platform name (English)', $card['name']['en']); field('description_en', 'Description (English)', $content['translations']['en'][$card['description']] ?? '', 'textarea'); ?></div>
      </div>
      <fieldset><legend>Pembayaran dan referral</legend>
        <?php
          $payoutValue = $retry && is_string($_POST['payout'] ?? null) ? $_POST['payout'] : $card['payout'];
          $payoutSuggestions = array_unique(array_merge(['PayPal', 'Dana', 'GoPay', 'OVO', 'Bank Transfer', 'USDT', 'Crypto', 'Per proyek', 'Gaji'], array_column($cards, 'payout')));
        ?>
        <label for="payout">Pembayaran yang tampil di kartu</label>
        <input id="payout" name="payout" type="text" value="<?= e($payoutValue) ?>" list="payout-suggestions" aria-describedby="payout-help" autocomplete="off" maxlength="150" required>
        <datalist id="payout-suggestions">
          <?php foreach ($payoutSuggestions as $suggestion): ?>
          <option value="<?= e($suggestion) ?>"></option>
          <?php endforeach ?>
        </datalist>
        <p class="help" id="payout-help">Pilih saran atau ketik sendiri, misalnya PayPal / Dana. Teks ini tampil di kanan atas kartu.</p>
        <?php field('code', 'Kode referral (opsional)', $card['code'], 'text', false); ?>
        <label for="effort">Level usaha</label>
        <select id="effort" name="effort">
          <?php foreach (['very-low' => 'Sangat rendah', 'low' => 'Rendah', 'medium' => 'Menengah'] as $value => $label): ?>
          <option value="<?= e($value) ?>" <?= $selectedEffort === $value ? 'selected' : '' ?>><?= e($label) ?></option>
          <?php endforeach ?>
        </select>
        <p class="field-label">Metode pembayaran untuk filter</p>
        <div class="checks">
          <?php foreach (['paypal' => 'PayPal', 'idr' => 'Rupiah', 'crypto-pay' => 'Crypto', 'project' => 'Per proyek', 'salary' => 'Gaji'] as $value => $label): ?>
          <label><input type="checkbox" name="payouts[]" value="<?= e($value) ?>" <?= in_array($value, $selectedPayouts, true) ? 'checked' : '' ?>><?= e($label) ?></label>
          <?php endforeach ?>
        </div>
        <p class="help">Centang yang sesuai agar kartu muncul saat pengunjung memakai filter pembayaran. Pilihan ini tidak mengganti teks pembayaran di kartu.</p>
      </fieldset>
      <?php foreach ($card['links'] as $index => $link): ?>
      <fieldset><legend>Link <?= count($card['links']) > 1 ? $index + 1 : 'platform' ?></legend>
        <?php field('link_url_' . $index, 'URL tujuan', $link['url'], 'url'); ?>
        <div class="columns">
          <div><?php field('link_label_' . $index . '_id', 'Teks tombol (Indonesia)', $link['label']['id']); ?></div>
          <div><?php field('link_label_' . $index . '_en', 'Button text (English)', $link['label']['en']); ?></div>
        </div>
      </fieldset>
      <?php endforeach; endif ?>
      <div class="savebar">
        <button class="button <?= in_array($view, ['delete', 'delete-proof'], true) ? 'danger' : '' ?>" type="submit"><?= match ($view) { 'password' => 'Ganti password', 'new' => 'Tambah kartu', 'delete' => 'Hapus kartu', 'proof' => 'Simpan bukti', 'delete-proof' => 'Hapus bukti', default => 'Simpan perubahan' } ?></button>
        <?php if (in_array($view, ['proof', 'delete-proof'], true)): ?><a href="?view=proof">Batal</a><?php elseif ($view === 'new' || $view === 'delete'): ?><a href="./<?= $view === 'delete' ? '?key=' . e($key) : '' ?>">Batal</a><?php endif ?>
        <span><?= $view === 'password' ? 'Kamu akan diminta masuk kembali.' : 'Perubahan tampil setelah website dimuat ulang.' ?></span>
      </div>
    </form>
    <?php if ($view === 'platforms'): ?><div class="card-editor-links"><a href="?view=top-picks">Pilih Top Picks</a><a href="?view=proof&amp;card=<?= e($key) ?>">Kelola bukti pembayaran kartu ini</a><a class="delete-card" href="?view=delete&amp;key=<?= e($key) ?>">Hapus kartu ini</a></div><?php endif ?>
    <?php if ($proofEditing && !$proofCreating): ?><p><a class="delete-proof" href="?view=delete-proof&amp;proof_key=<?= e($proofKey) ?>">Hapus bukti ini</a></p><?php endif ?>
    <?php endif ?>
  </main>
</div>
<?php endif ?>
</body>
</html>
