import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { publisherFor, renderInfo, ownershipMeta } from '../info.mjs';
import { supportAction } from '../support.mjs';
import { verificationAction, verifyStripeSignature } from '../verification.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const actor = { id: '4e9b80d7-2350-4e73-9a07-77b8da740b07', red_verified: false, is_moderator: false };
const ticket = '9f54c49c-a08b-4cd2-9f04-927089cf8e4d';
const noDatabase = new Proxy({}, { get() { assert.fail('Rejected action must not access the database'); } });

test('all first-party JavaScript and module files parse', () => {
  for (const file of readdirSync(root).filter(file => /\.(?:mjs|js)$/.test(file))) {
    const result = spawnSync(process.execPath, ['--check', file], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, file + ': ' + result.stderr);
  }
});

test('support rejects anonymous requests before accessing data', async () => {
  await assert.rejects(supportAction(noDatabase, null, { action: 'list' }), { status: 401 });
});

test('support inbox and replies require both administrator flags', async () => {
  for (const user of [actor, { ...actor, red_verified: true }, { ...actor, is_moderator: true }]) {
    await assert.rejects(supportAction(noDatabase, user, { action: 'admin_list' }), { status: 403 });
    await assert.rejects(supportAction(noDatabase, user, { action: 'admin_reply', id: ticket, version: 1, response: 'Test response' }), { status: 403 });
  }
});

test('private support listing uses the authenticated account ID', async () => {
  const pool = { async query(sql, params) {
    assert.match(sql, /WHERE owner=\$1/);
    assert.deepEqual(params, [actor.id]);
    return { rows: [] };
  } };
  assert.deepEqual(await supportAction(pool, actor, { action: 'list', owner: ticket }), { tickets: [] });
});

test('closing a ticket requires matching owner and revision', async () => {
  const pool = { async query(sql, params) {
    assert.match(sql, /owner=\$2 AND version=\$3/);
    assert.deepEqual(params, [ticket, actor.id, 2]);
    return { rowCount: 0 };
  } };
  await assert.rejects(supportAction(pool, actor, { action: 'close', id: ticket, version: 2 }), { status: 409 });
});

test('unsupported support categories and invalid revision are rejected', async () => {
  await assert.rejects(supportAction(noDatabase, actor, { action: 'create', category: 'unknown', subject: 'Test subject', details: 'Test description' }), { status: 400 });
  await assert.rejects(supportAction(noDatabase, actor, { action: 'close', id: ticket, version: 0 }), { status: 400 });
});

test('verification administration rejects ordinary accounts', async () => {
  for (const action of ['admin_list', 'admin_review']) {
    await assert.rejects(verificationAction(noDatabase, actor, { action }), { status: 403 });
  }
});

test('Stripe signature rejects altered, expired and malformed events', () => {
  const secret = 'fixture_secret_not_a_real_key';
  const raw = Buffer.from('{"livemode":false,"type":"fixture"}');
  const timestamp = 1700000000;
  const digest = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest('hex');
  const signature = 't=' + timestamp + ',v1=' + digest;
  assert.equal(verifyStripeSignature(raw, signature, secret, timestamp * 1000), true);
  assert.equal(verifyStripeSignature(Buffer.from('{}'), signature, secret, timestamp * 1000), false);
  assert.equal(verifyStripeSignature(raw, signature, secret, (timestamp + 301) * 1000), false);
  assert.equal(verifyStripeSignature(raw, 't=' + timestamp + ',v1=invalid', secret, timestamp * 1000), false);
});

test('ownership verification is opt-in and bound to the configured host', () => {
  const env = { ADSENSE_PUBLISHER_ID: 'ca-pub-1234567890123456', ADSENSE_SITE_HOST: 'example.com' };
  assert.equal(publisherFor('example.com', env), null);
  const enabled = { ...env, ADSENSE_VERIFICATION_ENABLED: 'true' };
  assert.equal(publisherFor('wrong.example.com', enabled), null);
  assert.equal(publisherFor('example.com', { ...enabled, ADSENSE_PUBLISHER_ID: 'not-valid' }), null);
  const publisher = publisherFor('example.com', enabled);
  assert.equal(publisher, 'pub-1234567890123456');
  assert.match(ownershipMeta(publisher), /google-adsense-account/);
  assert.doesNotMatch(renderInfo('/support', publisher), /google-adsense-account/);
  assert.doesNotMatch(renderInfo('/about', null), /google-adsense-account/);
});
