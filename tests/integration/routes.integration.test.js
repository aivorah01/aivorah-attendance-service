// Real routes + auth middleware through Supertest; Firebase, the users lookup, the grades view and the
// attendance store are mocked at the module boundary.

const USERS = {
  att: { id: 't1', role: 'teacher', school_id: 's1', email: 'att@s1.org', name: 'Ms Att' },
  other: { id: 't2', role: 'teacher', school_id: 's1', email: 'other@s1.org' },
  admin: { id: 'a1', role: 'school_admin', school_id: 's1', email: 'admin@s1.org' },
  parent: { id: 'p1', role: 'parent', school_id: 's1', email: 'parent@s1.org' },
  stranger: { id: 'p2', role: 'parent', school_id: 's1', email: 'stranger@s1.org' },
  kid: { id: 'k1', role: 'student', school_id: 's1', email: 'kid@s1.org', grade: 'Grade 5', section: 'E2E-ATT' },
  noschool: { id: 't3', role: 'teacher', school_id: null, email: 'free@x.org' },
};

jest.mock('../../services/firebaseAdmin', () => ({
  auth: () => ({
    verifyIdToken: jest.fn(async (token) => {
      if (token === 'bad') throw new Error('invalid');
      if (token === 'ghost') return { email: 'nobody@x.org' };
      return { email: `${token}@token` };
    }),
  }),
}));

jest.mock('../../services/supabase', () => {
  const chain = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn(function (_c, v) { this._email = v; return this; }),
    maybeSingle: jest.fn(),
  };
  return { from: jest.fn(() => chain), _chain: chain };
});

jest.mock('../../services/academicStructure', () => ({
  buildGradesSectionsView: jest.fn(async () => [
    { name: 'Grade 5', sections: [
      { name: 'E2E-ATT', classTeacherEmail: 'att@s1.org', studentCount: 2 },
      { name: 'E2E-ATT-B', classTeacherEmail: 'other@s1.org', studentCount: 1 },
    ] },
  ]),
}));

jest.mock('../../services/attendanceStore', () => ({
  roster: jest.fn(),
  recordsFor: jest.fn(async () => []),
  readSession: jest.fn(async () => null),
  finalizedDay: jest.fn(async () => []),
  writeSession: jest.fn(async () => ({ version: 1, finalized: false, updatedAt: '2026-09-02T10:00:00Z' })),
  classRange: jest.fn(async () => ({ days: [], records: [], sessions: [] })),
  studentHistory: jest.fn(async () => []),
  getStudent: jest.fn(),
  isParentOf: jest.fn(async () => false),
  childrenOf: jest.fn(async () => []),
}));

// My Classes reads the teacher's Teaching Classes and the live timetables here.
jest.mock('../../services/reportStore', () => ({
  teacherSlots: jest.fn(async () => []),
  liveClassTimetables: jest.fn(async () => ({ live: new Map(), upcoming: new Map() })),
}));

const request = require('supertest');
const supabase = require('../../services/supabase');
const store = require('../../services/attendanceStore');
const reportStore = require('../../services/reportStore');
const app = require('../../index');

const as = (key) => ({ Authorization: `Bearer ${key}` });
const ROSTER = [
  { id: 'k1', name: 'Kid One', email: 'kid@s1.org', photo_url: null },
  { id: 'k2', name: 'Kid Two', email: 'kid2@s1.org', photo_url: 'p.png' },
];

beforeEach(() => {
  jest.clearAllMocks();
  supabase._chain.maybeSingle.mockImplementation(async function () {
    const key = String(this._email).replace('@token', '');
    return { data: USERS[key] || null, error: null };
  });
  store.roster.mockImplementation(async (_s, _g, section) => (section === 'E2E-ATT' ? ROSTER : [{ id: 'b1', name: 'B', email: 'b@s1.org' }]));
  store.getStudent.mockImplementation(async (id) => (id === 'k1' ? { ...USERS.kid } : null));
});

