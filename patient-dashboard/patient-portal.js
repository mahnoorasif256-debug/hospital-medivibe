import {
  auth,
  db,
  doc,
  getDoc,
  setDoc,
  addDoc,
  updateDoc,
  collection,
  getDocs,
  onSnapshot,
  query,
  where
} from "../admin-dashbaord/firebase.config.js";
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { initPatientShell, showToast, avatarUrl } from "./patient-common.js";

const PKR_RATE = 278;

const STANDARD_DEPARTMENTS = [
  "Cardiology",
  "Neurology",
  "Pediatrics",
  "Orthopedics",
  "Dermatology",
  "Dentistry",
  "General Medicine",
  "Gynecology",
  "ENT (Ear, Nose, Throat)"
];

function normalizeDeptToken(raw) {
  const s = (raw || "").toLowerCase().trim();
  if (!s) return "";
  if (s === "general" || s === "general practice" || s === "general medicine" || s === "general physician" || s === "opd") return "general medicine";
  if (s === "dental" || s === "dental care" || s === "dentistry") return "dentistry";
  return s;
}

function matchesDept(specRaw, deptRaw) {
  const dept = normalizeDeptToken(deptRaw);
  if (!dept) return true;
  const spec = normalizeDeptToken(specRaw || "General Medicine");
  if (!spec) return false;
  return spec === dept || spec.includes(dept) || dept.includes(spec);
}

function getDocDeptCandidates(docItem = {}) {
  return [docItem.department, docItem.specialization, docItem.specialty, docItem._altDept]
    .map((v) => String(v || "").trim())
    .filter(Boolean);
}

function matchesDocDept(docItem, deptRaw) {
  const dept = normalizeDeptToken(deptRaw);
  if (!dept) return true;
  const candidates = getDocDeptCandidates(docItem);
  if (candidates.length === 0) return false;
  return candidates.some((c) => matchesDept(c, dept));
}

function isApprovedActiveDoctor(d = {}) {
  const approval = String(d.approvalStatus || "").toLowerCase().trim();
  const status = String(d.status || "").toLowerCase().trim();
  if (approval === "rejected" || status === "rejected") return false;
  if (approval === "pending" || status === "pending") return false;
  if (d.isApproved === false && approval !== "approved" && status !== "approved" && status !== "active") {
    return false;
  }
  if (status === "inactive") return false;
  if (d.isActive === false && approval !== "approved" && d.isApproved !== true && status !== "active" && status !== "approved") {
    return false;
  }
  return true;
}

function mergeDoctorRecords(existing, incoming, key) {
  if (!existing) {
    const p = (incoming.photoURL || incoming.avatar || incoming.profileImage || "").trim();
    return { ...incoming, id: key, ...(p ? { photoURL: p, avatar: p, profileImage: p } : {}) };
  }
  const mergedDept = (
    incoming.department ||
    existing.department ||
    incoming.specialization ||
    existing.specialization ||
    incoming.specialty ||
    existing.specialty ||
    ""
  ).trim();
  const altDept = (existing.department || existing.specialization || existing.specialty || "").trim();
  const resolvedPhoto = (
    incoming.photoURL ||
    incoming.avatar ||
    incoming.profileImage ||
    existing.photoURL ||
    existing.avatar ||
    existing.profileImage ||
    ""
  ).trim();
  const merged = {
    ...existing,
    ...incoming,
    id: key,
    ...(mergedDept ? { department: mergedDept, specialization: mergedDept, specialty: mergedDept } : {}),
    ...(altDept && normalizeDeptToken(altDept) !== normalizeDeptToken(mergedDept) ? { _altDept: altDept } : {}),
    ...(resolvedPhoto ? { photoURL: resolvedPhoto, avatar: resolvedPhoto, profileImage: resolvedPhoto } : {})
  };
  const expApproved = (x = {}) => {
    const a = String(x.approvalStatus || "").toLowerCase().trim();
    const s = String(x.status || "").toLowerCase().trim();
    return a === "approved" || x.isApproved === true || s === "approved" || s === "active";
  };
  const expRejected = (x = {}) => {
    const a = String(x.approvalStatus || "").toLowerCase().trim();
    const s = String(x.status || "").toLowerCase().trim();
    return a === "rejected" || s === "rejected";
  };
  if (expRejected(existing) || expRejected(incoming)) {
    merged.approvalStatus = "rejected";
    merged.isApproved = false;
    merged.status = "rejected";
    merged.isActive = false;
  } else if (expApproved(existing) || expApproved(incoming)) {
    merged.approvalStatus = "approved";
    merged.isApproved = true;
    merged.status = "active";
    merged.isActive = true;
  }
  return merged;
}

async function fetchDynamicDepartments(doctors = []) {
  const deptSet = new Set(STANDARD_DEPARTMENTS);
  try {
    const deptSnap = await getDocs(collection(db, "departments"));
    deptSnap.forEach((d) => {
      const name = (d.data().name || d.data().title || d.data().departmentName || "").trim();
      if (name && !Array.from(deptSet).some((x) => normalizeDeptToken(x) === normalizeDeptToken(name))) {
        deptSet.add(name);
      }
    });
  } catch (err) {
    console.warn("Could not load departments:", err);
  }
  doctors.forEach((docItem) => {
    const rawSpec = (docItem.department || docItem.specialization || docItem.specialty || "").trim();
    if (!rawSpec) return;
    const norm = normalizeDeptToken(rawSpec);
    if (!Array.from(deptSet).some((x) => normalizeDeptToken(x) === norm)) {
      const formatted = rawSpec.split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
      deptSet.add(formatted);
    }
  });
  return Array.from(deptSet);
}

function formatDrName(raw) {
  const clean = (raw || "").replace(/^dr\.?\s*/i, "").trim();
  return clean ? `Dr. ${clean}` : "Assigned Specialist";
}

