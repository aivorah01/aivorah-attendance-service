const express = require('express');
const { buildGradesSectionsView } = require('../services/academicStructure');
const rules = require('../services/rules');
const store = require('../services/attendanceStore');

const router = express.Router();
const { ADMIN_ROLES } = rules;
const NOT_CLASS_TEACHER = { error: 'You are not the class teacher of this class' };
const validClass = (grade, section) => typeof grade === 'string' && !!grade.trim() && typeof section === 'string' && !!section.trim();
const schemaErrors = new Set(['42P01', '42703', '42883', 'PGRST202', 'PGRST204', 'PGRST205']);

function attendanceFailure(res, err, action, fallback) {
  console.error(`[attendance/${action}]`, err?.code, err?.message);
  if (schemaErrors.has(err?.code) && /attendance_sessions|attendance_records|write_class_attendance/i.test(err?.message || '')) {
    return res.status(503).json({ error: 'Attendance database setup is incomplete. Contact your school administrator.', code: 'ATTENDANCE_SCHEMA_NOT_READY' });
  }
  return res.status(500).json({ error: fallback });
}

// GET /attendance/class?grade=&section=&date= — the class roster with each student's status for the day.
router.get('/class', async (req, res) => {
  const { grade, section, date } = req.query;
  if (!validClass(grade, section) || !rules.isValidDate(date)) {
    return res.status(400).json({ error: 'grade, section and date (YYYY-MM-DD) are required' });
  }
  try {
    const grades = await buildGradesSectionsView(req.user.school_id);
    if (!rules.canManageClass(req.user, grades, grade, section)) return res.status(403).json(NOT_CLASS_TEACHER);
    // Read the revision before the marks so a write racing this request cannot
    // return stale marks with a newer revision that would allow an overwrite.
    const session = await store.readSession(req.user.school_id, grade, section, date);
    const finalized = session?.finalized ? await store.finalizedDay(req.user.school_id, grade, section, date) : null;
    const students = finalized
      ? finalized.map((row) => row.users || { id: row.student_id, name: 'Student' }).sort((a, b) => a.name.localeCompare(b.name))
      : await store.roster(req.user.school_id, grade, section);
    const records = finalized ?? session?.draft ?? await store.recordsFor(students.map((s) => s.id), date, req.user.school_id, grade, section);
    const marks = new Map(records.map((row) => [row.student_id, row]));
    return res.json({
      date,
      version: session?.version ?? 0,
      state: session?.finalized ? 'submitted' : session?.draft ? 'draft' : records.length ? 'recorded' : 'unmarked',
      updatedAt: session?.updated_at ?? null,
      canCorrect: !!session?.finalized && ADMIN_ROLES.includes(req.user.role),
      students: students.map((s) => ({
        id: s.id, name: s.name, email: s.email, photoUrl: s.photo_url || null, identifier: s.admission_number || null,
        status: marks.get(s.id)?.status ?? null, note: marks.get(s.id)?.note ?? '',
      })),
    });
  } catch (err) {
    return attendanceFailure(res, err, 'class', 'Failed to fetch class attendance');
  }
});