describe('sign-in', () => {
  test('401 with no token', async () => expect((await request(app).get('/classes/mine')).status).toBe(401));
  test('401 with a bad token', async () => expect((await request(app).get('/classes/mine').set(as('bad'))).status).toBe(401));
  test('403 when the sign-in has no Aivorah account', async () => expect((await request(app).get('/classes/mine').set(as('ghost'))).status).toBe(403));
  test('health needs no sign-in', async () => expect((await request(app).get('/health')).body.status).toBe('ok'));
});

describe('GET /classes/mine', () => {
  test('class teacher sees only their class', async () => {
    const res = await request(app).get('/classes/mine').set(as('att'));
    expect(res.status).toBe(200);
    expect(res.body.classes).toEqual([expect.objectContaining({ grade: 'Grade 5', section: 'E2E-ATT', studentCount: 2 })]);
  });
  test('a teacher with no class gets an empty list', async () => {
    const res = await request(app).get('/classes/mine').set(as('admin'));
    expect(res.body).toEqual({ classes: [] });
  });
  test('the attendance workspace lists school classes for admins and keeps the teacher scope', async () => {
    const path = '/classes/mine?purpose=attendance';
    const admin = await request(app).get(path).set(as('admin'));
    expect(admin.body.classes.map(({ section }) => section)).toEqual(['E2E-ATT', 'E2E-ATT-B']);
    const teacher = await request(app).get(path).set(as('att'));
    expect(teacher.body.classes.map(({ section }) => section)).toEqual(['E2E-ATT']);
  });
  test('My Classes: Home Class plus Teaching Classes grouped by section, with the next period', async () => {
    reportStore.teacherSlots.mockResolvedValueOnce([
      { grade: 'Grade 5', section: 'E2E-ATT-B', subject: 'Mathematics' },
      { grade: 'Grade 5', section: 'E2E-ATT-B', subject: 'Science' },
      { grade: 'Grade 5', section: 'E2E-ATT', subject: 'English' },
      { grade: 'Grade 9', section: 'Z', subject: 'Art' },
    ]);
    reportStore.liveClassTimetables.mockResolvedValueOnce({
      live: new Map([['grade 5|e2e-att-b', { period_defs: [{ id: 'p1', code: 'P1', start: '08:00', end: '08:45' }],
        entries: [{ teacherId: 't1', day: 'MON', periodId: 'p1', periodCode: 'P1', type: 'class', subject: 'Mathematics', room: 'R1' }] }]]),
      upcoming: new Map(),
    });
    const res = await request(app).get('/classes/mine').set(as('att'));
    expect(res.status).toBe(200);
    expect(res.body.classes.map((c) => c.section)).toEqual(['E2E-ATT']);
    expect(res.body.homeClasses).toEqual([expect.objectContaining({ label: 'Grade 5 E2E-ATT', kind: 'home', subjects: ['English'], studentCount: 2 })]);
    expect(res.body.teachingClasses).toEqual([expect.objectContaining({
      label: 'Grade 5 E2E-ATT-B', kind: 'teaching', subjects: ['Mathematics', 'Science'], studentCount: 1,
      timetable: { status: 'active', periodsPerWeek: 1 }, nextPeriod: expect.objectContaining({ day: 'MON', periodCode: 'P1', subject: 'Mathematics' }),
    })]);
  });
  test('a teacher with no school gets an empty list', async () => {
    expect((await request(app).get('/classes/mine').set(as('noschool'))).body).toEqual({ classes: [] });
  });
  test("parent: one homeroom card per linked child (not deduped by class — MyClassesScreen shows one card per child)", async () => {
    store.childrenOf.mockResolvedValueOnce([
      { id: 'c1', name: 'Kid One', grade: 'Grade 5', section: 'E2E-ATT', school_id: 's1' },
      { id: 'c2', name: 'Kid Two', grade: 'Grade 5', section: 'E2E-ATT', school_id: 's1' },
      { id: 'c3', name: 'Elsewhere', grade: 'Grade 2', section: 'A', school_id: 'other' },
    ]);
    const res = await request(app).get('/classes/mine').set(as('parent'));
    expect(res.body.classes).toEqual([
      expect.objectContaining({ grade: 'Grade 5', section: 'E2E-ATT', code: 'Grade 5E2E-ATT', studentId: 'c1', studentName: 'Kid One' }),
      expect.objectContaining({ grade: 'Grade 5', section: 'E2E-ATT', code: 'Grade 5E2E-ATT', studentId: 'c2', studentName: 'Kid Two' }),
    ]);
  });
  test('student: own class, as a full homeroom card (classTeacherEmail, code, studentCount)', async () => {
    const classes = (await request(app).get('/classes/mine').set(as('kid'))).body.classes;
    expect(classes).toEqual([
      expect.objectContaining({ grade: 'Grade 5', section: 'E2E-ATT', label: 'Grade 5 Homeroom', code: 'Grade 5E2E-ATT', classTeacherEmail: 'att@s1.org', studentCount: 2 }),
    ]);
  });
});