function belongsToPatient(item, user, profile) {
  if (item.patientId && item.patientId === user.uid) return true;
  if (item.patientEmail && user.email && item.patientEmail.toLowerCase() === user.email.toLowerCase()) return true;
  if (profile.mrn && (item.mrn === profile.mrn || String(item.patientName || "").includes(profile.mrn))) return true;
  const candidateNames = [profile.fullName, user.displayName]
    .map((n) => (n || "").toLowerCase().trim())
    .filter((n) => n.length >= 2);
  const rawPatient = (item.patientName || item.patient || "").replace(/\s*\(#MRN-[^)]+\)/i, "").toLowerCase().trim();
  if (rawPatient && candidateNames.some((n) => rawPatient.includes(n) || n.includes(rawPatient))) return true;
  return false;
}

async function fetchApprovedDoctors() {
  try {
    const [usersSnap, docsSnap] = await Promise.all([
      getDocs(collection(db, "users")).catch(() => ({ docs: [] })),
      getDocs(collection(db, "doctors")).catch(() => ({ docs: [] }))
    ]);
    const doctorMap = new Map();
    usersSnap.docs.forEach((d) => {
      const data = { id: d.id, ...d.data() };
      if ((data.role || "").toLowerCase().trim() === "doctor") {
        const key = data.uid || d.id;
        doctorMap.set(key, mergeDoctorRecords(doctorMap.get(key), data, key));
      }
    });
    docsSnap.docs.forEach((d) => {
      const data = { id: d.id, ...d.data() };
      if ((data.role || "doctor").toLowerCase().trim() !== "doctor") return;
      const key = data.uid || d.id;
      doctorMap.set(key, mergeDoctorRecords(doctorMap.get(key), data, key));
    });
    const list = Array.from(doctorMap.values()).filter(isApprovedActiveDoctor);
    const byId = {};
    list.forEach((d) => {
      byId[d.id] = d;
    });
    return { list, byId };
  } catch (err) {
    console.error("Failed to fetch doctors:", err);
    return { list: [], byId: {} };
  }
}

function resolveDoctorName(appt, doctorsById = {}) {
  if (appt.doctorName) return formatDrName(appt.doctorName);
  if (appt.doctorId && doctorsById[appt.doctorId]) return formatDrName(doctorsById[appt.doctorId].fullName);
  if (appt.doctor && doctorsById[appt.doctor]) return formatDrName(doctorsById[appt.doctor].fullName);
  const raw = (appt.doctor || "").trim();
  // Avoid displaying raw opaque Firestore document IDs when unresolved
  if (raw && !/^[A-Za-z0-9]{18,28}$/.test(raw)) return formatDrName(raw);
  return "Assigned Specialist";
}

function getPatientApptStatusBadge(status) {
  const s = (status || "Scheduled").toLowerCase();
  if (s === "completed" || s === "checked out") {
    return `<span class="status-pill status-checked-in">Checked Out</span>`;
  }
  if (s === "cancelled" || s === "declined") {
    return `<span class="status-pill status-cancelled">Cancelled</span>`;
  }
  return `<span class="status-pill status-completed">${status || "Scheduled"}</span>`;
}

// ================= PDF HELPERS =================
function downloadPrescriptionPDF(rx) {
  const jspdfLib = window.jspdf;
  if (!jspdfLib?.jsPDF) {
    window.print();
    return;
  }
  const { jsPDF } = jspdfLib;
  const pdf = new jsPDF();
  pdf.setFillColor(12, 26, 48);
  pdf.rect(0, 0, 210, 34, "F");
  pdf.setTextColor(255, 255, 255);
  pdf.setFontSize(20);
  pdf.text("MEDIVIBE HOSPITAL", 16, 16);
  pdf.setFontSize(10);
  pdf.text("Patient Official Prescription", 16, 24);
  pdf.text(`RX: #${rx.rxId || rx.id}`, 152, 16);
  pdf.text(`Date: ${rx.date || "Recent"}`, 152, 24);

  pdf.setTextColor(15, 23, 42);
  pdf.setFontSize(11);
  pdf.text(`Doctor: ${rx.doctorName || "Medivibe Specialist"} (${rx.department || "General"})`, 16, 46);
  pdf.text(`Diagnosis: ${rx.diagnosis || "General Consultation"}`, 16, 54);
  pdf.line(16, 60, 194, 60);

  let y = 72;
  (rx.medicines || []).forEach((m, idx) => {
    pdf.setFontSize(11);
    pdf.text(`${idx + 1}. ${m.name}`, 16, y);
    pdf.setFontSize(9.5);
    pdf.setTextColor(100, 116, 139);
    pdf.text(`Dosage: ${m.dosage}  |  Duration: ${m.duration}  |  ${m.notes || ""}`, 22, y + 6);
    pdf.setTextColor(15, 23, 42);
    y += 15;
  });

  if (rx.advice) {
    y += 6;
    pdf.setFontSize(10.5);
    pdf.text("Doctor Advice:", 16, y);
    pdf.setTextColor(71, 85, 105);
    pdf.text(pdf.splitTextToSize(rx.advice, 174), 16, y + 7);
  }
  pdf.save(`${rx.rxId || rx.id || "prescription"}.pdf`);
}

function downloadInvoicePDF(inv) {
  const jspdfLib = window.jspdf;
  if (!jspdfLib?.jsPDF) {
    window.print();
    return;
  }
  const { jsPDF } = jspdfLib;
  const pdf = new jsPDF();
  pdf.setFillColor(2, 132, 199);
  pdf.rect(0, 0, 210, 34, "F");
  pdf.setTextColor(255, 255, 255);
  pdf.setFontSize(20);
  pdf.text("MEDIVIBE HOSPITAL", 16, 16);
  pdf.setFontSize(10);
  pdf.text("Patient Billing Invoice", 16, 24);
  pdf.text(`Invoice: ${inv.txnId || "INV-0012"}`, 150, 16);
  pdf.text(`Status: ${inv.status || "Pending"}`, 150, 24);

  pdf.setTextColor(15, 23, 42);
  pdf.setFontSize(11);
  pdf.text(`Patient: ${inv.patient || "Patient"}`, 16, 48);
  pdf.text(`Service: ${inv.service || "Consultation"}`, 16, 56);
  pdf.text(`Created: ${inv.created || "N/A"}  |  Due: ${inv.due || "N/A"}`, 16, 64);

  const amt = Number(inv.amount) || 0;
  pdf.setFontSize(13);
  pdf.text(`Total Amount: $${amt.toLocaleString()} (PKR ${(amt * PKR_RATE).toLocaleString()})`, 16, 84);
  pdf.save(`${inv.txnId || "invoice"}.pdf`);
}

// ================= SHARED BOOKING MODAL LOADER =================
async function wireBookingModal(user, profile, doctorsPromise) {
  const modalEl = document.getElementById("patientBookModal");
  const deptSel = document.getElementById("patBookDept");
  const docSel = document.getElementById("patBookDoctor");
  const dateInput = document.getElementById("patBookDate");
  const form = document.getElementById("patientBookForm");

  if (!modalEl || !form) {
    window.openPatientBookModal = (preDept = "", preDocId = "") => {
      const qs = new URLSearchParams({ book: "1" });
      if (preDept) qs.set("dept", preDept);
      if (preDocId) qs.set("doc", preDocId);
      window.location.href = `./appointments.html?${qs.toString()}`;
    };
    return;
  }

  if (dateInput) dateInput.min = new Date().toISOString().split("T")[0];

  const { list: doctors } = await doctorsPromise;
  const dynamicDepts = await fetchDynamicDepartments(doctors);

  if (deptSel) {
    const prevDept = deptSel.value;
    deptSel.innerHTML =
      `<option value="" selected disabled>Select Department</option>` +
      dynamicDepts.map((name) => `<option value="${name}">${name}</option>`).join("");
    if (prevDept && dynamicDepts.some((d) => normalizeDeptToken(d) === normalizeDeptToken(prevDept))) {
      const match = dynamicDepts.find((d) => normalizeDeptToken(d) === normalizeDeptToken(prevDept));
      if (match) deptSel.value = match;
    }
  }

  function refreshDoctorOptions(dept) {
    if (!docSel) return;
    if (!dept) {
      docSel.innerHTML = `<option value="" disabled selected>Select Department First</option>`;
      return;
    }
    const filtered = doctors.filter((d) => matchesDocDept(d, dept));
    if (filtered.length === 0) {
      docSel.innerHTML = `<option value="" disabled selected>No doctors available</option>`;
      return;
    }
    docSel.innerHTML =
      `<option value="" disabled selected>Select Doctor</option>` +
      filtered
        .map((d) => {
          const drName = formatDrName(d.fullName);
          const specLabel = (d.department || d.specialization || d.specialty || "General Medicine").trim();
          return `<option value="${d.id}" data-name="${drName}">${drName} (${specLabel})</option>`;
        })
        .join("");
  }

  refreshDoctorOptions("");
  deptSel?.addEventListener("change", () => refreshDoctorOptions(deptSel.value));

  modalEl.addEventListener("hidden.bs.modal", () => {
    form.reset();
    if (deptSel) deptSel.value = "";
    refreshDoctorOptions("");
  });

  window.openPatientBookModal = (preDept = "", preDocId = "") => {
    if (deptSel && preDept) {
      const matchOpt = Array.from(deptSel.options).find((o) => o.value && matchesDept(preDept, o.value));
      if (matchOpt) {
        deptSel.value = matchOpt.value;
        refreshDoctorOptions(matchOpt.value);
      } else {
        deptSel.value = "";
        refreshDoctorOptions("");
      }
    } else if (deptSel) {
      deptSel.value = "";
      refreshDoctorOptions("");
    }
    if (docSel && preDocId) {
      const hasOption = Array.from(docSel.options).some((o) => o.value === preDocId);
      if (hasOption) docSel.value = preDocId;
    }
    window.bootstrap?.Modal.getOrCreateInstance(modalEl).show();
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const department = deptSel?.value || "";
    const docId = docSel?.value || "";
    const selectedOpt = docSel?.options[docSel.selectedIndex];
    const doctorName = selectedOpt?.getAttribute("data-name") || selectedOpt?.textContent || "Dr. Specialist";
    const date = dateInput?.value || "";
    const timeSlot = document.getElementById("patBookSlot")?.value || "10:30 AM";
    const mode = document.getElementById("patBookMode")?.value || "In-Person Visit";
    const reason = document.getElementById("patBookSymptoms")?.value.trim() || "General Consultation";

    if (!department) {
      showToast("Please select a department first.", "error");
      return;
    }
    const matchingDoctors = doctors.filter((d) => matchesDocDept(d, department));
    if (matchingDoctors.length === 0) {
      showToast("No doctors available for this department. Please choose another department.", "error");
      return;
    }
    if (!docId || !matchingDoctors.some((d) => d.id === docId)) {
      showToast("Please select an available doctor for this department.", "error");
      return;
    }
    if (!date) {
      showToast("Please select a preferred date.", "error");
      return;
    }

    try {
      const apptCode = `APT-${Math.floor(1000 + Math.random() * 9000)}`;
      const patientFullName = profile.fullName || user.displayName || user.email;
      const nowIso = new Date().toISOString();
      await addDoc(collection(db, "appointments"), {
        appointmentId: apptCode,
        patientId: user.uid,
        patientName: patientFullName,
        patientEmail: user.email,
        department,
        doctor: docId,
        doctorId: docId,
        doctorName,
        date,
        time: timeSlot,
        timeSlot,
        mode,
        fee: mode.includes("Online") ? 1200 : 1500,
        reason,
        status: "Scheduled",
        createdAt: nowIso
      });

      await addDoc(collection(db, "invoices"), {
        txnId: `INV-${Math.floor(1000 + Math.random() * 9000)}`,
        patientId: user.uid,
        patient: patientFullName,
        doctorId: docId,
        doctorName,
        mrn: profile.mrn || "MRN-PATIENT",
        service: mode.includes("Online") ? "Online Telehealth" : "Consultation Fee",
        amount: mode.includes("Online") ? 45 : 55,
        status: "Unpaid",
        created: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
        due: date,
        createdAt: nowIso
      });

      await Promise.all([
        addDoc(collection(db, "notifications"), {
          title: "New Appointment Booked",
          message: `${patientFullName} booked #${apptCode} with ${doctorName} on ${date} (${timeSlot}).`,
          type: "appointment",
          targetRole: "DOCTOR",
          doctorId: docId,
          doctorName,
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: "New Patient Appointment",
          message: `${patientFullName} booked #${apptCode} (${department}) with ${doctorName} on ${date}.`,
          type: "appointment",
          targetRole: "ADMIN",
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: "Appointment Confirmed",
          message: `Your appointment #${apptCode} with ${doctorName} is scheduled for ${date} at ${timeSlot}.`,
          type: "appointment",
          targetRole: "PATIENT",
          patientId: user.uid,
          patientEmail: user.email || "",
          patientName: patientFullName,
          read: false,
          createdAt: nowIso
        })
      ]);

      form.reset();
      window.bootstrap?.Modal.getInstance(modalEl)?.hide();
      showToast(`Appointment #${apptCode} booked!`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

// ================= PAGE 1: PATIENT OVERVIEW =================
async function initPatientOverviewPage(user, profile, doctorsPromise) {
  if (!document.getElementById("patientOverviewPage")) return;

  const { list: approvedDocs, byId: doctorsById } = await doctorsPromise;
  const activityState = { appts: [], vitals: [], rx: [] };

  function renderTimeline() {
    const timelineEl = document.getElementById("patActivityTimeline");
    if (!timelineEl) return;

    const entries = [];
    activityState.appts.slice(0, 2).forEach((a) => {
      const dr = resolveDoctorName(a, doctorsById);
      entries.push({
        color: "#0284c7",
        title: `Appointment ${a.status || "Scheduled"} with ${dr}`,
        meta: `${a.department || "General"} · ${a.date || "Recent"}`
      });
    });
    if (activityState.vitals[0]) {
      const v = activityState.vitals[0];
      entries.push({
        color: "#16a34a",
        title: `Vitals Logged (${v.bloodPressure || "—"} mmHg · ${v.heartRate || "—"} bpm)`,
        meta: `Vitals Tracker · ${new Date(v.recordedAt || Date.now()).toLocaleDateString()}`
      });
    }
    if (activityState.rx[0]) {
      const r = activityState.rx[0];
      entries.push({
        color: "#7c3aed",
        title: `Prescription #${r.rxId || r.id} Issued`,
        meta: `${r.doctorName || "Doctor"} · ${r.date || "Recent"}`
      });
    }

    if (entries.length === 0) {
      timelineEl.innerHTML = `<p class="text-muted small mb-0">No recent activity yet.</p>`;
      return;
    }

    timelineEl.innerHTML = entries
      .slice(0, 4)
      .map(
        (e) => `
        <div class="timeline-entry">
          <span class="timeline-dot" style="background:${e.color};box-shadow:0 0 0 2px ${e.color};"></span>
          <div class="fw-semibold small">${e.title}</div>
          <small class="text-muted">${e.meta}</small>
        </div>`
      )
      .join("");
  }

  // Live Appointments
  onSnapshot(collection(db, "appointments"), (snap) => {
    const mine = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((a) => belongsToPatient(a, user, profile))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    activityState.appts = mine;
    renderTimeline();

    const kpiTotal = document.getElementById("patKpiTotalAppts");
    const kpiOnline = document.getElementById("patKpiOnlineConsults");
    if (kpiTotal) kpiTotal.textContent = `${mine.length} Scheduled`;
    if (kpiOnline) {
      const onlineCnt = mine.filter((a) => (a.mode || "").toLowerCase().includes("online")).length;
      kpiOnline.textContent = `${onlineCnt} Sessions`;
    }

    const tbody = document.getElementById("patRecentApptsBody");
    if (tbody) {
      if (mine.length === 0) {
        tbody.innerHTML = `<tr data-keep-visible="true"><td colspan="6" class="text-center text-muted py-4">No appointments booked yet. Click "+ Book Appointment" to schedule one!</td></tr>`;
      } else {
        tbody.innerHTML = mine
          .slice(0, 6)
          .map((a) => {
            const drName = resolveDoctorName(a, doctorsById);
            const isClosed = ["cancelled", "completed"].includes((a.status || "").toLowerCase());
            return `
              <tr>
                <td>
                  <div class="mv-person">
                    <img src="${avatarUrl(drName, "e0e7ff", "4338ca")}" alt="">
                    <div>
                      <span class="name">${drName}</span>
                      <span class="sub">${a.department || "General"}</span>
                    </div>
                  </div>
                </td>
                <td>${a.date || "N/A"}<div class="text-muted small">${a.timeSlot || a.time || ""}</div></td>
                <td>Rs. ${(a.fee || 1500).toLocaleString()}</td>
                <td><span class="badge bg-info-subtle text-info rounded-pill px-2 py-1">${a.mode || "In-Person Visit"}</span></td>
                <td>${getPatientApptStatusBadge(a.status)}</td>
                <td class="text-end">
                  <div class="dropdown">
                    <button class="btn btn-sm btn-light rounded-circle" data-bs-toggle="dropdown"><i class="fa-solid fa-ellipsis-vertical"></i></button>
                    <ul class="dropdown-menu dropdown-menu-end shadow-sm border-0">
                      <li><a class="dropdown-item pat-view-appt" href="#" data-id="${a.id}"><i class="fa-regular fa-eye me-2 text-primary"></i>View Details</a></li>
                      ${!isClosed ? `<li><a class="dropdown-item" href="./appointments.html?reschedule=${encodeURIComponent(a.id)}"><i class="fa-regular fa-calendar me-2 text-info"></i>Reschedule</a></li>` : ""}
                      ${!isClosed ? `<li><a class="dropdown-item text-danger pat-cancel-appt" href="#" data-id="${a.id}"><i class="fa-solid fa-ban me-2"></i>Cancel Appointment</a></li>` : ""}
                    </ul>
                  </div>
                </td>
              </tr>`;
          })
          .join("");

        tbody.querySelectorAll(".pat-view-appt").forEach((el) => {
          el.addEventListener("click", (e) => {
            e.preventDefault();
            const appt = mine.find((x) => x.id === el.dataset.id);
            if (!appt) return;
            const drName = resolveDoctorName(appt, doctorsById);
            const body = document.getElementById("patApptDrawerBody");
            if (body) {
              body.innerHTML = `
                <div class="text-center mb-4">
                  <img src="${avatarUrl(drName, "e0e7ff", "4338ca")}" class="rounded-circle mb-2" width="74" height="74">
                  <h5 class="fw-bold mb-1">${drName}</h5>
                  <span class="badge bg-primary-subtle text-primary">${appt.department || "General"}</span>
                </div>
                <div class="list-group list-group-flush small">
                  <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Appointment ID</span><strong>${appt.appointmentId || appt.id.slice(0, 8)}</strong></div>
                  <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Date &amp; Slot</span><strong>${appt.date || "N/A"} · ${appt.timeSlot || appt.time || ""}</strong></div>
                  <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Mode</span><strong>${appt.mode || "In-Person Visit"}</strong></div>
                  <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Consultation Fee</span><strong>Rs. ${(appt.fee || 1500).toLocaleString()}</strong></div>
                  <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Status</span>${getPatientApptStatusBadge(appt.status)}</div>
                  <div class="list-group-item"><span class="text-muted d-block mb-1">Symptoms / Reason</span><strong>${appt.reason || "Routine Checkup"}</strong></div>
                </div>`;
            }
            window.bootstrap?.Offcanvas.getOrCreateInstance(document.getElementById("patApptDrawer"))?.show();
          });
        });

        tbody.querySelectorAll(".pat-cancel-appt").forEach((el) => {
          el.addEventListener("click", async (e) => {
            e.preventDefault();
            const appt = mine.find((x) => x.id === el.dataset.id);
            await updateDoc(doc(db, "appointments", el.dataset.id), { status: "Cancelled" });
            const patName = profile.fullName || user.displayName || user.email;
            const drName = appt ? resolveDoctorName(appt, doctorsById) : "Doctor";
            const nowIso = new Date().toISOString();
            await Promise.all([
              addDoc(collection(db, "notifications"), {
                title: "Appointment Cancelled by Patient",
                message: `${patName} cancelled appointment ${appt?.appointmentId || ""} (${appt?.date || ""}).`,
                type: "appointment",
                targetRole: "DOCTOR",
                doctorId: appt?.doctorId || appt?.doctor || "",
                doctorName: drName,
                read: false,
                createdAt: nowIso
              }),
              addDoc(collection(db, "notifications"), {
                title: "Appointment Cancelled by Patient",
                message: `${patName} cancelled appointment with ${drName} (${appt?.date || ""}).`,
                type: "appointment",
                targetRole: "ADMIN",
                read: false,
                createdAt: nowIso
              })
            ]);
            showToast("Appointment cancelled.");
          });
        });
      }
    }
  });

  // Live Vitals Summary KPIs
  onSnapshot(collection(db, "vitals"), (snap) => {
    const mine = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((v) => v.patientId === user.uid || belongsToPatient(v, user, profile))
      .sort((a, b) => new Date(b.recordedAt || 0) - new Date(a.recordedAt || 0));

    activityState.vitals = mine;
    renderTimeline();

    const bpEl = document.getElementById("patKpiBp");
    const hrEl = document.getElementById("patKpiHr");
    const bpBadge = document.getElementById("patKpiBpBadge");
    const hrBadge = document.getElementById("patKpiHrBadge");

    if (mine.length === 0) {
      if (bpEl) bpEl.textContent = "—";
      if (hrEl) hrEl.textContent = "—";
      if (bpBadge) {
        bpBadge.className = "badge bg-secondary-subtle text-secondary rounded-pill px-2 py-1";
        bpBadge.textContent = "No Data";
      }
      if (hrBadge) {
        hrBadge.className = "badge bg-secondary-subtle text-secondary rounded-pill px-2 py-1";
        hrBadge.textContent = "No Data";
      }
      return;
    }

    const latest = mine[0];
    if (bpEl) bpEl.textContent = latest.bloodPressure ? `${latest.bloodPressure} mmHg` : "—";
    if (hrEl) hrEl.textContent = latest.heartRate ? `${latest.heartRate} bpm` : "—";
    if (bpBadge && latest.bloodPressure) {
      const sys = Number(String(latest.bloodPressure).split("/")[0]) || 0;
      const isHigh = sys >= 135;
      bpBadge.className = `badge ${isHigh ? "bg-warning-subtle text-warning" : "bg-success-subtle text-success"} rounded-pill px-2 py-1`;
      bpBadge.textContent = isHigh ? "Elevated" : "Normal";
    }
    if (hrBadge && latest.heartRate) {
      const hr = Number(latest.heartRate) || 0;
      const isOk = hr >= 55 && hr <= 100;
      hrBadge.className = `badge ${isOk ? "bg-success-subtle text-success" : "bg-warning-subtle text-warning"} rounded-pill px-2 py-1`;
      hrBadge.textContent = isOk ? "Healthy" : "Monitor";
    }
  });

  // My Doctors Widget
  const myDocsContainer = document.getElementById("patMyDoctorsList");
  if (myDocsContainer) {
    const docs = approvedDocs.slice(0, 3);
    if (docs.length === 0) {
      myDocsContainer.innerHTML = `<p class="text-muted small mb-0">No approved doctors available yet.</p>`;
    } else {
      myDocsContainer.innerHTML = docs
        .map((d) => {
          const drName = formatDrName(d.fullName);
          const expTag = d.experience ? ` · ${d.experience}+ Yrs Exp` : "";
          return `
            <div class="d-flex align-items-center justify-content-between p-3 bg-light rounded-4 mb-2">
              <div class="d-flex align-items-center gap-3">
                <img src="${d.photoURL || d.avatar || d.profileImage || avatarUrl(d.fullName, "e0e7ff", "4338ca")}" class="rounded-circle" width="46" height="46" style="object-fit:cover;">
                <div>
                  <h6 class="fw-bold mb-0" style="font-size:14px;">${drName}</h6>
                  <small class="text-muted">${d.specialization || d.department || "Specialist"}${expTag}</small>
                </div>
              </div>
              <div class="d-flex gap-2">
                <button type="button" class="btn btn-sm btn-primary rounded-pill px-3 quick-book-doc-btn" data-id="${d.id}" data-dept="${d.specialization || d.department || ""}">Book</button>
                <button type="button" class="btn btn-sm btn-outline-primary rounded-pill quick-msg-doc-btn" data-name="${drName}" data-id="${d.id}"><i class="fa-regular fa-comment-dots"></i></button>
              </div>
            </div>`;
        })
        .join("");

      myDocsContainer.querySelectorAll(".quick-book-doc-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          window.openPatientBookModal?.(btn.dataset.dept, btn.dataset.id);
        });
      });

      myDocsContainer.querySelectorAll(".quick-msg-doc-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const title = document.getElementById("msgDocModalName");
          if (title) title.textContent = btn.dataset.name;
          const modal = document.getElementById("quickMsgModal");
          if (modal) modal.dataset.doctorId = btn.dataset.id || "";
          window.bootstrap?.Modal.getOrCreateInstance(modal)?.show();
        });
      });
    }
  }

  document.getElementById("quickMsgForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const docName = document.getElementById("msgDocModalName")?.textContent || "Doctor";
    const docId = document.getElementById("quickMsgModal")?.dataset.doctorId || "";
    const text = document.getElementById("quickMsgInput")?.value.trim();
    if (!text) return;
    const patName = profile.fullName || user.displayName || "Patient";
    const nowIso = new Date().toISOString();
    await Promise.all([
      addDoc(collection(db, "notifications"), {
        title: `Message from ${patName}`,
        message: `To ${docName}: ${text}`,
        type: "message",
        targetRole: "DOCTOR",
        doctorId: docId || "",
        doctorName: docName,
        patientId: user.uid,
        patientName: patName,
        read: false,
        createdAt: nowIso
      }),
      addDoc(collection(db, "notifications"), {
        title: `Patient Message (${patName})`,
        message: `To ${docName}: ${text}`,
        type: "message",
        targetRole: "ADMIN",
        read: false,
        createdAt: nowIso
      })
    ]);
    e.target.reset();
    window.bootstrap?.Modal.getInstance(document.getElementById("quickMsgModal"))?.hide();
    showToast(`Message sent to ${docName}!`);
  });

  // Active Prescriptions Widget (Real Firestore only)
  onSnapshot(collection(db, "prescriptions"), (snap) => {
    const container = document.getElementById("patActiveRxList");
    if (!container) return;
    const dbRx = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => belongsToPatient(r, user, profile))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    activityState.rx = dbRx;
    renderTimeline();

    if (dbRx.length === 0) {
      container.innerHTML = `<p class="text-muted small mb-0">No prescriptions issued yet.</p>`;
      return;
    }

    container.innerHTML = dbRx
      .slice(0, 3)
      .map((rx) => {
        const firstMed = (rx.medicines && rx.medicines[0]) || { name: "Medication", dosage: "" };
        return `
          <a href="./patient-prescription-details.html?id=${encodeURIComponent(rx.id)}" class="d-flex justify-content-between align-items-center p-3 bg-light rounded-4 mb-2 text-decoration-none text-dark">
            <div>
              <div class="fw-bold" style="font-size:13.5px;">${firstMed.name}${firstMed.dosage ? ` — <span class="text-primary">${firstMed.dosage}</span>` : ""}</div>
              <small class="text-muted">${rx.doctorName || "Doctor"} · ${rx.department || "General"}</small>
            </div>
            <span class="badge bg-primary-subtle text-primary rounded-pill">View</span>
          </a>`;
      })
      .join("");
  });
}

