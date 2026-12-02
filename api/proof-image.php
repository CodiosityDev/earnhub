<?php
declare(strict_types=1);
require dirname(__DIR__) . '/admin/cms.php';

header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'none'; sandbox");
header('Cache-Control: no-store');

if (!in_array($_SERVER['REQUEST_METHOD'], ['GET', 'HEAD'], true)) {
    header('Allow: GET, HEAD');
    http_response_code(405);
    exit;
}

$file = $_GET['file'] ?? '';
if (!is_string($file) || !preg_match('/\A[a-f0-9]{32}\.(jpg|png|webp)\z/', $file, $matches)) {
    http_response_code(404);
    exit;
}

try {
    $path = cmsDirectory() . '/proof-images/' . $file;
    if (!in_array($file, cmsProofImageFiles(cmsContent()), true) || !is_file($path)) {
        http_response_code(404);
        exit;
    }
    $types = ['jpg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp'];
    header('Content-Type: ' . $types[$matches[1]]);
    header('Content-Disposition: inline; filename="payment-proof.' . $matches[1] . '"');
    header('Content-Length: ' . filesize($path));
    if ($_SERVER['REQUEST_METHOD'] === 'GET') readfile($path);
} catch (Throwable $error) {
    error_log('SpawnVault CMS: Foto bukti pembayaran tidak dapat dibaca.');
    http_response_code(503);
}
