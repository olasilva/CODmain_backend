// src/controllers/studentController.js
const { supabaseAdmin } = require('../config/supabase');
const supabaseService = require('../services/supabaseService');
const {
  canonicalTrackName,
  trackCategory,
} = require('../services/programStructure');

const SCHOOL_BANK_ACCOUNT = {
  bankName: 'Zenith Bank',
  accountNumber: '1219258176',
  accountName: 'Clan of David Music',
};

function getAdmissionFeeAmount(admission) {
  const amount =
    admission?.amount_due ??
    admission?.fee_amount ??
    process.env.ADMISSION_FEE_AMOUNT;
  const parsedAmount = Number(amount);
  return Number.isFinite(parsedAmount) && parsedAmount >= 0 && amount !== ''
    ? parsedAmount
    : null;
}

// ============ HELPERS ============
async function findStudent(userId) {
  const { data, error } = await supabaseAdmin
    .from('students')
    .select('id, user_id, student_id, full_name, email, status, level')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .limit(1);
  if (error) throw error;
  return data?.[0] || null;
}

async function ensureStudent(req) {
  const userId = req.user.id;
  let student = await findStudent(userId);
  if (student) return student;

  const { data: userRows } = await supabaseAdmin
    .from('users')
    .select('id, email, full_name')
    .eq('id', userId)
    .limit(1);
  const user = userRows?.[0] || null;

  const { data: created, error: createErr } = await supabaseAdmin
    .from('students')
    .insert([
      {
        user_id: userId,
        student_id: null,
        full_name: user?.full_name || user?.email?.split('@')[0] || null,
        email: user?.email || null,
        status: 'active',
        created_at: new Date().toISOString(),
      },
    ])
    .select()
    .single();

  if (createErr) {
    if (createErr.code === '23505') return await findStudent(userId);
    throw createErr;
  }
  return created;
}

// ============ MY PROGRAMME ============
async function getMyProgramme(req, res) {
  try {
    const userId = req.user?.id;
    const student = await findStudent(userId);
    if (!student) return res.json({ success: true, programme: null });

    const { data: admRows, error } = await supabaseAdmin
      .from('admissions')
      .select('*')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) throw error;

    const adm = admRows?.[0] || null;
    if (!adm) return res.json({ success: true, programme: null });

    res.json({
      success: true,
      programme: {
        id: adm.id,
        course: adm.course,
        trackName: canonicalTrackName(adm.track_name),
        regularClass: adm.regular_class || null,
        level: student.level ?? null,
        instrument: adm.instrument || null,
        academicYear: adm.academic_year,
        status: adm.status,
        admissionNumber: adm.admission_number,
        enrolledAt: adm.created_at,
        description: [adm.course, canonicalTrackName(adm.track_name)]
          .filter(Boolean)
          .join(' · '),
      },
    });
  } catch (error) {
    console.error('❌ getMyProgramme error:', error.message);
    res
      .status(500)
      .json({ error: 'Failed to fetch your programme', details: error.message });
  }
}

// ============ MY CLASSES ============
async function getMyEnrolledClasses(req, res) {
  try {
    const userId = req.user?.id;
    const student = await findStudent(userId);
    if (!student) return res.json({ success: true, classes: [] });

    const { data: rows, error } = await supabaseAdmin
      .from('student_classes')
      .select(
        `id, status, enrollment_date,
         class:class_id (
           id, title, subject, schedule,
           instructor:instructor_id ( id, full_name, email, avatar_url )
         )`
      )
      .eq('student_id', student.id)
      .eq('status', 'active');
    if (error) throw error;

    const classes = (rows || []).map((r) => r.class).filter(Boolean);
    res.json({ success: true, classes });
  } catch (error) {
    console.error('❌ getMyEnrolledClasses error:', error.message);
    res
      .status(500)
      .json({ error: 'Failed to fetch your classes', details: error.message });
  }
}

async function getMyIdCardRequest(req, res) {
  try {
    const student = await findStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student record not found' });

    const { data: requests, error } = await supabaseAdmin
      .from('id_card_requests')
      .select('id, status, submitted_at, reviewed_at, admin_note, created_at')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) throw error;

    const { data: admissions, error: admissionError } = await supabaseAdmin
      .from('admissions')
      .select('status')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false })
      .limit(1);
    if (admissionError) throw admissionError;
    const latestRequest = requests?.[0] || null;
    const hasApprovedAdmission = admissions?.[0]?.status === 'approved';

    return res.json({
      success: true,
      studentId: student.student_id || null,
      request: latestRequest,
      canApply: hasApprovedAdmission && latestRequest?.status !== 'pending',
    });
  } catch (error) {
    console.error('Get ID-card request error:', error.message);
    if (error.code === 'PGRST205' || /id_card_requests.*schema cache/i.test(error.message || '')) {
      return res.status(503).json({
        error: 'ID-card request storage is not enabled. Apply the student ID-card Supabase migration.',
        code: 'ID_CARD_SCHEMA_MISSING',
      });
    }
    return res.status(500).json({ error: 'Failed to fetch ID-card request' });
  }
}