describe('GET /attendance/class', () => {
  const q = { grade: 'Grade 5', section: 'E2E-ATT', date: '2026-09-02' };
  test('class teacher gets exactly the roster with each status', async () => {
    store.recordsFor.mockResolvedValueOnce([{ student_id: 'k1', status: 'absent' }]);
    const res = await request(app).get('/attendance/class').query(q).set(as('att'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ date: '2026-09-02', state: 'recorded', version: 0, students: [
      expect.objectContaining({ id: 'k1', name: 'Kid One', status: 'absent', note: '' }),
      expect.objectContaining({ id: 'k2', name: 'Kid Two', status: null }),
    ] }));
    expect(store.roster).toHaveBeenCalledWith('s1', 'Grade 5', 'E2E-ATT');
  });
  test('another teacher: 403', async () => expect((await request(app).get('/attendance/class').query(q).set(as('other'))).status).toBe(403));
  test('parent: 403', async () => expect((await request(app).get('/attendance/class').query(q).set(as('parent'))).status).toBe(403));
  test('school admin: allowed', async () => expect((await request(app).get('/attendance/class').query(q).set(as('admin'))).status).toBe(200));
  test.each([{ ...q, date: '02-09-2026' }, { ...q, section: '' }, { grade: 'Grade 5', section: 'E2E-ATT' }])('400 on %o', async (bad) => {
    expect((await request(app).get('/attendance/class').query(bad).set(as('att'))).status).toBe(400);
  });
  test('500 when the database fails', async () => {
    store.roster.mockRejectedValueOnce(new Error('db down'));
    expect((await request(app).get('/attendance/class').query(q).set(as('att'))).status).toBe(500);
  });
  test('an old database returns an actionable setup error and no successful roster', async () => {
    store.readSession.mockRejectedValueOnce({ code: 'PGRST205', message: "Could not find the table 'public.attendance_sessions' in the schema cache" });
    const res = await request(app).get('/attendance/class').query(q).set(as('att'));
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('ATTENDANCE_SCHEMA_NOT_READY');
    expect(res.body).not.toHaveProperty('students');
  });
  test('returns a draft to the authorized teacher independently of official records', async () => {
    store.readSession.mockResolvedValueOnce({ version: 4, draft: [{ student_id: 'k1', status: 'excused', note: 'Excused reason' }], finalized: false });
    const result = await request(app).get('/attendance/class').query(q).set(as('att'));
    expect(result.body).toEqual(expect.objectContaining({ state: 'draft', version: 4 }));
    expect(result.body.students[0]).toEqual(expect.objectContaining({ status: 'excused', note: 'Excused reason' }));
    expect(store.recordsFor).not.toHaveBeenCalled();
  });
  test('a submitted day displays the students originally marked', async () => {
    store.readSession.mockResolvedValueOnce({ version: 4, finalized: true });
    store.finalizedDay.mockResolvedValueOnce([{ student_id: 'former', status: 'excused', users: { id: 'former', name: 'Former student' } }]);
    const result = await request(app).get('/attendance/class').query(q).set(as('att'));
    expect(result.body).toEqual(expect.objectContaining({ state: 'submitted', canCorrect: false, students: [
      expect.objectContaining({ id: 'former', status: 'excused' }),
    ] }));
    expect(store.roster).not.toHaveBeenCalled();
  });
});