// ================= PAGE 2: PATIENT APPOINTMENTS =================
async function initPatientAppointmentsPage(user, profile, doctorsPromise) {
  if (!document.getElementById("patientAppointmentsPage")) return;

  const { list: approvedDocs, byId: doctorsById } = await doctorsPromise;
  let myAppts = [];
  let pendingReschedOpened = false;
  const params = new URLSearchParams(window.location.search);
  const reschedParamId = params.get("reschedule");

  const tbody = document.getElementById("patApptsTableBody");
  const filterDoc = document.getElementById("patFilterDoctor");
  const filterDept = document.getElementById("patFilterDept");
  const filterDate = document.getElementById("patFilterDate");

  if (filterDept) {
    const depts = await fetchDynamicDepartments(approvedDocs);
    filterDept.innerHTML = `<option value="">All Departments</option>` +
      depts.map((d) => `<option value="${d}">${d}</option>`).join("");
  }

  function render() {
    if (!tbody) return;
    const dVal = (filterDoc?.value || "").toLowerCase();
    const depVal = filterDept?.value || "";
    const dtVal = filterDate?.value || "";

    const filtered = myAppts.filter((a) => {
      const drName = resolveDoctorName(a, doctorsById);
      const mDoc = !dVal || drName.toLowerCase().includes(dVal);
      const mDep = !depVal || matchesDept(a.department, depVal);
      const mDt = !dtVal || a.date === dtVal;
      return mDoc && mDep && mDt;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr data-keep-visible="true"><td colspan="7" class="text-center text-muted py-5">No appointments match your filter.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((a) => {
        const drName = resolveDoctorName(a, doctorsById);
        return `
          <tr>
            <td class="fw-bold text-primary">${a.appointmentId || "#" + a.id.slice(0, 6)}</td>
            <td>
              <div class="mv-person">
                <img src="${avatarUrl(drName, "e0e7ff", "4338ca")}" alt="">
                <div><span class="name">${drName}</span><span class="sub">${a.department || "General"}</span></div>
              </div>
            </td>
            <td>${a.date || "N/A"}<div class="small text-muted">${a.timeSlot || a.time || ""}</div></td>
            <td><span class="badge bg-info-subtle text-info rounded-pill">${a.mode || "In-Person"}</span></td>
            <td>${getPatientApptStatusBadge(a.status)}</td>
            <td class="text-end">
              ${
                (a.status || "").toLowerCase() !== "cancelled" && (a.status || "").toLowerCase() !== "completed"
                  ? `<button class="btn btn-sm btn-outline-primary rounded-pill me-1 pat-resched-btn" data-id="${a.id}" data-date="${a.date || ""}" data-slot="${a.timeSlot || ""}">Reschedule</button>
                     <button class="btn btn-sm btn-outline-danger rounded-pill pat-cancel-row-btn" data-id="${a.id}">Cancel</button>`
                  : `<span class="text-muted small">Closed</span>`
              }
            </td>
          </tr>`;
      })
      .join("");

    tbody.querySelectorAll(".pat-cancel-row-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const appt = myAppts.find((x) => x.id === btn.dataset.id);
        await updateDoc(doc(db, "appointments", btn.dataset.id), { status: "Cancelled" });
        const patName = profile.fullName || user.displayName || user.email;
        const drName = appt ? resolveDoctorName(appt, doctorsById) : "Doctor";
        const nowIso = new Date().toISOString();
        await Promise.all([
          addDoc(collection(db, "notifications"), {
            title: "Appointment Cancelled by Patient",
            message: `${patName} cancelled appointment ${appt?.appointmentId || ""} (${appt?.date || ""}).`,
            type: "appointment",
            targetRole: "DOCTOR",
            doctorId: appt?.doctorId || appt?.doctor || "",
            doctorName: drName,
            read: false,
            createdAt: nowIso
          }),
          addDoc(collection(db, "notifications"), {
            title: "Appointment Cancelled by Patient",
            message: `${patName} cancelled appointment with ${drName} (${appt?.date || ""}).`,
            type: "appointment",
            targetRole: "ADMIN",
            read: false,
            createdAt: nowIso
          })
        ]);
        showToast("Appointment cancelled.");
      });
    });

    tbody.querySelectorAll(".pat-resched-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.getElementById("reschedApptId").value = btn.dataset.id;
        document.getElementById("reschedNewDate").value = btn.dataset.date;
        window.bootstrap?.Modal.getOrCreateInstance(document.getElementById("rescheduleModal"))?.show();
      });
    });
  }

  onSnapshot(collection(db, "appointments"), (snap) => {
    myAppts = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((a) => belongsToPatient(a, user, profile))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    if (filterDoc) {
      const names = [...new Set(myAppts.map((a) => resolveDoctorName(a, doctorsById)).filter(Boolean))];
      filterDoc.innerHTML = `<option value="">All Doctors</option>` + names.map((n) => `<option value="${n}">${n}</option>`).join("");
    }
    render();

    if (reschedParamId && !pendingReschedOpened) {
      const target = myAppts.find((x) => x.id === reschedParamId);
      if (target) {
        pendingReschedOpened = true;
        document.getElementById("reschedApptId").value = target.id;
        document.getElementById("reschedNewDate").value = target.date || "";
        window.bootstrap?.Modal.getOrCreateInstance(document.getElementById("rescheduleModal"))?.show();
      }
    }
  });

  [filterDoc, filterDept, filterDate].forEach((el) => el?.addEventListener("input", render));

  document.getElementById("rescheduleForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("reschedApptId").value;
    const newDate = document.getElementById("reschedNewDate").value;
    const newSlot = document.getElementById("reschedNewSlot").value;
    const appt = myAppts.find((x) => x.id === id);
    await updateDoc(doc(db, "appointments", id), { date: newDate, timeSlot: newSlot, time: newSlot, status: "Scheduled" });
    const patName = profile.fullName || user.displayName || user.email;
    const drName = appt ? resolveDoctorName(appt, doctorsById) : "Doctor";
    const nowIso = new Date().toISOString();
    await Promise.all([
      addDoc(collection(db, "notifications"), {
        title: "Appointment Rescheduled",
        message: `${patName} rescheduled ${appt?.appointmentId || "appointment"} to ${newDate} at ${newSlot}.`,
        type: "appointment",
        targetRole: "DOCTOR",
        doctorId: appt?.doctorId || appt?.doctor || "",
        doctorName: drName,
        read: false,
        createdAt: nowIso
      }),
      addDoc(collection(db, "notifications"), {
        title: "Appointment Rescheduled",
        message: `${patName} rescheduled appointment with ${drName} to ${newDate} (${newSlot}).`,
        type: "appointment",
        targetRole: "ADMIN",
        read: false,
        createdAt: nowIso
      })
    ]);
    window.bootstrap?.Modal.getInstance(document.getElementById("rescheduleModal"))?.hide();
    showToast("Appointment rescheduled!");
  });

  if (params.get("book") === "1") {
    setTimeout(() => window.openPatientBookModal?.(params.get("dept") || "", params.get("doc") || ""), 150);
  }
}