async function submitIdCardRequest(req, res) {
  try {
    const student = await findStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student record not found' });

    const { data: admissions, error: admissionError } = await supabaseAdmin
      .from('admissions')
      .select('status')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false })
      .limit(1);
    if (admissionError) throw admissionError;
    if (admissions?.[0]?.status !== 'approved') {
      return res.status(403).json({ error: 'An approved admission is required to apply for an ID card' });
    }

    const { data: request, error } = await supabaseAdmin
      .from('id_card_requests')
      .insert({ student_id: student.id, status: 'pending' })
      .select()
      .single();
    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({ error: 'You already have a pending ID-card request' });
      }
      throw error;
    }

    return res.status(201).json({
      success: true,
      message: 'ID-card request submitted for admin review',
      request,
    });
  } catch (error) {
    console.error('Submit ID-card request error:', error.message);
    if (error.code === 'PGRST205' || /id_card_requests.*schema cache/i.test(error.message || '')) {
      return res.status(503).json({
        error: 'ID-card request storage is not enabled. Apply the student ID-card Supabase migration.',
        code: 'ID_CARD_SCHEMA_MISSING',
      });
    }
    return res.status(500).json({ error: 'Failed to submit ID-card request' });
  }
}

// ============ PROFILE ============
async function getProfile(req, res) {
  try {
    const userId = req.user.id;
    const user = await supabaseService.getUserById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { data: studentRows, error } = await supabaseAdmin
      .from('students')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .limit(1);

    if (error) throw error;
    delete user.password_hash;

    const student = studentRows?.[0] || null;
    let idCardRequest = null;
    if (student) {
      const { data: requests, error: requestError } = await supabaseAdmin
        .from('id_card_requests')
        .select('id, status, submitted_at, reviewed_at, admin_note')
        .eq('student_id', student.id)
        .order('created_at', { ascending: false })
        .limit(1);
      if (requestError) throw requestError;
      idCardRequest = requests?.[0] || null;
    }

    res.json({ user, student, idCardRequest });
  } catch (error) {
    console.error('Get profile error:', error);
    res
      .status(500)
      .json({ error: 'Failed to fetch profile', details: error.message });
  }
}

async function updateProfile(req, res) {
  try {
    const userId = req.user.id;
    const updates = req.body;

    const userUpdates = {};
    const studentUpdates = {};
    const userFields = ['full_name', 'phone', 'address', 'avatar_url'];
    const studentFields = [
      'date_of_birth',
      'nationality',
      'country_of_residence',
      'emergency_contact',
      'emergency_phone',
    ];

    Object.keys(updates).forEach((key) => {
      if (userFields.includes(key)) userUpdates[key] = updates[key];
      if (studentFields.includes(key)) studentUpdates[key] = updates[key];
    });

    if (Object.keys(userUpdates).length > 0) {
      await supabaseService.update('users', userId, userUpdates);
    }

    if (Object.keys(studentUpdates).length > 0) {
      const student = await findStudent(userId);
      if (student) {
        await supabaseService.update('students', student.id, studentUpdates);
      }
    }

    res.json({ message: 'Profile updated successfully' });
  } catch (error) {
    console.error('Update profile error:', error);
    res
      .status(500)
      .json({ error: 'Failed to update profile', details: error.message });
  }
}

// ============ COURSES (legacy) ============
async function getCourses(req, res) {
  try {
    const student = await ensureStudent(req);
    if (!student?.id) return res.json([]);

    const { data, error } = await supabaseAdmin
      .from('enrollments')
      .select('*')
      .eq('student_id', student.id);

    if (error) {
      console.warn('⚠️ [getCourses] enrollments query error:', error.message);
      return res.json([]);
    }
    res.json(data || []);
  } catch (error) {
    console.error('❌ Get courses error:', error);
    res.json([]);
  }
}

async function getCourseDetails(req, res) {
  try {
    const { courseId } = req.params;
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: courseRows, error } = await supabaseAdmin
      .from('programmes')
      .select('*')
      .eq('id', courseId)
      .limit(1);
    if (error) throw error;

    const course = courseRows?.[0];
    if (!course) return res.status(404).json({ error: 'Course not found' });
    res.json(course);
  } catch (error) {
    console.error('Get course details error:', error);
    res
      .status(500)
      .json({ error: 'Failed to fetch course details', details: error.message });
  }
}

// ============ ASSIGNMENTS ============
async function getAssignments(req, res) {
  try {
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: submissions } = await supabaseAdmin
      .from('submissions')
      .select('*, assignment:assignment_id (*)')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false });

    const { data: myClassRows } = await supabaseAdmin
      .from('student_classes')
      .select('class_id')
      .eq('student_id', student.id)
      .eq('status', 'active');

    const myClassIds = (myClassRows || []).map((r) => r.class_id);

    let pending = [];
    if (myClassIds.length > 0) {
      const { data: allAssignments } = await supabaseAdmin
        .from('assignments')
        .select('*, class:class_id ( id, title )')
        .in('class_id', myClassIds)
        .eq('is_published', true)
        .order('due_date', { ascending: true });

      const submittedIds = (submissions || []).map((s) => s.assignment_id);
      pending = (allAssignments || []).filter(
        (a) => !submittedIds.includes(a.id)
      );
    }

    res.json({ submitted: submissions || [], pending });
  } catch (error) {
    console.error('Get assignments error:', error);
    res
      .status(500)
      .json({ error: 'Failed to fetch assignments', details: error.message });
  }
}

async function getAssignmentDetails(req, res) {
  try {
    const { assignmentId } = req.params;
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: assignmentRows, error } = await supabaseAdmin
      .from('assignments')
      .select('*, class:class_id ( id, title )')
      .eq('id', assignmentId)
      .limit(1);
    if (error) throw error;

    const assignment = assignmentRows?.[0];
    if (!assignment)
      return res.status(404).json({ error: 'Assignment not found' });

    const { data: submissionRows } = await supabaseAdmin
      .from('submissions')
      .select('*')
      .eq('assignment_id', assignmentId)
      .eq('student_id', student.id)
      .limit(1);

    res.json({ ...assignment, my_submission: submissionRows?.[0] || null });
  } catch (error) {
    console.error('Get assignment details error:', error);
    res
      .status(500)
      .json({
        error: 'Failed to fetch assignment details',
        details: error.message,
      });
  }
}

