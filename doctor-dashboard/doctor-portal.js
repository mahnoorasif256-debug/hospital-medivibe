import {
  auth,
  db,
  CLOUDINARY_URL,
  CLOUDINARY_UPLOAD_PRESET,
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
import { initDoctorShell, showToast, avatarUrl, applyDoctorAvatarChrome } from "./doctor-common.js";

const PKR_RATE = 278;

function belongsToDoctor(appt, user, profile) {
  const docName = (profile.fullName || "").toLowerCase().replace(/^dr\.\s*/i, "").trim();
  const apptDoc = (appt.doctor || "").toLowerCase();
  const apptDocName = (appt.doctorName || "").toLowerCase().replace(/^dr\.\s*/i, "").trim();
  if (appt.doctorId && appt.doctorId === user.uid) return true;
  if (appt.doctor === user.uid) return true;
  if (docName && (apptDoc.includes(docName) || apptDocName.includes(docName))) return true;
  // Also surface unassigned or department-matched requests so doctor can review/accept them
  if (!appt.doctorId && (!profile.specialization || !appt.department || appt.department.toLowerCase() === profile.specialization.toLowerCase())) {
    return true;
  }
  return false;
}

function getStatusPillHtml(status) {
  const s = (status || "Pending").toLowerCase();
  if (s === "completed") return `<span class="status-pill status-completed">Completed</span>`;
  if (s === "cancelled" || s === "declined") return `<span class="status-pill status-cancelled">${status}</span>`;
  if (s === "in consultation" || s === "in progress") return `<span class="status-pill status-in-consultation">In Progress</span>`;
  if (s === "confirmed") return `<span class="status-pill status-checked-in">Confirmed</span>`;
  return `<span class="status-pill status-in-consultation">${status || "Pending"}</span>`;
}

// ================= PDF DOWNLOAD HELPERS (jsPDF) =================
function downloadPrescriptionPDF(rx) {
  const jspdfLib = window.jspdf;
  if (!jspdfLib || !jspdfLib.jsPDF) {
    window.print();
    return;
  }
  const { jsPDF } = jspdfLib;
  const docPdf = new jsPDF();

  docPdf.setFillColor(12, 26, 48);
  docPdf.rect(0, 0, 210, 34, "F");
  docPdf.setTextColor(255, 255, 255);
  docPdf.setFontSize(20);
  docPdf.text("MEDIVIBE HOSPITAL", 16, 16);
  docPdf.setFontSize(10);
  docPdf.text("Digital Medical Prescription", 16, 24);
  docPdf.text(`RX ID: ${rx.rxId || rx.id || "RX-1001"}`, 152, 16);
  docPdf.text(`Date: ${rx.date || new Date().toLocaleDateString()}`, 152, 24);

  docPdf.setTextColor(15, 23, 42);
  docPdf.setFontSize(11);
  docPdf.text(`Doctor: ${rx.doctorName || "Dr. Specialist"} (${rx.department || "General"})`, 16, 46);
  docPdf.text(`Patient: ${rx.patientName || "Patient"}`, 16, 54);
  docPdf.text(`Diagnosis: ${rx.diagnosis || "Clinical Consultation"}`, 16, 62);

  docPdf.setDrawColor(226, 232, 240);
  docPdf.line(16, 68, 194, 68);

  docPdf.setFontSize(12);
  docPdf.text("Prescribed Medications", 16, 78);

  let y = 88;
  const meds = Array.isArray(rx.medicines) ? rx.medicines : [];
  meds.forEach((m, idx) => {
    docPdf.setFontSize(10.5);
    docPdf.text(`${idx + 1}. ${m.name || "Medicine"}`, 18, y);
    docPdf.setTextColor(100, 116, 139);
    docPdf.text(`Dosage: ${m.dosage || "1-0-1"}   |   Duration: ${m.duration || "5 Days"}   |   ${m.notes || "After meal"}`, 24, y + 6);
    docPdf.setTextColor(15, 23, 42);
    y += 15;
  });

  if (rx.advice) {
    y += 4;
    docPdf.setFontSize(11);
    docPdf.text("Clinical Advice:", 16, y);
    docPdf.setFontSize(10);
    docPdf.setTextColor(71, 85, 105);
    docPdf.text(docPdf.splitTextToSize(rx.advice, 174), 16, y + 7);
    y += 22;
  }

  if (rx.signatureData && rx.signatureData.startsWith("data:image")) {
    try {
      docPdf.addImage(rx.signatureData, "PNG", 140, Math.min(y + 10, 245), 50, 20);
    } catch (_) {}
  }
  docPdf.setTextColor(100, 116, 139);
  docPdf.setFontSize(9.5);
  docPdf.text(`Authorized Signature: ${rx.doctorName || "Medivibe Physician"}`, 132, Math.min(y + 35, 272));

  docPdf.save(`${rx.rxId || "prescription"}.pdf`);
}

function downloadInvoicePDF(inv) {
  const jspdfLib = window.jspdf;
  if (!jspdfLib || !jspdfLib.jsPDF) {
    window.print();
    return;
  }
  const { jsPDF } = jspdfLib;
  const docPdf = new jsPDF();

  docPdf.setFillColor(2, 132, 199);
  docPdf.rect(0, 0, 210, 34, "F");
  docPdf.setTextColor(255, 255, 255);
  docPdf.setFontSize(20);
  docPdf.text("MEDIVIBE HOSPITAL", 16, 16);
  docPdf.setFontSize(10);
  docPdf.text("Official Billing Invoice & Receipt", 16, 24);
  docPdf.text(`Invoice: ${inv.txnId || "INV-0001"}`, 150, 16);
  docPdf.text(`Status: ${inv.status || "Pending"}`, 150, 24);

  docPdf.setTextColor(15, 23, 42);
  docPdf.setFontSize(11);
  docPdf.text(`Billed To: ${inv.patient || "Patient"} (${inv.mrn || "MRN"})`, 16, 48);
  docPdf.text(`Doctor: ${inv.doctorName || "Medivibe Specialist"}`, 16, 56);
  docPdf.text(`Created Date: ${inv.created || "N/A"}   |   Due Date: ${inv.due || "N/A"}`, 16, 64);

  docPdf.setFillColor(248, 250, 252);
  docPdf.rect(16, 76, 178, 12, "F");
  docPdf.setFontSize(10.5);
  docPdf.text("Service Description", 20, 84);
  docPdf.text("Amount (USD)", 135, 84);
  docPdf.text("Amount (PKR)", 168, 84);

  const amt = Number(inv.amount) || 0;
  docPdf.text(inv.service || "Consultation Fee", 20, 98);
  docPdf.text(`$${amt.toLocaleString()}`, 135, 98);
  docPdf.text(`Rs ${(amt * PKR_RATE).toLocaleString()}`, 168, 98);

  docPdf.setDrawColor(226, 232, 240);
  docPdf.line(16, 110, 194, 110);
  docPdf.setFontSize(13);
  docPdf.text(`Total Amount: $${amt.toLocaleString()} (PKR ${(amt * PKR_RATE).toLocaleString()})`, 16, 124);

  docPdf.setFontSize(9.5);
  docPdf.setTextColor(100, 116, 139);
  docPdf.text("Thank you for choosing Medivibe Healthcare.", 16, 145);

  docPdf.save(`${inv.txnId || "invoice"}.pdf`);
}

// ================= PAGE 1: DOCTOR DASHBOARD OVERVIEW =================
function initOverviewPage(user, profile) {
  if (!document.getElementById("doctorOverviewPage")) return;

  let flowChart = null;
  let statusChart = null;
  const sparkCharts = {};
  let cachedAppointments = [];

  function drawSpark(canvasId, endVal, color) {
    const el = document.getElementById(canvasId);
    if (!el || typeof Chart === "undefined") return;
    if (sparkCharts[canvasId]) {
      sparkCharts[canvasId].destroy();
    }
    const base = Math.max(0, Number(endVal) || 0);
    const pts = base === 0 ? [0, 0, 0, 0, 0, 0] : [0.35, 0.5, 0.45, 0.7, 0.85, 1].map((m) => Math.round(base * m));
    sparkCharts[canvasId] = new Chart(el, {
      type: "line",
      data: {
        labels: pts.map((_, i) => i),
        datasets: [{ data: pts, borderColor: color, backgroundColor: color + "22", borderWidth: 2, fill: true, tension: 0.4, pointRadius: 0 }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { enabled: false } }, scales: { x: { display: false }, y: { display: false, beginAtZero: true } } }
    });
  }

  function renderAnalytics(range = "weekly") {
    const flowEl = document.getElementById("patientFlowChart");
    if (flowEl && typeof Chart !== "undefined") {
      if (flowChart) flowChart.destroy();
      const isMonthly = range === "monthly";
      const labels = isMonthly
        ? ["Week 1", "Week 2", "Week 3", "Week 4"]
        : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
      const inClinic = new Array(labels.length).fill(0);
      const telehealth = new Array(labels.length).fill(0);

      cachedAppointments.forEach((a) => {
        const dt = new Date(a.date || a.createdAt || "");
        if (isNaN(dt.getTime())) return;
        const isOnline = (a.mode || "").toLowerCase().includes("online");
        if (isMonthly) {
          const wIdx = Math.min(3, Math.floor((dt.getDate() - 1) / 7));
          if (isOnline) telehealth[wIdx]++;
          else inClinic[wIdx]++;
        } else {
          const dIdx = (dt.getDay() + 6) % 7; // Mon=0 .. Sun=6
          if (isOnline) telehealth[dIdx]++;
          else inClinic[dIdx]++;
        }
      });

      flowChart = new Chart(flowEl, {
        type: "bar",
        data: {
          labels,
          datasets: [
            { label: "Clinic Visits", data: inClinic, backgroundColor: "#0d6efd", borderRadius: 6 },
            { label: "Online Consults", data: telehealth, backgroundColor: "#00b4d8", borderRadius: 6 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { stepSize: 1 }, grid: { color: "#f1f5f9" } } }
        }
      });
    }

    const donutEl = document.getElementById("consultStatusChart");
    if (donutEl && typeof Chart !== "undefined") {
      if (statusChart) statusChart.destroy();
      const completed = cachedAppointments.filter((a) => a.status === "Completed").length;
      const pending = cachedAppointments.filter((a) => ["Pending", "Scheduled", "Confirmed", "In Consultation"].includes(a.status)).length;
      const cancelled = cachedAppointments.filter((a) => a.status === "Cancelled" || a.status === "Declined").length;
      const total = completed + pending + cancelled;
      const pctEl = document.getElementById("consultSuccessPct");
      if (pctEl) pctEl.textContent = total === 0 ? "0%" : `${Math.round((completed / total) * 100)}%`;

      statusChart = new Chart(donutEl, {
        type: "doughnut",
        data: {
          labels: ["Completed", "Upcoming", "Cancelled"],
          datasets: [{ data: total === 0 ? [0, 0, 0] : [completed, pending, cancelled], backgroundColor: ["#16a34a", "#0284c7", "#ef4444"], borderWidth: 0 }]
        },
        options: { responsive: true, maintainAspectRatio: false, cutout: "74%", plugins: { legend: { display: false } } }
      });
    }
  }

  document.getElementById("flowRangeSelect")?.addEventListener("change", (e) => {
    renderAnalytics(e.target.value);
  });

  onSnapshot(collection(db, "appointments"), (snap) => {
    cachedAppointments = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((a) => belongsToDoctor(a, user, profile))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    const todayStr = new Date().toISOString().split("T")[0];
    const todayCount = cachedAppointments.filter((a) => a.date === todayStr).length;
    const pendingCount = cachedAppointments.filter((a) => ["Pending", "Scheduled", "Confirmed", "In Consultation"].includes(a.status)).length;
    const urgentCount = cachedAppointments.filter((a) => (a.priority || "").toLowerCase() === "urgent" || (a.reason || "").toLowerCase().includes("emergency")).length;

    const kpiToday = document.getElementById("kpiTodayAppts");
    const kpiPending = document.getElementById("kpiPendingConsults");
    const kpiUrgent = document.getElementById("kpiUrgentAlerts");
    if (kpiToday) kpiToday.textContent = String(todayCount);
    if (kpiPending) kpiPending.textContent = String(pendingCount);
    if (kpiUrgent) kpiUrgent.textContent = String(urgentCount);

    drawSpark("todayMiniChart", todayCount, "#0d6efd");
    drawSpark("pendingMiniChart", pendingCount, "#0dcaf0");
    drawSpark("urgentMiniChart", urgentCount, "#ef4444");

    const tbody = document.getElementById("liveQueueTableBody");
    if (tbody) {
      if (cachedAppointments.length === 0) {
        tbody.innerHTML = `<tr data-keep-visible="true"><td colspan="5" class="text-center text-muted py-4">No patients in queue yet. New bookings will appear here live.</td></tr>`;
      } else {
        tbody.innerHTML = cachedAppointments.slice(0, 7).map((a) => {
          const queueStatus = a.status === "Completed" ? "Completed" : a.status === "In Consultation" ? "In Progress" : "Waiting";
          const pillCls = queueStatus === "Completed" ? "status-completed" : queueStatus === "In Progress" ? "status-in-consultation" : "status-checked-in";
          return `
            <tr>
              <td>
                <div class="mv-person">
                  <img src="${avatarUrl(a.patientName)}" alt="">
                  <div>
                    <span class="name">${a.patientName || "Patient"}</span>
                    <span class="sub">${a.appointmentId || "#" + a.id.slice(0, 6)}</span>
                  </div>
                </div>
              </td>
              <td>${a.timeSlot || a.time || "—"} <div class="text-muted" style="font-size:11px;">${a.date || "—"}</div></td>
              <td><span class="dept-tag">${a.mode || "In-Person"}</span></td>
              <td><span class="status-pill ${pillCls}">${queueStatus}</span></td>
              <td class="text-end">
                <div class="d-inline-flex gap-1">
                  ${a.status !== "In Consultation" && a.status !== "Completed" ? `<button class="btn btn-sm btn-outline-primary rounded-pill px-2 queue-action-btn" data-id="${a.id}" data-status="In Consultation" title="Start Consultation"><i class="fa-solid fa-play"></i></button>` : ""}
                  ${a.status !== "Completed" ? `<button class="btn btn-sm btn-outline-success rounded-pill px-2 queue-action-btn" data-id="${a.id}" data-status="Completed" title="Mark Completed"><i class="fa-solid fa-check"></i></button>` : ""}
                  <a href="./prescriptions.html?patient=${encodeURIComponent(a.patientName || "")}" class="btn btn-sm btn-light rounded-pill px-2" title="Write Prescription"><i class="fa-solid fa-prescription"></i></a>
                </div>
              </td>
            </tr>`;
        }).join("");

        tbody.querySelectorAll(".queue-action-btn").forEach((btn) => {
          btn.addEventListener("click", async () => {
            try {
              const appt = cachedAppointments.find((x) => x.id === btn.dataset.id) || {};
              const nextSt = btn.dataset.status;
              await updateDoc(doc(db, "appointments", btn.dataset.id), { status: nextSt });
              const drLabel = `Dr. ${(profile.fullName || "").replace(/^dr\.?\s*/i, "").trim()}`;
              const nowIso = new Date().toISOString();
              await Promise.all([
                addDoc(collection(db, "notifications"), {
                  title: `Consultation ${nextSt}`,
                  message: `${drLabel} updated your appointment #${appt.appointmentId || ""} status to ${nextSt}.`,
                  type: "appointment",
                  targetRole: "PATIENT",
                  patientId: appt.patientId || "",
                  patientEmail: appt.patientEmail || "",
                  patientName: appt.patientName || "",
                  read: false,
                  createdAt: nowIso
                }),
                addDoc(collection(db, "notifications"), {
                  title: `Queue Status Updated`,
                  message: `${drLabel} marked ${appt.patientName || "Patient"}'s appointment as ${nextSt}.`,
                  type: "appointment",
                  targetRole: "ADMIN",
                  read: false,
                  createdAt: nowIso
                })
              ]).catch(() => {});
              showToast(`Queue status updated to ${nextSt}`);
            } catch (err) {
              showToast(err.message, "error");
            }
          });
        });
      }
    }

    renderAnalytics(document.getElementById("flowRangeSelect")?.value || "weekly");
  });

  onSnapshot(collection(db, "patients"), (snap) => {
    const kpiPat = document.getElementById("kpiTotalPatients");
    if (kpiPat) kpiPat.textContent = String(snap.size);
    drawSpark("patientsMiniChart", snap.size, "#16a34a");
  });
}

// ================= PAGE 2: MASTER APPOINTMENTS LIST =================
function initAppointmentsListPage(user, profile) {
  if (!document.getElementById("doctorAppointmentsPage")) return;

  let allAppts = [];
  const searchEl = document.getElementById("apptSearchInput");
  const statusEl = document.getElementById("apptStatusFilter");
  const fromEl = document.getElementById("apptFromDate");
  const toEl = document.getElementById("apptToDate");
  const tbody = document.getElementById("docAppointmentsBody");

  function renderTable() {
    if (!tbody) return;
    const term = (searchEl?.value || "").toLowerCase().trim();
    const statusF = statusEl?.value || "";
    const fromD = fromEl?.value || "";
    const toD = toEl?.value || "";

    const filtered = allAppts.filter((a) => {
      const mText = !term || `${a.patientName} ${a.appointmentId} ${a.department} ${a.reason}`.toLowerCase().includes(term);
      const mStatus = !statusF || (a.status || "").toLowerCase() === statusF.toLowerCase();
      const mFrom = !fromD || (a.date && a.date >= fromD);
      const mTo = !toD || (a.date && a.date <= toD);
      return mText && mStatus && mFrom && mTo;
    });

    const countEl = document.getElementById("apptTotalBadge");
    if (countEl) countEl.textContent = `${filtered.length} Appointments`;

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr data-keep-visible="true"><td colspan="7" class="text-center text-muted py-5">No matching appointments found.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((a) => `
      <tr>
        <td class="fw-semibold text-primary">${a.appointmentId || "#" + a.id.slice(0, 6)}</td>
        <td>
          <div class="mv-person">
            <img src="${avatarUrl(a.patientName)}" alt="">
            <div>
              <span class="name">${a.patientName || "Patient"}</span>
              <span class="sub">${a.patientEmail || a.phone || ""}</span>
            </div>
          </div>
        </td>
        <td><span class="dept-tag">${a.department || profile.specialization || "General"}</span></td>
        <td>${a.date || "N/A"}<div class="text-muted small">${a.timeSlot || a.time || ""}</div></td>
        <td><span class="badge bg-light text-dark border">${a.mode || "In-Person"}</span></td>
        <td>${getStatusPillHtml(a.status)}</td>
        <td class="text-end">
          <div class="dropdown">
            <button class="btn btn-sm btn-light rounded-circle" data-bs-toggle="dropdown"><i class="fa-solid fa-ellipsis-vertical"></i></button>
            <ul class="dropdown-menu dropdown-menu-end shadow-sm border-0">
              <li><a class="dropdown-item appt-detail-btn" href="#" data-id="${a.id}"><i class="fa-regular fa-eye me-2 text-primary"></i>View Details</a></li>
              <li><a class="dropdown-item appt-status-btn" href="#" data-id="${a.id}" data-status="Confirmed"><i class="fa-solid fa-check me-2 text-info"></i>Confirm</a></li>
              <li><a class="dropdown-item appt-status-btn" href="#" data-id="${a.id}" data-status="Completed"><i class="fa-solid fa-check-double me-2 text-success"></i>Mark Completed</a></li>
              <li><a class="dropdown-item appt-status-btn text-danger" href="#" data-id="${a.id}" data-status="Cancelled"><i class="fa-solid fa-xmark me-2"></i>Cancel</a></li>
            </ul>
          </div>
        </td>
      </tr>
    `).join("");

    tbody.querySelectorAll(".appt-status-btn").forEach((el) => {
      el.addEventListener("click", async (e) => {
        e.preventDefault();
        try {
          const appt = allAppts.find((x) => x.id === el.dataset.id) || {};
          const nextSt = el.dataset.status;
          await updateDoc(doc(db, "appointments", el.dataset.id), { status: nextSt });
          const drLabel = `Dr. ${(profile.fullName || "").replace(/^dr\.?\s*/i, "").trim()}`;
          const nowIso = new Date().toISOString();
          await Promise.all([
            addDoc(collection(db, "notifications"), {
              title: `Appointment ${nextSt}`,
              message: `${drLabel} marked your appointment #${appt.appointmentId || ""} as ${nextSt}.`,
              type: "appointment",
              targetRole: "PATIENT",
              patientId: appt.patientId || "",
              patientEmail: appt.patientEmail || "",
              patientName: appt.patientName || "",
              read: false,
              createdAt: nowIso
            }),
            addDoc(collection(db, "notifications"), {
              title: `Appointment ${nextSt}`,
              message: `${drLabel} marked ${appt.patientName || "Patient"}'s appointment (${appt.date || ""}) as ${nextSt}.`,
              type: "appointment",
              targetRole: "ADMIN",
              read: false,
              createdAt: nowIso
            })
          ]).catch(() => {});
          showToast(`Appointment marked as ${nextSt}`);
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    tbody.querySelectorAll(".appt-detail-btn").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        const appt = allAppts.find((x) => x.id === el.dataset.id);
        if (!appt) return;
        const body = document.getElementById("apptDrawerBody");
        if (body) {
          body.innerHTML = `
            <div class="text-center mb-4">
              <img src="${avatarUrl(appt.patientName)}" class="rounded-circle mb-2" width="76" height="76">
              <h5 class="fw-bold mb-1">${appt.patientName || "Patient"}</h5>
              <span class="badge bg-primary-subtle text-primary">${appt.appointmentId || appt.id.slice(0, 8)}</span>
            </div>
            <div class="list-group list-group-flush small">
              <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Department</span><strong>${appt.department || "General"}</strong></div>
              <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Date & Slot</span><strong>${appt.date || "N/A"} · ${appt.timeSlot || appt.time || ""}</strong></div>
              <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Consultation Mode</span><strong>${appt.mode || "In-Person"}</strong></div>
              <div class="list-group-item d-flex justify-content-between"><span class="text-muted">Fee</span><strong>Rs. ${appt.fee || 1500}</strong></div>
              <div class="list-group-item"><span class="text-muted d-block mb-1">Reason / Symptoms</span><strong>${appt.reason || "Routine clinical consultation"}</strong></div>
            </div>
            <div class="mt-4 d-grid gap-2">
              <a href="./online-consultations.html?patient=${encodeURIComponent(appt.patientName || "")}" class="mv-btn-gradient text-decoration-none text-center">Open in Telehealth Workspace</a>
              <a href="./prescriptions.html?patient=${encodeURIComponent(appt.patientName || "")}" class="btn btn-outline-primary rounded-pill">Create Prescription</a>
            </div>`;
        }
        const drawer = document.getElementById("apptDetailDrawer");
        if (drawer) window.bootstrap?.Offcanvas.getOrCreateInstance(drawer).show();
      });
    });
  }

  onSnapshot(collection(db, "appointments"), (snap) => {
    allAppts = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((a) => belongsToDoctor(a, user, profile))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    renderTable();
  });

  [searchEl, statusEl, fromEl, toEl].forEach((el) => el?.addEventListener("input", renderTable));
  document.getElementById("resetApptFilters")?.addEventListener("click", () => {
    if (searchEl) searchEl.value = "";
    if (statusEl) statusEl.value = "";
    if (fromEl) fromEl.value = "";
    if (toEl) toEl.value = "";
    renderTable();
  });
}

// ================= PAGE 3: ONLINE CONSULTATIONS (TELEHEALTH) =================
function initOnlineConsultationsPage(user, profile) {
  if (!document.getElementById("onlineConsultationsPage")) return;

  const patientSelect = document.getElementById("telePatientSelect");
  const activePatientName = document.getElementById("teleActivePatientName");
  const bpEl = document.getElementById("vitalBpInput");
  const pulseEl = document.getElementById("vitalPulseInput");
  const tempEl = document.getElementById("vitalTempInput");
  const spo2El = document.getElementById("vitalSpo2Input");

  // Video Controls & Timer
  let timerSec = 0;
  let timerInterval = null;
  let callActive = false;
  let localStream = null;
  const timerLabel = document.getElementById("callTimerLabel");
  const startCallBtn = document.getElementById("startTeleCallBtn");
  const muteBtn = document.getElementById("muteMicBtn");
  const camBtn = document.getElementById("toggleCamBtn");
  const endBtn = document.getElementById("endTeleCallBtn");
  const localVideo = document.getElementById("doctorLocalVideo");
  const pipPlaceholder = document.getElementById("pipPlaceholder");

  function fmtTime(s) {
    const m = String(Math.floor(s / 60)).padStart(2, "0");
    const r = String(s % 60).padStart(2, "0");
    return `${m}:${r}`;
  }

  startCallBtn?.addEventListener("click", async () => {
    if (callActive) return;
    callActive = true;
    timerSec = 0;
    startCallBtn.innerHTML = `<i class="fa-solid fa-signal me-1"></i> Connected`;
    startCallBtn.classList.replace("btn-primary", "btn-success");
    timerInterval = setInterval(() => {
      timerSec++;
      if (timerLabel) timerLabel.textContent = fmtTime(timerSec);
    }, 1000);
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        if (localVideo) {
          localVideo.srcObject = localStream;
          localVideo.classList.remove("d-none");
          pipPlaceholder?.classList.add("d-none");
        }
      } catch (_) {
        showToast("Simulated telehealth session started (camera permission optional).", "info");
      }
    }
  });

  muteBtn?.addEventListener("click", () => {
    muteBtn.classList.toggle("active-off");
    const icon = muteBtn.querySelector("i");
    icon?.classList.toggle("fa-microphone");
    icon?.classList.toggle("fa-microphone-slash");
    if (localStream) localStream.getAudioTracks().forEach((t) => (t.enabled = !muteBtn.classList.contains("active-off")));
  });

  camBtn?.addEventListener("click", () => {
    camBtn.classList.toggle("active-off");
    const icon = camBtn.querySelector("i");
    icon?.classList.toggle("fa-video");
    icon?.classList.toggle("fa-video-slash");
    if (localStream) localStream.getVideoTracks().forEach((t) => (t.enabled = !camBtn.classList.contains("active-off")));
  });

  endBtn?.addEventListener("click", () => {
    callActive = false;
    clearInterval(timerInterval);
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
      localStream = null;
    }
    if (localVideo) localVideo.classList.add("d-none");
    pipPlaceholder?.classList.remove("d-none");
    if (startCallBtn) {
      startCallBtn.innerHTML = `<i class="fa-solid fa-video me-1"></i> Start Session`;
      startCallBtn.classList.replace("btn-success", "btn-primary");
    }
    showToast("Telehealth call ended.");
  });

  let knownTelePatients = [];
  function findTelePatientMeta(patName) {
    const clean = (patName || "").trim().toLowerCase();
    return knownTelePatients.find((p) => (p.fullName || "").trim().toLowerCase() === clean) || {};
  }

  // Load Real Patients/Appointments/Users into Telehealth selector
  Promise.all([
    getDocs(collection(db, "appointments")),
    getDocs(collection(db, "patients")),
    getDocs(collection(db, "users"))
  ]).then(([apptSnap, patSnap, userSnap]) => {
    const assignedAppts = apptSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((a) => belongsToDoctor(a, user, profile));
    const patDocs = patSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const userPats = userSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((u) => (u.role || "").toUpperCase() === "PATIENT");

    const mapByName = new Map();
    const upsertPat = (name, uid, email) => {
      const cleanName = (name || "").trim();
      if (!cleanName) return;
      const key = cleanName.toLowerCase();
      const prev = mapByName.get(key) || { fullName: cleanName, patientId: "", patientEmail: "" };
      mapByName.set(key, {
        fullName: prev.fullName || cleanName,
        patientId: prev.patientId || uid || "",
        patientEmail: prev.patientEmail || email || ""
      });
    };

    assignedAppts.forEach((a) => upsertPat(a.patientName, a.patientId, a.patientEmail));
    patDocs.forEach((p) => upsertPat(p.fullName, p.uid || "", p.email || ""));
    userPats.forEach((u) => upsertPat(u.fullName, u.uid || u.id, u.email || ""));

    knownTelePatients = Array.from(mapByName.values());
    const list = knownTelePatients.map((p) => p.fullName);

    if (patientSelect) {
      const urlPat = new URLSearchParams(window.location.search).get("patient");
      if (list.length === 0 && !urlPat) {
        patientSelect.innerHTML = `<option value="" disabled selected>No patients registered yet</option>`;
        if (activePatientName) activePatientName.textContent = "No patient selected";
      } else {
        const finalNames = urlPat && !list.includes(urlPat) ? [urlPat, ...list] : list;
        patientSelect.innerHTML = finalNames.map((n) => `<option value="${n}">${n}</option>`).join("");
        if (urlPat) patientSelect.value = urlPat;
        if (activePatientName) activePatientName.textContent = patientSelect.value || "Patient Consultation";
      }
    }
  });

  patientSelect?.addEventListener("change", () => {
    if (activePatientName) activePatientName.textContent = patientSelect.value || "Patient Consultation";
  });

  // Save Clinical Vitals & Notes
  document.getElementById("saveTeleConsultBtn")?.addEventListener("click", async () => {
    const patName = patientSelect?.value;
    if (!patName) {
      showToast("Please select a registered patient first.", "error");
      return;
    }
    const notes = document.getElementById("clinicalNotesInput")?.value.trim();
    const diagnosis = document.getElementById("teleDiagnosisInput")?.value.trim();
    const matchedPat = findTelePatientMeta(patName);
    const drLabel = `Dr. ${(profile.fullName || "").replace(/^dr\.?\s*/i, "").trim()}`;

    try {
      await addDoc(collection(db, "vitals"), {
        patientId: matchedPat.patientId || "",
        patientEmail: matchedPat.patientEmail || "",
        patientName: patName,
        bloodPressure: bpEl?.value.trim() || "",
        heartRate: Number(pulseEl?.value) || 0,
        temperature: tempEl?.value.trim() || "",
        spo2: Number(spo2El?.value) || 0,
        recordedBy: drLabel,
        recordedAt: new Date().toISOString()
      });

      await addDoc(collection(db, "consultations"), {
        doctorId: user.uid,
        doctorName: drLabel,
        patientId: matchedPat.patientId || "",
        patientEmail: matchedPat.patientEmail || "",
        patientName: patName,
        diagnosis: diagnosis || "Telehealth Evaluation",
        notes: notes || "",
        vitals: { bp: bpEl?.value.trim() || "", pulse: pulseEl?.value || "", temp: tempEl?.value.trim() || "", spo2: spo2El?.value || "" },
        createdAt: new Date().toISOString()
      });

      const nowIso = new Date().toISOString();
      await Promise.all([
        addDoc(collection(db, "notifications"), {
          title: "Consultation Notes & Vitals Saved",
          message: `${drLabel} recorded your clinical notes${diagnosis ? ` (${diagnosis})` : ""}.`,
          type: "report",
          targetRole: "PATIENT",
          patientId: matchedPat.patientId || "",
          patientEmail: matchedPat.patientEmail || "",
          patientName: patName,
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: "Telehealth Consultation Recorded",
          message: `${drLabel} saved vitals & notes for ${patName}.`,
          type: "report",
          targetRole: "ADMIN",
          read: false,
          createdAt: nowIso
        })
      ]).catch(() => {});

      showToast("Vitals & clinical notes saved to Firebase!");
    } catch (err) {
      showToast("Error saving consultation: " + err.message, "error");
    }
  });

  // Quick Digital RX from Telehealth -> saves directly into shared prescriptions flow
  document.getElementById("teleQuickRxForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const patName = patientSelect?.value;
    const medName = document.getElementById("teleMedName").value.trim();
    const dosage = document.getElementById("teleMedDosage").value.trim();
    const duration = document.getElementById("teleMedDuration").value.trim();
    const advice = document.getElementById("teleRxAdvice").value.trim();

    if (!patName) {
      showToast("Please select a registered patient first.", "error");
      return;
    }
    if (!medName) return;

    try {
      const rxId = `PRE${Math.floor(1000 + Math.random() * 9000)}`;
      const matchedPat = findTelePatientMeta(patName);
      const drLabel = `Dr. ${(profile.fullName || "").replace(/^dr\.?\s*/i, "").trim()}`;
      await addDoc(collection(db, "prescriptions"), {
        rxId,
        doctorId: user.uid,
        doctorName: drLabel,
        department: profile.department || profile.specialization || "General Medicine",
        patientId: matchedPat.patientId || "",
        patientEmail: matchedPat.patientEmail || "",
        patientName: patName,
        diagnosis: document.getElementById("teleDiagnosisInput")?.value.trim() || "Telehealth Consultation",
        medicines: [{ name: medName, dosage: dosage || "1-0-1", duration: duration || "5 Days", notes: "After food" }],
        advice,
        source: "Telehealth",
        date: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
        createdAt: new Date().toISOString()
      });

      const nowIso = new Date().toISOString();
      await Promise.all([
        addDoc(collection(db, "notifications"), {
          title: `New Prescription #${rxId}`,
          message: `${drLabel} issued prescription (${medName}) for you.`,
          type: "report",
          targetRole: "PATIENT",
          patientId: matchedPat.patientId || "",
          patientEmail: matchedPat.patientEmail || "",
          patientName: patName,
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: `Prescription #${rxId} Issued`,
          message: `${drLabel} prescribed ${medName} to ${patName}.`,
          type: "report",
          targetRole: "ADMIN",
          read: false,
          createdAt: nowIso
        })
      ]).catch(() => {});

      e.target.reset();
      showToast(`Prescription #${rxId} issued for ${patName}! Saved to Prescriptions.`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

// ================= PAGE 4: APPOINTMENT REQUESTS (ACCEPT/DECLINE) =================
function initRequestsPage(user, profile) {
  if (!document.getElementById("appointmentRequestsPage")) return;

  let allReqs = [];
  let activeTab = "pending";
  const grid = document.getElementById("requestsGrid");

  function renderCards() {
    if (!grid) return;
    const filtered = allReqs.filter((a) => {
      const s = (a.status || "Pending").toLowerCase();
      if (activeTab === "pending") return s === "pending" || s === "scheduled";
      if (activeTab === "accepted") return s === "confirmed" || s === "completed";
      return s === "cancelled" || s === "declined";
    });

    const pCount = allReqs.filter((a) => ["pending", "scheduled"].includes((a.status || "pending").toLowerCase())).length;
    const badge = document.getElementById("pendingReqCountBadge");
    if (badge) badge.textContent = `${pCount} Pending`;

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="col-12 text-center text-muted py-5">No ${activeTab} appointment requests.</div>`;
      return;
    }

    grid.innerHTML = filtered.map((req) => `
      <div class="col-xl-4 col-md-6 searchable-card">
        <div class="mv-card p-4 h-100 d-flex flex-column">
          <div class="d-flex justify-content-between align-items-start mb-3">
            <div class="d-flex align-items-center gap-3">
              <img src="${avatarUrl(req.patientName)}" class="rounded-circle" width="48" height="48">
              <div>
                <h6 class="fw-bold mb-0">${req.patientName || "Patient"}</h6>
                <small class="text-muted">${req.appointmentId || "#" + req.id.slice(0, 6)}</small>
              </div>
            </div>
            ${getStatusPillHtml(req.status)}
          </div>
          <div class="bg-light rounded-3 p-3 mb-3 small">
            <div class="d-flex justify-content-between mb-1"><span class="text-muted">Department</span><strong>${req.department || "General"}</strong></div>
            <div class="d-flex justify-content-between mb-1"><span class="text-muted">Requested Date</span><strong>${req.date || "N/A"}</strong></div>
            <div class="d-flex justify-content-between"><span class="text-muted">Time Slot</span><strong>${req.timeSlot || req.time || "10:00 AM"}</strong></div>
          </div>
          <p class="text-muted small mb-4 flex-grow-1"><i class="fa-solid fa-notes-medical text-primary me-1"></i> ${req.reason || "Routine clinical visit requested."}</p>
          ${["pending", "scheduled"].includes((req.status || "pending").toLowerCase()) ? `
            <div class="d-flex gap-2 mt-auto">
              <button class="btn btn-success rounded-pill flex-fill fw-semibold req-action-btn" data-id="${req.id}" data-patient="${req.patientName || ""}" data-uid="${req.patientId || ""}" data-next="Confirmed">
                <i class="fa-solid fa-check me-1"></i> Accept
              </button>
              <button class="btn btn-outline-danger rounded-pill flex-fill fw-semibold req-action-btn" data-id="${req.id}" data-patient="${req.patientName || ""}" data-uid="${req.patientId || ""}" data-next="Cancelled">
                <i class="fa-solid fa-xmark me-1"></i> Decline
              </button>
            </div>` : ""}
        </div>
      </div>
    `).join("");

    grid.querySelectorAll(".req-action-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nextStatus = btn.dataset.next;
        const drLabel = `Dr. ${(profile.fullName || "").replace(/^dr\.?\s*/i, "").trim()}`;
        const patName = btn.dataset.patient || "Patient";
        try {
          await updateDoc(doc(db, "appointments", btn.dataset.id), {
            status: nextStatus,
            doctorId: user.uid,
            doctorName: drLabel
          });
          const nowIso = new Date().toISOString();
          await Promise.all([
            addDoc(collection(db, "notifications"), {
              title: `Appointment ${nextStatus}`,
              message: `${drLabel} has ${nextStatus.toLowerCase()} your appointment request.`,
              type: "appointment",
              targetRole: "PATIENT",
              patientId: btn.dataset.uid || "",
              patientName: patName,
              read: false,
              createdAt: nowIso
            }),
            addDoc(collection(db, "notifications"), {
              title: `Appointment Request ${nextStatus}`,
              message: `${drLabel} ${nextStatus.toLowerCase()} ${patName}'s appointment request.`,
              type: "appointment",
              targetRole: "ADMIN",
              read: false,
              createdAt: nowIso
            })
          ]).catch(() => {});
          showToast(`Request ${nextStatus === "Confirmed" ? "accepted" : "declined"}!`);
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
  }

  document.querySelectorAll("[data-req-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-req-tab]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeTab = btn.dataset.reqTab;
      renderCards();
    });
  });

  onSnapshot(collection(db, "appointments"), (snap) => {
    allReqs = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((a) => belongsToDoctor(a, user, profile))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    renderCards();
  });
}