describe('POST /attendance/save', () => {
  const body = { date: '2026-09-02', grade: 'Grade 5', section: 'E2E-ATT', records: { k1: 'absent', k2: 'late' } };
  test('class teacher saves; rows carry class and who marked', async () => {
    const res = await request(app).post('/attendance/save').send(body).set(as('att'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, date: '2026-09-02', saved: 2 });
    expect(store.writeSession).toHaveBeenCalledWith(expect.objectContaining({
      p_school: 's1', p_grade: 'Grade 5', p_section: 'E2E-ATT', p_actor: 't1', p_mode: 'legacy',
      p_entries: [{ student_id: 'k1', status: 'absent' }, { student_id: 'k2', status: 'late' }],
    }));
  });
  test('another teacher: 403, nothing saved', async () => {
    expect((await request(app).post('/attendance/save').send(body).set(as('other'))).status).toBe(403);
    expect(store.writeSession).not.toHaveBeenCalled();
  });
  test('a student from another class: 400, nothing saved', async () => {
    const res = await request(app).post('/attendance/save').send({ ...body, records: { k1: 'present', b1: 'present' } }).set(as('att'));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not in this class/);
    expect(store.writeSession).not.toHaveBeenCalled();
  });
  test.each([
    ['bad status', { ...body, records: { k1: 'here' } }],
    ['no records', { ...body, records: undefined }],
    ['bad date', { ...body, date: '2026-02-30' }],
    ['no grade', { ...body, grade: undefined }],
  ])('400: %s', async (_n, bad) => {
    expect((await request(app).post('/attendance/save').send(bad).set(as('att'))).status).toBe(400);
    expect(store.writeSession).not.toHaveBeenCalled();
  });
  test('401 without sign-in', async () => expect((await request(app).post('/attendance/save').send(body)).status).toBe(401));
  const entries = [{ studentId: 'k1', status: 'excused', note: ' Family notified ' }, { studentId: 'k2', status: null, note: '' }];
  test('validates and saves a partial, versioned draft with a note', async () => {
    const res = await request(app).post('/attendance/save').set(as('att')).send({ ...body, mode: 'draft', version: 0, entries });
    expect(res.body).toEqual(expect.objectContaining({ version: 1, finalized: false, saved: 2 }));
    expect(store.writeSession).toHaveBeenCalledWith(expect.objectContaining({
      p_mode: 'draft', p_version: 0, p_entries: [
        { student_id: 'k1', status: 'excused', note: 'Family notified' },
        { student_id: 'k2', status: null, note: null },
      ],
    }));
  });
  test('submission requires every student marked and propagates revision conflicts', async () => {
    const partial = await request(app).post('/attendance/save').set(as('att')).send({ ...body, mode: 'submit', version: 1, entries });
    expect(partial.status).toBe(400);
    expect(store.writeSession).not.toHaveBeenCalled();
    const complete = [entries[0], { ...entries[1], status: 'present' }];
    store.writeSession.mockResolvedValueOnce({ conflict: 'Attendance changed since you opened it.' });
    const stale = await request(app).post('/attendance/save').set(as('att')).send({ ...body, mode: 'submit', version: 1, entries: complete });
    expect(stale.status).toBe(409);
    expect(store.writeSession).toHaveBeenCalledWith(expect.objectContaining({ p_mode: 'submit', p_version: 1 }));
  });
  test('only a school admin may request a submitted correction', async () => {
    const complete = [entries[0], { ...entries[1], status: 'present' }];
    const requestBody = { ...body, mode: 'correct', version: 2, entries: complete };
    expect((await request(app).post('/attendance/save').set(as('att')).send(requestBody)).status).toBe(403);
    store.finalizedDay.mockResolvedValueOnce([{ student_id: 'k1' }, { student_id: 'k2' }]);
    store.writeSession.mockResolvedValueOnce({ version: 3, finalized: true, updatedAt: '2026-09-02T10:00:00Z' });
    const corrected = await request(app).post('/attendance/save').set(as('admin')).send(requestBody);
    expect(corrected.body).toEqual(expect.objectContaining({ version: 3, canCorrect: true }));
    expect(store.writeSession).toHaveBeenCalledWith(expect.objectContaining({ p_mode: 'correct', p_can_correct: true, p_version: 2 }));
  });
});