async function submitAssignment(req, res) {
  try {
    const { assignmentId } = req.params;
    const { content, attachments } = req.body;

    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: assignmentRows } = await supabaseAdmin
      .from('assignments')
      .select('id, due_date, is_published')
      .eq('id', assignmentId)
      .limit(1);
    const assignment = assignmentRows?.[0];

    if (!assignment)
      return res.status(404).json({ error: 'Assignment not found' });
    if (assignment.is_published === false) {
      return res.status(400).json({ error: 'Assignment is not available' });
    }

    const { data: existingRows } = await supabaseAdmin
      .from('submissions')
      .select('id')
      .eq('assignment_id', assignmentId)
      .eq('student_id', student.id)
      .limit(1);

    if (existingRows?.length > 0) {
      return res.status(409).json({ error: 'Assignment already submitted' });
    }

    const { data: submission, error } = await supabaseAdmin
      .from('submissions')
      .insert([
        {
          assignment_id: assignmentId,
          student_id: student.id,
          content,
          attachments: attachments || [],
          status: 'submitted',
          submission_date: new Date().toISOString(),
          created_at: new Date().toISOString(),
        },
      ])
      .select()
      .single();
    if (error) throw error;

    res
      .status(201)
      .json({ message: 'Assignment submitted successfully', submission });
  } catch (error) {
    console.error('Submit assignment error:', error);
    res
      .status(500)
      .json({ error: 'Failed to submit assignment', details: error.message });
  }
}

// ============ CLASSES ============
async function getClasses(req, res) {
  try {
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: rows, error } = await supabaseAdmin
      .from('student_classes')
      .select(
        `id, status, enrollment_date,
         class:class_id (
           id, title, subject, schedule,
           instructor:instructor_id ( id, full_name, email, avatar_url )
         )`
      )
      .eq('student_id', student.id)
      .eq('status', 'active');
    if (error) throw error;

    const classes = (rows || []).map((r) => ({
      id: r.id,
      status: r.status,
      enrollment_date: r.enrollment_date,
      ...r.class,
    }));

    res.json(classes);
  } catch (error) {
    console.error('Get classes error:', error);
    res
      .status(500)
      .json({ error: 'Failed to fetch classes', details: error.message });
  }
}

async function getClassDetails(req, res) {
  try {
    const { classId } = req.params;
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: enrollmentRows } = await supabaseAdmin
      .from('student_classes')
      .select('id')
      .eq('student_id', student.id)
      .eq('class_id', classId)
      .eq('status', 'active')
      .limit(1);

    if (!enrollmentRows || enrollmentRows.length === 0) {
      return res.status(403).json({ error: 'Not enrolled in this class' });
    }

    const { data: classRows, error } = await supabaseAdmin
      .from('classes')
      .select('*, instructor:instructor_id ( id, full_name, email, avatar_url )')
      .eq('id', classId)
      .limit(1);
    if (error) throw error;

    const classData = classRows?.[0];
    if (!classData) return res.status(404).json({ error: 'Class not found' });
    res.json(classData);
  } catch (error) {
    console.error('Get class details error:', error);
    res
      .status(500)
      .json({
        error: 'Failed to fetch class details',
        details: error.message,
      });
  }
}

// ============ CLASS SESSIONS ============
async function getStudentSessions(req, res) {
  try {
    const userId = req.user.id;

    const student = await findStudent(userId);
    if (!student) {
      return res.json({
        success: true,
        live: [],
        recent: [],
        sessions: [],
        recordings: [],
      });
    }

    const { data: myClassRows } = await supabaseAdmin
      .from('student_classes')
      .select('class_id')
      .eq('student_id', student.id)
      .eq('status', 'active');

    const classIds = (myClassRows || []).map((r) => r.class_id).filter(Boolean);
    if (classIds.length === 0) {
      return res.json({
        success: true,
        live: [],
        recent: [],
        sessions: [],
        recordings: [],
      });
    }

    const { data: rows, error } = await supabaseAdmin
      .from('class_sessions')
      .select(
        `id, class_id, staff_id, title, description,
         meeting_url, recording_url, scheduled_at,
         started_at, ended_at, duration_minutes, status,
         class:class_id ( id, title, subject ),
         instructor:staff_id ( id, full_name, avatar_url )`
      )
      .in('class_id', classIds)
      .order('started_at', { ascending: false })
      .limit(80);
    if (error) throw error;

    const sessions = rows || [];

    const live = sessions.filter((s) => s.status === 'live');

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 60);
    const recent = sessions.filter(
      (s) =>
        s.status === 'completed' &&
        s.started_at &&
        new Date(s.started_at) >= cutoff
    );

    const recordings = sessions
      .filter((s) => s.recording_url)
      .map((s) => ({
        id: s.id,
        title: s.title || 'Class recording',
        instructor: s.instructor?.full_name || '',
        date: s.started_at,
        duration:
          s.duration_minutes != null ? `${s.duration_minutes} min` : '—',
        url: s.recording_url,
        class: s.class?.title || null,
      }));

    res.json({ success: true, sessions, live, recent, recordings });
  } catch (err) {
    console.error('❌ getStudentSessions:', err.message);
    res.status(500).json({ error: 'Failed to fetch sessions' });
  }
}

