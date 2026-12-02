<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require dirname(__DIR__) . '/admin/cms.php';

try {
    $options = getopt('', ['username:', 'password-stdin', 'account-stdin', 'reset-password']);
    $import = isset($options['account-stdin']);
    $password = null;
    if ($import) {
        $account = json_decode((string) stream_get_contents(STDIN), true, 16, JSON_THROW_ON_ERROR);
        $username = is_array($account) ? ($account['username'] ?? '') : '';
        $passwordHash = is_array($account) ? ($account['password_hash'] ?? '') : '';
        // shortcut: validate bcrypt imports; add format validation before accepting another algorithm.
        if (!is_string($passwordHash) || !preg_match('~\A\$2y\$(0[4-9]|[12][0-9]|3[01])\$[./A-Za-z0-9]{53}\z~', $passwordHash)) {
            throw new RuntimeException('Hash akun CMS tidak valid.');
        }
    } else {
        $username = $options['username'] ?? 'spawnvault_admin';
        $password = isset($options['password-stdin']) ? rtrim((string) fgets(STDIN), "\r\n") : bin2hex(random_bytes(16));
        if (strlen($password) < 16 || strlen($password) > 72) {
            throw new RuntimeException('Password harus 16–72 karakter.');
        }
        $passwordHash = password_hash($password, PASSWORD_DEFAULT);
    }
    if (!is_string($username) || !preg_match('/\A[a-zA-Z0-9_]{3,64}\z/', $username)) {
        throw new RuntimeException('Username harus 3–64 huruf, angka, atau underscore.');
    }
    $directory = cmsDirectory();
    if (!is_dir($directory) && !mkdir($directory, 0700, true) && !is_dir($directory)) {
        throw new RuntimeException('Folder CMS tidak dapat dibuat.');
    }
    cmsDirectory();
    $path = $directory . '/config.json';
    cmsLocked(function () use ($path, $username, $passwordHash, $options): void {
        if (is_file($path) && !isset($options['reset-password'])) {
            throw new RuntimeException('Akun sudah ada. Gunakan --reset-password untuk mengganti password.');
        }
        cmsWrite($path, ['username' => $username, 'password_hash' => $passwordHash]);
    });
    echo 'Username: ' . $username . "\n";
    if (!$import && !isset($options['password-stdin'])) {
        echo 'Password: ' . $password . "\n";
    }
    echo "Akun tersimpan di luar folder publik. Simpan password di password manager.\n";
} catch (Throwable $error) {
    fwrite(STDERR, $error->getMessage() . "\n");
    exit(1);
}
