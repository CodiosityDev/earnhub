<?php
declare(strict_types=1);
require dirname(__DIR__) . '/admin/cms.php';

/*
 * Codiosity's newest works for the home page banner (promo.js).
 *
 * codiosity.com/feed.xml has no CORS header, so the server reads it instead of the browser, keeps a copy in the private
 * CMS folder and refreshes it every few hours. Works are feed items whose first category is "Produk"; the product name
 * is the second category. Pictures are the product banners listed on codiosity.com/work. Only codiosity.com is ever
 * requested, and only fixed paths or paths taken from that feed.
 */
const CODIOSITY_ORIGIN = 'https://codiosity.com';
const CODIOSITY_REFRESH = 21600; // 6 hours after a successful read
const CODIOSITY_RETRY = 1800;    // 30 minutes after a failed one
const CODIOSITY_WORKS = 2;       // the two newest, like the fallback slides in index.html

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
if (!in_array($_SERVER['REQUEST_METHOD'], ['GET', 'HEAD'], true)) {
    header('Allow: GET, HEAD');
    http_response_code(405);
    exit('{"error":"Method not allowed"}');
}

/** GET a path on codiosity.com. No redirects, short timeouts and a size cap, so a slow or odd reply cannot hold PHP. */
function codiosityFetch(string $path, int $maximum): string
{
    if (!preg_match('~\A/[A-Za-z0-9/_.-]*(?:\?[A-Za-z0-9=&_-]*)?\z~', $path)) {
        throw new RuntimeException('Alamat Codiosity tidak valid.');
    }
    $url = CODIOSITY_ORIGIN . $path;
    $agent = 'Mozilla/5.0 (compatible; banner-feed/1.0)';
    if (function_exists('curl_init')) {
        $body = '';
        $handle = curl_init($url);
        curl_setopt_array($handle, [
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 3,
            CURLOPT_TIMEOUT => 5,
            CURLOPT_USERAGENT => $agent,
            CURLOPT_ENCODING => '',
            CURLOPT_WRITEFUNCTION => function ($handle, string $chunk) use (&$body, $maximum): int {
                $body .= $chunk;
                return strlen($body) > $maximum ? 0 : strlen($chunk);
            },
        ]);
        $done = curl_exec($handle);
        $status = curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        if ($done === false || $status !== 200) throw new RuntimeException('Codiosity tidak dapat dibaca (' . $status . ').');
        return $body;
    }
    $context = stream_context_create(['http' => ['timeout' => 5, 'follow_location' => 0, 'user_agent' => $agent]]);
    $body = @file_get_contents($url, false, $context, 0, $maximum + 1);
    $headers = function_exists('http_get_last_response_headers') ? (http_get_last_response_headers() ?? []) : ($http_response_header ?? []);
    if (!is_string($body) || strlen($body) > $maximum || !preg_match('~\AHTTP/\S+ 200\b~', $headers[0] ?? '')) {
        throw new RuntimeException('Codiosity tidak dapat dibaca.');
    }
    return $body;
}

function codiosityText(string $value, int $maximum): string
{
    $value = trim((string) preg_replace('/\s+/u', ' ', strip_tags(html_entity_decode($value, ENT_QUOTES | ENT_HTML5, 'UTF-8'))));
    return mb_strlen($value) > $maximum ? rtrim(mb_substr($value, 0, $maximum - 1)) . '…' : $value;
}