// ============ RESULTS ============
async function getResults(req, res) {
  try {
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: reportCards, error: rcErr } = await supabaseAdmin
      .from('report_cards')
      .select('*')
      .eq('student_id', student.id)
      .eq('status', 'published')
      .order('session', { ascending: false })
      .order('term', { ascending: false });

    if (!rcErr) {
      const [{ data: studentDetailRows }, { data: admissionRows }] =
        await Promise.all([
          supabaseAdmin
            .from('students')
            .select(
              'id, student_id, full_name, academic_year, level, user:users ( email, avatar_url )'
            )
            .eq('id', student.id)
            .limit(1),
          supabaseAdmin
            .from('admissions')
            .select('course, track_name, regular_class')
            .eq('student_id', student.id)
            .order('created_at', { ascending: false })
            .limit(1),
        ]);

      const studentDetail = studentDetailRows?.[0] || student;
      const latestAdmission = admissionRows?.[0] || null;
      const enrichedStudent = {
        ...studentDetail,
        regular_class: latestAdmission?.regular_class || null,
        programme: latestAdmission?.course || null,
      };

      const enrichedCards = (reportCards || []).map((card) => ({
        ...card,
        student: enrichedStudent,
      }));

      return res.json({
        results: enrichedCards,
        overall_gpa: null,
        total_credits: 0,
        source: 'report_cards',
      });
    }

    const { data: results, error } = await supabaseAdmin
      .from('results')
      .select('*')
      .eq('student_id', student.id);
    if (error) throw error;

    let totalCredits = 0;
    let totalPoints = 0;
    (results || []).forEach((r) => {
      if (r.gpa && r.credits_earned) {
        totalCredits += r.credits_earned;
        totalPoints += r.gpa * r.credits_earned;
      }
    });
    const overallGPA =
      totalCredits > 0 ? (totalPoints / totalCredits).toFixed(2) : null;

    res.json({
      results: results || [],
      overall_gpa: overallGPA,
      total_credits: totalCredits,
      source: 'results',
    });
  } catch (error) {
    console.error('Get results error:', error);
    res
      .status(500)
      .json({ error: 'Failed to fetch results', details: error.message });
  }
}

async function getResultDetails(req, res) {
  try {
    const { resultId } = req.params;
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: rcRows } = await supabaseAdmin
      .from('report_cards')
      .select('*')
      .eq('id', resultId)
      .eq('student_id', student.id)
      .eq('status', 'published')
      .limit(1);
    if (rcRows?.[0]) return res.json(rcRows[0]);

    const { data: resultRows, error } = await supabaseAdmin
      .from('results')
      .select('*')
      .eq('id', resultId)
      .eq('student_id', student.id)
      .limit(1);
    if (error) throw error;

    const result = resultRows?.[0];
    if (!result) return res.status(404).json({ error: 'Result not found' });
    res.json(result);
  } catch (error) {
    console.error('Get result details error:', error);
    res
      .status(500)
      .json({ error: 'Failed to fetch result details', details: error.message });
  }
}

async function downloadResult(req, res) {
  try {
    const { resultId } = req.params;
    const student = await ensureStudent(req);
    if (!student) {
      return res.status(404).json({ error: 'Student record not found' });
    }

    const { data: rows, error } = await supabaseAdmin
      .from('report_cards')
      .select('id, result_file_path, result_file_name, status')
      .eq('id', resultId)
      .eq('student_id', student.id)
      .eq('status', 'published')
      .limit(1);
    if (error) throw error;

    const card = rows?.[0];
    if (!card) {
      return res.status(404).json({ error: 'Published result not found' });
    }
    if (!card.result_file_path) {
      return res.status(404).json({ error: 'No downloadable file is attached' });
    }

    const { data: signed, error: signedError } = await supabaseAdmin.storage
      .from('report-results')
      .createSignedUrl(card.result_file_path, 60 * 60);
    if (signedError) throw signedError;

    res.json({
      success: true,
      download_url: signed.signedUrl,
      file_name: card.result_file_name || 'result.pdf',
      expires_in: 3600,
    });
  } catch (error) {
    console.error('Download result error:', error);
    res
      .status(500)
      .json({ error: 'Failed to create result download', details: error.message });
  }
}

// ============ PAYMENTS ============
async function getPayments(req, res) {
  try {
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const requestedSession = String(req.query.session || req.query.academic_session || '').trim();
    let query = supabaseAdmin
      .from('payments')
      .select('*')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false });

    if (requestedSession) {
      query = query.eq('academic_session', requestedSession);
    }

    const { data: payments, error } = await query;
    if (error) throw error;

    const totalPaid =
      payments
        ?.filter((p) => p.status === 'completed')
        .reduce((s, p) => s + Number(p.amount || 0), 0) || 0;
    const totalPending =
      payments
        ?.filter((p) => p.status === 'pending')
        .reduce((s, p) => s + Number(p.amount || 0), 0) || 0;

    res.json({
      payments: payments || [],
      receipts: (payments || [])
        .filter((payment) => payment.status === 'completed')
        .map((payment) => buildPaymentReceipt(payment, student)),
      summary: {
        total_paid: totalPaid,
        total_pending: totalPending,
        total_count: payments?.length || 0,
      },
    });
  } catch (error) {
    console.error('Get payments error:', error);
    res
      .status(500)
      .json({ error: 'Failed to fetch payments', details: error.message });
  }
}

