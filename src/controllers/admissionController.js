// src/controllers/admissionController.js
const { supabaseAdmin } = require('../config/supabase');
const {
  canonicalAcademicYear,
  canonicalTrackName,
  trackCategory,
} = require('../services/programStructure');

class AdmissionController {
  // =========================================================
  // POST /api/admissions/start
  // =========================================================
  async startAdmission(req, res) {
    try {
      console.log('📥 [startAdmission] req.body:', JSON.stringify(req.body, null, 2));

      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ success: false, error: 'Authentication required' });
      }

      const body = req.body || {};
      const personal = body.personalInfo || {};
      const academic = body.academicInfo || {};

      const studentName = personal.fullName || personal.studentName || body.studentName;
      const dob = personal.dateOfBirth || personal.dob || body.dob;
      const gender = personal.gender || body.gender;
      const nationality = personal.nationality || body.nationality;
      const previousSchool = personal.previousSchool || body.previousSchool;
      const guardianName = personal.guardianName || body.guardianName;
      const guardianEmail = personal.guardianEmail || body.guardianEmail;
      const guardianPhone = personal.guardianPhone || body.guardianPhone;
      const homeAddress = personal.homeAddress || body.homeAddress;
      const medicalNotes = personal.medicalNotes || body.medicalNotes;
      const experience = personal.experience || body.experience;
      const comments = personal.comments || body.comments;

      const course = academic.course || body.course || body.campus || body.programme;
      const trackName = canonicalTrackName(
        academic.trackName || body.trackName || body.track
      );
      const academicYear = canonicalAcademicYear(body.academicYear);

      // NEW — from the merged application form
      const regularClass = academic.regularClass || body.regularClass || null;
      const instrument = academic.instrument || body.instrument || null;

      if (!course || !trackName) {
        return res.status(400).json({
          success: false,
          error: 'Course and track name are required',
        });
      }
      if (trackCategory(trackName) === 'unknown') {
        return res.status(400).json({
          success: false,
          error: 'Track must be Academy, Vocational, or Music',
        });
      }

      if (!studentName || !guardianName || !guardianEmail || !guardianPhone || !homeAddress) {
        return res.status(400).json({
          success: false,
          error: 'Missing required student or guardian fields',
        });
      }

      // Find or create student record
      let student = await supabaseAdmin
        .from('students')
        .select('id, user_id, student_id, full_name, status')
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
        .limit(1)
        .then((r) => r.data?.[0] || null);

      if (!student) {
        const { data: userRows } = await supabaseAdmin
          .from('users')
          .select('id, email, full_name')
          .eq('id', userId)
          .limit(1);
        const user = userRows?.[0] || null;

        const { data: created, error: cErr } = await supabaseAdmin
          .from('students')
          .insert([{
            user_id: userId,
            student_id: null,
            full_name: studentName || user?.full_name || user?.email?.split('@')[0] || null,
            academic_year: academicYear,
            status: 'active',
            created_at: new Date().toISOString(),
          }])
          .select()
          .single();
        if (cErr) throw cErr;
        student = created;
      }

      if (!student?.id) {
        return res.status(500).json({ success: false, error: 'Student record could not be resolved' });
      }

      // Check for duplicate application
      const { data: existing, error: existingError } = await supabaseAdmin
        .from('admissions')
        .select('id, course, track_name, status')
        .eq('student_id', student.id)
        .eq('course', course);
      if (existingError) throw existingError;

      const duplicate = (existing || []).find(
        (row) => canonicalTrackName(row.track_name) === trackName
      );

      if (duplicate) {
        if (duplicate.status === 'pending') {
          const { data: studentId, error: studentIdError } =
            await supabaseAdmin.rpc('generate_student_id', {
              p_student_id: student.id,
            });
          if (studentIdError) throw studentIdError;

          return res.status(200).json({
            success: true,
            message: 'Admission was already started',
            admission: duplicate,
            studentId,
          });
        }

        return res.status(409).json({
          success: false,
          error: 'You have already applied for this programme',
          admission: duplicate,
        });
      }

      const admissionNumber = `ADM-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

      // Build the payload — includes regular_class + instrument
      const payload = {
        student_id: student.id,
        admission_number: admissionNumber,
        student_name: studentName,
        dob: dob || null,
        gender: gender || null,
        nationality: nationality || null,
        previous_school: previousSchool || null,
        guardian_name: guardianName,
        guardian_email: guardianEmail,
        guardian_phone: guardianPhone,
        home_address: homeAddress,
        medical_notes: medicalNotes || null,
        course,
        track_name: trackName,
        academic_year: academicYear,
        status: 'pending',
        created_at: new Date().toISOString(),

        // NEW fields from the merged application form
        regular_class: regularClass,
        instrument: instrument,
      };

      // Try full insert first — if columns don't exist, retry without them
      let { data: admission, error: aErr } = await supabaseAdmin
        .from('admissions')
        .insert([payload])
        .select()
        .single();

      if (aErr) {
        // Fallback: if the new columns are missing, insert without them
        console.warn('⚠️ Full insert failed →', aErr.message);
        const minimalPayload = { ...payload };
        delete minimalPayload.regular_class;
        delete minimalPayload.instrument;

        const retry = await supabaseAdmin
          .from('admissions')
          .insert([minimalPayload])
          .select()
          .single();

        if (retry.error) {
          console.error('❌ Minimal insert also failed →', retry.error.message);
          throw retry.error;
        }
        admission = retry.data;
      }

      // Optionally log experience/comments to a notes field if you have one
      if (experience || comments) {
        try {
          const noteText = [
            experience ? `Experience: ${experience}` : null,
            comments ? `Comments: ${comments}` : null,
          ]
            .filter(Boolean)
            .join('\n\n');

          if (noteText) {
            await supabaseAdmin
              .from('admissions')
              .update({ notes: noteText, updated_at: new Date().toISOString() })
              .eq('id', admission.id);
          }
        } catch (noteErr) {
          console.warn('⚠️ Could not save notes:', noteErr.message);
        }
      }

      const { error: studentUpdateError } = await supabaseAdmin
        .from('students')
        .update({ academic_year: academicYear, updated_at: new Date().toISOString() })
        .eq('id', student.id);
      if (studentUpdateError) throw studentUpdateError;

      const { data: studentId, error: studentIdError } = await supabaseAdmin.rpc(
        'generate_student_id',
        { p_student_id: student.id }
      );
      if (studentIdError) throw studentIdError;

      res.status(201).json({
        success: true,
        message: 'Admission started successfully',
        admission,
        studentId,
      });
    } catch (error) {
      console.error('❌ startAdmission error:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to start admission',
        details: error.message,
      });
    }
  }

  // =========================================================
  // GET /api/admissions/status
  // =========================================================
  async getAdmissionStatus(req, res) {
    try {
      const userId = req.user?.id;
      const { data: sRows } = await supabaseAdmin
        .from('students')
        .select('id')
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
        .limit(1);
      const student = sRows?.[0];
      if (!student) {
        return res
          .status(404)
          .json({ success: false, error: 'Student record not found' });
      }

      const { data: admissions, error } = await supabaseAdmin
        .from('admissions')
        .select('*')
        .eq('student_id', student.id)
        .order('created_at', { ascending: false });
      if (error) throw error;

      res.json({ success: true, admissions: admissions || [] });
    } catch (error) {
      console.error('❌ getAdmissionStatus error:', error.message);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch admission status',
        details: error.message,
      });
    }
  }

  // =========================================================
  // POST /api/admissions/:admissionId/payment-submitted
  // =========================================================
  async submitPaymentConfirmation(req, res) {
    try {
      const userId = req.user?.id;
      const { admissionId } = req.params;
      const amountValue =
        req.body?.amountPaid ??
        req.body?.amount_paid ??
        req.body?.selectedAmount ??
        req.body?.selected_amount ??
        req.body?.amountToPay ??
        req.body?.amount_to_pay ??
        req.body?.amount;
      const amountPaid = Number(amountValue);
      if (
        amountValue === undefined ||
        amountValue === null ||
        amountValue === '' ||
        !Number.isFinite(amountPaid) ||
        amountPaid <= 0
      ) {
        return res.status(400).json({ success: false, error: 'amountPaid must be a positive number' });
      }
      const { data: studentRows, error: studentError } = await supabaseAdmin
        .from('students')
        .select('id')
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
        .limit(1);
      if (studentError) throw studentError;
      const student = studentRows?.[0];
      if (!student) {
        return res.status(404).json({ success: false, error: 'Student record not found' });
      }

      const { data: admission, error: admissionError } = await supabaseAdmin
        .from('admissions')
        .select('id, status')
        .eq('id', admissionId)
        .eq('student_id', student.id)
        .maybeSingle();
      if (admissionError) throw admissionError;
      if (!admission) {
        return res.status(404).json({ success: false, error: 'Admission not found' });
      }
      if (admission.status === 'approved') {
        return res.status(409).json({ success: false, error: 'Admission is already approved' });
      }

      const admissionUpdates = { status: 'payment_submitted' };
      admissionUpdates.amount_paid = amountPaid;

      const { data: updatedAdmission, error: updateError } = await supabaseAdmin
        .from('admissions')
        .update(admissionUpdates)
        .eq('id', admissionId)
        .select()
        .single();
      if (updateError) throw updateError;

      return res.json({
        success: true,
        message: 'Payment reported. Your admission is awaiting admin approval.',
        admission: updatedAdmission,
      });
    } catch (error) {
      console.error('❌ submitPaymentConfirmation error:', error.message);
      return res.status(500).json({
        success: false,
        error: 'Failed to report payment',
        details: error.message,
      });
    }
  }

  // =========================================================
  // POST /api/admissions/:admissionId/documents
  // =========================================================
  async submitDocuments(req, res) {
    try {
      const userId = req.user?.id;
      const { admissionId } = req.params;
      const { documents } = req.body;
      if (!documents) {
        return res
          .status(400)
          .json({ success: false, error: 'Documents are required' });
      }

      const { data: sRows } = await supabaseAdmin
        .from('students')
        .select('id')
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
        .limit(1);
      const student = sRows?.[0];
      if (!student) {
        return res
          .status(404)
          .json({ success: false, error: 'Student record not found' });
      }

      const { data: aRows } = await supabaseAdmin
        .from('admissions')
        .select('*')
        .eq('id', admissionId)
        .limit(1);
      const admission = aRows?.[0];
      if (!admission) {
        return res
          .status(404)
          .json({ success: false, error: 'Admission not found' });
      }
      if (admission.student_id !== student.id) {
        return res.status(403).json({ success: false, error: 'Unauthorized' });
      }
      if (!['pending', 'reviewing'].includes(admission.status)) {
        return res
          .status(400)
          .json({
            success: false,
            error: 'Cannot submit documents at this stage',
          });
      }

      const { data: updated, error } = await supabaseAdmin
        .from('admissions')
        .update({
          documents,
          status: 'reviewing',
          updated_at: new Date().toISOString(),
        })
        .eq('id', admissionId)
        .select()
        .single();
      if (error) throw error;

      res.json({
        success: true,
        message: 'Documents submitted',
        admission: updated,
      });
    } catch (error) {
      console.error('❌ submitDocuments error:', error.message);
      res.status(500).json({
        success: false,
        error: 'Failed to submit documents',
        details: error.message,
      });
    }
  }

  // =========================================================
  // GET /api/admissions/programmes
  // =========================================================
  async getProgrammes(req, res) {
    try {
      const { data, error } = await supabaseAdmin
        .from('programmes')
        .select('*')
        .eq('is_active', true)
        .order('title');
      if (error) throw error;
      res.json({ success: true, programmes: data || [] });
    } catch (error) {
      console.error('❌ getProgrammes error:', error.message);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch programmes',
        details: error.message,
      });
    }
  }

  // =========================================================
  // GET /api/admissions/programmes/:programmeId
  // =========================================================
  async getProgrammeById(req, res) {
    try {
      const { programmeId } = req.params;
      const { data, error } = await supabaseAdmin
        .from('programmes')
        .select('*')
        .eq('id', programmeId)
        .limit(1);
      if (error) throw error;
      if (!data?.[0]) {
        return res
          .status(404)
          .json({ success: false, error: 'Programme not found' });
      }
      res.json({ success: true, programme: data[0] });
    } catch (error) {
      console.error('❌ getProgrammeById error:', error.message);
      res.status(500).json({
        success: false,
        error: 'Failed to fetch programme',
        details: error.message,
      });
    }
  }
}

module.exports = new AdmissionController();