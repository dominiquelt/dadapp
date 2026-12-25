import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../server/db.ts';

test('the holiday list has all 14 public holidays of 2027, and rejects invalid dates', () => {
  const db = openDatabase(':memory:');
  const dates = db.prepare(`SELECT date FROM holidays WHERE date LIKE '2027-%' ORDER BY date`).pluck().all();
  assert.deepEqual(
    dates,
    // Easter, Easter Monday, Pentecost and Corpus Christi move every year.
    ['01-01', '01-06', '03-28', '03-29', '05-01', '05-03', '05-16', '05-27', '08-15', '11-01', '11-11']
      .concat(['12-24', '12-25', '12-26'])
      .map((day) => `2027-${day}`),
  );
  const insert = db.prepare(`INSERT INTO holidays (date, name) VALUES (?, 'x')`);
  for (const date of ['2027-02-30', '1.05.2027', '']) assert.throws(() => insert.run(date), /CHECK/);
});

test('changes to the holiday list survive a restart', () => {
  const directory = mkdtempSync(join(tmpdir(), 'dadapp-'));
  try {
    const path = join(directory, 'app.db');
    const first = openDatabase(path);
    first.exec(`DELETE FROM holidays WHERE date = '2027-01-06'`);
    first.close();
    const second = openDatabase(path);
    assert.equal(second.prepare(`SELECT 1 FROM holidays WHERE date = '2027-01-06'`).get(), undefined);
    second.close();
  } finally {
    rmSync(directory, { recursive: true });
  }
});