// ================= PAGE 5: MY SCHEDULE & AVAILABILITY (UNIFIED doctorSchedules + schedules) =================
function initSchedulePage(user, profile) {
  if (!document.getElementById("doctorSchedulePage")) return;

  const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const DAY_NAME_TO_KEY = {
    Monday: "Mon", Tuesday: "Tue", Wednesday: "Wed", Thursday: "Thu",
    Friday: "Fri", Saturday: "Sat", Sunday: "Sun"
  };
  const SHIFT_DEFAULT_TIMES = {
    morning: "09:00 AM - 01:00 PM",
    evening: "04:00 PM - 08:00 PM",
    night: "09:00 PM - 06:00 AM"
  };
  const DEFAULT_SLOTS = {
    Monday: [], Tuesday: [], Wednesday: [], Thursday: [], Friday: [], Saturday: [], Sunday: []
  };

  function parseStartHour24(timeRange) {
    const startPart = String(timeRange || "").split("-")[0].trim();
    const m = startPart.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i);
    if (!m) return 9;
    let hr = Number(m[1]);
    const ampm = (m[3] || "").toUpperCase();
    if (ampm === "PM" && hr < 12) hr += 12;
    if (ampm === "AM" && hr === 12) hr = 0;
    return hr;
  }

  function inferShiftFromSlots(slots) {
    const active = (Array.isArray(slots) ? slots : []).filter((s) => s && s.active !== false);
    if (active.length === 0) return "off";
    const hr = parseStartHour24(active[0].time);
    if (hr >= 5 && hr < 12) return "morning";
    if (hr >= 12 && hr < 18) return "evening";
    return "night";
  }

  let scheduleData = JSON.parse(JSON.stringify(DEFAULT_SLOTS));
  let currentStatus = profile.availabilityStatus || "Online";

  const statusRadios = document.querySelectorAll('input[name="docAvailabilityStatus"]');
  const statusBadge = document.getElementById("currentAvailabilityBadge");

  function updateStatusBadge(val) {
    if (!statusBadge) return;
    const map = {
      "Online": "doctor-status-online",
      "In Clinic": "doctor-status-clinic",
      "On Break": "doctor-status-break",
      "Unavailable": "doctor-status-unavailable"
    };
    statusBadge.className = `doctor-status-pill ${map[val] || "doctor-status-online"}`;
    statusBadge.innerHTML = `<i class="fa-solid fa-circle" style="font-size:8px;"></i> ${val}`;
  }

  statusRadios.forEach((r) => {
    if (r.value === currentStatus) r.checked = true;
    r.addEventListener("change", async () => {
      currentStatus = r.value;
      updateStatusBadge(currentStatus);
      const drLabel = `Dr. ${(profile.fullName || "").replace(/^dr\.?\s*/i, "").trim() || "Doctor"}`;
      const nowIso = new Date().toISOString();
      try {
        await Promise.all([
          updateDoc(doc(db, "users", user.uid), { availabilityStatus: currentStatus, updatedAt: nowIso }),
          setDoc(doc(db, "doctors", user.uid), { availabilityStatus: currentStatus, updatedAt: nowIso }, { merge: true }).catch(() => {}),
          addDoc(collection(db, "notifications"), {
            title: "Doctor Availability Updated",
            message: `${drLabel} changed availability status to "${currentStatus}".`,
            type: "schedule",
            targetRole: "ADMIN",
            doctorId: user.uid,
            doctorName: drLabel,
            avatar: profile.photoURL || profile.avatar || profile.profileImage || "",
            read: false,
            createdAt: nowIso
          }).catch(() => {})
        ]);
        showToast(`Status updated to ${currentStatus}`);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
  updateStatusBadge(currentStatus);

  function buildWeeklyShiftSummary() {
    const map = {};
    DAYS.forEach((dayName) => {
      const dayKey = DAY_NAME_TO_KEY[dayName];
      map[dayKey] = inferShiftFromSlots(scheduleData[dayName]);
    });
    return map;
  }

  function buildActiveDaysPreview(dayShiftMap) {
    const activeLabels = DAYS.filter((d) => dayShiftMap[DAY_NAME_TO_KEY[d]] && dayShiftMap[DAY_NAME_TO_KEY[d]] !== "off")
      .map((d) => `${DAY_NAME_TO_KEY[d]} (${dayShiftMap[DAY_NAME_TO_KEY[d]]})`);
    return activeLabels.length > 0 ? activeLabels.join(", ") : "All days marked Off";
  }

  async function saveSchedule(changeSummary = "updated weekly consultation schedule", sendAdminNotif = true) {
    const drLabel = `Dr. ${(profile.fullName || "").replace(/^dr\.?\s*/i, "").trim() || "Doctor"}`;
    const nowIso = new Date().toISOString();
    const dayShiftMap = buildWeeklyShiftSummary();
    const summaryPayload = { doctorId: user.uid, doctorName: drLabel, ...dayShiftMap };

    const writes = [
      setDoc(doc(db, "doctorSchedules", user.uid), {
        doctorId: user.uid,
        doctorName: drLabel,
        days: scheduleData,
        updatedAt: nowIso
      }, { merge: true }),
      setDoc(doc(db, "schedules", user.uid), summaryPayload, { merge: true }),
      setDoc(doc(db, "doctors", user.uid), {
        weeklySlots: scheduleData,
        weeklySchedule: dayShiftMap,
        scheduleUpdatedAt: nowIso
      }, { merge: true }).catch(() => {})
    ];

    if (sendAdminNotif) {
      writes.push(
        addDoc(collection(db, "notifications"), {
          title: "Doctor Schedule Updated",
          message: `${drLabel} ${changeSummary}. Active days: ${buildActiveDaysPreview(dayShiftMap)}.`,
          type: "schedule",
          targetRole: "ADMIN",
          doctorId: user.uid,
          doctorName: drLabel,
          avatar: profile.photoURL || profile.avatar || profile.profileImage || "",
          read: false,
          createdAt: nowIso
        }).catch(() => {})
      );
    }

    await Promise.all(writes);
  }

  function renderGrid() {
    const grid = document.getElementById("weeklySlotGrid");
    if (!grid) return;

    grid.innerHTML = DAYS.map((day) => {
      const slots = Array.isArray(scheduleData[day]) ? scheduleData[day] : [];
      return `
        <div class="col-xl-3 col-lg-4 col-md-6">
          <div class="slot-day-card">
            <div class="d-flex justify-content-between align-items-center mb-3">
              <h6 class="fw-bold mb-0">${day}</h6>
              <button class="btn btn-sm btn-outline-primary rounded-pill px-2 py-0 add-slot-day-btn" data-day="${day}" style="font-size:11px;">
                <i class="fa-solid fa-plus"></i> Add
              </button>
            </div>
            ${slots.length === 0 ? `<div class="text-muted small py-3 text-center bg-light rounded-3">No slots configured for this day.</div>` : slots.map((s) => {
              const modeLabel = s.type === "Online" ? "Online" : "In Clinic";
              const modeBadgeCls = modeLabel === "Online" ? "bg-info-subtle text-info" : "bg-primary-subtle text-primary";
              return `
              <div class="slot-pill-item ${s.active ? "" : "disabled-slot"}">
                <div>
                  <div class="fw-semibold">${s.time}</div>
                  <span class="badge ${modeBadgeCls} rounded-pill mt-1" style="font-size:10.5px;">${modeLabel}</span>
                </div>
                <div class="d-flex align-items-center gap-1">
                  <button class="btn btn-sm btn-light toggle-slot-btn" data-day="${day}" data-id="${s.id}" title="${s.active ? "Active (Click to disable)" : "Inactive (Click to enable)"}">
                    <i class="fa-solid ${s.active ? "fa-toggle-on text-success" : "fa-toggle-off text-muted"}"></i>
                  </button>
                  <button class="btn btn-sm btn-light text-primary edit-slot-btn" data-day="${day}" data-id="${s.id}" title="Edit Slot">
                    <i class="fa-solid fa-pen"></i>
                  </button>
                  <button class="btn btn-sm btn-light text-danger delete-slot-btn" data-day="${day}" data-id="${s.id}" title="Delete Slot">
                    <i class="fa-solid fa-trash-can"></i>
                  </button>
                </div>
              </div>`;
            }).join("")}
          </div>
        </div>`;
    }).join("");

    grid.querySelectorAll(".add-slot-day-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const editIdEl = document.getElementById("slotEditId");
        const origDayEl = document.getElementById("slotEditOrigDay");
        const titleEl = document.getElementById("addSlotModalTitle");
        if (editIdEl) editIdEl.value = "";
        if (origDayEl) origDayEl.value = "";
        if (titleEl) titleEl.textContent = "Add Weekly Consultation Slot";
        document.getElementById("addSlotForm")?.reset();
        const dayInput = document.getElementById("slotDaySelect");
        if (dayInput) dayInput.value = btn.dataset.day;
        const modal = document.getElementById("addSlotModal");
        if (modal) window.bootstrap?.Modal.getOrCreateInstance(modal).show();
      });
    });

    grid.querySelectorAll(".edit-slot-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const day = btn.dataset.day;
        const slot = (scheduleData[day] || []).find((x) => x.id === btn.dataset.id);
        if (!slot) return;
        const parts = String(slot.time || "").split(/\s*-\s*/);
        const editIdEl = document.getElementById("slotEditId");
        const origDayEl = document.getElementById("slotEditOrigDay");
        const titleEl = document.getElementById("addSlotModalTitle");
        if (editIdEl) editIdEl.value = slot.id;
        if (origDayEl) origDayEl.value = day;
        if (titleEl) titleEl.textContent = "Edit Consultation Slot";
        document.getElementById("slotDaySelect").value = day;
        document.getElementById("slotStartTime").value = parts[0] || "";
        document.getElementById("slotEndTime").value = parts[1] || "";
        document.getElementById("slotConsultType").value = slot.type === "Online" ? "Online" : "In Clinic";
        const modal = document.getElementById("addSlotModal");
        if (modal) window.bootstrap?.Modal.getOrCreateInstance(modal).show();
      });
    });

    grid.querySelectorAll(".toggle-slot-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const day = btn.dataset.day;
        const slot = (scheduleData[day] || []).find((x) => x.id === btn.dataset.id);
        if (slot) {
          slot.active = !slot.active;
          renderGrid();
          await saveSchedule(`${slot.active ? "enabled" : "disabled"} ${day} slot (${slot.time})`, true);
          showToast("Slot availability updated.");
        }
      });
    });

    grid.querySelectorAll(".delete-slot-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const day = btn.dataset.day;
        const removed = (scheduleData[day] || []).find((x) => x.id === btn.dataset.id);
        scheduleData[day] = (scheduleData[day] || []).filter((x) => x.id !== btn.dataset.id);
        renderGrid();
        await saveSchedule(`removed ${day} slot${removed?.time ? ` (${removed.time})` : ""}`, true);
        showToast("Time slot removed.");
      });
    });
  }

  let latestDocDays = null;
  let latestAdminData = null;
  let hasSyncedMirrorOnLoad = false;

  function syncAndRenderSchedule() {
    DAYS.forEach((d) => {
      if (latestDocDays && Array.isArray(latestDocDays[d])) {
        scheduleData[d] = latestDocDays[d];
      } else if (latestAdminData) {
        const shift = latestAdminData[DAY_NAME_TO_KEY[d]];
        scheduleData[d] = (shift && shift !== "off")
          ? [{
              id: `s_admin_${d}`,
              time: SHIFT_DEFAULT_TIMES[shift] || SHIFT_DEFAULT_TIMES.morning,
              type: "In Clinic",
              active: true
            }]
          : [];
      } else {
        scheduleData[d] = [];
      }
    });
    renderGrid();

    if (!hasSyncedMirrorOnLoad && (latestDocDays || latestAdminData)) {
      hasSyncedMirrorOnLoad = true;
      const dayShiftMap = buildWeeklyShiftSummary();
      setDoc(doc(db, "doctors", user.uid), {
        weeklySlots: scheduleData,
        weeklySchedule: dayShiftMap,
        scheduleUpdatedAt: new Date().toISOString()
      }, { merge: true }).catch(() => {});
    }
  }

  onSnapshot(doc(db, "doctorSchedules", user.uid), (docSnap) => {
    latestDocDays = (docSnap.exists() && docSnap.data().days) ? docSnap.data().days : null;
    syncAndRenderSchedule();
  });

  onSnapshot(doc(db, "schedules", user.uid), (adminSnap) => {
    latestAdminData = adminSnap.exists() ? adminSnap.data() : null;
    syncAndRenderSchedule();
  });

  document.getElementById("addSlotModal")?.addEventListener("hidden.bs.modal", () => {
    const editIdEl = document.getElementById("slotEditId");
    const origDayEl = document.getElementById("slotEditOrigDay");
    const titleEl = document.getElementById("addSlotModalTitle");
    if (editIdEl) editIdEl.value = "";
    if (origDayEl) origDayEl.value = "";
    if (titleEl) titleEl.textContent = "Add Weekly Consultation Slot";
  });

  document.getElementById("addSlotForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const editId = document.getElementById("slotEditId")?.value || "";
    const origDay = document.getElementById("slotEditOrigDay")?.value || "";
    const day = document.getElementById("slotDaySelect").value;
    const start = document.getElementById("slotStartTime").value.trim();
    const end = document.getElementById("slotEndTime").value.trim();
    const type = document.getElementById("slotConsultType").value;
    if (!day || !start || !end) return;

    if (!scheduleData[day]) scheduleData[day] = [];

    let changeSummary = "";
    if (editId) {
      const existing = (scheduleData[origDay || day] || []).find((x) => x.id === editId);
      const activeFlag = existing ? existing.active !== false : true;
      if (origDay && origDay !== day) {
        scheduleData[origDay] = (scheduleData[origDay] || []).filter((x) => x.id !== editId);
        scheduleData[day].push({ id: editId, time: `${start} - ${end}`, type, active: activeFlag });
      } else if (existing) {
        existing.time = `${start} - ${end}`;
        existing.type = type;
      } else {
        scheduleData[day].push({ id: editId, time: `${start} - ${end}`, type, active: true });
      }
      changeSummary = `updated ${day} slot (${start} - ${end}, ${type})`;
      showToast(`Updated slot for ${day}`);
    } else {
      scheduleData[day].push({ id: `s_${Date.now()}`, time: `${start} - ${end}`, type, active: true });
      changeSummary = `added ${day} slot (${start} - ${end}, ${type})`;
      showToast(`Added slot for ${day}`);
    }

    renderGrid();
    await saveSchedule(changeSummary, true);
    e.target.reset();
    const modal = document.getElementById("addSlotModal");
    window.bootstrap?.Modal.getInstance(modal)?.hide();
  });
}