function buildPaymentReceipt(payment, student) {
  return {
    receipt_number:
      payment.receipt_number || payment.reference || payment.payment_id,
    academic_session: payment.academic_session || null,
    student: {
      id: student.id,
      student_id: student.student_id || null,
      full_name: student.full_name || null,
    },
    amount: Number(payment.amount || 0),
    currency: payment.currency || 'NGN',
    payment_date: payment.payment_date || payment.created_at || null,
    payment_type: payment.payment_type || null,
    plan: payment.plan || null,
    description: payment.description || 'School fees',
    reference: payment.reference || payment.payment_id || null,
    status: payment.status,
  };
}

async function getPaymentReceipt(req, res) {
  try {
    const { paymentId } = req.params;
    const student = await ensureStudent(req);
    if (!student) {
      return res.status(404).json({ error: 'Student record not found' });
    }

    const { data: rows, error } = await supabaseAdmin
      .from('payments')
      .select('*')
      .eq('id', paymentId)
      .eq('student_id', student.id)
      .eq('status', 'completed')
      .limit(1);
    if (error) throw error;

    const payment = rows?.[0];
    if (!payment) {
      return res.status(404).json({ error: 'Paid receipt not found' });
    }

    res.json({
      success: true,
      receipt: buildPaymentReceipt(payment, student),
    });
  } catch (error) {
    console.error('Get payment receipt error:', error);
    res
      .status(500)
      .json({ error: 'Failed to fetch receipt', details: error.message });
  }
}

async function getPaymentDetails(req, res) {
  try {
    const { paymentId } = req.params;
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: paymentRows, error } = await supabaseAdmin
      .from('payments')
      .select('*')
      .eq('id', paymentId)
      .eq('student_id', student.id)
      .limit(1);
    if (error) throw error;

    const payment = paymentRows?.[0];
    if (!payment) return res.status(404).json({ error: 'Payment not found' });
    res.json(payment);
  } catch (error) {
    console.error('Get payment details error:', error);
    res
      .status(500)
      .json({
        error: 'Failed to fetch payment details',
        details: error.message,
      });
  }
}

// ============ PAYMENT CONTEXT ============
async function getPaymentContext(req, res) {
  try {
    const userId = req.user.id;

    const student = await findStudent(userId);
    if (!student) {
      return res.json({ success: true, context: null, reason: 'no_student' });
    }

    const { data: admRows, error } = await supabaseAdmin
      .from('admissions')
      .select('*')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) throw error;

    const adm = admRows?.[0] || null;
    if (!adm) {
      return res.json({ success: true, context: null, reason: 'no_admission' });
    }

    const { data: userRows, error: userError } = await supabaseAdmin
      .from('users')
      .select('email, full_name, phone')
      .eq('id', userId)
      .limit(1);
    if (userError) throw userError;
    const user = userRows?.[0] || {};
    const email = student.email || user.email || adm.guardian_email || null;
    const amountDue = getAdmissionFeeAmount(adm);

    return res.json({
      success: true,
      context: {
        course: adm.course || null,
        trackName: canonicalTrackName(adm.track_name) || null,
        formData: adm.form_data || adm.formData || {},
        applicationId: adm.id,
        admissionNumber: adm.admission_number || null,
        admissionStatus: adm.status || 'pending',
        studentName: adm.student_name || student.full_name || user.full_name || null,
        email,
        student: {
          studentId: student.student_id || null,
          fullName: adm.student_name || student.full_name || user.full_name || null,
          email,
          phone: user.phone || adm.guardian_phone || null,
        },
        amountDue,
        currency: 'NGN',
        bankAccount: SCHOOL_BANK_ACCOUNT,
      },
    });
  } catch (error) {
    console.error('❌ getPaymentContext error:', error.message);
    return res
      .status(500)
      .json({ error: 'Failed to build payment context', details: error.message });
  }
}

