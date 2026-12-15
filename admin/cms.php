<?php
declare(strict_types=1);

function cmsDirectory(): string
{
    $base = dirname(__DIR__, 2);
    $path = getenv('SPAWNVAULT_CMS_DIR') ?: $base . (is_dir($base . '/private') ? '/private' : '') . '/.spawnvault-cms';
    $resolved = realpath($path);
    $root = str_replace('\\', '/', (string) realpath(dirname(__DIR__))) . '/';
    if ($resolved !== false && str_starts_with(strtolower(str_replace('\\', '/', $resolved) . '/'), strtolower($root))) {
        throw new RuntimeException('Folder CMS harus berada di luar folder website publik.');
    }
    return $resolved ?: $path;
}

function cmsJson(string $path): array
{
    $data = json_decode((string) file_get_contents($path), true, 64, JSON_THROW_ON_ERROR);
    if (!is_array($data)) {
        throw new RuntimeException('Data CMS tidak valid.');
    }
    return $data;
}

function cmsContent(): array
{
    $defaults = cmsJson(dirname(__DIR__) . '/data/content.default.json');
    $path = cmsDirectory() . '/content.json';
    // Saved overrides survive deployments; new source fields keep their defaults.
    $saved = is_file($path) ? cmsJson($path) : [];
    $content = array_replace_recursive($defaults, $saved);
    // An explicitly saved collection, including an empty one, replaces the legacy proof.
    $content['paymentProofs'] = array_key_exists('paymentProofs', $saved)
        ? $saved['paymentProofs'] : ['legacy-ai-trainer' => cmsLegacyPaymentProof($content['proof'])];
    if (!is_array($content['paymentProofs'])) throw new RuntimeException('Data bukti pembayaran tidak valid.');
    foreach ($content['deletedCards'] ?? [] as $key => $deleted) {
        if ($deleted) unset($content['cards'][$key]);
    }
    return cmsMigrateTopPicks($content, $defaults, $saved);
}

function cmsMigrateTopPicks(array $content, array $defaults, array $saved): array
{
    $legacy = cmsJson(dirname(__DIR__) . '/data/legacy-top-picks.json');
    $explicit = array_key_exists('topPicks', $saved);
    $picks = $explicit ? $saved['topPicks'] : $defaults['topPicks'];
    if (!is_array($picks) || array_filter($picks, fn ($key) => !is_string($key))) {
        throw new RuntimeException('Data pilihan Top Picks tidak valid.');
    }
    $proofAliases = $legacy['aliases'];
    foreach ($legacy['aliases'] as $oldKey => $key) {
        $oldCard = $saved['cards'][$oldKey] ?? null;
        if (is_array($oldCard)) {
            // Retain the old variant for recovery; never overwrite a separately edited category card.
            $content['legacyTopPickCards'][$oldKey] = $oldCard;
            if (($oldCard['section'] ?? 'top-picks') !== 'top-picks') {
                // A card previously moved out of Top Picks is now an independent category card.
                unset($proofAliases[$oldKey]);
                if (!$explicit) $picks = array_values(array_diff($picks, [$key]));
                continue;
            }
            if (empty($content['deletedCards'][$oldKey]) && isset($content['cards'][$key], $defaults['cards'][$key])) {
                $baseline = $legacy['cards'][$oldKey];
                foreach ($oldCard as $field => $value) {
                    if (in_array($field, ['section', 'description'], true)) continue;
                    if ($value !== ($baseline[$field] ?? null)
                        && ($content['cards'][$key][$field] ?? null) === ($defaults['cards'][$key][$field] ?? null)) {
                        $content['cards'][$key][$field] = $value;
                    }
                }
                foreach (['id', 'en'] as $lang) {
                    $oldDescription = $oldCard['description'] ?? $baseline['description'];
                    $value = $content['translations'][$lang][$oldDescription] ?? null;
                    $description = $content['cards'][$key]['description'];
                    $defaultDescription = $defaults['cards'][$key]['description'];
                    if (is_string($value) && $value !== $legacy['translations'][$lang][$baseline['description']]
                        && $description === $defaultDescription
                        && $content['translations'][$lang][$description] === $defaults['translations'][$lang][$defaultDescription]) {
                        $content['translations'][$lang][$description] = $value;
                    }
                }
            }
        }
        if (!$explicit && !empty($content['deletedCards'][$oldKey])) {
            $picks = array_values(array_diff($picks, [$key]));
        }
        if (!empty($content['deletedCards'][$oldKey])) unset($proofAliases[$oldKey]);
        unset($content['cards'][$oldKey]);
    }
    foreach ($content['cards'] as $key => &$card) {
        if (($card['section'] ?? '') === 'top-picks') {
            // An old custom card needs an origin category, but remains visible in the selected list.
            $card['section'] = '';
            if (!$explicit) $picks[] = $key;
        }
    }
    unset($card, $content['sections']['top-picks']);
    foreach ($content['paymentProofs'] as &$proof) {
        $target = $proof['card'] ?? '';
        if (isset($proofAliases[$target])) $proof['card'] = $proofAliases[$target];
    }
    unset($proof);
    $content['topPicks'] = array_values(array_unique(array_filter($picks, fn ($key) => isset($content['cards'][$key]))));
    return $content;
}