describe('GET /attendance/range', () => {
  const query = { grade: 'Grade 5', section: 'E2E-ATT', from: '2026-09-01', to: '2026-09-30' };
  test('authorizes the class and returns official records separately from draft summaries', async () => {
    store.classRange.mockResolvedValueOnce({
      records: [{ date: '2026-09-01', student_id: 'k1', status: 'present', users: { name: 'Kid One', admission_number: 'A1' } }],
      sessions: [{ date: '2026-09-02', finalized: false, draft: [{ status: 'excused' }, { status: null, note: 'Private note' }] }],
    });
    const res = await request(app).get('/attendance/range').query(query).set(as('att'));
    expect(res.body.records).toEqual([{ date: '2026-09-01', studentId: 'k1', status: 'present', name: 'Kid One', identifier: 'A1' }]);
    expect(res.body.days[0]).toEqual(expect.objectContaining({ state: 'draft', draftCounts: expect.objectContaining({ excused: 1, unmarked: 1 }) }));
    expect(JSON.stringify(res.body)).not.toContain('Private note');
    expect((await request(app).get('/attendance/range').query(query).set(as('other'))).status).toBe(403);
    expect((await request(app).get('/attendance/range').query({ ...query, to: '2028-01-01' }).set(as('att'))).status).toBe(400);
  });
});

describe('GET /attendance/student/:id/summary', () => {
  const rows = [{ date: '2026-09-03', status: 'late' }, { date: '2026-09-02', status: 'absent' }, { date: '2026-09-01', status: 'present' }];
  test("parent of the child: counts, the monolith's rate, history newest first", async () => {
    store.isParentOf.mockResolvedValueOnce(true);
    store.studentHistory.mockResolvedValueOnce(rows);
    const res = await request(app).get('/attendance/student/k1/summary').set(as('parent'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      studentId: 'k1',
      summary: { present: 1, absent: 1, late: 1, total: 3, ratePct: 50 },
      history: [{ date: '2026-09-03', status: 'late' }, { date: '2026-09-02', status: 'absent' }, { date: '2026-09-01', status: 'present' }],
    });
    expect(store.isParentOf).toHaveBeenCalledWith('parent@s1.org', 'k1');
  });
  test('no records: rate null, not 100', async () => {
    store.isParentOf.mockResolvedValueOnce(true);
    const res = await request(app).get('/attendance/student/k1/summary').set(as('parent'));
    expect(res.body.summary.ratePct).toBeNull();
    expect(res.body.history).toEqual([]);
  });
  test('another parent: 403', async () => expect((await request(app).get('/attendance/student/k1/summary').set(as('stranger'))).status).toBe(403));
  test('the student themself: allowed', async () => expect((await request(app).get('/attendance/student/k1/summary').set(as('kid'))).status).toBe(200));
  test('their class teacher: allowed; another teacher: 403', async () => {
    expect((await request(app).get('/attendance/student/k1/summary').set(as('att'))).status).toBe(200);
    expect((await request(app).get('/attendance/student/k1/summary').set(as('other'))).status).toBe(403);
  });
  test('unknown student: 404', async () => expect((await request(app).get('/attendance/student/nope/summary').set(as('parent'))).status).toBe(404));
});