/** @return list<array{name: string, href: array{id: string, en: string}, text: array{id: string, en: string}, image?: array{small: string, large: string}}> */
function codiosityWorks(): array
{
    if (!function_exists('simplexml_load_string')) throw new RuntimeException('Ekstensi SimpleXML belum aktif.');
    $previous = libxml_use_internal_errors(true);
    $feed = simplexml_load_string(codiosityFetch('/feed.xml', 1048576), 'SimpleXMLElement', LIBXML_NONET | LIBXML_NOCDATA);
    libxml_use_internal_errors($previous);
    if ($feed === false || !isset($feed->channel->item)) throw new RuntimeException('Feed Codiosity tidak valid.');

    // Product banners on /work: <img src="/img/r/<slug>-banner.<hash>-1080.webp" alt="<Name> banner">
    $banners = [];
    try {
        preg_match_all('~<img\b[^>]*?\bsrc="(/img/r/[a-z0-9-]+\.[a-f0-9]+)-1080\.webp"[^>]*?\balt="([^"<>]{1,80}) banner"~i', codiosityFetch('/work', 2097152), $found, PREG_SET_ORDER);
        foreach ($found as [, $base, $alt]) $banners[mb_strtolower(codiosityText($alt, 80))] ??= $base;
    } catch (Throwable $error) {
        error_log('SpawnVault banner: ' . $error->getMessage()); // works still show, without a picture
    }

    $works = [];
    foreach ($feed->channel->item as $item) {
        $categories = [];
        foreach ($item->category as $category) $categories[] = trim((string) $category);
        if (($categories[0] ?? '') !== 'Produk' || ($categories[1] ?? '') === '') continue;
        $name = codiosityText($categories[1], 60);
        if (stripos($name, 'spawnvault') !== false) continue; // this website itself
        // A later post about the same work (a release note, say) must not show it twice.
        if (in_array(mb_strtolower($name), array_map(static fn(array $work): string => mb_strtolower($work['name']), $works), true)) continue;
        if (!preg_match('~\Ahttps://codiosity\.com(/about/insights/[a-z0-9-]{1,150})\z~', trim((string) $item->link), $link)) continue;
        $work = [
            'name' => $name,
            'href' => ['id' => CODIOSITY_ORIGIN . $link[1], 'en' => CODIOSITY_ORIGIN . '/en' . $link[1]],
            'text' => ['id' => codiosityText((string) $item->description, 220)],
        ];
        try {
            if (preg_match('~<meta property="og:description" content="([^"]{1,600})"~', codiosityFetch('/en' . $link[1], 2097152), $meta)) {
                $work['text']['en'] = codiosityText($meta[1], 220);
            }
        } catch (Throwable $error) {
            error_log('SpawnVault banner: ' . $error->getMessage());
        }
        $work['text']['en'] = ($work['text']['en'] ?? '') ?: $work['text']['id'];
        if (isset($banners[mb_strtolower($name)])) {
            $base = CODIOSITY_ORIGIN . $banners[mb_strtolower($name)];
            $work['image'] = ['small' => $base . '-768.webp', 'large' => $base . '-1080.webp'];
        }
        $works[] = $work;
        if (count($works) === CODIOSITY_WORKS) break;
    }
    if (!$works) throw new RuntimeException('Belum ada karya di feed Codiosity.');
    return $works;
}

try {
    $directory = cmsDirectory();
    if (!is_dir($directory)) throw new RuntimeException('Folder CMS privat belum tersedia.');
    $path = $directory . '/codiosity-works.json';
    $cache = is_file($path) ? cmsJson($path) : [];
    $due = time() - (int) ($cache['checked'] ?? 0) > (empty($cache['failed']) ? CODIOSITY_REFRESH : CODIOSITY_RETRY);
    // One request refreshes; the others keep answering from the copy instead of waiting or fetching too.
    $lock = $due ? fopen($directory . '/codiosity.lock', 'c') : false;
    if ($lock && flock($lock, LOCK_EX | LOCK_NB)) {
        try {
            $cache = ['checked' => time(), 'works' => codiosityWorks()];
        } catch (Throwable $error) {
            error_log('SpawnVault banner: ' . $error->getMessage());
            $cache['checked'] = time();
            $cache['failed'] = true;
        }
        cmsWrite($path, $cache);
        flock($lock, LOCK_UN);
    }
    if ($lock) fclose($lock);
    if (empty($cache['works']) || !is_array($cache['works'])) {
        http_response_code(503);
        header('Cache-Control: no-store');
        exit('{"works":[]}');
    }
    header('Cache-Control: public, max-age=1800');
    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        echo json_encode(['works' => array_values($cache['works'])], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    }
} catch (Throwable $error) {
    error_log('SpawnVault banner: ' . $error->getMessage());
    http_response_code(503);
    header('Cache-Control: no-store');
    echo '{"works":[]}';
}