// ================= PAGE 3: DOCTORS DIRECTORY =================
async function initPatientDoctorsPage(doctorsPromise) {
  if (!document.getElementById("patientDoctorsPage")) return;

  const grid = document.getElementById("patDoctorsGrid");
  const searchEl = document.getElementById("patDocSearch");
  const specEl = document.getElementById("patDocSpecFilter");
  const { list: docs } = await doctorsPromise;

  if (specEl) {
    const depts = await fetchDynamicDepartments(docs);
    specEl.innerHTML = `<option value="">All Specialties</option>` +
      depts.map((d) => `<option value="${d}">${d}</option>`).join("");
  }

  function render() {
    if (!grid) return;
    const term = (searchEl?.value || "").toLowerCase().trim();
    const spec = (specEl?.value || "").trim();
    const filtered = docs.filter((d) => {
      const dSpec = d.department || d.specialization || d.specialty || "General Medicine";
      const mText = !term || `${d.fullName} ${dSpec} ${d.qualifications || ""}`.toLowerCase().includes(term);
      const mSpec = !spec || matchesDocDept(d, spec);
      return mText && mSpec;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="col-12 text-center text-muted py-5">No approved doctors found matching your search.</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((d) => {
        const drName = formatDrName(d.fullName);
        const specLabel = d.specialization || d.department || "General Medicine";
        const credParts = [d.qualifications, d.experience ? `${d.experience}+ Yrs Exp` : ""].filter(Boolean).join(" · ");
        return `
          <div class="col-xl-3 col-lg-4 col-md-6 searchable-card">
            <div class="pat-doctor-card p-4 h-100 d-flex flex-column text-center">
              <img src="${d.photoURL || d.avatar || d.profileImage || avatarUrl(d.fullName, "e0e7ff", "4338ca")}" class="rounded-circle mx-auto shadow-sm mb-3" width="84" height="84" style="object-fit:cover;">
              <h6 class="fw-bold mb-1">${drName}</h6>
              <span class="badge bg-primary-subtle text-primary rounded-pill mx-auto mb-2">${specLabel}</span>
              ${credParts ? `<p class="small text-muted mb-2">${credParts}</p>` : ""}
              <p class="small text-muted mb-3"><i class="fa-solid fa-phone me-1"></i>${d.phone || "Not provided"}</p>
              <div class="d-flex gap-2 mt-auto">
                <button class="mv-btn-gradient flex-fill book-this-doc-btn" style="padding:8px 12px;font-size:12px;" data-id="${d.id}" data-dept="${specLabel}">Book Now</button>
                <button class="btn btn-outline-primary rounded-pill btn-sm view-this-doc-btn" data-id="${d.id}">Profile</button>
              </div>
            </div>
          </div>`;
      })
      .join("");

    grid.querySelectorAll(".book-this-doc-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        window.openPatientBookModal?.(btn.dataset.dept, btn.dataset.id);
      });
    });

    grid.querySelectorAll(".view-this-doc-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const d = docs.find((x) => x.id === btn.dataset.id);
        if (!d) return;
        const drName = formatDrName(d.fullName);
        const body = document.getElementById("docProfileViewBody");
        if (body) {
          body.innerHTML = `
            <div class="text-center mb-3">
              <img src="${d.photoURL || d.avatar || d.profileImage || avatarUrl(d.fullName, "e0e7ff", "4338ca")}" class="rounded-circle mb-2" width="82" height="82" style="object-fit:cover;">
              <h5 class="fw-bold mb-0">${drName}</h5>
              <span class="badge bg-primary-subtle text-primary">${d.specialization || d.department || "Specialist"}</span>
            </div>
            <p class="small text-muted text-center">${d.bio || "No bio provided yet."}</p>
            <div class="list-group list-group-flush small">
              <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Qualifications</span><strong>${d.qualifications || "—"}</strong></div>
              <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Experience</span><strong>${d.experience ? `${d.experience}+ Years` : "—"}</strong></div>
              <div class="list-group-item d-flex justify-content-between"><span class="text-muted">OPD Room</span><strong>${d.room || "—"}</strong></div>
              <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Working Hours</span><strong>${d.workingHours || "—"}</strong></div>
            </div>`;
        }
        window.bootstrap?.Modal.getOrCreateInstance(document.getElementById("docProfileViewModal"))?.show();
      });
    });
  }

  render();
  [searchEl, specEl].forEach((el) => el?.addEventListener("input", render));
}