// ================= PAGE 6: PRESCRIPTIONS & DIGITAL RX GENERATOR =================
function initPrescriptionsPage(user, profile) {
  if (!document.getElementById("doctorPrescriptionsPage")) return;

  let prescriptions = [];
  const tbody = document.getElementById("rxHistoryTableBody");
  const searchEl = document.getElementById("rxSearchInput");

  let knownPatients = [];
  // Populate Patient dropdown in RX Modal from real Firestore patients, appointments & users
  Promise.all([
    getDocs(collection(db, "patients")),
    getDocs(collection(db, "appointments")),
    getDocs(collection(db, "users"))
  ]).then(([patSnap, apptSnap, userSnap]) => {
    const sel = document.getElementById("rxPatientSelect");
    if (!sel) return;
    knownPatients = patSnap.docs.map((d) => ({ id: d.id, uid: d.data().uid || "", email: d.data().email || "", ...d.data() }));

    const mergePat = (fullName, uid, email) => {
      const clean = (fullName || "").trim();
      if (!clean) return;
      const existing = knownPatients.find((p) => (p.fullName || "").trim().toLowerCase() === clean.toLowerCase());
      if (existing) {
        if (!existing.uid && uid) existing.uid = uid;
        if (!existing.email && email) existing.email = email;
      } else {
        knownPatients.push({ fullName: clean, uid: uid || "", email: email || "" });
      }
    };

    apptSnap.docs
      .map((d) => d.data())
      .filter((a) => belongsToDoctor(a, user, profile))
      .forEach((a) => mergePat(a.patientName, a.patientId, a.patientEmail));

    userSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((u) => (u.role || "").toUpperCase() === "PATIENT")
      .forEach((u) => mergePat(u.fullName, u.uid || u.id, u.email));

    const names = [...new Set(knownPatients.map((p) => p.fullName).filter(Boolean))];
    const urlPat = new URLSearchParams(window.location.search).get("patient");
    if (names.length === 0 && !urlPat) {
      sel.innerHTML = `<option value="" disabled selected>No patients registered yet</option>`;
    } else {
      const list = urlPat && !names.includes(urlPat) ? [urlPat, ...names] : names;
      sel.innerHTML = list.map((n) => `<option value="${n}">${n}</option>`).join("");
      if (urlPat) {
        sel.value = urlPat;
        const modal = document.getElementById("newRxModal");
        if (modal) window.bootstrap?.Modal.getOrCreateInstance(modal).show();
      }
    }
  });

  // Medicine Quick Chips & Dynamic Medicine Rows (with delegated Delete button supporting ALL rows)
  const medRowsContainer = document.getElementById("rxMedicinesList");
  function createMedRowEl(name = "", dosage = "", duration = "", notes = "") {
    const row = document.createElement("div");
    row.className = "row g-2 align-items-center mb-2 rx-med-row";
    row.innerHTML = `
      <div class="col-md-4"><input type="text" class="form-control form-control-sm rx-med-name" placeholder="Medicine name" value="${name}" required></div>
      <div class="col-md-2"><input type="text" class="form-control form-control-sm rx-med-dosage" placeholder="1-0-1" value="${dosage}" required></div>
      <div class="col-md-3"><input type="text" class="form-control form-control-sm rx-med-duration" placeholder="5 Days" value="${duration}" required></div>
      <div class="col-md-2"><input type="text" class="form-control form-control-sm rx-med-notes" placeholder="After meal" value="${notes}"></div>
      <div class="col-md-1 text-end"><button type="button" class="btn btn-sm btn-outline-danger remove-med-row" title="Remove row"><i class="fa-solid fa-xmark"></i></button></div>
    `;
    return row;
  }

  function addMedRow(name = "", dosage = "1-0-1", duration = "5 Days", notes = "After meals") {
    if (!medRowsContainer) return;
    medRowsContainer.appendChild(createMedRowEl(name, dosage, duration, notes));
  }

  function resetMedRows() {
    if (!medRowsContainer) return;
    medRowsContainer.innerHTML = "";
    medRowsContainer.appendChild(createMedRowEl("", "", "", ""));
  }

  medRowsContainer?.addEventListener("click", (e) => {
    const removeBtn = e.target.closest(".remove-med-row");
    if (!removeBtn) return;
    const row = removeBtn.closest(".rx-med-row");
    if (!row) return;
    const rows = medRowsContainer.querySelectorAll(".rx-med-row");
    if (rows.length > 1) {
      row.remove();
    } else {
      row.querySelectorAll("input").forEach((inp) => (inp.value = ""));
      showToast("Row cleared (at least one medicine row stays ready).", "info");
    }
  });

  document.getElementById("addMedRowBtn")?.addEventListener("click", () => addMedRow());
  document.querySelectorAll(".med-quick-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const rows = medRowsContainer ? Array.from(medRowsContainer.querySelectorAll(".rx-med-row")) : [];
      const emptyRow = rows.find((r) => !(r.querySelector(".rx-med-name")?.value || "").trim());
      if (emptyRow) {
        emptyRow.querySelector(".rx-med-name").value = chip.dataset.med || "";
        emptyRow.querySelector(".rx-med-dosage").value = emptyRow.querySelector(".rx-med-dosage").value || "1-0-1";
        emptyRow.querySelector(".rx-med-duration").value = emptyRow.querySelector(".rx-med-duration").value || "5 Days";
        emptyRow.querySelector(".rx-med-notes").value = emptyRow.querySelector(".rx-med-notes").value || "After meals";
      } else {
        addMedRow(chip.dataset.med, "1-0-1", "5 Days", "After meals");
      }
    });
  });

  // Signature Canvas Pad
  const canvas = document.getElementById("rxSignatureCanvas");
  let drawing = false;
  let hasDrawn = false;
  if (canvas) {
    const ctx = canvas.getContext("2d");
    ctx.strokeStyle = "#0284c7";
    ctx.lineWidth = 2;
    ctx.lineCap = "round";

    const getPos = (e) => {
      const rect = canvas.getBoundingClientRect();
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      return { x: ((clientX - rect.left) * canvas.width) / rect.width, y: ((clientY - rect.top) * canvas.height) / rect.height };
    };
    const start = (e) => { drawing = true; hasDrawn = true; const p = getPos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); };
    const move = (e) => { if (!drawing) return; e.preventDefault(); const p = getPos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); };
    const stop = () => { drawing = false; };

    canvas.addEventListener("mousedown", start);
    canvas.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
    canvas.addEventListener("touchstart", start);
    canvas.addEventListener("touchmove", move);
    canvas.addEventListener("touchend", stop);

    document.getElementById("clearSignatureBtn")?.addEventListener("click", () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      hasDrawn = false;
    });
  }

  function renderRxTable() {
    if (!tbody) return;
    const term = (searchEl?.value || "").toLowerCase().trim();
    const filtered = prescriptions.filter((r) => !term || `${r.rxId} ${r.patientName} ${r.diagnosis}`.toLowerCase().includes(term));

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr data-keep-visible="true"><td colspan="6" class="text-center text-muted py-4">No prescriptions issued yet. Click "+ New Prescription" to create one.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((rx) => {
      const medsSummary = (rx.medicines || []).map((m) => `${m.name} (${m.dosage})`).join(", ");
      return `
        <tr>
          <td class="fw-bold text-primary">#${rx.rxId || rx.id.slice(0, 6)}</td>
          <td><div class="fw-semibold">${rx.patientName || "Patient"}</div></td>
          <td>${rx.diagnosis || "General Consultation"}</td>
          <td class="small text-muted">${medsSummary || "—"}</td>
          <td class="small">${rx.date || "Today"}</td>
          <td class="text-end">
            <button class="btn btn-sm btn-outline-primary rounded-pill me-1 rx-pdf-btn" data-id="${rx.id}"><i class="fa-solid fa-file-pdf me-1"></i>PDF</button>
          </td>
        </tr>`;
    }).join("");

    tbody.querySelectorAll(".rx-pdf-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rx = prescriptions.find((x) => x.id === btn.dataset.id);
        if (rx) downloadPrescriptionPDF(rx);
      });
    });
  }

  onSnapshot(collection(db, "prescriptions"), (snap) => {
    const cleanDr = (profile.fullName || "").toLowerCase().replace(/^dr\.?\s*/i, "").trim();
    prescriptions = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => {
        if (!r.doctorId || r.doctorId === user.uid) return true;
        return cleanDr && (r.doctorName || "").toLowerCase().includes(cleanDr);
      })
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    renderRxTable();
  });

  searchEl?.addEventListener("input", renderRxTable);

  document.getElementById("newRxForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const patientName = document.getElementById("rxPatientSelect").value;
    const diagnosis = document.getElementById("rxDiagnosisInput").value.trim();
    const advice = document.getElementById("rxAdviceInput").value.trim();
    const medRows = [...document.querySelectorAll(".rx-med-row")].map((row) => ({
      name: row.querySelector(".rx-med-name").value.trim(),
      dosage: row.querySelector(".rx-med-dosage").value.trim(),
      duration: row.querySelector(".rx-med-duration").value.trim(),
      notes: row.querySelector(".rx-med-notes").value.trim()
    })).filter((m) => m.name);

    if (!patientName || medRows.length === 0) {
      showToast("Please select a patient and add at least one medicine.", "error");
      return;
    }

    try {
      const rxId = `PRE${Math.floor(1000 + Math.random() * 9000)}`;
      const patObj = knownPatients.find((p) => (p.fullName || "").trim().toLowerCase() === patientName.trim().toLowerCase()) || {};
      const drLabel = `Dr. ${(profile.fullName || "").replace(/^dr\.?\s*/i, "").trim()}`;
      await addDoc(collection(db, "prescriptions"), {
        rxId,
        doctorId: user.uid,
        doctorName: drLabel,
        department: profile.specialization || "General Medicine",
        patientId: patObj.uid || "",
        patientEmail: patObj.email || "",
        patientName,
        diagnosis: diagnosis || "Clinical Consultation",
        medicines: medRows,
        advice,
        signatureData: canvas && hasDrawn ? canvas.toDataURL("image/png") : "",
        date: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
        createdAt: new Date().toISOString()
      });

      const nowIso = new Date().toISOString();
      await Promise.all([
        addDoc(collection(db, "notifications"), {
          title: `New Prescription #${rxId}`,
          message: `${drLabel} issued a prescription for ${diagnosis || "your consultation"}.`,
          type: "report",
          targetRole: "PATIENT",
          patientId: patObj.uid || "",
          patientEmail: patObj.email || "",
          patientName,
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: `Prescription #${rxId} Issued`,
          message: `${drLabel} issued a prescription to ${patientName}.`,
          type: "report",
          targetRole: "ADMIN",
          read: false,
          createdAt: nowIso
        })
      ]).catch(() => {});

      e.target.reset();
      resetMedRows();
      if (canvas) {
        canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
        hasDrawn = false;
      }
      window.bootstrap?.Modal.getInstance(document.getElementById("newRxModal"))?.hide();
      showToast(`Prescription #${rxId} saved!`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

// ================= PAGE 7: PATIENTS LIST (MEDASH CARDS GRID) =================
function initPatientsListPage() {
  if (!document.getElementById("doctorPatientsPage")) return;

  let patients = [];
  let rawPatientsDocs = [];
  let rawPatientUsersDocs = [];
  const grid = document.getElementById("patientsCardsGrid");
  const searchEl = document.getElementById("patientSearchInput");
  const genderEl = document.getElementById("patientGenderFilter");
  const statusEl = document.getElementById("patientStatusFilter");

  const cleanGenderLabel = (raw) => {
    const g = String(raw || "").trim().toLowerCase();
    if (g === "male") return "Male";
    if (g === "female") return "Female";
    if (g === "other") return "Other";
    return "";
  };

  function rebuildMergedPatients() {
    const mergedMap = new Map();
    const emailToKey = new Map();
    const userByEmail = new Map();

    rawPatientUsersDocs.forEach((u) => {
      const uid = (u.uid || u.id || "").trim();
      const email = (u.email || "").toLowerCase().trim();
      const uGender = cleanGenderLabel(u.gender);
      const entry = {
        ...u,
        id: uid,
        uid,
        gender: uGender,
        status: u.status || "Active",
        _fromUsersOnly: true
      };
      if (uid) mergedMap.set(uid, entry);
      if (email) {
        emailToKey.set(email, uid);
        userByEmail.set(email, u);
      }
    });

    rawPatientsDocs.forEach((p) => {
      const uid = (p.uid || p.patientId || "").trim();
      const email = (p.email || "").toLowerCase().trim();
      const matchKey =
        (uid && mergedMap.has(uid) ? uid : null) ||
        (email && emailToKey.has(email) ? emailToKey.get(email) : null) ||
        (mergedMap.has(p.id) ? p.id : null);

      const existing = matchKey ? mergedMap.get(matchKey) : null;
      const pGender = cleanGenderLabel(p.gender);
      const resolvedGender = pGender || cleanGenderLabel(existing?.gender) || "";
      const resolvedUid = uid || existing?.uid || userByEmail.get(email)?.id || "";
      const combined = {
        ...(existing || {}),
        ...p,
        id: p.id,
        uid: resolvedUid,
        gender: resolvedGender,
        photoURL: p.photoURL || existing?.photoURL || "",
        bloodGroup: p.bloodGroup || existing?.bloodGroup || "",
        emergencyContact: p.emergencyContact || existing?.emergencyContact || "",
        allergies: p.allergies || existing?.allergies || "None",
        mrn: p.mrn || existing?.mrn || "",
        status: p.status || existing?.status || "Active",
        _fromUsersOnly: false
      };

      if (matchKey && matchKey !== p.id) {
        mergedMap.delete(matchKey);
      }
      mergedMap.set(p.id, combined);
    });

    patients = Array.from(mergedMap.values());
    renderCards();
  }

  function renderCards() {
    if (!grid) return;
    const term = (searchEl?.value || "").toLowerCase().trim();
    const gF = (genderEl?.value || "").trim().toLowerCase();
    const sF = (statusEl?.value || "").trim().toLowerCase();

    const filtered = patients.filter((p) => {
      const mText = !term || `${p.fullName || ""} ${p.mrn || ""} ${p.bloodGroup || ""}`.toLowerCase().includes(term);
      const pGender = cleanGenderLabel(p.gender).toLowerCase();
      const mGender = !gF || pGender === gF;
      const mStatus = !sF || (p.status || "Active").trim().toLowerCase() === sF;
      return mText && mGender && mStatus;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="col-12 text-center text-muted py-5">No matching patients found.</div>`;
      return;
    }

    grid.innerHTML = filtered.map((p) => {
      const status = p.status || "Active";
      const isActive = status.toLowerCase() === "active";
      const displayGender = cleanGenderLabel(p.gender) || "—";
      const cardPhoto = (p.photoURL || "").trim() || avatarUrl(p.fullName);
      return `
        <div class="col-xl-3 col-lg-4 col-md-6 searchable-card">
          <div class="medash-patient-card p-4 h-100 d-flex flex-column">
            <span class="badge position-absolute top-0 end-0 m-3 rounded-pill ${isActive ? "bg-success-subtle text-success" : "bg-secondary-subtle text-secondary"}">
              <i class="fa-solid fa-circle me-1" style="font-size:7px;"></i>${status}
            </span>
            <div class="text-center mt-2 mb-3">
              <img src="${cardPhoto}" class="rounded-circle shadow-sm mb-2" width="76" height="76" style="object-fit:cover;">
              <h6 class="fw-bold mb-0">${p.fullName || "Patient"}</h6>
              <small class="text-primary fw-semibold">${p.mrn || "—"}</small>
            </div>
            <div class="bg-light rounded-3 p-2 mb-3 small">
              <div class="d-flex justify-content-between"><span class="text-muted">Age / Gender</span><strong>${p.age || "—"} yrs · ${displayGender}</strong></div>
              <div class="d-flex justify-content-between mt-1"><span class="text-muted">Blood Group</span><strong class="text-danger">${p.bloodGroup || "—"}</strong></div>
            </div>
            <button class="mv-btn-gradient w-100 mt-auto view-patient-btn" data-id="${p.id}">View Profile</button>
          </div>
        </div>`;
    }).join("");

    grid.querySelectorAll(".view-patient-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pat = patients.find((x) => x.id === btn.dataset.id);
        if (!pat) return;
        const body = document.getElementById("patientProfileModalBody");
        const curGenderNorm = cleanGenderLabel(pat.gender).toLowerCase();
        const modalPhoto = (pat.photoURL || "").trim() || avatarUrl(pat.fullName);
        if (body) {
          body.innerHTML = `
            <div class="d-flex align-items-center gap-3 mb-4 pb-3 border-bottom">
              <img src="${modalPhoto}" class="rounded-circle" width="68" height="68" style="object-fit:cover;">
              <div>
                <h5 class="fw-bold mb-1">${pat.fullName || "Patient"}</h5>
                <span class="badge bg-primary-subtle text-primary me-2">${pat.mrn || "—"}</span>
                <span class="badge bg-danger-subtle text-danger">${pat.bloodGroup || "—"}</span>
              </div>
            </div>
            <div class="row g-3 small mb-3">
              <div class="col-6"><strong>Age:</strong> ${pat.age || "N/A"}</div>
              <div class="col-6 d-flex align-items-center gap-2">
                <strong>Gender:</strong>
                <select id="modalEditPatGender" class="form-select form-select-sm rounded-pill" style="width:auto;" data-id="${pat.id}">
                  <option value="" ${!curGenderNorm ? "selected" : ""}>Not Specified</option>
                  <option value="Male" ${curGenderNorm === "male" ? "selected" : ""}>Male</option>
                  <option value="Female" ${curGenderNorm === "female" ? "selected" : ""}>Female</option>
                  <option value="Other" ${curGenderNorm === "other" ? "selected" : ""}>Other</option>
                </select>
              </div>
              <div class="col-6"><strong>Emergency Contact:</strong> ${pat.emergencyContact || "N/A"}</div>
              <div class="col-6"><strong>Allergies:</strong> ${pat.allergies || "None"}</div>
            </div>
            <div class="d-flex justify-content-between align-items-center pt-3 border-top">
              <button class="btn btn-sm btn-outline-secondary rounded-pill toggle-pat-status-btn" data-id="${pat.id}" data-name="${pat.fullName || "Patient"}" data-next="${(pat.status || "Active") === "Active" ? "Discharged" : "Active"}">
                Mark as ${(pat.status || "Active") === "Active" ? "Discharged" : "Active"}
              </button>
              <a href="./prescriptions.html?patient=${encodeURIComponent(pat.fullName || "")}" class="mv-btn-gradient text-decoration-none">Write Prescription</a>
            </div>`;
          body.querySelector("#modalEditPatGender")?.addEventListener("change", async (e) => {
            const newG = cleanGenderLabel(e.target.value);
            try {
              const patUpdate = pat._fromUsersOnly
                ? {
                    uid: pat.uid || pat.id,
                    fullName: pat.fullName || "Patient",
                    email: (pat.email || "").toLowerCase(),
                    mrn: pat.mrn || `MRN-${Math.floor(10000 + Math.random() * 90000)}`,
                    age: pat.age || "",
                    bloodGroup: pat.bloodGroup || "O+",
                    emergencyContact: pat.emergencyContact || "",
                    allergies: pat.allergies || "None",
                    status: pat.status || "Active",
                    createdAt: pat.createdAt || new Date().toISOString(),
                    gender: newG || "Not Specified"
                  }
                : { gender: newG || "Not Specified" };
              await setDoc(doc(db, "patients", pat.id), patUpdate, { merge: true });

              const targetUid =
                pat.uid ||
                rawPatientUsersDocs.find(
                  (u) =>
                    u.id === pat.id ||
                    (pat.email && (u.email || "").toLowerCase() === pat.email.toLowerCase())
                )?.id;
              if (targetUid) {
                await setDoc(doc(db, "users", targetUid), { gender: newG }, { merge: true }).catch(() => {});
              }

              pat.gender = newG;
              pat._fromUsersOnly = false;
              renderCards();
              showToast(`Patient gender updated to ${newG || "Not Specified"}`);
            } catch (err) {
              showToast(err.message || "Failed to update gender", "error");
            }
          });
          body.querySelector(".toggle-pat-status-btn")?.addEventListener("click", async (e) => {
            const b = e.currentTarget;
            try {
              const statusPayload = pat._fromUsersOnly
                ? {
                    uid: pat.uid || pat.id,
                    fullName: pat.fullName || "Patient",
                    email: (pat.email || "").toLowerCase(),
                    mrn: pat.mrn || `MRN-${Math.floor(10000 + Math.random() * 90000)}`,
                    status: b.dataset.next
                  }
                : { status: b.dataset.next };
              await setDoc(doc(db, "patients", b.dataset.id), statusPayload, { merge: true });
              await addDoc(collection(db, "notifications"), {
                title: "Patient Status Updated",
                message: `${b.dataset.name} was marked as ${b.dataset.next}.`,
                type: "system",
                targetRole: "ADMIN",
                read: false,
                createdAt: new Date().toISOString()
              }).catch(() => {});
              window.bootstrap?.Modal.getInstance(document.getElementById("patientProfileModal"))?.hide();
              showToast(`Patient marked ${b.dataset.next}`);
            } catch (err) {
              showToast(err.message || "Failed to update status", "error");
            }
          });
        }
        window.bootstrap?.Modal.getOrCreateInstance(document.getElementById("patientProfileModal"))?.show();
      });
    });
  }

  onSnapshot(collection(db, "patients"), (snap) => {
    rawPatientsDocs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    rebuildMergedPatients();
  });

  onSnapshot(collection(db, "users"), (snap) => {
    rawPatientUsersDocs = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((u) => (u.role || "").toLowerCase().trim() === "patient");
    rebuildMergedPatients();
  }, () => {});

  [searchEl, genderEl, statusEl].forEach((el) => {
    el?.addEventListener("input", renderCards);
    el?.addEventListener("change", renderCards);
  });
}

// ================= PAGE 8: INVOICES (DOCTRIS STYLE + PDF) =================
function initInvoicesPage(user, profile) {
  if (!document.getElementById("doctorInvoicesPage")) return;

  let invoices = [];
  const tbody = document.getElementById("docInvoicesTableBody");
  const searchEl = document.getElementById("docInvSearch");
  const statusEl = document.getElementById("docInvStatusFilter");

  function render() {
    const total = invoices.reduce((s, i) => s + (Number(i.amount) || 0), 0);
    const paid = invoices.filter((i) => i.status === "Paid").reduce((s, i) => s + (Number(i.amount) || 0), 0);
    const pending = total - paid;

    const tEl = document.getElementById("docInvTotal");
    const pEl = document.getElementById("docInvPaid");
    const uEl = document.getElementById("docInvPending");
    if (tEl) tEl.textContent = `$${total.toLocaleString()}`;
    if (pEl) pEl.textContent = `$${paid.toLocaleString()}`;
    if (uEl) uEl.textContent = `$${pending.toLocaleString()}`;

    if (!tbody) return;
    const term = (searchEl?.value || "").toLowerCase().trim();
    const st = statusEl?.value || "";
    const filtered = invoices.filter((i) => (!term || `${i.txnId} ${i.patient} ${i.service}`.toLowerCase().includes(term)) && (!st || i.status === st));

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr data-keep-visible="true"><td colspan="7" class="text-center text-muted py-4">No invoices found.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((inv) => {
      const cls = inv.status === "Paid" ? "status-paid" : inv.status === "Partial" ? "status-partial" : "status-unpaid";
      return `
        <tr>
          <td class="fw-bold text-primary">${inv.txnId || "INV-0001"}</td>
          <td><div class="fw-semibold">${inv.patient || "Patient"}</div><small class="text-muted">${inv.mrn || ""}</small></td>
          <td><span class="service-chip service-consultation">${inv.service || "Consultation"}</span></td>
          <td class="small text-muted">${inv.created || "Today"}</td>
          <td><strong>$${inv.amount || 0}</strong> <small class="text-muted">(Rs ${((inv.amount || 0) * PKR_RATE).toLocaleString()})</small></td>
          <td><span class="status-pill ${cls}">${inv.status || "Unpaid"}</span></td>
          <td class="text-end">
            ${inv.status !== "Paid" ? `<button class="btn btn-sm btn-outline-success rounded-pill me-1 mark-paid-btn" data-id="${inv.id}">Mark Paid</button>` : ""}
            <button class="btn btn-sm btn-outline-primary rounded-pill print-inv-btn" data-id="${inv.id}"><i class="fa-solid fa-file-pdf me-1"></i>Print PDF</button>
          </td>
        </tr>`;
    }).join("");

    tbody.querySelectorAll(".print-inv-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const inv = invoices.find((x) => x.id === btn.dataset.id);
        if (inv) downloadInvoicePDF({ ...inv, doctorName: `Dr. ${profile.fullName}` });
      });
    });

    tbody.querySelectorAll(".mark-paid-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const inv = invoices.find((x) => x.id === btn.dataset.id) || {};
        await updateDoc(doc(db, "invoices", btn.dataset.id), { status: "Paid" });
        const nowIso = new Date().toISOString();
        await Promise.all([
          addDoc(collection(db, "notifications"), {
            title: `Invoice ${inv.txnId || ""} Marked Paid`,
            message: `Your invoice for ${inv.service || "Consultation"} ($${inv.amount || 0}) has been marked Paid.`,
            type: "system",
            targetRole: "PATIENT",
            patientId: inv.patientId || "",
            patientName: inv.patient || "",
            read: false,
            createdAt: nowIso
          }),
          addDoc(collection(db, "notifications"), {
            title: `Invoice ${inv.txnId || ""} Paid`,
            message: `Invoice for ${inv.patient || "Patient"} ($${inv.amount || 0}) marked Paid by doctor.`,
            type: "system",
            targetRole: "ADMIN",
            read: false,
            createdAt: nowIso
          })
        ]).catch(() => {});
        showToast("Invoice marked as Paid.");
      });
    });
  }

  onSnapshot(collection(db, "invoices"), (snap) => {
    invoices = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  });

  [searchEl, statusEl].forEach((el) => el?.addEventListener("input", render));

  document.getElementById("createDocInvoiceForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const patient = document.getElementById("invPatientInput").value.trim();
    const service = document.getElementById("invServiceSelect").value;
    const amount = Number(document.getElementById("invAmountInput").value);
    const status = document.getElementById("invStatusSelect").value;
    if (!patient || !amount) return;

    const txnId = `INV-${Math.floor(1000 + Math.random() * 9000)}`;
    const today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const nowIso = new Date().toISOString();
    await addDoc(collection(db, "invoices"), {
      txnId,
      patient,
      mrn: `MRN-${Math.floor(10000 + Math.random() * 90000)}`,
      service,
      amount,
      status,
      doctorId: user.uid,
      created: today,
      due: today,
      createdAt: nowIso
    });
    await Promise.all([
      addDoc(collection(db, "notifications"), {
        title: `New Invoice #${txnId}`,
        message: `Invoice #${txnId} for ${service} ($${amount}) — Status: ${status}.`,
        type: "system",
        targetRole: "PATIENT",
        patientName: patient,
        read: false,
        createdAt: nowIso
      }),
      addDoc(collection(db, "notifications"), {
        title: `Invoice #${txnId} Created`,
        message: `Dr. ${(profile.fullName || "").replace(/^dr\.?\s*/i, "").trim()} generated invoice #${txnId} for ${patient} ($${amount}).`,
        type: "system",
        targetRole: "ADMIN",
        read: false,
        createdAt: nowIso
      })
    ]).catch(() => {});
    e.target.reset();
    window.bootstrap?.Modal.getInstance(document.getElementById("createDocInvoiceModal"))?.hide();
    showToast(`Invoice #${txnId} created!`);
  });
}

