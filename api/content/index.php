<?php
declare(strict_types=1);
// Cloudflare blocks addresses that end in .php, so pages use this folder address (/api/content/). Same endpoint.
require dirname(__DIR__) . '/content.php';
