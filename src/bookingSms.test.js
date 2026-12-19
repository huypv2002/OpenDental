import test from 'node:test';
import assert from 'node:assert/strict';
import { claimBookingSms, finishBookingSms, listBookingSms, retryReviewedBookingSms } from './bookingSms.js';

const now = '2099-01-05 08:00:00';

test('claim reserves a queued job once and returns the matching active appointment', async () => {
  let state = 'queued';
  let claimToken;
  const row = { AptNum: 91, Phone: '2815550100', AptDateTime: '2099-01-05 15:30:00' };
  const db = { async execute(sql, [token] = []) {
    if (sql.includes("SET Status = 'sending'")) {
      assert.match(sql, /WHERE \(Status = 'queued' OR \(Status = 'retry-wait'/);
      assert.match(sql, /INTERVAL 30 SECOND/);
      assert.match(sql, /LIMIT 1/);
      if (state !== 'queued') return [{ affectedRows: 0 }];
      state = 'sending';
      claimToken = token;
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('JOIN appointment')) {
      assert.equal(token, claimToken);
      assert.match(sql, /a\.AptDateTime = sms\.AptDateTime AND a\.AptStatus = 1/);
      return [[row]];
    }
    return [{ affectedRows: 0 }];
  } };
  const results = await Promise.all([claimBookingSms(db, now), claimBookingSms(db, now)]);
  assert.equal(results.filter(result => result.job).length, 1);
  assert.deepEqual(results.find(result => result.job).job, { ...row, token: claimToken });
});

test('claim skips a booking that was cancelled or moved while waiting', async () => {
  const db = { async execute(sql, params) {
    if (sql.includes('JOIN appointment')) return [[]];
    if (sql.includes('WHERE ClaimToken = ? AND Status IN')) assert.equal(params[0], 'skipped');
    return [{ affectedRows: 1 }];
  } };
  assert.deepEqual(await claimBookingSms(db, now), { job: null });
});

test('completion is idempotent and history masks the recipient phone', async () => {
  const token = '09af33da-2a25-48d4-8daf-830dbbc7ee28';
  const db = { async execute(sql, params) {
    if (sql.includes('UPDATE')) {
      assert.deepEqual(params, ['submitted', token]);
      return [{ affectedRows: 0 }];
    }
    if (sql.includes('SELECT Status')) return [[{ Status: 'submitted' }]];
    assert.match(sql, /RIGHT\(Phone, 4\) AS PhoneLastFour/);
    return [[{ AptNum: 91, PhoneLastFour: '0100', Status: 'submitted' }]];
  } };
  assert.deepEqual(await finishBookingSms(db, { token, status: 'submitted' }), { status: 'submitted' });
  await assert.rejects(finishBookingSms(db, { token, status: 'queued' }), { status: 400 });
  assert.equal((await listBookingSms(db)).rows[0].PhoneLastFour, '0100');
});

test('a safe retry releases the claim without marking it submitted', async () => {
  const token = '09af33da-2a25-48d4-8daf-830dbbc7ee28';
  const db = { async execute(sql, params) {
    if (sql.includes('UPDATE')) {
      assert.deepEqual(params, ['retry-wait', token]);
      return [{ affectedRows: 0 }];
    }
    return [[{ Status: 'retry-wait' }]];
  } };
  assert.deepEqual(await finishBookingSms(db, { token, status: 'retry-wait' }), { status: 'retry-wait' });
});

test('reviewed confirmation only requeues a future active unchanged appointment on explicit no-send confirmation', async () => {
  const db = { async execute(sql, params) {
    assert.match(sql, /a\.AptDateTime = sms\.AptDateTime AND a\.AptStatus = 1/);
    assert.match(sql, /sms\.Status = 'needs-review'/);
    assert.deepEqual(params, [91, now]);
    return [{ affectedRows: 1 }];
  } };
  await assert.rejects(retryReviewedBookingSms(db, { aptNum: 91 }, now), { status: 400 });
  assert.deepEqual(await retryReviewedBookingSms(db, { aptNum: 91, confirmedNotSent: true }, now), { status: 'retry-wait' });
});