function cmsLegacyPaymentProof(array $proof): array
{
    return [
        'type' => 'link', 'url' => $proof['url'],
        'title' => $proof['label'] ?? ['id' => 'Bukti pembayaran AI Trainer', 'en' => 'AI Trainer payment proof'],
        'note' => $proof['note'], 'card' => '', 'section' => 'ai-trainer',
    ];
}

function cmsProofImageFiles(array $content): array
{
    $files = [];
    foreach ($content['paymentProofs'] ?? [] as $proof) {
        $file = $proof['file'] ?? '';
        if (($proof['type'] ?? '') === 'image' && is_string($file)
            && preg_match('/\A[a-f0-9]{32}\.(?:jpg|png|webp)\z/', $file)) $files[] = $file;
    }
    return array_unique($files);
}

function cmsCleanupProofImages(array $before, array $after): void
{
    foreach (array_diff(cmsProofImageFiles($before), cmsProofImageFiles($after)) as $file) {
        $path = cmsDirectory() . '/proof-images/' . $file;
        if (is_file($path) && !@unlink($path)) error_log('SpawnVault CMS: Foto bukti yang tidak dipakai belum dapat dihapus.');
    }
}

function cmsStoreProofImage(array $upload): string
{
    $error = $upload['error'] ?? UPLOAD_ERR_NO_FILE;
    if ($error === UPLOAD_ERR_INI_SIZE || $error === UPLOAD_ERR_FORM_SIZE) {
        throw new InvalidArgumentException('Foto terlalu besar. Pilih JPG, PNG, atau WebP maksimal 2 MB.');
    }
    $temporary = $upload['tmp_name'] ?? '';
    if ($error !== UPLOAD_ERR_OK || !is_string($temporary) || !is_uploaded_file($temporary)) {
        throw new InvalidArgumentException('Foto belum berhasil diunggah. Pilih ulang file lalu coba lagi.');
    }
    $size = filesize($temporary);
    $dimensions = @getimagesize($temporary);
    $formats = ['image/jpeg' => ['jpg', IMAGETYPE_JPEG], 'image/png' => ['png', IMAGETYPE_PNG], 'image/webp' => ['webp', IMAGETYPE_WEBP]];
    $format = $formats[(new finfo(FILEINFO_MIME_TYPE))->file($temporary)] ?? null;
    if (!$format || !$dimensions || $dimensions[2] !== $format[1]) {
        throw new InvalidArgumentException('File harus berupa foto JPG, PNG, atau WebP yang valid.');
    }
    if ($size === false || $size < 1 || $size > 2 * 1024 * 1024 || $dimensions[0] < 1 || $dimensions[1] < 1
        || $dimensions[0] > 12000 || $dimensions[1] > 12000 || $dimensions[0] * $dimensions[1] > 12000000) {
        throw new InvalidArgumentException('Foto terlalu besar. Gunakan maksimal 2 MB dan 12 megapiksel.');
    }
    $directory = cmsDirectory() . '/proof-images';
    if (!is_dir($directory) && !mkdir($directory, 0700) && !is_dir($directory)) {
        throw new RuntimeException('Penyimpanan foto bukti belum tersedia.');
    }
    $file = bin2hex(random_bytes(16)) . '.' . $format[0];
    $path = $directory . '/' . $file;
    if (!move_uploaded_file($temporary, $path)) throw new RuntimeException('Foto bukti belum tersimpan. Coba lagi.');
    if (!chmod($path, 0600)) {
        @unlink($path);
        throw new RuntimeException('Foto bukti belum dapat disimpan secara privat.');
    }
    return $file;
}

function cmsRevision(array $content): string
{
    return hash('sha256', json_encode($content, JSON_THROW_ON_ERROR));
}