// ================= PAGE 4 & 5: PRESCRIPTIONS LIST + DYNAMIC DETAILS =================
function initPatientPrescriptionsPage(user, profile) {
  if (!document.getElementById("patientPrescriptionsPage")) return;

  let rxList = [];
  const tbody = document.getElementById("patRxTableBody");
  const searchEl = document.getElementById("patRxSearch");
  const dateEl = document.getElementById("patRxDateFilter");

  function render() {
    if (!tbody) return;
    const term = (searchEl?.value || "").toLowerCase().trim();
    const dVal = dateEl?.value || "";

    const filtered = rxList.filter((rx) => {
      const mText = !term || `${rx.rxId} ${rx.doctorName} ${rx.department} ${rx.diagnosis}`.toLowerCase().includes(term);
      const mDate = !dVal || (rx.createdAt && rx.createdAt.startsWith(dVal));
      return mText && mDate;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr data-keep-visible="true"><td colspan="6" class="text-center text-muted py-4">No prescriptions issued yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((rx) => `
      <tr style="cursor:pointer;" onclick="window.location.href='./patient-prescription-details.html?id=${encodeURIComponent(rx.id)}'">
        <td class="fw-bold text-primary">#${rx.rxId || rx.id}</td>
        <td>
          <div class="mv-person">
            <img src="${avatarUrl(rx.doctorName, "e0e7ff", "4338ca")}" alt="">
            <div><span class="name">${rx.doctorName || "Doctor"}</span><span class="sub">${rx.department || "General"}</span></div>
          </div>
        </td>
        <td><span class="dept-tag">${rx.department || "OPD"}</span></td>
        <td class="small text-muted">${rx.date || "Recent"}</td>
        <td class="small">${rx.diagnosis || "Consultation"}</td>
        <td class="text-end" onclick="event.stopPropagation();">
          <a href="./patient-prescription-details.html?id=${encodeURIComponent(rx.id)}" class="btn btn-sm btn-outline-primary rounded-pill me-1"><i class="fa-regular fa-eye me-1"></i>View</a>
          <div class="dropdown d-inline-block">
            <button class="btn btn-sm btn-light rounded-circle" data-bs-toggle="dropdown"><i class="fa-solid fa-ellipsis-vertical"></i></button>
            <ul class="dropdown-menu dropdown-menu-end shadow-sm border-0">
              <li><a class="dropdown-item" href="./patient-prescription-details.html?id=${encodeURIComponent(rx.id)}"><i class="fa-regular fa-eye me-2 text-primary"></i>View Details</a></li>
              <li><a class="dropdown-item pat-rx-pdf-btn" href="#" data-id="${rx.id}"><i class="fa-solid fa-download me-2 text-success"></i>Quick Download PDF</a></li>
            </ul>
          </div>
        </td>
      </tr>
    `).join("");

    tbody.querySelectorAll(".pat-rx-pdf-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        const rx = rxList.find((x) => x.id === btn.dataset.id);
        if (rx) downloadPrescriptionPDF(rx);
      });
    });
  }

  onSnapshot(collection(db, "prescriptions"), (snap) => {
    rxList = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => belongsToPatient(r, user, profile))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    render();
  });

  [searchEl, dateEl].forEach((el) => el?.addEventListener("input", render));
}

async function initPrescriptionDetailsPage(user, profile) {
  if (!document.getElementById("patientPrescriptionDetailsPage")) return;

  const rxIdParam = new URLSearchParams(window.location.search).get("id");
  let rx = null;

  if (rxIdParam) {
    try {
      const snap = await getDoc(doc(db, "prescriptions", rxIdParam));
      if (snap.exists()) rx = { id: snap.id, ...snap.data() };
      if (!rx) {
        const allSnap = await getDocs(collection(db, "prescriptions"));
        const match = allSnap.docs.find((d) => d.id === rxIdParam || d.data().rxId === rxIdParam);
        if (match) rx = { id: match.id, ...match.data() };
      }
    } catch (_) {}
  }

  const medsBody = document.getElementById("rxDetMedsBody");
  if (!rx) {
    document.getElementById("rxDetId").textContent = "#Not Found";
    document.getElementById("rxDetDate").textContent = "—";
    document.getElementById("rxDetDoctor").textContent = "—";
    document.getElementById("rxDetDept").textContent = "—";
    document.getElementById("rxDetPatient").textContent = profile.fullName || user.email;
    document.getElementById("rxDetDiagnosis").textContent = "No prescription record found";
    document.getElementById("rxDetAdvice").textContent = "Please open an issued prescription from your Prescriptions page.";
    if (medsBody) {
      medsBody.innerHTML = `<tr data-keep-visible="true"><td colspan="5" class="text-center text-muted py-4">No medications found for this prescription.</td></tr>`;
    }
    document.getElementById("rxPrintBtn")?.addEventListener("click", () => window.print());
    document.getElementById("rxDownloadPdfBtn")?.addEventListener("click", () => showToast("No prescription loaded to download.", "error"));
    return;
  }

  document.getElementById("rxDetId").textContent = `#${rx.rxId || rx.id}`;
  document.getElementById("rxDetDate").textContent = rx.date || "Recent";
  document.getElementById("rxDetDoctor").textContent = rx.doctorName || "Dr. Specialist";
  document.getElementById("rxDetDept").textContent = rx.department || "General Medicine";
  document.getElementById("rxDetPatient").textContent = rx.patientName || profile.fullName || user.email;
  document.getElementById("rxDetDiagnosis").textContent = rx.diagnosis || "Clinical Consultation";
  document.getElementById("rxDetAdvice").textContent = rx.advice || "Follow prescribed dosage and stay hydrated.";

  if (medsBody) {
    medsBody.innerHTML = (rx.medicines || []).map((m, i) => `
      <tr>
        <td>${i + 1}</td>
        <td class="fw-bold">${m.name}</td>
        <td><span class="badge bg-primary-subtle text-primary rounded-pill px-3">${m.dosage || "—"}</span></td>
        <td>${m.duration || "—"}</td>
        <td class="text-muted">${m.notes || "—"}</td>
      </tr>
    `).join("");
  }

  document.getElementById("rxPrintBtn")?.addEventListener("click", () => window.print());
  document.getElementById("rxDownloadPdfBtn")?.addEventListener("click", () => downloadPrescriptionPDF(rx));
}

// ================= PAGE 6: PATIENT INVOICES =================
function initPatientInvoicesPage(user, profile) {
  if (!document.getElementById("patientInvoicesPage")) return;

  let invoices = [];
  const tbody = document.getElementById("patInvoicesBody");
  const statusEl = document.getElementById("patInvStatusFilter");
  const searchEl = document.getElementById("patInvSearch");

  function render() {
    const total = invoices.length;
    const paidAmt = invoices.filter((i) => i.status === "Paid").reduce((s, i) => s + (Number(i.amount) || 0), 0);
    const pendingAmt = invoices.filter((i) => i.status !== "Paid").reduce((s, i) => s + (Number(i.amount) || 0), 0);

    document.getElementById("patInvTotalCount").textContent = String(total);
    document.getElementById("patInvPaidAmt").textContent = `$${paidAmt.toLocaleString()}`;
    document.getElementById("patInvPendingAmt").textContent = `$${pendingAmt.toLocaleString()}`;

    if (!tbody) return;
    const term = (searchEl?.value || "").toLowerCase().trim();
    const st = statusEl?.value || "";
    const filtered = invoices.filter((i) => (!term || `${i.txnId} ${i.service}`.toLowerCase().includes(term)) && (!st || i.status === st));

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr data-keep-visible="true"><td colspan="7" class="text-center text-muted py-4">No invoices found.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((inv) => {
      const cls = inv.status === "Paid" ? "status-paid" : inv.status === "Partial" ? "status-partial" : "status-unpaid";
      return `
        <tr>
          <td class="fw-bold text-primary">${inv.txnId || "INV-0012"}</td>
          <td>${inv.service || "Consultation Fee"}</td>
          <td class="small text-muted">${inv.created || "N/A"}</td>
          <td class="small text-muted">${inv.due || "N/A"}</td>
          <td><strong>$${inv.amount || 0}</strong> <small class="text-muted">(Rs ${((inv.amount || 0) * PKR_RATE).toLocaleString()})</small></td>
          <td><span class="status-pill ${cls}">${inv.status || "Unpaid"}</span></td>
          <td class="text-end">
            ${inv.status !== "Paid" ? `<button class="btn btn-sm btn-success rounded-pill me-1 pat-pay-inv-btn" data-id="${inv.id}">Pay Now</button>` : ""}
            <button class="btn btn-sm btn-outline-primary rounded-pill pat-pdf-inv-btn" data-id="${inv.id}"><i class="fa-solid fa-file-pdf me-1"></i>PDF</button>
          </td>
        </tr>`;
    }).join("");

    tbody.querySelectorAll(".pat-pay-inv-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const inv = invoices.find((x) => x.id === btn.dataset.id);
        await updateDoc(doc(db, "invoices", btn.dataset.id), { status: "Paid" });
        const patName = profile.fullName || user.displayName || user.email;
        const nowIso = new Date().toISOString();
        const notifs = [
          addDoc(collection(db, "notifications"), {
            title: "Invoice Paid",
            message: `${patName} paid invoice ${inv?.txnId || ""} ($${inv?.amount || 0}).`,
            type: "invoice",
            targetRole: "ADMIN",
            read: false,
            createdAt: nowIso
          })
        ];
        if (inv?.doctorId) {
          notifs.push(
            addDoc(collection(db, "notifications"), {
              title: "Consultation Invoice Paid",
              message: `${patName} paid invoice ${inv?.txnId || ""} ($${inv?.amount || 0}).`,
              type: "invoice",
              targetRole: "DOCTOR",
              doctorId: inv.doctorId,
              doctorName: inv.doctorName || "",
              read: false,
              createdAt: nowIso
            })
          );
        }
        await Promise.all(notifs);
        showToast("Payment successful! Invoice marked as Paid.");
      });
    });

    tbody.querySelectorAll(".pat-pdf-inv-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const inv = invoices.find((x) => x.id === btn.dataset.id);
        if (inv) downloadInvoicePDF(inv);
      });
    });
  }

  onSnapshot(collection(db, "invoices"), (snap) => {
    invoices = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((i) => belongsToPatient(i, user, profile));
    render();
  });

  [searchEl, statusEl].forEach((el) => el?.addEventListener("input", render));
}