// ================= PAGE 9: PROFILE SETTINGS =================
function compressImageToDataUrl(file, maxSize = 400, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = (ev) => {
      const img = new Image();
      img.onerror = () => resolve(ev.target.result);
      img.onload = () => {
        let { width, height } = img;
        if (width > maxSize || height > maxSize) {
          if (width >= height) {
            height = Math.round((height * maxSize) / width);
            width = maxSize;
          } else {
            width = Math.round((width * maxSize) / height);
            height = maxSize;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        let dataUrl = canvas.toDataURL("image/jpeg", quality);
        if (dataUrl.length > 350000) {
          dataUrl = canvas.toDataURL("image/jpeg", 0.65);
        }
        resolve(dataUrl);
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

async function uploadDoctorImageOrKeepDataUrl(file, fallbackDataUrl) {
  if (!file || !CLOUDINARY_URL || !CLOUDINARY_UPLOAD_PRESET) return fallbackDataUrl;
  try {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);
    const res = await fetch(CLOUDINARY_URL, { method: "POST", body: formData });
    if (!res.ok) return fallbackDataUrl;
    const json = await res.json();
    return json.secure_url || fallbackDataUrl;
  } catch (_) {
    return fallbackDataUrl;
  }
}

function initProfileSettingsPage(user, profile) {
  if (!document.getElementById("doctorProfileSettingsPage")) return;

  const preview = document.getElementById("docSettingsAvatarPreview");
  const photoInput = document.getElementById("docPhotoUpload");
  const fullNameEl = document.getElementById("docSetFullName");
  const emailEl = document.getElementById("docSetEmail");
  const phoneEl = document.getElementById("docSetPhone");
  const licenseEl = document.getElementById("docSetLicense");
  const deptEl = document.getElementById("docSetDept");
  const specEl = document.getElementById("docSetSpec");
  const qualEl = document.getElementById("docSetQual");
  const expEl = document.getElementById("docSetExp");
  const roomEl = document.getElementById("docSetRoom");
  const feeEl = document.getElementById("docSetFee");
  const hoursEl = document.getElementById("docSetHours");
  const addrEl = document.getElementById("docSetAddress");
  const bioEl = document.getElementById("docSetBio");

  let pendingPhoto = (profile.photoURL || profile.avatar || profile.profileImage || "").trim();
  let selectedFile = null;

  if (preview) preview.src = pendingPhoto || avatarUrl(profile.fullName);
  if (fullNameEl) fullNameEl.value = profile.fullName || "";
  if (emailEl) emailEl.value = profile.email || user.email || "";
  if (phoneEl) phoneEl.value = profile.phone || "";
  if (licenseEl) licenseEl.value = profile.licenseId || "";
  if (deptEl) {
    deptEl.value = profile.department || profile.specialization || profile.specialty || "General Medicine";
    deptEl.readOnly = true;
    deptEl.disabled = true;
  }
  if (specEl) {
    specEl.value = profile.specialization || profile.department || profile.specialty || "General Medicine";
    specEl.readOnly = true;
    specEl.disabled = true;
  }
  if (qualEl) qualEl.value = profile.qualifications || "";
  if (expEl) expEl.value = profile.experience ?? "";
  if (roomEl) roomEl.value = profile.room || "";
  if (feeEl) feeEl.value = profile.consultationFee ?? profile.fee ?? "";
  if (hoursEl) hoursEl.value = profile.workingHours || "";
  if (addrEl) addrEl.value = profile.clinicAddress || "";
  if (bioEl) bioEl.value = profile.bio || "";

  photoInput?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    selectedFile = file;
    try {
      pendingPhoto = await compressImageToDataUrl(file, 400, 0.82);
      if (preview) preview.src = pendingPhoto;
    } catch (err) {
      showToast(err.message || "Could not process selected image.", "error");
    }
  });

  document.getElementById("doctorProfileForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    const origBtnHtml = submitBtn ? submitBtn.innerHTML : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin me-2"></i>Saving...`;
    }

    try {
      let savedPhoto = pendingPhoto;
      if (selectedFile) {
        savedPhoto = await uploadDoctorImageOrKeepDataUrl(selectedFile, pendingPhoto);
        pendingPhoto = savedPhoto;
        selectedFile = null;
      }

      const assignedDept = (profile.department || profile.specialization || profile.specialty || "General Medicine").trim();
      const cleanName = fullNameEl.value.trim();
      const feeVal = Number(feeEl.value) || 1500;
      const nowIso = new Date().toISOString();

      // Never overwrite department or specialization from Doctor Portal (Admin-managed only)
      const editableFields = {
        fullName: cleanName,
        phone: phoneEl.value.trim(),
        licenseId: licenseEl.value.trim(),
        qualifications: qualEl.value.trim(),
        experience: Number(expEl.value) || 0,
        room: roomEl.value.trim(),
        consultationFee: feeVal,
        fee: feeVal,
        workingHours: hoursEl.value.trim(),
        clinicAddress: addrEl.value.trim(),
        bio: bioEl.value.trim(),
        photoURL: savedPhoto || "",
        avatar: savedPhoto || "",
        profileImage: savedPhoto || "",
        updatedAt: nowIso
      };

      const doctorDirectoryPayload = {
        ...editableFields,
        uid: user.uid,
        email: (profile.email || user.email || "").toLowerCase(),
        role: "DOCTOR",
        department: assignedDept,
        specialization: assignedDept,
        specialty: assignedDept,
        approvalStatus: profile.approvalStatus || "approved",
        isApproved: profile.isApproved !== false,
        status: profile.status || "active",
        isActive: profile.isActive !== false,
        createdAt: profile.createdAt || nowIso
      };

      await Promise.all([
        setDoc(doc(db, "users", user.uid), editableFields, { merge: true }),
        setDoc(doc(db, "doctors", user.uid), doctorDirectoryPayload, { merge: true })
      ]);

      Object.assign(profile, editableFields);
      if (savedPhoto) {
        localStorage.setItem(`doctorPic_${user.uid}`, savedPhoto);
      }
      if (preview) preview.src = savedPhoto || avatarUrl(cleanName);
      applyDoctorAvatarChrome(cleanName, savedPhoto);
      document.querySelectorAll(".js-doc-name").forEach((el) => {
        el.textContent = cleanName.startsWith("Dr.") ? cleanName : `Dr. ${cleanName}`;
      });

      showToast("Doctor profile and photo saved successfully!");
    } catch (err) {
      showToast("Could not update profile: " + err.message, "error");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = origBtnHtml;
      }
    }
  });
}

// ================= PAGE 10: PASSWORD SETTINGS =================
function initPasswordSettingsPage(user) {
  if (!document.getElementById("doctorPasswordSettingsPage")) return;

  const newPwInput = document.getElementById("docNewPassword");
  const fill = document.getElementById("pwStrengthFill");
  const label = document.getElementById("pwStrengthLabel");

  newPwInput?.addEventListener("input", () => {
    const val = newPwInput.value;
    let score = 0;
    if (val.length >= 6) score += 25;
    if (/[A-Z]/.test(val)) score += 25;
    if (/[0-9]/.test(val)) score += 25;
    if (/[^A-Za-z0-9]/.test(val)) score += 25;
    if (fill) {
      fill.style.width = `${score}%`;
      fill.style.backgroundColor = score <= 25 ? "#ef4444" : score <= 50 ? "#f59e0b" : score <= 75 ? "#0284c7" : "#16a34a";
    }
    if (label) {
      label.textContent = score <= 25 ? "Weak" : score <= 50 ? "Fair" : score <= 75 ? "Good" : "Strong";
    }
  });

  document.getElementById("doctorPasswordForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const curPw = document.getElementById("docCurrentPassword").value;
    const newPw = newPwInput.value;
    const confPw = document.getElementById("docConfirmPassword").value;

    if (newPw !== confPw) {
      showToast("New password and confirmation do not match.", "error");
      return;
    }

    try {
      if (user.email && curPw) {
        const cred = EmailAuthProvider.credential(user.email, curPw);
        await reauthenticateWithCredential(user, cred);
      }
      await updatePassword(user, newPw);
      e.target.reset();
      if (fill) fill.style.width = "0%";
      showToast("Password updated successfully!");
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

// ================= PAGE 11: NOTIFICATION SETTINGS =================
function initNotificationSettingsPage(user, profile) {
  if (!document.getElementById("doctorNotificationSettingsPage")) return;

  const prefs = profile.notificationSettings || { emailAlerts: true, smsUrgent: true, apptReminders: true, telehealthAlerts: true, refillAlerts: false };
  const mapIds = {
    emailAlerts: "prefEmailAlerts",
    smsUrgent: "prefSmsUrgent",
    apptReminders: "prefApptReminders",
    telehealthAlerts: "prefTelehealthAlerts",
    refillAlerts: "prefRefillAlerts"
  };

  Object.entries(mapIds).forEach(([k, id]) => {
    const el = document.getElementById(id);
    if (el) el.checked = Boolean(prefs[k]);
  });

  document.getElementById("doctorNotifPrefsForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const updated = {};
    Object.entries(mapIds).forEach(([k, id]) => {
      updated[k] = Boolean(document.getElementById(id)?.checked);
    });
    try {
      await updateDoc(doc(db, "users", user.uid), { notificationSettings: updated });
      showToast("Notification preferences saved!");
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

// ================= BOOTSTRAP =================
initDoctorShell((user, profile) => {
  initOverviewPage(user, profile);
  initAppointmentsListPage(user, profile);
  initOnlineConsultationsPage(user, profile);
  initRequestsPage(user, profile);
  initSchedulePage(user, profile);
  initPrescriptionsPage(user, profile);
  initPatientsListPage();
  initInvoicesPage(user, profile);
  initProfileSettingsPage(user, profile);
  initPasswordSettingsPage(user);
  initNotificationSettingsPage(user, profile);
});
