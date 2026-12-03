// teacherSlots: Teaching Class assignments count even with no timetable period.
const tables = {};
jest.mock('../../services/supabase', () => {
  const make = (table) => {
    const q = { _table: table, _filters: [] };
    for (const m of ['select', 'eq', 'in', 'order']) q[m] = jest.fn((...a) => { q._filters.push([m, ...a]); return q; });
    q.then = (resolve) => resolve(tables[table] || { data: [], error: null });
    return q;
  };
  return { from: jest.fn((t) => make(t)) };
});
const supabase = require('../../services/supabase');
const store = require('../../services/reportStore');

test('assignments plus timetable periods; only active assignments of this teacher and school are asked for', async () => {
  tables.teacher_class_assignments = { data: [{ grade: 'Grade 5', section: 'B', subject: 'Mathematics' }], error: null };
  tables.class_timetables = { data: [{ id: 'tt1', grade: 'Grade 4', section: 'A' }], error: null };
  tables.timetable_slots = { data: [{ timetable_id: 'tt1', subject_name: 'Science' }], error: null };
  const out = await store.teacherSlots('s1', 't1');
  expect(out).toEqual([{ grade: 'Grade 5', section: 'B', subject: 'Mathematics' }, { grade: 'Grade 4', section: 'A', subject: 'Science' }]);
  const call = supabase.from.mock.results.find((r) => r.value._table === 'teacher_class_assignments').value;
  expect(call._filters).toEqual(expect.arrayContaining([['eq', 'school_id', 's1'], ['eq', 'teacher_id', 't1'], ['eq', 'status', 'active']]));
});

test('no timetables at all: the assignments alone', async () => {
  tables.class_timetables = { data: [], error: null };
  expect(await store.teacherSlots('s1', 't1')).toEqual([{ grade: 'Grade 5', section: 'B', subject: 'Mathematics' }]);
});