// ================= PAGE 7: VITALS DASHBOARD =================
function initVitalsDashboardPage(user, profile) {
  if (!document.getElementById("patientVitalsPage")) return;

  let vitalsList = [];
  let trendChart = null;
  let donutChart = null;

  function renderChartsAndTable() {
    const data = vitalsList;
    const hrEl = document.getElementById("vitHrVal");
    const bpEl = document.getElementById("vitBpVal");
    const spo2El = document.getElementById("vitSpo2Val");
    const weightEl = document.getElementById("vitWeightVal");
    const summaryEl = document.getElementById("vitalsZoneSummary");
    const tbody = document.getElementById("vitalsHistoryBody");
    const trendEl = document.getElementById("vitalsTrendChart");
    const donutEl = document.getElementById("vitalsWeeklyDonut");

    if (data.length === 0) {
      if (hrEl) hrEl.textContent = "—";
      if (bpEl) bpEl.textContent = "—";
      if (spo2El) spo2El.textContent = "—";
      if (weightEl) weightEl.textContent = "—";
      if (summaryEl) summaryEl.textContent = "No vital readings logged yet.";
      if (tbody) {
        tbody.innerHTML = `<tr data-keep-visible="true"><td colspan="6" class="text-center text-muted py-4">No vitals logged yet. Log your first reading above!</td></tr>`;
      }
      if (trendEl && typeof Chart !== "undefined") {
        if (trendChart) trendChart.destroy();
        trendChart = new Chart(trendEl, {
          type: "line",
          data: { labels: [], datasets: [] },
          options: { responsive: true, maintainAspectRatio: false }
        });
      }
      if (donutEl && typeof Chart !== "undefined") {
        if (donutChart) donutChart.destroy();
        donutChart = new Chart(donutEl, {
          type: "doughnut",
          data: { labels: ["Normal Readings", "Elevated"], datasets: [{ data: [0, 0], backgroundColor: ["#16a34a", "#f59e0b"], borderWidth: 0 }] },
          options: { responsive: true, maintainAspectRatio: false, cutout: "74%", plugins: { legend: { display: false } } }
        });
      }
      return;
    }

    const latest = data[0];
    if (hrEl) hrEl.textContent = latest.heartRate ? `${latest.heartRate} bpm` : "—";
    if (bpEl) bpEl.textContent = latest.bloodPressure ? `${latest.bloodPressure} mmHg` : "—";
    if (spo2El) spo2El.textContent = latest.spo2 ? `${latest.spo2}%` : "—";
    if (weightEl) weightEl.textContent = latest.weight ? `${latest.weight} lbs` : "—";

    let normalCnt = 0;
    let elevatedCnt = 0;
    data.forEach((v) => {
      const sys = Number(String(v.bloodPressure || "0/0").split("/")[0]) || 0;
      if (sys >= 135) elevatedCnt++;
      else normalCnt++;
    });

    const pctNormal = Math.round((normalCnt / data.length) * 100);
    if (summaryEl) summaryEl.textContent = `${pctNormal}% of your readings are in normal clinical range.`;

    if (tbody) {
      tbody.innerHTML = data.map((v) => {
        const sys = Number(String(v.bloodPressure || "0/0").split("/")[0]) || 0;
        const isHigh = sys >= 135;
        return `
          <tr>
            <td class="small">${new Date(v.recordedAt || Date.now()).toLocaleString()}</td>
            <td class="fw-semibold">${v.heartRate || "—"} bpm</td>
            <td class="fw-semibold">${v.bloodPressure || "—"} mmHg</td>
            <td>${v.spo2 || "—"}%</td>
            <td>${v.weight || "—"} lbs</td>
            <td><span class="status-pill ${isHigh ? "status-in-consultation" : "status-completed"}">${isHigh ? "Slightly High" : "Normal"}</span></td>
          </tr>`;
      }).join("");
    }

    const ordered = [...data].reverse();
    if (trendEl && typeof Chart !== "undefined") {
      if (trendChart) trendChart.destroy();
      trendChart = new Chart(trendEl, {
        type: "line",
        data: {
          labels: ordered.map((v) => new Date(v.recordedAt || Date.now()).toLocaleDateString("en-US", { month: "short", day: "numeric" })),
          datasets: [
            { label: "Heart Rate (bpm)", data: ordered.map((v) => Number(v.heartRate) || 0), borderColor: "#ef4444", backgroundColor: "#ef444422", fill: true, tension: 0.35 },
            { label: "Systolic BP", data: ordered.map((v) => Number(String(v.bloodPressure || "0/0").split("/")[0]) || 0), borderColor: "#0284c7", backgroundColor: "#0284c722", fill: true, tension: 0.35 }
          ]
        },
        options: { responsive: true, maintainAspectRatio: false, scales: { x: { grid: { display: false } }, y: { beginAtZero: false } } }
      });
    }

    if (donutEl && typeof Chart !== "undefined") {
      if (donutChart) donutChart.destroy();
      donutChart = new Chart(donutEl, {
        type: "doughnut",
        data: { labels: ["Normal Readings", "Elevated"], datasets: [{ data: [normalCnt, elevatedCnt], backgroundColor: ["#16a34a", "#f59e0b"], borderWidth: 0 }] },
        options: { responsive: true, maintainAspectRatio: false, cutout: "74%", plugins: { legend: { display: false } } }
      });
    }
  }

  onSnapshot(collection(db, "vitals"), (snap) => {
    vitalsList = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((v) => v.patientId === user.uid || belongsToPatient(v, user, profile))
      .sort((a, b) => new Date(b.recordedAt || 0) - new Date(a.recordedAt || 0));
    renderChartsAndTable();
  });

  document.getElementById("logVitalForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const bp = document.getElementById("logBpInput").value.trim();
    const hr = Number(document.getElementById("logHrInput").value);
    const spo2 = Number(document.getElementById("logSpo2Input").value);
    const weight = Number(document.getElementById("logWeightInput").value);
    const patName = profile.fullName || user.displayName || user.email;
    const nowIso = new Date().toISOString();

    await addDoc(collection(db, "vitals"), {
      patientId: user.uid,
      patientName: patName,
      bloodPressure: bp,
      heartRate: hr,
      spo2,
      weight,
      recordedAt: nowIso
    });

    const sys = Number(String(bp).split("/")[0]) || 0;
    const notifs = [
      addDoc(collection(db, "notifications"), {
        title: "Vitals Reading Logged",
        message: `BP ${bp} mmHg, HR ${hr} bpm, SpO2 ${spo2}% saved to your health record.`,
        type: "vitals",
        targetRole: "PATIENT",
        patientId: user.uid,
        patientEmail: user.email || "",
        patientName: patName,
        read: false,
        createdAt: nowIso
      })
    ];

    if (sys >= 135) {
      notifs.push(
        addDoc(collection(db, "notifications"), {
          title: "Elevated Blood Pressure Alert",
          message: `${patName} logged elevated BP (${bp} mmHg).`,
          type: "alert",
          targetRole: "ADMIN",
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: "Patient Elevated BP Alert",
          message: `${patName} logged elevated BP (${bp} mmHg).`,
          type: "alert",
          targetRole: "DOCTOR",
          read: false,
          createdAt: nowIso
        })
      );
    }

    await Promise.all(notifs);
    e.target.reset();
    showToast("New vital reading logged!");
  });
}

// ================= PAGE 8: HEALTH REPORTS =================
function initHealthReportsPage(user, profile) {
  if (!document.getElementById("patientReportsPage")) return;

  let reports = [];
  let reportsDonut = null;
  const tbody = document.getElementById("patReportsBody");

  function render() {
    const readyCnt = reports.filter((r) => r.status === "Ready").length;
    const pendCnt = reports.filter((r) => r.status !== "Ready").length;
    document.getElementById("repTotalCount").textContent = String(reports.length);
    document.getElementById("repReadyCount").textContent = String(readyCnt);
    document.getElementById("repPendingCount").textContent = String(pendCnt);

    if (tbody) {
      if (reports.length === 0) {
        tbody.innerHTML = `<tr data-keep-visible="true"><td colspan="6" class="text-center text-muted py-4">No diagnostic reports uploaded yet.</td></tr>`;
      } else {
        tbody.innerHTML = reports.map((r) => `
          <tr>
            <td class="fw-bold">${r.name}</td>
            <td><span class="badge bg-info-subtle text-info rounded-pill">${r.type}</span></td>
            <td>${r.doctorName}</td>
            <td class="small text-muted">${r.date}</td>
            <td><span class="status-pill ${r.status === "Ready" ? "status-completed" : "status-in-consultation"}">${r.status}</span></td>
            <td class="text-end">
              <button class="btn btn-sm btn-outline-primary rounded-pill dl-report-btn" data-name="${r.name}" data-doc="${r.doctorName}" data-date="${r.date}"><i class="fa-solid fa-download me-1"></i>Download PDF</button>
            </td>
          </tr>
        `).join("");

        tbody.querySelectorAll(".dl-report-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const jspdfLib = window.jspdf;
            if (!jspdfLib?.jsPDF) return;
            const pdf = new jspdfLib.jsPDF();
            pdf.setFillColor(12, 26, 48);
            pdf.rect(0, 0, 210, 32, "F");
            pdf.setTextColor(255, 255, 255);
            pdf.setFontSize(18);
            pdf.text("MEDIVIBE DIAGNOSTICS REPORT", 16, 20);
            pdf.setTextColor(15, 23, 42);
            pdf.setFontSize(12);
            pdf.text(`Report: ${btn.dataset.name}`, 16, 48);
            pdf.text(`Patient: ${profile.fullName || user.email}`, 16, 58);
            pdf.text(`Ordered By: ${btn.dataset.doc}`, 16, 68);
            pdf.text(`Date: ${btn.dataset.date}`, 16, 78);
            pdf.text("Summary: Results reviewed and within expected clinical parameters.", 16, 94);
            pdf.save(`${btn.dataset.name.replace(/\s+/g, "_")}.pdf`);
          });
        });
      }
    }

    const donutEl = document.getElementById("reportsStatusDonut");
    if (donutEl && typeof Chart !== "undefined") {
      if (reportsDonut) reportsDonut.destroy();
      reportsDonut = new Chart(donutEl, {
        type: "doughnut",
        data: { labels: ["Ready", "Processing"], datasets: [{ data: [readyCnt, pendCnt], backgroundColor: ["#16a34a", "#f59e0b"], borderWidth: 0 }] },
        options: { responsive: true, maintainAspectRatio: false, cutout: "72%", plugins: { legend: { display: false } } }
      });
    }
  }

  onSnapshot(collection(db, "healthReports"), (snap) => {
    reports = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => r.patientId === user.uid || belongsToPatient(r, user, profile))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    render();
  });

  document.getElementById("uploadReportForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const repName = document.getElementById("newRepName").value.trim();
    const repType = document.getElementById("newRepType").value;
    const repDoc = document.getElementById("newRepDoctor").value.trim() || "Specialist";
    const patName = profile.fullName || user.displayName || user.email;
    const nowIso = new Date().toISOString();

    await addDoc(collection(db, "healthReports"), {
      patientId: user.uid,
      patientName: patName,
      name: repName,
      type: repType,
      doctorName: repDoc,
      date: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      status: "Ready",
      createdAt: nowIso
    });

    await Promise.all([
      addDoc(collection(db, "notifications"), {
        title: "New Lab Report Uploaded",
        message: `${patName} added diagnostic report "${repName}" (${repType}).`,
        type: "report",
        targetRole: "ADMIN",
        read: false,
        createdAt: nowIso
      }),
      addDoc(collection(db, "notifications"), {
        title: "Lab Report Saved",
        message: `Your diagnostic report "${repName}" is ready in Health Reports.`,
        type: "report",
        targetRole: "PATIENT",
        patientId: user.uid,
        patientEmail: user.email || "",
        patientName: patName,
        read: false,
        createdAt: nowIso
      })
    ]);

    e.target.reset();
    window.bootstrap?.Modal.getInstance(document.getElementById("uploadReportModal"))?.hide();
    showToast("Lab report added to your health records!");
  });
}

