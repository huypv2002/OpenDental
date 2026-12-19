import { randomUUID } from 'node:crypto';

const TABLE = 'luk_booking_sms';
const ready = new WeakMap();

export function ensureBookingSmsTable(db) {
  if (ready.has(db)) return ready.get(db);
  const pending = db.execute(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    AptNum BIGINT NOT NULL PRIMARY KEY,
    PatNum BIGINT NOT NULL,
    AptDateTime DATETIME NOT NULL,
    Phone VARCHAR(10) NOT NULL,
    Status VARCHAR(20) NOT NULL DEFAULT 'queued',
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ClaimedAt DATETIME NULL,
    FinishedAt DATETIME NULL,
    ClaimToken CHAR(36) NULL,
    UNIQUE KEY uq_luk_booking_sms_claim (ClaimToken),
    KEY idx_luk_booking_sms_queue (Status, CreatedAt, AptNum)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(error => {
    ready.delete(db);
    throw error;
  });
  ready.set(db, pending);
  return pending;
}

export async function enqueueBookingSms(db, { aptNum, patNum, dateTime, phone }) {
  await db.execute(`INSERT INTO ${TABLE} (AptNum, PatNum, AptDateTime, Phone)
    VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE AptNum = AptNum`,
  [aptNum, patNum, dateTime, phone.replace(/\D/g, '')]);
}

export async function claimBookingSms(db, clinicNow) {
  await db.execute(`UPDATE ${TABLE} SET Status = 'needs-review'
    WHERE Status = 'sending' AND ClaimedAt < DATE_SUB(NOW(), INTERVAL 5 MINUTE)`);
  await db.execute(`UPDATE ${TABLE} SET Status = 'skipped', FinishedAt = NOW()
    WHERE Status = 'queued' AND (AptDateTime <= ? OR CreatedAt < DATE_SUB(NOW(), INTERVAL 1 DAY))`, [clinicNow]);

  const token = randomUUID();
  const [claim] = await db.execute(`UPDATE ${TABLE}
    SET Status = 'sending', ClaimedAt = NOW(), ClaimToken = ?
    WHERE Status = 'queued' ORDER BY CreatedAt, AptNum LIMIT 1`, [token]);
  if (!claim.affectedRows) return { job: null };

  const [rows] = await db.execute(`SELECT sms.AptNum, sms.PatNum, sms.Phone,
      p.FName, p.LName, p.Language,
      DATE_FORMAT(sms.AptDateTime, '%Y-%m-%d %H:%i:%s') AS AptDateTime
    FROM ${TABLE} sms
    JOIN appointment a ON a.AptNum = sms.AptNum AND a.PatNum = sms.PatNum
      AND a.AptDateTime = sms.AptDateTime AND a.AptStatus = 1
    JOIN patient p ON p.PatNum = sms.PatNum
    WHERE sms.ClaimToken = ? AND a.AptDateTime > ?`, [token, clinicNow]);

  if (!rows.length) {
    await finishBookingSms(db, { token, status: 'skipped' }, ['skipped']);
    return { job: null };
  }
  return { job: { ...rows[0], token } };
}

export async function finishBookingSms(db, body, statuses = ['submitted', 'needs-review']) {
  const { token, status } = body;
  if (typeof token !== 'string' || !/^[0-9a-f-]{36}$/.test(token) || !statuses.includes(status)) {
    throw Object.assign(new Error('Invalid confirmation result.'), { status: 400 });
  }
  const [result] = await db.execute(`UPDATE ${TABLE} SET Status = ?, FinishedAt = NOW()
    WHERE ClaimToken = ? AND Status IN ('sending', 'needs-review') AND FinishedAt IS NULL`, [status, token]);
  if (result.affectedRows) return { status };
  const [[existing]] = await db.execute(`SELECT Status FROM ${TABLE}
    WHERE ClaimToken = ? AND FinishedAt IS NOT NULL`, [token]);
  if (existing?.Status === status) return { status };
  throw Object.assign(new Error('Confirmation claim was not found or already has a different result.'), { status: 409 });
}

export async function listBookingSms(db) {
  const [rows] = await db.execute(`SELECT AptNum,
      CASE WHEN Status = 'sending' AND ClaimedAt < DATE_SUB(NOW(), INTERVAL 5 MINUTE)
        THEN 'needs-review' ELSE Status END AS Status,
      RIGHT(Phone, 4) AS PhoneLastFour,
      DATE_FORMAT(AptDateTime, '%Y-%m-%d %H:%i:%s') AS AptDateTime
    FROM ${TABLE} ORDER BY CreatedAt DESC, AptNum DESC LIMIT 75`);
  return { rows };
}
