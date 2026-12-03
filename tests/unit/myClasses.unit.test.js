const { teacherMyClasses, nextLesson } = require('../../services/myClasses');

const user = { id: 't1', role: 'teacher', school_id: 's1', email: 'priya@s.test' };
const grades = [
  { name: 'Grade 3', sections: [{ name: 'A', classTeacherEmail: 'Priya@s.test', studentCount: 28 }] },
  { name: 'Grade 4', sections: [{ name: 'A', studentCount: 30 }, { name: 'B', archived: true, studentCount: 5 }] },
  { name: 'Grade 6', sections: [{ name: 'A', studentCount: 29 }] },
];
const defs = [{ id: 'p1', code: 'P1', start: '08:00', end: '08:45' }, { id: 'p2', code: 'P2', start: '10:00', end: '10:45' }];
const live = new Map([
  ['grade 4|a', { period_defs: defs, entries: [
    { teacherId: 't1', day: 'MON', periodId: 'p1', periodCode: 'P1', type: 'class', subject: 'Maths' },
    { teacherId: 't1', day: 'WED', periodId: 'p2', periodCode: 'P2', type: 'class', subject: 'Maths' },
    { teacherId: 'other', day: 'TUE', periodId: 'p1', periodCode: 'P1', type: 'class', subject: 'Art' },
  ] }],
  ['grade 3|a', { period_defs: defs, entries: [] }],
]);
const upcoming = new Map([['grade 6|a', { effective_from: '2027-01-04', period_defs: defs, entries: [{ teacherId: 't1', day: 'FRI', periodId: 'p1', periodCode: 'P1', type: 'class', subject: 'Science' }] }]]);

test('home and teaching classes are separate; one card per section; archived left out', () => {
  const r = teacherMyClasses(user, grades, [
    { grade: 'Grade 4', section: 'A', subject: 'Maths' }, { grade: 'Grade 4', section: 'a', subject: 'Science' },
    { grade: 'Grade 4', section: 'B', subject: 'Maths' }, { grade: 'Grade 6', section: 'A', subject: 'Science' },
    { grade: 'Grade 3', section: 'A', subject: 'English' },
  ], { live, upcoming }, { day: 'TUE', minutes: 9 * 60 });
  expect(r.homeClasses.map((c) => [c.label, c.subjects, c.timetable.status])).toEqual([['Grade 3 A', ['English'], 'active']]);
  expect(r.teachingClasses.map((c) => [c.label, c.subjects, c.timetable.status])).toEqual([
    ['Grade 4 A', ['Maths', 'Science'], 'active'],
    ['Grade 6 A', ['Science'], 'upcoming'],
  ]);
  expect(r.teachingClasses[0].timetable.periodsPerWeek).toBe(2);
  expect(r.teachingClasses[0].nextPeriod).toMatchObject({ day: 'WED', periodCode: 'P2', inDays: 1, isToday: false });
  expect(r.teachingClasses[1].timetable.from).toBe('2027-01-04');
});

test('a teacher with no Home Class still gets their teaching classes; no periods = not scheduled', () => {
  const r = teacherMyClasses({ ...user, email: 'ravi@s.test' }, grades, [{ grade: 'Grade 6', section: 'A', subject: 'Art' }], { live: new Map(), upcoming: new Map() });
  expect(r.homeClasses).toEqual([]);
  expect(r.teachingClasses[0]).toMatchObject({ label: 'Grade 6 A', timetable: { status: 'not_scheduled', periodsPerWeek: 0 }, nextPeriod: null });
});

test('next lesson wraps to next week and skips one already started today', () => {
  const lessons = [{ day: 'MON', start: '08:00' }, { day: 'MON', start: '13:00' }];
  expect(nextLesson(lessons, { day: 'MON', minutes: 9 * 60 })).toMatchObject({ start: '13:00', isToday: true });
  expect(nextLesson(lessons, { day: 'MON', minutes: 14 * 60 })).toMatchObject({ start: '08:00', inDays: 7 });
});

test('non-teachers get nothing', () => {
  expect(teacherMyClasses({ ...user, role: 'student' }, grades, [], {})).toEqual({ homeClasses: [], teachingClasses: [] });
});