// ================= PAGE 9: AI ASK QUESTIONS =================
function initAiAskPage(user, profile) {
  if (!document.getElementById("patientAiAskPage")) return;

  const stream = document.getElementById("aiChatStream");
  const input = document.getElementById("aiChatInput");
  const form = document.getElementById("aiChatForm");

  let myReports = [];
  let myVitals = [];
  onSnapshot(collection(db, "healthReports"), (snap) => {
    myReports = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => belongsToPatient(r, user, profile));
  });
  onSnapshot(collection(db, "vitals"), (snap) => {
    myVitals = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((v) => belongsToPatient(v, user, profile))
      .sort((a, b) => new Date(b.recordedAt || 0) - new Date(a.recordedAt || 0));
  });

  function appendBubble(text, sender = "bot") {
    const div = document.createElement("div");
    div.className = `chat-bubble ${sender}`;
    div.innerHTML = text;
    stream.appendChild(div);
    stream.scrollTop = stream.scrollHeight;
  }

  function generateReply(qText) {
    const q = qText.toLowerCase();
    if (q.includes("lab") || q.includes("report")) {
      if (myReports.length === 0) {
        return `You currently have <strong>no lab reports</strong> uploaded in your Medivibe record yet. Once your physician or lab uploads a report (or you add one in <a href="./health-reports.html">Health Reports</a>), I can summarize it here.`;
      }
      const listHtml = myReports.slice(0, 3).map((r) => `<strong>${r.name}</strong> (${r.status})`).join(", ");
      return `Here are your latest Medivibe reports: ${listHtml}. Open <a href="./health-reports.html">Health Reports</a> to download the PDFs and review values with your physician. <br><small class="text-muted">Disclaimer: Informational summary only; consult your physician.</small>`;
    }
    if (q.includes("doctor") || q.includes("ask")) {
      return `Great questions to ask your doctor:<br>1. Should I adjust my current dosage based on my latest vitals?<br>2. Are there specific dietary habits or exercises recommended this month?<br>3. When should I repeat my follow-up labs?`;
    }
    if (q.includes("blood pressure") || q.includes("bp")) {
      const latestBp = myVitals[0]?.bloodPressure;
      const bpIntro = latestBp ? `Your latest logged blood pressure is <strong>${latestBp} mmHg</strong>. ` : "";
      return `${bpIntro}To support healthy blood pressure (~120/80 mmHg): aim for lower sodium intake, 30 minutes of daily walking, 7–8 hours of sleep, and keep logging readings in your Vitals Dashboard.`;
    }
    return `Thank you, <strong>${profile.fullName || "there"}</strong>! I've noted your question about "<em>${qText}</em>". Please track any related symptoms in your Vitals Dashboard and consider booking a consultation if symptoms persist.`;
  }

  function handleSend(text) {
    if (!text) return;
    appendBubble(text, "user");
    setTimeout(() => appendBubble(generateReply(text), "bot"), 450);
  }

  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = input.value.trim();
    if (!val) return;
    input.value = "";
    handleSend(val);
  });

  document.querySelectorAll(".prompt-chip").forEach((chip) => {
    chip.addEventListener("click", () => handleSend(chip.textContent.trim()));
  });
}

// ================= PAGE 10: AI SUGGESTIONS =================
function initAiSuggestionsPage(user, profile) {
  const grid = document.getElementById("patAiSuggestionsGrid");
  if (!document.getElementById("patientAiSuggestionsPage") || !grid) return;

  const state = { vitals: [], rx: [], reports: [] };

  function renderSuggestions() {
    let glasses = Number(localStorage.getItem(`hydration_${user.uid}`) || 0);
    const cards = [];

    const latestVital = state.vitals[0];
    if (latestVital) {
      const sys = Number(String(latestVital.bloodPressure || "0/0").split("/")[0]) || 0;
      if (sys >= 135) {
        cards.push(`
          <div class="col-md-6 searchable-card">
            <div class="ai-alert-card p-4 h-100 d-flex flex-column border-start border-4 border-danger">
              <div class="d-flex justify-content-between align-items-start mb-3">
                <span class="badge bg-danger-subtle text-danger rounded-pill px-3 py-1">High Priority Alert</span>
                <button type="button" class="btn-close small dismiss-ai-card" aria-label="Dismiss"></button>
              </div>
              <h5 class="fw-bold mb-2"><i class="fa-solid fa-heart-circle-exclamation text-danger me-2"></i>Elevated Blood Pressure (${latestVital.bloodPressure} mmHg)</h5>
              <p class="text-muted small mb-4">Your latest logged systolic reading is above normal range. Consider scheduling a follow-up review.</p>
              <div class="mt-auto d-flex gap-2">
                <a href="./appointments.html?book=1" class="mv-btn-gradient text-decoration-none">Book Follow-up</a>
                <a href="./vitals-dashboard.html" class="btn btn-outline-secondary rounded-pill px-3">View Vitals</a>
              </div>
            </div>
          </div>`);
      }
    }

    const latestRx = state.rx[0];
    if (latestRx) {
      const firstMed = (latestRx.medicines && latestRx.medicines[0])?.name || "Active Prescription";
      cards.push(`
        <div class="col-md-6 searchable-card">
          <div class="ai-alert-card p-4 h-100 d-flex flex-column border-start border-4 border-warning">
            <div class="d-flex justify-content-between align-items-start mb-3">
              <span class="badge bg-warning-subtle text-warning rounded-pill px-3 py-1">Medication Reminder</span>
              <button type="button" class="btn-close small dismiss-ai-card" aria-label="Dismiss"></button>
            </div>
            <h5 class="fw-bold mb-2"><i class="fa-solid fa-pills text-warning me-2"></i>Prescription Refill (${firstMed})</h5>
            <p class="text-muted small mb-4">Prescribed by ${latestRx.doctorName || "your doctor"} (#${latestRx.rxId || latestRx.id}). Request a refill if your supply is running low.</p>
            <div class="mt-auto d-flex gap-2">
              <button type="button" id="requestRefillBtn" class="btn btn-warning text-dark fw-semibold rounded-pill px-4">Request Refill</button>
              <a href="./prescriptions.html" class="btn btn-outline-secondary rounded-pill px-3">View RX</a>
            </div>
          </div>
        </div>`);
    }

    const readyReport = state.reports.find((r) => r.status === "Ready");
    if (readyReport) {
      cards.push(`
        <div class="col-md-6 searchable-card">
          <div class="ai-alert-card p-4 h-100 d-flex flex-column border-start border-4 border-success">
            <div class="d-flex justify-content-between align-items-start mb-3">
              <span class="badge bg-success-subtle text-success rounded-pill px-3 py-1">Lab Result Ready</span>
              <button type="button" class="btn-close small dismiss-ai-card" aria-label="Dismiss"></button>
            </div>
            <h5 class="fw-bold mb-2"><i class="fa-solid fa-flask-vial text-success me-2"></i>${readyReport.name}</h5>
            <p class="text-muted small mb-4">Ordered by ${readyReport.doctorName || "Physician"} on ${readyReport.date || "Recent"} — ready for PDF download.</p>
            <div class="mt-auto">
              <a href="./health-reports.html" class="btn btn-success rounded-pill px-4">Open Health Reports</a>
            </div>
          </div>
        </div>`);
    }

    cards.push(`
      <div class="col-md-6 searchable-card">
        <div class="ai-alert-card p-4 h-100 d-flex flex-column border-start border-4 border-info">
          <div class="d-flex justify-content-between align-items-start mb-3">
            <span class="badge bg-info-subtle text-info rounded-pill px-3 py-1">Lifestyle &amp; Hydration</span>
            <button type="button" class="btn-close small dismiss-ai-card" aria-label="Dismiss"></button>
          </div>
          <h5 class="fw-bold mb-2"><i class="fa-solid fa-glass-water text-info me-2"></i>Daily Hydration Goal</h5>
          <p class="text-muted small mb-3">Stay well hydrated to support circulation and energy levels. Log each glass below.</p>
          <div class="p-3 bg-light rounded-4 d-flex justify-content-between align-items-center mb-3">
            <span class="small fw-semibold">Today's Progress</span>
            <strong class="text-primary" id="hydrationGlassesCount">${glasses} / 8 Glasses</strong>
          </div>
          <div class="mt-auto">
            <button type="button" id="addHydrationBtn" class="btn btn-outline-info rounded-pill px-4"><i class="fa-solid fa-plus me-1"></i>Log Glass of Water</button>
          </div>
        </div>
      </div>`);

    if (!latestVital && !latestRx && !readyReport) {
      cards.push(`
        <div class="col-md-6 searchable-card">
          <div class="ai-alert-card p-4 h-100 d-flex flex-column border-start border-4 border-primary">
            <div class="d-flex justify-content-between align-items-start mb-3">
              <span class="badge bg-primary-subtle text-primary rounded-pill px-3 py-1">Getting Started</span>
            </div>
            <h5 class="fw-bold mb-2"><i class="fa-solid fa-heart-pulse text-primary me-2"></i>Start Tracking Your Health</h5>
            <p class="text-muted small mb-4">Personalized alerts will appear here automatically once you log vitals, upload lab reports, or receive prescriptions.</p>
            <div class="mt-auto d-flex gap-2">
              <a href="./vitals-dashboard.html" class="mv-btn-gradient text-decoration-none">Log Vitals</a>
              <a href="./appointments.html?book=1" class="btn btn-outline-primary rounded-pill px-3">Book Appointment</a>
            </div>
          </div>
        </div>`);
    }

    grid.innerHTML = cards.join("");

    document.getElementById("addHydrationBtn")?.addEventListener("click", () => {
      if (glasses < 12) glasses++;
      localStorage.setItem(`hydration_${user.uid}`, String(glasses));
      const el = document.getElementById("hydrationGlassesCount");
      if (el) el.textContent = `${glasses} / 8 Glasses`;
      showToast("Hydration logged!");
    });

    document.getElementById("requestRefillBtn")?.addEventListener("click", async () => {
      const patName = profile.fullName || user.displayName || user.email;
      const nowIso = new Date().toISOString();
      await Promise.all([
        addDoc(collection(db, "notifications"), {
          title: "Medication Refill Requested",
          message: `${patName} requested a refill for ${latestRx?.rxId || "ongoing prescription"}.`,
          type: "alert",
          targetRole: "DOCTOR",
          doctorId: latestRx?.doctorId || "",
          doctorName: latestRx?.doctorName || "",
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: "Medication Refill Requested",
          message: `${patName} requested a refill for ${latestRx?.rxId || "prescription"}.`,
          type: "alert",
          targetRole: "ADMIN",
          read: false,
          createdAt: nowIso
        })
      ]);
      showToast("Refill request sent to your physician!");
    });

    grid.querySelectorAll(".dismiss-ai-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        btn.closest(".col-md-6")?.remove();
      });
    });
  }

  onSnapshot(collection(db, "vitals"), (snap) => {
    state.vitals = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((v) => belongsToPatient(v, user, profile))
      .sort((a, b) => new Date(b.recordedAt || 0) - new Date(a.recordedAt || 0));
    renderSuggestions();
  });

  onSnapshot(collection(db, "prescriptions"), (snap) => {
    state.rx = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => belongsToPatient(r, user, profile))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    renderSuggestions();
  });

  onSnapshot(collection(db, "healthReports"), (snap) => {
    state.reports = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => belongsToPatient(r, user, profile))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    renderSuggestions();
  });
}

