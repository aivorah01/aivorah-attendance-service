/**
 * A teacher's "My Classes" (pure, no I/O):
 *   homeClasses      classes they are Home Class teacher of
 *   teachingClasses  other classes where they teach one or more subjects
 *                    (Teaching Class assignments or timetable periods), one
 *                    card per grade + section with all their subjects
 * Each card: subjects, student count, timetable status and the next period.
 * Archived grades and sections are left out.
 */
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const norm = (v) => String(v || '').trim();
const key = (v) => norm(v).toLowerCase();
const classKey = (g, s) => `${key(g)}|${key(s)}`;
const toMin = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(norm(t));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

// "Now" in the school's time zone: { day: 'MON', minutes }.
function schoolNow(now = new Date(), tz = process.env.SCHOOL_TZ || 'Asia/Kolkata') {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(now).map((p) => [p.type, p.value]));
    return { day: parts.weekday.slice(0, 3).toUpperCase(), minutes: Number(parts.hour) * 60 + Number(parts.minute) };
  } catch {
    return { day: DAYS[now.getDay()], minutes: now.getHours() * 60 + now.getMinutes() };
  }
}

// This teacher's lessons in one live class timetable version.
function lessonsIn(version, teacherId) {
  if (!version) return [];
  const defs = Array.isArray(version.period_defs) ? version.period_defs : [];
  return (Array.isArray(version.entries) ? version.entries : [])
    .filter((e) => e && e.teacherId === teacherId && e.type !== 'free')
    .map((e) => {
      const p = defs.find((d) => d && (d.id === e.periodId || d.code === e.periodCode)) || {};
      return { day: e.day, periodCode: e.periodCode, start: p.start || '', end: p.end || '', subject: e.subject || '', room: e.room || '' };
    });
}

// The next lesson from now, this week or next (wrapping round).
function nextLesson(lessons, now) {
  const start = DAYS.indexOf(now.day);
  let best = null;
  for (const l of lessons) {
    const d = DAYS.indexOf(l.day);
    const m = toMin(l.start);
    if (d < 0 || m == null) continue;
    let offset = (d - start + 7) % 7;
    if (offset === 0 && m <= now.minutes) offset = 7;
    const score = offset * 1440 + m;
    if (!best || score < best.score) best = { score, lesson: { ...l, isToday: offset === 0, inDays: offset } };
  }
  return best ? best.lesson : null;
}

function status(live, upcoming, teacherId, home) {
  const mine = lessonsIn(live, teacherId);
  if (mine.length || (home && live)) return { status: 'active', periodsPerWeek: mine.length };
  if (upcoming && (home || lessonsIn(upcoming, teacherId).length)) return { status: 'upcoming', from: norm(upcoming.effective_from).slice(0, 10), periodsPerWeek: 0 };
  return { status: 'not_scheduled', periodsPerWeek: 0 };
}

/**
 * @param user        { id, email, role, school_id }
 * @param grades      buildGradesSectionsView output
 * @param teaching    [{ grade, section, subject }] (reportStore.teacherSlots)
 * @param timetables  { live: Map, upcoming: Map } (reportStore.liveClassTimetables)
 */
function teacherMyClasses(user, grades, teaching, timetables, now = schoolNow()) {
  const out = { homeClasses: [], teachingClasses: [] };
  if (!user || user.role !== 'teacher' || !user.school_id) return out;
  const sections = new Map();
  for (const g of grades || []) {
    if (g.archived) continue;
    for (const s of g.sections || []) {
      if (s.archived) continue;
      sections.set(classKey(g.name, s.name), { grade: g.name, section: s.name, studentCount: s.studentCount || 0, classTeacherEmail: s.classTeacherEmail || null });
    }
  }
  const subjectsBy = new Map();
  for (const t of teaching || []) {
    const k = classKey(t.grade, t.section);
    if (!sections.has(k) || !norm(t.subject)) continue;
    const m = subjectsBy.get(k) || new Map();
    if (!m.has(key(t.subject))) m.set(key(t.subject), norm(t.subject));
    subjectsBy.set(k, m);
  }
  const live = timetables?.live || new Map();
  const upcoming = timetables?.upcoming || new Map();
  const card = (k, home) => {
    const c = sections.get(k);
    const lessons = lessonsIn(live.get(k), user.id);
    return {
      grade: c.grade,
      section: c.section,
      label: `${c.grade} ${c.section}`.trim(),
      kind: home ? 'home' : 'teaching',
      subjects: [...(subjectsBy.get(k)?.values() || [])].sort((a, b) => a.localeCompare(b)),
      studentCount: c.studentCount,
      classTeacherEmail: c.classTeacherEmail,
      timetable: status(live.get(k), upcoming.get(k), user.id, home),
      nextPeriod: nextLesson(lessons, now),
    };
  };
  const me = key(user.email);
  for (const [k, c] of sections) if (key(c.classTeacherEmail) === me) out.homeClasses.push(card(k, true));
  for (const k of subjectsBy.keys()) if (key(sections.get(k).classTeacherEmail) !== me) out.teachingClasses.push(card(k, false));
  const order = (a, b) => a.label.localeCompare(b.label, undefined, { numeric: true });
  out.homeClasses.sort(order);
  out.teachingClasses.sort(order);
  return out;
}

module.exports = { teacherMyClasses, nextLesson, lessonsIn, schoolNow };
