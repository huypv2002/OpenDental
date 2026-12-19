import test from 'node:test';
import assert from 'node:assert/strict';
import { createBooking, parseBookingBody } from './bookings.js';
import { config } from './config.js';
import { pool } from './db.js';

const date = '2099-10-17';
const originalPatient = {
  PatNum: 135, PatStatus: 0, FName: 'BICH NGAN', LName: 'DO ',
  Birthdate: '1990-01-02', WirelessPhone: '(202)555-0111', HmPhone: '', WkPhone: ''
};

function harness(t, { patients = [originalPatient], appointments = [], lockAcquired = 1, smsEnabled = false } = {}) {
  const statements = [];
  const events = [];
  const input = parseBookingBody({
    date, time: '09:00', dateHours: { [date]: { open: '09:00', close: '11:00' } },
    firstName: 'Bich Ngan', lastName: 'Do', birthdate: '1990-01-02', phone: '(202) 555-0111',
    durationMinutes: 30
  });
  const connection = {
    async beginTransaction() { events.push('begin'); },
    async commit() { events.push('commit'); },
    async rollback() { events.push('rollback'); },
    release() { events.push('release'); },
    async execute(sql, values) {
      statements.push({ sql, values });
      if (sql.includes('GET_LOCK')) { events.push('lock'); return [[{ acquired: lockAcquired }]]; }
      if (sql.includes('RELEASE_LOCK')) { events.push('unlock'); return [[{ released: 1 }]]; }
      if (sql.includes('FROM patient p')) {
        assert.deepEqual(values, [input.birthdate]);
        return [patients.filter((p) => p.Birthdate === values[0]).sort((a, b) => a.PatNum - b.PatNum)];
      }
      if (sql.includes('FROM appointment a')) {
        assert.deepEqual(values, [`${date} 00:00:00`, '2099-10-18 00:00:00', input.birthdate]);
        return [appointments];
      }
      if (sql.includes('SELECT PatFieldNum')) return [[]];
      if (sql.includes('INSERT INTO patient')) return [{ insertId: 2000 }];
      if (sql.includes('INSERT INTO appointment')) return [{ insertId: 5000 }];
      if (sql.includes('INSERT INTO luk_booking_sms')) { events.push('queue SMS'); return [{ affectedRows: 1 }]; }
      if (sql.includes('UPDATE patient SET Guarantor') || sql.includes('INSERT INTO patfield') || sql.includes('INSERT INTO apptfield')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected transaction query: ${sql}`);
    }
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('CREATE TABLE IF NOT EXISTS luk_booking_sms')) return [{}];
    if (sql.includes('FROM appointment') || sql.includes('FROM schedule')) return [[]];
    throw new Error(`Unexpected availability query: ${sql}`);
  });
  const writesEnabled = config.writesEnabled;
  const bookingSmsEnabled = config.bookingSmsEnabled;
  config.writesEnabled = true;
  config.bookingSmsEnabled = smsEnabled;
  t.after(() => {
    config.writesEnabled = writesEnabled;
    config.bookingSmsEnabled = bookingSmsEnabled;
  });
  return { input, statements, events };
}

test('booking consent queues the exact saved appointment and form phone before commit', async t => {
  const h = harness(t, { smsEnabled: true });
  h.input.smsConsent = true;
  const result = await createBooking(h.input);
  const queued = h.statements.find(({ sql }) => sql.includes('INSERT INTO luk_booking_sms'));
  assert.deepEqual(queued.values, [result.aptNum, result.patNum, `${h.input.date} ${h.input.time}:00`, '2025550111']);
  assert.deepEqual(h.events, ['lock', 'begin', 'queue SMS', 'commit', 'unlock', 'release']);
});

test('booking without SMS consent still commits without queuing a text', async t => {
  const h = harness(t, { smsEnabled: true });
  assert.equal(h.input.smsConsent, false);
  await createBooking(h.input);
  assert.equal(h.statements.some(({ sql }) => sql.includes('luk_booking_sms')), false);
  assert.ok(h.events.includes('commit'));
});

test('reuses the unique active name and DOB match over archived PatNum regardless of phone', async (t) => {
  const h = harness(t, { patients: [
    { ...originalPatient, PatNum: 100, FName: 'OTHER', WirelessPhone: '(202) 555-0111' },
    { ...originalPatient, PatNum: 101, PatStatus: 3, WirelessPhone: '(202) 555-0111' },
    { ...originalPatient, WirelessPhone: null }
  ] });
  h.input.firstName = 'Bich  Ngan';
  const result = await createBooking(h.input);
  assert.equal(result.patNum, 135);
  assert.equal(result.reusedPatient, true);
  assert.equal(h.statements.some(({ sql }) => /(?:INSERT INTO|UPDATE) patient\b/.test(sql)), false);
  const appointment = h.statements.find(({ sql }) => sql.includes('INSERT INTO appointment'));
  assert.equal(appointment.values[0], 135);
  assert.equal(appointment.values[5], 0);
  assert.deepEqual(h.events, ['lock', 'begin', 'commit', 'unlock', 'release']);
});

for (const [label, patients] of [
  ['an archived match only', [{ ...originalPatient, PatStatus: 3 }]],
  ['multiple active matches', [originalPatient, { ...originalPatient, PatNum: 1340, WirelessPhone: '2025550222' }]]
]) {
  test(`booking with ${label} requires confirmation and creates no chart or appointment`, async (t) => {
    const h = harness(t, { patients });
    await assert.rejects(createBooking(h.input), { status: 409, message: /confirm the patient record/ });
    assert.equal(h.statements.some(({ sql }) => /INSERT|UPDATE/.test(sql)), false);
    assert.deepEqual(h.events, ['lock', 'begin', 'rollback', 'unlock', 'release']);
  });
}

for (const [field, value] of [
  ['firstName', 'Ngan'],
  ['lastName', 'Pham'],
  ['birthdate', '1990-01-03']
]) {
  test(`a different ${field} keeps family members separate even with a shared phone`, async (t) => {
    const h = harness(t);
    h.input[field] = value;
    const result = await createBooking(h.input);
    assert.equal(result.patNum, 2000);
    assert.equal(result.reusedPatient, false);
    assert.equal(h.statements.filter(({ sql }) => sql.includes('INSERT INTO patient')).length, 1);
    assert.equal(h.statements.find(({ sql }) => sql.includes('INSERT INTO appointment')).values[5], 1);
  });
}

test('same-day booking blocks matching identity across historical duplicate charts', async (t) => {
  const h = harness(t, { appointments: [{ ...originalPatient, AptNum: 4186, PatNum: 1340, WirelessPhone: '(202) 555-0222' }] });
  await assert.rejects(createBooking(h.input), { status: 409 });
  assert.equal(h.statements.some(({ sql }) => /INSERT|UPDATE/.test(sql)), false);
  assert.deepEqual(h.events, ['lock', 'begin', 'rollback', 'unlock', 'release']);
});

test('another patient with the same DOB and phone does not block booking', async (t) => {
  const h = harness(t, { appointments: [{ ...originalPatient, AptNum: 6000, FName: 'OTHER' }] });
  assert.equal((await createBooking(h.input)).patNum, 135);
});

test('a booking that cannot acquire its identity lock performs no patient or appointment writes', async (t) => {
  const h = harness(t, { lockAcquired: 0 });
  await assert.rejects(createBooking(h.input), { status: 409 });
  assert.deepEqual(h.events, ['lock', 'release']);
  assert.equal(h.statements.length, 1);
});