// POST /attendance/save { date, grade, section, records: { studentId: status } }
router.post('/save', async (req, res) => {
  const { date, grade, section, records, entries, version, mode = 'legacy' } = req.body || {};
  if (!validClass(grade, section) || !rules.isValidDate(date)) {
    return res.status(400).json({ error: 'grade, section and date (YYYY-MM-DD) are required' });
  }
  if (!['legacy', 'draft', 'submit', 'correct'].includes(mode) || (mode !== 'legacy' && (!Number.isInteger(version) || version < 0))) {
    return res.status(400).json({ error: 'A valid save mode and record version are required.' });
  }
  if (mode === 'correct' && !ADMIN_ROLES.includes(req.user.role)) {
    return res.status(403).json({ error: 'Only a school admin can correct submitted attendance.' });
  }
  try {
    const grades = await buildGradesSectionsView(req.user.school_id);
    if (!rules.canManageClass(req.user, grades, grade, section)) return res.status(403).json(NOT_CLASS_TEACHER);
    const ids = new Set(mode === 'correct'
      ? (await store.finalizedDay(req.user.school_id, grade, section, date)).map((row) => row.student_id)
      : (await store.roster(req.user.school_id, grade, section)).map((student) => student.id));
    let rows;
    if (mode === 'legacy') {
      const invalid = rules.validateRecords(records, [...ids]);
      if (invalid) return res.status(400).json({ error: invalid });
      rows = Object.entries(records).map(([student_id, status]) => ({ student_id, status }));
    } else {
      if (!Array.isArray(entries) || !entries.length || entries.length !== ids.size) {
        return res.status(400).json({ error: 'The roster has changed or is empty. Reload attendance before saving.' });
      }
      rows = [];
      for (const entry of entries) {
        if (!entry || !ids.delete(entry.studentId)
          || (!rules.STATUSES.includes(entry.status) && !(mode === 'draft' && entry.status === null))
          || typeof entry.note !== 'string' || entry.note.length > 500) {
          return res.status(400).json({ error: 'Check student marks and limit each note to 500 characters.' });
        }
        rows.push({ student_id: entry.studentId, status: entry.status, note: entry.note.trim() || null });
      }
    }
    const result = await store.writeSession({
      p_school: req.user.school_id, p_grade: grade, p_section: section, p_date: date,
      p_actor: req.user.id, p_email: req.user.email, p_mode: mode, p_entries: rows,
      p_version: mode === 'legacy' ? null : version, p_can_correct: mode === 'correct',
    });
    if (result.conflict) return res.status(409).json({ error: result.conflict });
    const workflow = mode === 'legacy' ? {} : {
      ...result, canCorrect: result.finalized && ADMIN_ROLES.includes(req.user.role),
    };
    return res.json({ success: true, date, saved: rows.length, ...workflow });
  } catch (err) {
    return attendanceFailure(res, err, 'save', 'Failed to save attendance');
  }
});

router.get('/range', async (req, res) => {
  const { grade, section, from, to } = req.query;
  if (!validClass(grade, section) || !rules.isValidDate(from) || !rules.isValidDate(to)
    || from > to || Date.parse(to) - Date.parse(from) >= 366 * 86400000) {
    return res.status(400).json({ error: 'Choose a valid range of up to 366 days.' });
  }
  try {
    const grades = await buildGradesSectionsView(req.user.school_id);
    if (!rules.canManageClass(req.user, grades, grade, section)) return res.status(403).json(NOT_CLASS_TEACHER);
    const [{ records, sessions }, students] = await Promise.all([
      store.classRange(req.user.school_id, grade, section, from, to),
      store.roster(req.user.school_id, grade, section),
    ]);
    const days = sessions.map((day) => {
      const counts = day.draft ? { ...rules.summarize(day.draft).summary, unmarked: day.draft.filter((row) => !row.status).length } : null;
      return { date: day.date, state: day.finalized ? 'submitted' : day.draft ? 'draft' : 'recorded', updatedAt: day.updated_at, draftCounts: counts };
    });
    return res.json({
      days,
      canCorrect: ADMIN_ROLES.includes(req.user.role),
      students: students.map(({ id, name, admission_number }) => ({ id, name, identifier: admission_number || null })),
      records: records.map(({ date, student_id, status, users }) => ({
        date, studentId: student_id, status, name: users?.name ?? 'Student', identifier: users?.admission_number ?? null,
      })),
    });
  } catch (err) {
    return attendanceFailure(res, err, 'range', 'Failed to load attendance records');
  }
});

// GET /attendance/student/:studentId/summary — the student, their parent, their class teacher, or a school admin.
router.get('/student/:studentId/summary', async (req, res) => {
  const { studentId } = req.params;
  const user = req.user;
  try {
    const student = await store.getStudent(studentId);
    if (!student || student.role !== 'student') return res.status(404).json({ error: 'Student not found' });
    let allowed = user.id === student.id;
    if (!allowed && user.role === 'parent') allowed = await store.isParentOf(user.email, student.id);
    if (!allowed && user.school_id && user.school_id === student.school_id) {
      if (ADMIN_ROLES.includes(user.role)) allowed = true;
      else if (user.role === 'teacher') {
        const grades = await buildGradesSectionsView(user.school_id);
        allowed = rules.isClassTeacher(user, grades, student.grade, student.section);
      }
    }
    if (!allowed) return res.status(403).json({ error: "You cannot view this student's attendance" });
    return res.json({ studentId, ...rules.summarize(await store.studentHistory(studentId)) });
  } catch (err) {
    console.error('[GET /attendance/student/summary]', err.message);
    return res.status(500).json({ error: 'Failed to get student attendance summary' });
  }
});

module.exports = router;