// ================= PAGE 11: PATIENT SETTINGS =================
function initPatientSettingsPage(user, profile) {
  if (!document.getElementById("patientSettingsPage")) return;

  const preview = document.getElementById("patSetAvatarPreview");
  const photoInput = document.getElementById("patSetPhotoUpload");
  const nameEl = document.getElementById("patSetName");
  const emailEl = document.getElementById("patSetEmail");
  const phoneEl = document.getElementById("patSetPhone");
  const genderEl = document.getElementById("patSetGender");
  const bloodEl = document.getElementById("patSetBlood");
  const emergEl = document.getElementById("patSetEmergency");
  const allergyEl = document.getElementById("patSetAllergies");

  const normalizeGenderValue = (raw) => {
    const g = String(raw || "").trim().toLowerCase();
    if (g === "male") return "Male";
    if (g === "female") return "Female";
    if (g === "other") return "Other";
    return "";
  };

  const findMatchingPatientDocs = (docs) => {
    const userEmailLower = (user.email || profile.email || "").toLowerCase().trim();
    const mrnUpper = (profile.mrn || "").toUpperCase().trim();
    const fullNameLower = (profile.fullName || nameEl?.value || "").toLowerCase().trim();
    return docs.filter((d) => {
      const data = d.data() || {};
      const docEmail = (data.email || "").toLowerCase().trim();
      const docMrn = (data.mrn || "").toUpperCase().trim();
      const docName = (data.fullName || "").toLowerCase().trim();
      return (
        d.id === user.uid ||
        data.uid === user.uid ||
        data.patientId === user.uid ||
        (userEmailLower && docEmail === userEmailLower) ||
        (mrnUpper && docMrn === mrnUpper) ||
        (!data.uid && fullNameLower.length >= 2 && docName === fullNameLower)
      );
    });
  };

  let pendingPhoto = profile.photoURL || "";
  if (preview) preview.src = pendingPhoto || avatarUrl(profile.fullName);
  if (nameEl) nameEl.value = profile.fullName || "";
  if (emailEl) emailEl.value = profile.email || user.email || "";
  if (phoneEl) phoneEl.value = profile.phone || "";
  if (genderEl) genderEl.value = normalizeGenderValue(profile.gender);
  if (bloodEl && profile.bloodGroup) bloodEl.value = profile.bloodGroup;
  if (emergEl) emergEl.value = profile.emergencyContact || "";
  if (allergyEl) allergyEl.value = profile.allergies || "None";

  // Hydrate missing fields (such as gender/MRN updated by Doctor or Admin) from patients collection
  getDocs(collection(db, "patients"))
    .then((patSnap) => {
      const matches = findMatchingPatientDocs(patSnap.docs);
      if (matches.length === 0) return;
      const patData = matches[0].data() || {};
      const patGender = normalizeGenderValue(patData.gender);
      if (genderEl && !genderEl.value && patGender) {
        genderEl.value = patGender;
        profile.gender = patGender;
      }
      if (!profile.mrn && patData.mrn) profile.mrn = patData.mrn;
      if (phoneEl && !phoneEl.value && patData.phone) phoneEl.value = patData.phone;
      if (emergEl && !emergEl.value && patData.emergencyContact) emergEl.value = patData.emergencyContact;
      if (bloodEl && !profile.bloodGroup && patData.bloodGroup) bloodEl.value = patData.bloodGroup;
      if (allergyEl && (!profile.allergies || allergyEl.value === "None") && patData.allergies) {
        allergyEl.value = patData.allergies;
      }
    })
    .catch((err) => console.warn("Patient profile hydrate check:", err));

  photoInput?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      pendingPhoto = ev.target.result;
      if (preview) preview.src = pendingPhoto;
    };
    reader.readAsDataURL(file);
  });

  document.getElementById("patProfileForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const updatedName = (nameEl?.value || "").trim();
    const updatedPhone = (phoneEl?.value || "").trim();
    const updatedGender = normalizeGenderValue(genderEl?.value || "");
    const updatedBlood = bloodEl?.value || "O+";
    const updatedEmergency = (emergEl?.value || "").trim();
    const updatedAllergies = (allergyEl?.value || "").trim() || "None";
    const userEmailLower = (user.email || profile.email || "").toLowerCase().trim();

    try {
      await setDoc(
        doc(db, "users", user.uid),
        {
          uid: user.uid,
          email: userEmailLower,
          role: "PATIENT",
          fullName: updatedName,
          phone: updatedPhone,
          gender: updatedGender,
          bloodGroup: updatedBlood,
          emergencyContact: updatedEmergency,
          allergies: updatedAllergies,
          photoURL: pendingPhoto
        },
        { merge: true }
      );

      profile.fullName = updatedName;
      profile.phone = updatedPhone;
      profile.gender = updatedGender;
      profile.bloodGroup = updatedBlood;
      profile.emergencyContact = updatedEmergency;
      profile.allergies = updatedAllergies;
      profile.photoURL = pendingPhoto;

      // Keep corresponding record(s) in patients collection in sync (or create one if missing)
      try {
        const patSnap = await getDocs(collection(db, "patients"));
        const matchingPatDocs = findMatchingPatientDocs(patSnap.docs);
        const patPayload = {
          uid: user.uid,
          fullName: updatedName || "Patient",
          email: userEmailLower,
          phone: updatedPhone,
          gender: updatedGender || "Not Specified",
          bloodGroup: updatedBlood,
          emergencyContact: updatedEmergency,
          allergies: updatedAllergies,
          photoURL: pendingPhoto
        };

        if (matchingPatDocs.length > 0) {
          await Promise.all(
            matchingPatDocs.map((pDoc) =>
              setDoc(doc(db, "patients", pDoc.id), patPayload, { merge: true })
            )
          );
        } else {
          const generatedMrn = profile.mrn || `MRN-${Math.floor(10000 + Math.random() * 90000)}`;
          profile.mrn = generatedMrn;
          await setDoc(
            doc(db, "patients", user.uid),
            {
              ...patPayload,
              mrn: generatedMrn,
              age: profile.age || "",
              status: "Active",
              createdAt: profile.createdAt || new Date().toISOString()
            },
            { merge: true }
          );
        }
      } catch (syncErr) {
        console.warn("Patient collection profile sync:", syncErr);
      }

      if (genderEl) genderEl.value = updatedGender;
      if (pendingPhoto) localStorage.setItem(`patientPic_${user.uid}`, pendingPhoto);
      document.querySelectorAll(".js-pat-name").forEach((el) => (el.textContent = updatedName || el.textContent));
      if (pendingPhoto) document.querySelectorAll(".js-pat-avatar").forEach((el) => (el.src = pendingPhoto));
      showToast("Profile updated successfully!");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  const twoFaEl = document.getElementById("pat2faSwitch");
  const remindEl = document.getElementById("patApptRemindSwitch");
  const reportAlertEl = document.getElementById("patReportAlertSwitch");
  if (twoFaEl) twoFaEl.checked = profile.twoFactorEnabled !== false;
  if (remindEl) remindEl.checked = profile.apptReminders !== false;
  if (reportAlertEl) reportAlertEl.checked = profile.reportAlerts !== false;

  [
    [twoFaEl, "twoFactorEnabled", "Two-Factor Authentication"],
    [remindEl, "apptReminders", "Appointment Reminders"],
    [reportAlertEl, "reportAlerts", "Lab Report Alerts"]
  ].forEach(([el, key, label]) => {
    el?.addEventListener("change", async () => {
      try {
        await updateDoc(doc(db, "users", user.uid), { [key]: el.checked });
        showToast(`${label} ${el.checked ? "enabled" : "disabled"}.`);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  document.getElementById("patSecurityForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const curPw = document.getElementById("patCurPw").value;
    const newPw = document.getElementById("patNewPw").value;
    if (!newPw || newPw.length < 6) {
      showToast("Password must be at least 6 characters.", "error");
      return;
    }
    try {
      if (user.email && curPw) {
        await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, curPw));
      }
      await updatePassword(user, newPw);
      e.target.reset();
      showToast("Security settings updated!");
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

// ================= BOOTSTRAP =================
initPatientShell((user, profile) => {
  const doctorsPromise = fetchApprovedDoctors();
  wireBookingModal(user, profile, doctorsPromise);
  initPatientOverviewPage(user, profile, doctorsPromise);
  initPatientAppointmentsPage(user, profile, doctorsPromise);
  initPatientDoctorsPage(doctorsPromise);
  initPatientPrescriptionsPage(user, profile);
  initPrescriptionDetailsPage(user, profile);
  initPatientInvoicesPage(user, profile);
  initVitalsDashboardPage(user, profile);
  initHealthReportsPage(user, profile);
  initAiAskPage(user, profile);
  initAiSuggestionsPage(user, profile);
  initPatientSettingsPage(user, profile);
});
