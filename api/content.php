<?php
declare(strict_types=1);
require dirname(__DIR__) . '/admin/cms.php';

header('Content-Type: application/json; charset=utf-8');
// Public content: browsers may keep a copy but must ask first, so CMS edits still show on the next load.
// An unchanged copy is answered with 304 and no body.
header('Cache-Control: no-cache');
header('X-Content-Type-Options: nosniff');
if (!in_array($_SERVER['REQUEST_METHOD'], ['GET', 'HEAD'], true)) {
    http_response_code(405);
    header('Allow: GET, HEAD');
    exit('{"error":"Method not allowed"}');
}
try {
    $json = json_encode(cmsContent(), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    $etag = '"' . substr(hash('sha256', $json), 0, 32) . '"';
    header('ETag: ' . $etag);
    // A compressing proxy may weaken the tag to W/"…"; the content is the same either way.
    $known = array_map(fn (string $tag): string => preg_replace('~\AW/~', '', trim($tag)), explode(',', (string) ($_SERVER['HTTP_IF_NONE_MATCH'] ?? '')));
    if (in_array($etag, $known, true)) {
        http_response_code(304);
        exit;
    }
    if ($_SERVER['REQUEST_METHOD'] === 'GET') echo $json;
} catch (Throwable $error) {
    error_log('SpawnVault content: ' . $error->getMessage());
    http_response_code(503);
    header('Cache-Control: no-store');
    echo '{"error":"Konten sementara tidak tersedia"}';
}
