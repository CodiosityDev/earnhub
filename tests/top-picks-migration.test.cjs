const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const defaults = JSON.parse(fs.readFileSync(path.join(root, 'data/content.default.json'), 'utf8'));
const legacy = JSON.parse(fs.readFileSync(path.join(root, 'data/legacy-top-picks.json'), 'utf8'));
function migrate(saved = {}, update = null) {
  const script = 'require $argv[1]; $data = json_decode(stream_get_contents(STDIN), true); '
    + '$defaults = cmsJson(dirname($argv[1], 2) . "/data/content.default.json"); '
    + '$saved = $data["saved"]; $content = array_replace_recursive($defaults, $saved); '
    + '$content["paymentProofs"] = $saved["paymentProofs"] ?? []; '
    + 'foreach ($content["deletedCards"] ?? [] as $key => $deleted) { if ($deleted) unset($content["cards"][$key]); } '
    + '$content = cmsMigrateTopPicks($content, $defaults, $saved); '
    + 'if ($data["update"] !== null) $content = cmsUpdate($content, $data["update"]); '
    + 'echo json_encode($content, JSON_THROW_ON_ERROR);';
  const result = spawnSync('php', ['-r', script, path.join(root, 'admin/cms.php')], {
    cwd: root, encoding: 'utf8', input: JSON.stringify({ saved, update }),
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('Top Picks references existing category cards and respects empty selections and deletions', () => {
  const content = migrate();
  assert.equal(Object.keys(content.cards).length, 27);
  assert.equal(content.sections['top-picks'], undefined);
  assert.deepEqual(content.topPicks, Object.values(legacy.aliases));
  assert.deepEqual(migrate({ topPicks: [] }).topPicks, []);
  const deleted = migrate({ deletedCards: { 'platform-5': true, 'platform-12': true } });
  assert.ok(!deleted.topPicks.includes('platform-11'));
  assert.ok(!deleted.topPicks.includes('platform-12'));
  assert.equal(deleted.cards['platform-12'], undefined);
  assert.deepEqual(migrate({ deletedCards: { 'platform-5': true }, topPicks: ['platform-11'] }).topPicks, ['platform-11']);
});

test('legacy edits migrate without overwriting category edits and remain archived', () => {
  const old = structuredClone(legacy.cards['platform-5']);
  old.payout = 'Wise / Transfer bank';
  const saved = {
    cards: { 'platform-5': old },
    translations: { id: { [old.description]: 'Deskripsi lama yang diedit' } },
  };
  let content = migrate(saved);
  assert.equal(content.cards['platform-5'], undefined);
  assert.equal(content.cards['platform-11'].section, 'passive');
  assert.equal(content.cards['platform-11'].payout, old.payout);
  assert.equal(content.translations.id[content.cards['platform-11'].description], 'Deskripsi lama yang diedit');
  assert.deepEqual(content.legacyTopPickCards['platform-5'], old);
  assert.deepEqual(migrate(content), content, 'a saved migration is stable on subsequent loads');
  saved.cards['platform-11'] = { ...defaults.cards['platform-11'], payout: 'PayPal / USDT' };
  saved.translations.id[defaults.cards['platform-11'].description] = 'Deskripsi kategori yang diedit';
  content = migrate(saved);
  assert.equal(content.cards['platform-11'].payout, 'PayPal / USDT');
  assert.equal(content.translations.id[content.cards['platform-11'].description], 'Deskripsi kategori yang diedit');
  assert.equal(content.legacyTopPickCards['platform-5'].payout, old.payout);
});

test('legacy custom picks and proof targets survive migration without inventing a category', () => {
  const custom = { ...structuredClone(legacy.cards['platform-5']), description: 'custom-description' };
  const saved = {
    cards: { 'custom-aaaaaaaaaaaaaaaa': custom },
    paymentProofs: { old: { type: 'link', card: 'platform-5', section: 'top-picks', url: 'https://example.com/proof' } },
  };
  const content = migrate(saved);
  assert.equal(content.cards['custom-aaaaaaaaaaaaaaaa'].section, '');
  assert.ok(content.topPicks.includes('custom-aaaaaaaaaaaaaaaa'));
  assert.equal(content.paymentProofs.old.card, 'platform-11');
  assert.equal(content.paymentProofs.old.section, 'top-picks');
  assert.deepEqual(migrate({ ...saved, topPicks: [] }).topPicks, []);
});

test('legacy cards already moved into a category stay independent with their proof targets', () => {
  const moved = { ...structuredClone(legacy.cards['platform-5']), section: 'games', payout: 'Wise' };
  const saved = {
    cards: { 'platform-5': moved },
    paymentProofs: { moved: { type: 'link', card: 'platform-5', section: '', url: 'https://example.com/proof' } },
  };
  const content = migrate(saved);
  assert.deepEqual(content.cards['platform-5'], moved);
  assert.equal(content.cards['platform-11'].payout, defaults.cards['platform-11'].payout);
  assert.ok(!content.topPicks.includes('platform-11'));
  assert.ok(!content.topPicks.includes('platform-5'));
  assert.equal(content.paymentProofs.moved.card, 'platform-5');
  assert.deepEqual(migrate({ ...saved, topPicks: ['platform-5', 'platform-11'] }).topPicks, ['platform-5', 'platform-11']);
  assert.deepEqual(migrate(content), content);
});

test('deleted legacy records are archived without propagating stale edits or proofs', () => {
  const stale = { ...structuredClone(legacy.cards['platform-5']), payout: 'Old payment' };
  const saved = {
    cards: { 'platform-5': stale },
    deletedCards: { 'platform-5': true },
    translations: { id: { [stale.description]: 'Stale description' } },
    paymentProofs: { stale: { type: 'link', card: 'platform-5', section: '', url: 'https://example.com/stale' } },
  };
  const content = migrate(saved);
  assert.equal(content.cards['platform-5'], undefined);
  assert.equal(content.cards['platform-11'].payout, defaults.cards['platform-11'].payout);
  assert.equal(content.translations.id[content.cards['platform-11'].description], defaults.translations.id[defaults.cards['platform-11'].description]);
  assert.deepEqual(content.legacyTopPickCards['platform-5'], stale);
  assert.equal(content.paymentProofs.stale.card, 'platform-5');
  assert.ok(!content.topPicks.includes('platform-11'));
});

test('selection saves deduplicate references and card deletion removes its selection', () => {
  const selected = migrate({}, { action: 'save-top-picks', topPicks: ['platform-1', 'platform-1', 'platform-17'] });
  assert.deepEqual(selected.topPicks, ['platform-1', 'platform-17']);
  assert.equal(selected.cards['platform-1'].section, 'ai-trainer');
  assert.deepEqual(migrate(selected, { action: 'delete-card', key: 'platform-1', confirm: 'yes' }).topPicks, ['platform-17']);
  assert.deepEqual(migrate(selected, { action: 'save-top-picks' }).topPicks, []);
});