// ============ FEES ============
async function getMyFees(req, res) {
  try {
    const userId = req.user.id;

    const { data: student } = await supabaseAdmin
      .from('students')
      .select('id, student_id, full_name, email')
      .eq('user_id', userId)
      .maybeSingle();

    if (!student) {
      return res.json({
        success: true,
        fees: null,
        pending: null,
        payments: [],
        totalPaid: 0,
        totalPending: 0,
        paymentDetails: null,
      });
    }

    const { data: payments, error } = await supabaseAdmin
      .from('payments')
      .select('*')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const { data: admissions, error: admissionError } = await supabaseAdmin
      .from('admissions')
      .select('*')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false })
      .limit(1);
    if (admissionError) throw admissionError;

    const admission = admissions?.[0] || null;
    const { data: userRows, error: userError } = await supabaseAdmin
      .from('users')
      .select('email, full_name, phone')
      .eq('id', userId)
      .limit(1);
    if (userError) throw userError;
    const user = userRows?.[0] || {};

    const list = payments || [];
    const latest = list.find((p) => p.status === 'completed');

    // ── NEW: find the latest PENDING payment (bank transfer or otherwise) ──
    const pendingPayment = list.find((p) => p.status === 'pending');

    let fees = null;
    if (latest) {
      const paidDate = new Date(latest.payment_date || latest.created_at);
      const plan = (latest.plan || 'monthly').toLowerCase();
      const storedDurationDays = Number(latest.duration_days);
      const planDays = Number.isInteger(storedDurationDays) && storedDurationDays > 0
        ? storedDurationDays
        : plan === 'termly'
        ? 90
        : plan === 'monthly'
        ? 30
        : plan === 'daily'
        ? 1
        : 30;

      const expiresAt = new Date(paidDate);
      expiresAt.setDate(expiresAt.getDate() + planDays);

      const now = new Date();
      const msRemaining = expiresAt.getTime() - now.getTime();
      const daysRemaining = Math.ceil(msRemaining / 86400000);
      const hoursRemaining = Math.ceil(msRemaining / 3600000);
      const minutesRemaining = Math.ceil(msRemaining / 60000);
      const daysUsed = Math.max(0, planDays - daysRemaining);
      const progress = Math.min(100, Math.max(0, (daysUsed / planDays) * 100));

      fees = {
        plan,
        planLabel:
          plan === 'termly'
            ? 'Termly (3 months)'
            : plan === 'monthly'
            ? 'Monthly'
            : plan === 'daily'
            ? 'Daily'
            : `${planDays} days`,
        amount: Number(latest.amount || 0),
        paidAt: paidDate.toISOString(),
        expiresAt: expiresAt.toISOString(),
        totalDays: planDays,
        daysUsed,
        daysRemaining: Math.max(0, daysRemaining),
        hoursRemaining: Math.max(0, hoursRemaining),
        minutesRemaining: Math.max(0, minutesRemaining),
        progress,
        status:
          daysRemaining <= 0
            ? 'expired'
            : daysRemaining <= 7
            ? 'expiring-soon'
            : 'active',
        reference: latest.reference || null,
      };
    }

    // ── NEW: build the pending payment object ──
    const pending = pendingPayment
      ? {
          id: pendingPayment.id,
          payment_id: pendingPayment.payment_id,
          reference: pendingPayment.reference || null,
          amount: Number(pendingPayment.amount || 0),
          plan: pendingPayment.plan || 'termly',
          planLabel:
            (pendingPayment.plan || 'termly').toLowerCase() === 'termly'
              ? 'Termly (3 months)'
              : (pendingPayment.plan || 'monthly').toLowerCase() === 'monthly'
              ? 'Monthly'
              : (pendingPayment.plan || 'daily').toLowerCase() === 'daily'
              ? 'Daily'
              : 'Payment',
          status: 'pending',
          payment_type: pendingPayment.payment_type || null,
          description: pendingPayment.description || null,
          course: pendingPayment.course || null,
          created_at: pendingPayment.created_at,
          submittedAt: pendingPayment.created_at,
        }
      : null;

    const totalPaid = list
      .filter((p) => p.status === 'completed')
      .reduce((s, p) => s + Number(p.amount || 0), 0);
    const totalPending = list
      .filter((p) => p.status === 'pending')
      .reduce((s, p) => s + Number(p.amount || 0), 0);

    return res.json({
      success: true,
      fees,
      pending, // ← NEW: latest pending payment (or null)
      totalPaid,
      totalPending,
      payments: list,
      paymentDetails: admission
        ? {
            applicationId: admission.id,
            admissionNumber: admission.admission_number || null,
            admissionStatus: admission.status || 'pending',
            student: {
              studentId: student.student_id || null,
              fullName: admission.student_name || student.full_name || user.full_name || null,
              email: student.email || user.email || admission.guardian_email || null,
              phone: user.phone || admission.guardian_phone || null,
            },
            amountDue: getAdmissionFeeAmount(admission),
            currency: 'NGN',
            bankAccount: SCHOOL_BANK_ACCOUNT,
          }
        : null,
    });
  } catch (error) {
    console.error('❌ getMyFees error:', error.message);
    return res.status(500).json({ error: 'Failed to fetch fees' });
  }
}

// ============ ATTENDANCE ============
async function getMyAttendance(req, res) {
  try {
    const userId = req.user.id;
    const days = Math.min(365, Math.max(7, parseInt(req.query.days) || 30));

    const { data: student } = await supabaseAdmin
      .from('students')
      .select('id')
      .eq('user_id', userId)
      .maybeSingle();

    if (!student) {
      return res.json({
        success: true,
        records: [],
        summary: {
          present: 0,
          absent: 0,
          late: 0,
          excused: 0,
          total: 0,
          attendanceRate: 0,
        },
      });
    }

    const since = new Date();
    since.setDate(since.getDate() - days);

    const { data: records, error } = await supabaseAdmin
      .from('attendance')
      .select('*')
      .eq('student_id', student.id)
      .gte('date', since.toISOString().slice(0, 10))
      .order('date', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) throw error;

    const list = records || [];
    const summary = {
      present: list.filter((r) => r.status === 'present').length,
      absent: list.filter((r) => r.status === 'absent').length,
      late: list.filter((r) => r.status === 'late').length,
      excused: list.filter((r) => r.status === 'excused').length,
      total: list.length,
      attendanceRate: 0,
    };
    summary.attendanceRate =
      summary.total > 0
        ? Math.round(((summary.present + summary.late) / summary.total) * 100)
        : 0;

    return res.json({ success: true, records: list, summary });
  } catch (error) {
    console.error('❌ getMyAttendance error:', error.message);
    return res.status(500).json({ error: 'Failed to fetch attendance' });
  }
}

// ============ TEACHER MESSAGING ============