function cmsWrite(string $path, array $data): void
{
    $temporary = tempnam(dirname($path), '.cms-');
    if ($temporary === false) {
        throw new RuntimeException('Penyimpanan CMS tidak tersedia.');
    }
    try {
        chmod($temporary, 0600);
        $json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n";
        if (file_put_contents($temporary, $json) !== strlen($json) || !rename($temporary, $path)) {
            throw new RuntimeException('Perubahan belum tersimpan. Coba lagi.');
        }
    } finally {
        if (is_file($temporary)) {
            unlink($temporary);
        }
    }
}

function cmsLocked(callable $callback): mixed
{
    $lock = fopen(cmsDirectory() . '/write.lock', 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('Penyimpanan sedang tidak tersedia. Coba lagi.');
    }
    try {
        return $callback();
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function cmsField(array $input, string $key, int $maximum = 200, bool $required = true): string
{
    $value = $input[$key] ?? '';
    if (!is_string($value)) {
        throw new InvalidArgumentException('Format isian tidak valid.');
    }
    $value = trim($value);
    if (($required && $value === '') || mb_strlen($value) > $maximum) {
        throw new InvalidArgumentException('Lengkapi isian dan periksa batas panjang teks.');
    }
    return $value;
}

function cmsUrl(array $input, string $key): string
{
    $value = cmsField($input, $key, 2048);
    $parts = parse_url($value);
    if (!filter_var($value, FILTER_VALIDATE_URL) || ($parts['scheme'] ?? '') !== 'https' || isset($parts['user']) || isset($parts['pass'])) {
        throw new InvalidArgumentException('Link harus berupa URL https:// yang lengkap.');
    }
    return $value;
}

function cmsRichText(array $input, string $key): string
{
    $value = cmsField($input, $key, 5000);
    if (preg_match('~<(?!/?(?:strong|em|b|br)\s*/?>)~i', $value)) {
        throw new InvalidArgumentException('Format teks hanya boleh memakai <strong>, <em>, <b>, dan <br> tanpa atribut.');
    }
    return $value;
}

function cmsPassword(array $input, string $key): string
{
    $value = $input[$key] ?? '';
    if (!is_string($value) || strlen($value) < 1 || strlen($value) > 72) {
        throw new InvalidArgumentException('Password harus berisi 1–72 karakter.');
    }
    return $value;
}

function cmsNewCard(string $key): array
{
    return [
        'section' => 'ai-trainer',
        'name' => ['id' => '', 'en' => ''],
        'description' => $key . '-desc',
        'payout' => '', 'effort' => 'low', 'effortLabel' => 'effort-low',
        'payouts' => '', 'code' => '',
        'links' => [['url' => '', 'label' => ['id' => 'Daftar', 'en' => 'Visit platform']]],
    ];
}

function cmsUpdate(array $content, array $input, array $files = []): array
{
    $action = cmsField($input, 'action');
    if ($action === 'save-payment-proof') {
        $key = cmsField($input, 'key', 64);
        $previous = $content['paymentProofs'][$key] ?? null;
        if (!preg_match('/\Aproof-[a-f0-9]{16}\z/', $key) && !($key === 'legacy-ai-trainer' && $previous)) {
            throw new InvalidArgumentException('Bukti pembayaran tidak valid. Muat ulang halaman lalu coba lagi.');
        }
        if (!$previous && count($content['paymentProofs']) >= 100) {
            throw new InvalidArgumentException('Maksimal 100 bukti pembayaran. Hapus bukti yang tidak dipakai terlebih dahulu.');
        }
        $proof = ['type' => cmsField($input, 'type', 10), 'card' => cmsField($input, 'card', 80, false), 'section' => cmsField($input, 'section', 80, false)];
        if (!in_array($proof['type'], ['link', 'image'], true)) throw new InvalidArgumentException('Pilih foto atau link bukti pembayaran.');
        if ($proof['card'] === '' && $proof['section'] === '') throw new InvalidArgumentException('Pilih minimal satu kartu atau kategori untuk bukti ini.');
        if ($proof['card'] !== '' && !isset($content['cards'][$proof['card']])) throw new InvalidArgumentException('Pilih kartu yang masih tersedia.');
        if ($proof['section'] !== '' && $proof['section'] !== 'top-picks' && !isset($content['sections'][$proof['section']])) throw new InvalidArgumentException('Pilih kategori yang tersedia.');
        $proof['title']['id'] = cmsField($input, 'title_id', 160);
        $proof['title']['en'] = cmsField($input, 'title_en', 160, false) ?: $proof['title']['id'];
        $proof['note']['id'] = cmsField($input, 'note_id', 1000, false);
        $proof['note']['en'] = cmsField($input, 'note_en', 1000, false) ?: $proof['note']['id'];
        if ($proof['type'] === 'link') {
            $proof['url'] = cmsUrl($input, 'url');
        } else {
            $upload = $files['proof_image'] ?? [];
            if (!is_array($upload)) throw new InvalidArgumentException('File foto tidak valid. Pilih ulang foto.');
            if (($upload['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
                $proof['file'] = cmsStoreProofImage($upload);
            } elseif (($previous['type'] ?? '') === 'image' && in_array($previous['file'] ?? '', cmsProofImageFiles($content), true)
                && is_file(cmsDirectory() . '/proof-images/' . $previous['file'])) {
                $proof['file'] = $previous['file'];
            } else {
                throw new InvalidArgumentException('Pilih foto JPG, PNG, atau WebP untuk bukti pembayaran ini.');
            }
            $proof['url'] = '/api/proof-image.php?file=' . $proof['file'];
        }
        $content['paymentProofs'][$key] = $proof;
    } elseif ($action === 'delete-payment-proof') {
        $key = cmsField($input, 'key', 64);
        if (!isset($content['paymentProofs'][$key])) throw new InvalidArgumentException('Bukti pembayaran tidak ditemukan.');
        if (($input['confirm'] ?? '') !== 'yes') throw new InvalidArgumentException('Konfirmasi penghapusan bukti pembayaran terlebih dahulu.');
        unset($content['paymentProofs'][$key]);
    } elseif ($action === 'save-proof') {
        $content['proof']['url'] = cmsUrl($input, 'url');
        foreach (['id', 'en'] as $lang) {
            $content['proof']['label'][$lang] = cmsField($input, 'label_' . $lang, 80);
            $content['proof']['note'][$lang] = cmsField($input, 'note_' . $lang, 300);
        }
        if (isset($content['paymentProofs']['legacy-ai-trainer'])) $content['paymentProofs']['legacy-ai-trainer'] = cmsLegacyPaymentProof($content['proof']);
    } elseif ($action === 'save-text') {
        $key = cmsField($input, 'key');
        if (!array_key_exists($key, $content['translations']['en'])) {
            throw new InvalidArgumentException('Teks tidak ditemukan.');
        }
        foreach (['id', 'en'] as $lang) {
            $content['translations'][$lang][$key] = cmsRichText($input, 'text_' . $lang);
        }
    } elseif ($action === 'save-top-picks') {
        $picks = $input['topPicks'] ?? [];
        if (!is_array($picks) || count($picks) > 1000) {
            throw new InvalidArgumentException('Pilihan Top Picks tidak valid.');
        }
        foreach ($picks as $key) {
            if (!is_string($key) || !isset($content['cards'][$key])) {
                throw new InvalidArgumentException('Pilih kartu yang masih tersedia untuk Top Picks.');
            }
        }
        $content['topPicks'] = array_values(array_unique($picks));
    } elseif ($action === 'delete-card') {
        $key = cmsField($input, 'key');
        if (!isset($content['cards'][$key])) {
            throw new InvalidArgumentException('Platform tidak ditemukan.');
        }
        if (($input['confirm'] ?? '') !== 'yes') {
            throw new InvalidArgumentException('Konfirmasi penghapusan kartu terlebih dahulu.');
        }
        // Keep a deletion marker so deployment defaults cannot restore the card.
        $content['deletedCards'][$key] = true;
        unset($content['cards'][$key]);
        $content['topPicks'] = array_values(array_diff($content['topPicks'] ?? [], [$key]));
        foreach ($content['paymentProofs'] ?? [] as $proofKey => $proof) {
            if (($proof['card'] ?? '') !== $key) continue;
            if (($proof['section'] ?? '') !== '') $content['paymentProofs'][$proofKey]['card'] = '';
            else unset($content['paymentProofs'][$proofKey]);
        }
    } elseif ($action === 'save-card' || $action === 'create-card') {
        $key = cmsField($input, 'key');
        if ($action === 'create-card') {
            if (!preg_match('/\Acustom-[a-f0-9]{16}\z/', $key) || isset($content['cards'][$key]) || isset($content['deletedCards'][$key])) {
                throw new InvalidArgumentException('Kartu baru tidak valid atau sudah tersimpan. Muat ulang halaman tambah kartu.');
            }
            $card = cmsNewCard($key);
        } else {
            if (!isset($content['cards'][$key])) {
                throw new InvalidArgumentException('Platform tidak ditemukan.');
            }
            $card = $content['cards'][$key];
        }
        $section = cmsField($input, 'section', 80);
        if ($section === 'top-picks' || !array_key_exists($section, $content['sections'])) {
            throw new InvalidArgumentException('Pilih kategori yang tersedia.');
        }
        $card['section'] = $section;
        foreach (['id', 'en'] as $lang) {
            $card['name'][$lang] = cmsField($input, 'name_' . $lang, 120);
            $content['translations'][$lang][$card['description']] = cmsRichText($input, 'description_' . $lang);
        }
        $card['payout'] = cmsField($input, 'payout', 150);
        $card['code'] = cmsField($input, 'code', 150, false);
        $previousEffort = $card['effort'];
        $card['effort'] = cmsField($input, 'effort');
        if (!in_array($card['effort'], ['very-low', 'low', 'medium'], true)) {
            throw new InvalidArgumentException('Pilihan usaha tidak valid.');
        }
        if ($previousEffort !== $card['effort']) {
            $card['effortLabel'] = 'effort-' . $card['effort'];
        }
        $payouts = $input['payouts'] ?? [];
        if (!is_array($payouts) || array_diff($payouts, ['paypal', 'idr', 'crypto-pay', 'project', 'salary'])) {
            throw new InvalidArgumentException('Metode pembayaran tidak valid.');
        }
        $card['payouts'] = implode(' ', array_unique($payouts));
        foreach ($card['links'] as $index => &$link) {
            $link['url'] = cmsUrl($input, 'link_url_' . $index);
            foreach (['id', 'en'] as $lang) {
                $link['label'][$lang] = cmsField($input, 'link_label_' . $index . '_' . $lang, 150);
            }
        }
        unset($link);
        $content['cards'][$key] = $card;
    } else {
        throw new InvalidArgumentException('Aksi tidak dikenal.');
    }
    return $content;
}

function cmsStartSession(): void
{
    $secure = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || ($_SERVER['SERVER_PORT'] ?? '') === '443';
    $local = PHP_SAPI === 'cli-server' && in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true);
    if (!$secure && !$local) {
        http_response_code(403);
        exit('CMS hanya dapat dibuka melalui HTTPS.');
    }
    $sessions = cmsDirectory() . '/sessions';
    if (!is_dir($sessions) && !mkdir($sessions, 0700, true) && !is_dir($sessions)) {
        throw new RuntimeException('Sesi CMS tidak tersedia.');
    }
    ini_set('session.use_strict_mode', '1');
    ini_set('session.use_only_cookies', '1');
    // Every visit to the login page opens a session file. Debian/Ubuntu PHP turns garbage collection off and only
    // cleans its own session folder by cron, so this private folder would grow forever; clean it here instead.
    // Sessions end after one idle hour anyway (admin/index.php).
    ini_set('session.gc_maxlifetime', '3600');
    ini_set('session.gc_probability', '1');
    ini_set('session.gc_divisor', '100');
    session_save_path($sessions);
    session_name('spawnvault_cms');
    session_set_cookie_params(['lifetime' => 0, 'path' => '/admin/', 'secure' => $secure, 'httponly' => true, 'samesite' => 'Strict']);
    session_start();
    $_SESSION['csrf'] ??= bin2hex(random_bytes(32));
}

function cmsLogin(array $config, string $username, string $password): bool
{
    $path = cmsDirectory() . '/login-' . hash('sha256', $_SERVER['REMOTE_ADDR'] ?? 'unknown') . '.json';
    $attempts = is_file($path) ? cmsJson($path) : [];
    $attempts = array_values(array_filter($attempts, fn ($time) => is_int($time) && $time > time() - 900));
    if (count($attempts) >= 5) {
        http_response_code(429);
        throw new InvalidArgumentException('Terlalu banyak percobaan login. Coba lagi dalam 15 menit.');
    }
    $validPassword = password_verify($password, $config['password_hash']);
    $valid = hash_equals($config['username'], $username) && $validPassword;
    if ($valid) {
        cmsWrite($path, []);
        session_regenerate_id(true);
        $_SESSION['authenticated'] = hash('sha256', $config['password_hash']);
        $_SESSION['last_active'] = time();
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    } else {
        $attempts[] = time();
        cmsWrite($path, $attempts);
    }
    return $valid;
}
