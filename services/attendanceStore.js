// Supabase queries for attendance.
const supabase = require('./supabase');

async function roster(schoolId, grade, section) {
  const { data, error } = await supabase
    .from('users')
    .select('id, name, email, photo_url, admission_number')
    .eq('school_id', schoolId).eq('role', 'student').eq('grade', grade).eq('section', section)
    .neq('status', 'archived')
    .order('name');
  if (error) throw error;
  return data || [];
}

function classQuery(table, columns, schoolId, grade, section) {
  return supabase.from(table).select(columns).eq('school_id', schoolId).eq('grade', grade).eq('section', section);
}

async function recordsFor(studentIds, date, schoolId, grade, section) {
  if (!studentIds.length) return [];
  const { data, error } = await classQuery('attendance_records', 'student_id, status, note', schoolId, grade, section)
    .eq('date', date).in('student_id', studentIds);
  if (error) throw error;
  return data || [];
}

async function readSession(schoolId, grade, section, date) {
  const { data, error } = await classQuery('attendance_sessions', 'version, draft, finalized, updated_at', schoolId, grade, section)
    .eq('date', date).maybeSingle();
  if (error) throw error;
  return data;
}

async function finalizedDay(schoolId, grade, section, date) {
  const { data, error } = await classQuery(
    'attendance_records', 'student_id, status, note, users!attendance_records_student_id_fkey(id, name, email, photo_url, admission_number)',
    schoolId, grade, section,
  ).eq('date', date).order('student_id');
  if (error) throw error;
  return data || [];
}

async function writeSession(args) {
  const { data, error } = await supabase.rpc('write_class_attendance', args);
  if (error?.code === 'P4090') return { conflict: error.message };
  if (error) throw error;
  return data;
}

async function classRange(schoolId, grade, section, from, to) {
  const records = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await classQuery(
      'attendance_records', 'date, student_id, status, users!attendance_records_student_id_fkey(name, admission_number)',
      schoolId, grade, section,
    ).gte('date', from).lte('date', to).order('date').order('student_id').range(offset, offset + pageSize - 1);
    if (error) throw error;
    records.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  const { data: sessions, error } = await classQuery('attendance_sessions', 'date, draft, finalized, updated_at', schoolId, grade, section)
    .gte('date', from).lte('date', to).gt('version', 0).order('date');
  if (error) throw error;
  return { records, sessions: sessions || [] };
}

async function studentHistory(studentId) {
  const { data, error } = await supabase
    .from('attendance_records').select('date, status').eq('student_id', studentId).order('date', { ascending: false });
  if (error) throw error;
  return data || [];
}

async function getStudent(studentId) {
  const { data, error } = await supabase
    .from('users').select('id, role, school_id, grade, section').eq('id', studentId).maybeSingle();
  if (error) throw error;
  return data;
}

async function isParentOf(parentEmail, childId) {
  const { data, error } = await supabase
    .from('parent_children').select('child_id').eq('parent_email', String(parentEmail || '').toLowerCase()).eq('child_id', childId)
    .limit(1);
  if (error) throw error;
  return (data || []).length > 0;
}

async function childrenOf(parentEmail) {
  const { data, error } = await supabase
    .from('parent_children')
    .select('child_id, users!parent_children_child_id_fkey(id, name, grade, section, school_id)')
    .eq('parent_email', String(parentEmail || '').toLowerCase());
  if (error) throw error;
  return (data || []).map((r) => r.users).filter(Boolean);
}

module.exports = { roster, recordsFor, readSession, finalizedDay, writeSession, classRange, studentHistory, getStudent, isParentOf, childrenOf };