async function getMyTeachers(req, res) {
  try {
    const userId = req.user.id;

    const student = await findStudent(userId);
    if (!student) {
      return res.json({ success: true, teachers: [] });
    }

    const { data: admRows } = await supabaseAdmin
      .from('admissions')
      .select('track_name, regular_class, instrument')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false })
      .limit(1);
    const adm = admRows?.[0] || null;

    const { data: allStaff, error: staffErr } = await supabaseAdmin
      .from('users')
      .select(
        'id, full_name, email, avatar_url, department, staff_category, staff_levels'
      )
      .eq('role', 'staff');
    if (staffErr) throw staffErr;

    const norm = (s) => String(s || '').toLowerCase().trim();
    const studentTrackType = trackCategory(adm?.track_name);
    const studentLevels = [adm?.regular_class, adm?.instrument].filter(Boolean);

    const catIsUniversal = (c) =>
      !c ||
      c === 'both' ||
      c === 'all' ||
      c === 'any' ||
      c.includes('general');

    const matched = (allStaff || []).filter((s) => {
      const cat = norm(s.staff_category);
      if (catIsUniversal(cat)) return true;
      if (studentTrackType === 'unknown') return true;
      return trackCategory(cat) === studentTrackType;
    });

    if (matched.length === 0) {
      return res.json({ success: true, teachers: [] });
    }

    const teacherIds = matched.map((t) => t.id);
    const { data: msgs } = await supabaseAdmin
      .from('messages')
      .select('id, sender_id, recipient_id, body, content, is_read, created_at')
      .or(
        `and(sender_id.eq.${userId},recipient_id.in.(${teacherIds.join(',')})),and(sender_id.in.(${teacherIds.join(',')}),recipient_id.eq.${userId})`
      )
      .order('created_at', { ascending: false });

    const byTeacher = {};
    (msgs || []).forEach((m) => {
      const other = m.sender_id === userId ? m.recipient_id : m.sender_id;
      if (!byTeacher[other]) {
        byTeacher[other] = {
          lastMessage: m.body || m.content || '',
          lastAt: m.created_at,
          unreadCount: 0,
        };
      }
      if (m.recipient_id === userId && !m.is_read) {
        byTeacher[other].unreadCount += 1;
      }
    });

    const teachers = matched.map((t) => ({
      id: t.id,
      name: t.full_name || 'Teacher',
      email: t.email,
      avatar_url: t.avatar_url,
      department: t.department,
      category: canonicalTrackName(t.staff_category),
      levels: t.staff_levels || [],
      lastMessage: byTeacher[t.id]?.lastMessage || null,
      lastMessageAt: byTeacher[t.id]?.lastAt || null,
      unreadCount: byTeacher[t.id]?.unreadCount || 0,
    }));

    teachers.sort((a, b) => {
      if (a.unreadCount !== b.unreadCount) return b.unreadCount - a.unreadCount;
      return new Date(b.lastMessageAt || 0) - new Date(a.lastMessageAt || 0);
    });

    return res.json({ success: true, teachers });
  } catch (error) {
    console.error('❌ getMyTeachers error:', error.message);
    return res.status(500).json({ error: 'Failed to fetch teachers' });
  }
}

