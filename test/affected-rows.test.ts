import { describe, expect, it } from 'vitest';
import { affectedRows } from '../src/db/prisma';

describe('affectedRows (db query log "rows" field)', () => {
  it.each([
    [[{ id: 'a' }, { id: 'b' }], 2],
    [[], 0],
    [{ count: 3 }, 3],
    [null, 0],
    [{ id: 'a', email: 'secret@example.com' }, 1],
    [5, 5],
  ])('counts %j as %i rows', (result, rows) => {
    expect(affectedRows(result)).toBe(rows);
  });
});