async function getStaffDirectory(req, res) {
  try {
    const userId = req.user.id;

    const student = await findStudent(userId);
    if (!student) {
      return res.json({ success: true, staff: [] });
    }

    const { data: admRows } = await supabaseAdmin
      .from('admissions')
      .select('track_name, regular_class, instrument')
      .eq('student_id', student.id)
      .order('created_at', { ascending: false })
      .limit(1);
    const adm = admRows?.[0] || null;

    const norm = (s) => String(s || '').toLowerCase().trim();
    const studentTrackType = trackCategory(adm?.track_name);
    const studentLevels = [adm?.regular_class, adm?.instrument].filter(Boolean);

    const catIsUniversal = (c) =>
      !c ||
      c === 'both' ||
      c === 'all' ||
      c === 'any' ||
      c.includes('general');

    const { data: allStaff, error } = await supabaseAdmin
      .from('users')
      .select(
        'id, full_name, email, avatar_url, department, staff_category, staff_levels'
      )
      .eq('role', 'staff');
    if (error) throw error;

    const inCategory = (allStaff || []).filter((s) => {
      const cat = norm(s.staff_category);
      if (catIsUniversal(cat)) return true;
      if (studentTrackType === 'unknown') return true;
      return trackCategory(cat) === studentTrackType;
    });

    const wouldPassLevel = (s) => {
      const levels = Array.isArray(s.staff_levels) ? s.staff_levels : [];
      if (levels.length === 0) return true;
      if (studentLevels.length === 0) return true;
      return levels.some((lvl) =>
        studentLevels.some((sl) => {
          const a = norm(sl);
          const b = norm(lvl);
          return a === b || a.includes(b) || b.includes(a);
        })
      );
    };

    const levelFiltered = inCategory.filter(wouldPassLevel);
    const categoryAndLevel =
      levelFiltered.length > 0 ? levelFiltered : inCategory;

    const q = norm(req.query.q);
    const searched = q
      ? categoryAndLevel.filter((s) => {
          const hay = [
            s.full_name,
            s.email,
            s.department,
            s.staff_category,
            ...(Array.isArray(s.staff_levels) ? s.staff_levels : []),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        })
      : categoryAndLevel;

    let finalList = searched;
    if (q && finalList.length === 0) {
      finalList = (allStaff || []).filter((s) => {
        const hay = [
          s.full_name,
          s.email,
          s.department,
          s.staff_category,
          ...(Array.isArray(s.staff_levels) ? s.staff_levels : []),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      });
    }

    const staff = finalList.map((s) => ({
      id: s.id,
      name: s.full_name || 'Staff',
      email: s.email || null,
      avatar_url: s.avatar_url || null,
      department: s.department || null,
      category: s.staff_category ? canonicalTrackName(s.staff_category) : null,
      levels: Array.isArray(s.staff_levels) ? s.staff_levels : [],
    }));

    staff.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    return res.json({ success: true, staff });
  } catch (error) {
    console.error('❌ getStaffDirectory error:', error.message);
    return res.status(500).json({ error: 'Failed to load staff directory' });
  }
}

async function getConversationWithTeacher(req, res) {
  try {
    const userId = req.user.id;
    const { teacherUserId } = req.params;

    const student = await findStudent(userId);
    if (!student) {
      return res.status(404).json({ error: 'Student record not found' });
    }

    const { data: teacher } = await supabaseAdmin
      .from('users')
      .select('id, full_name, email, avatar_url, role, department')
      .eq('id', teacherUserId)
      .eq('role', 'staff')
      .maybeSingle();

    if (!teacher) {
      return res.status(404).json({ error: 'Teacher not found' });
    }

    const { data: msgs, error } = await supabaseAdmin
      .from('messages')
      .select('*')
      .or(
        `and(sender_id.eq.${userId},recipient_id.eq.${teacherUserId}),and(sender_id.eq.${teacherUserId},recipient_id.eq.${userId})`
      )
      .order('created_at', { ascending: true });
    if (error) throw error;

    await supabaseAdmin
      .from('messages')
      .update({ is_read: true })
      .eq('recipient_id', userId)
      .eq('sender_id', teacherUserId);

    return res.json({
      success: true,
      teacher,
      messages: msgs || [],
    });
  } catch (error) {
    console.error('❌ getConversationWithTeacher error:', error.message);
    return res
      .status(500)
      .json({ error: 'Failed to fetch conversation' });
  }
}

async function sendMessageToTeacher(req, res) {
  try {
    const userId = req.user.id;
    const { teacherUserId, body, content } = req.body || {};
    const msgBody = (body || content || '').trim();

    if (!teacherUserId || !msgBody) {
      return res
        .status(400)
        .json({ error: 'teacherUserId and body are required' });
    }

    const student = await findStudent(userId);
    if (!student) {
      return res.status(404).json({ error: 'Student record not found' });
    }

    const { data: teacher } = await supabaseAdmin
      .from('users')
      .select('id, full_name, email')
      .eq('id', teacherUserId)
      .eq('role', 'staff')
      .maybeSingle();
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher not found' });
    }

    const { data, error } = await supabaseAdmin
      .from('messages')
      .insert([
        {
          sender_id: userId,
          recipient_id: teacherUserId,
          student_id: student.id,
          body: msgBody,
          content: msgBody,
          is_read: false,
          created_at: new Date().toISOString(),
        },
      ])
      .select()
      .single();
    if (error) throw error;

    try {
      const notificationController = require('./notificationController');
      await notificationController.pushStaffNotification({
        staffId: teacherUserId,
        type: 'student_message',
        title: `New message from ${student.full_name || 'a student'}`,
        message: msgBody.length > 80 ? `${msgBody.slice(0, 80)}…` : msgBody,
        link: `/staff/messages?student=${student.id}`,
        meta: { studentId: student.id, senderId: userId },
      });
    } catch (notifErr) {
      console.warn('⚠️ Staff notify failed:', notifErr.message);
    }

    return res.status(201).json({ success: true, message: data });
  } catch (error) {
    console.error('❌ sendMessageToTeacher error:', error.message);
    return res
      .status(500)
      .json({ error: 'Failed to send message', details: error.message });
  }
}

// ============ MATERIALS ============
async function getMaterials(req, res) {
  try {
    const { classId } = req.params;
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: enrollmentRows } = await supabaseAdmin
      .from('student_classes')
      .select('id')
      .eq('student_id', student.id)
      .eq('class_id', classId)
      .eq('status', 'active')
      .limit(1);

    if (!enrollmentRows || enrollmentRows.length === 0) {
      return res.status(403).json({ error: 'Not enrolled in this class' });
    }

    const { data: materials, error } = await supabaseAdmin
      .from('course_materials')
      .select('*')
      .eq('class_id', classId);
    if (error) throw error;

    res.json(materials || []);
  } catch (error) {
    console.error('Get materials error:', error);
    res
      .status(500)
      .json({ error: 'Failed to fetch materials', details: error.message });
  }
}

async function getMaterial(req, res) {
  try {
    const { classId, materialId } = req.params;
    const student = await ensureStudent(req);
    if (!student)
      return res.status(404).json({ error: 'Student record not found' });

    const { data: enrollmentRows } = await supabaseAdmin
      .from('student_classes')
      .select('id')
      .eq('student_id', student.id)
      .eq('class_id', classId)
      .eq('status', 'active')
      .limit(1);

    if (!enrollmentRows || enrollmentRows.length === 0) {
      return res.status(403).json({ error: 'Not enrolled in this class' });
    }

    const { data: materialRows, error } = await supabaseAdmin
      .from('course_materials')
      .select('*')
      .eq('id', materialId)
      .eq('class_id', classId)
      .limit(1);
    if (error) throw error;

    const material = materialRows?.[0];
    if (!material) return res.status(404).json({ error: 'Material not found' });
    res.json(material);
  } catch (error) {
    console.error('Get material error:', error);
    res
      .status(500)
      .json({ error: 'Failed to fetch material', details: error.message });
  }
}

// ============ EXPORTS ============
module.exports = {
  getProfile,
  updateProfile,
  getCourses,
  getCourseDetails,
  getMyProgramme,
  getMyEnrolledClasses,
  getMyIdCardRequest,
  submitIdCardRequest,
  getAssignments,
  getAssignmentDetails,
  submitAssignment,
  getClasses,
  getClassDetails,
  getStudentSessions,
  getResults,
  getResultDetails,
  downloadResult,
  getPayments,
  getPaymentDetails,
  getPaymentReceipt,
  getPaymentContext,
  getMyFees,
  getMyAttendance,
  getMyTeachers,
  getStaffDirectory,
  getConversationWithTeacher,
  sendMessageToTeacher,
  getMaterials,
  getMaterial,
};