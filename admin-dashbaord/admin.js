import { auth, db } from "./firebase.config.js"; 
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { doc, getDoc, setDoc, collection, getDocs, addDoc, onSnapshot, query, where, orderBy, limit, updateDoc, writeBatch } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

// ================= AUTHENTICATION CHECK =================
function getRootPrefix() {
    const p = window.location.pathname;
    return /\/admin-dashbaord\/(doctors|pateint|appointment)\//.test(p) ? "../../" : "../";
}

function redirectToRoleDashboard(role) {
    const base = getRootPrefix();
    const r = (role || "").toUpperCase().trim();
    if (r === "ADMIN") {
        window.location.replace(base + "admin-dashbaord/admin.html");
    } else if (r === "DOCTOR") {
        window.location.replace(base + "doctor-dashboard/doctor-dashboard.html");
    } else if (r === "PATIENT") {
        window.location.replace(base + "patient-dashboard/patient-dashboard.html");
    } else {
        window.location.replace(base + "authi.html");
    }
}

let adminVerifyInFlight = false;
async function verifyAdminSession() {
    if (adminVerifyInFlight) return;
    adminVerifyInFlight = true;
    document.body.style.display = "none";

    try {
        if (typeof auth.authStateReady === "function") {
            await auth.authStateReady();
        }
        const user = auth.currentUser;
        if (!user) {
            window.location.replace(getRootPrefix() + "authi.html?role=ADMIN");
            return;
        }

        const userDocRef = doc(db, "users", user.uid);
        const userDocSnap = await getDoc(userDocRef);

        if (!userDocSnap.exists()) {
            await signOut(auth);
            window.location.replace(getRootPrefix() + "authi.html?role=ADMIN");
            return;
        }

        const role = (userDocSnap.data().role || "").toUpperCase().trim();
        if (role !== "ADMIN") {
            redirectToRoleDashboard(role);
            return;
        }

        document.body.style.display = "block";
    } catch (err) {
        console.error("Security check error:", err);
        window.location.replace(getRootPrefix() + "authi.html?role=ADMIN");
    } finally {
        adminVerifyInFlight = false;
    }
}

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        document.body.style.display = "none";
        window.location.replace(getRootPrefix() + "authi.html?role=ADMIN");
        return;
    }
    await verifyAdminSession();
});

window.addEventListener("pagehide", () => {
    document.body.style.display = "none";
});

window.addEventListener("pageshow", () => {
    verifyAdminSession();
});



// ================= LOGOUT FUNCTIONALITY =================
const logoutBtn = document.getElementById("logout-btn");

if (logoutBtn) {
    logoutBtn.addEventListener("click", async (e) => {
        e.preventDefault(); // Default link behavior roke ga

        try {
            await signOut(auth); // Firebase se session khatam karega
            document.body.style.display = "none";
            window.location.replace(getRootPrefix() + "authi.html?role=ADMIN");
        } catch (error) {
            console.error("Logout error:", error);
            alert("Logout nahi ho saka: " + error.message);
        }
    });
}




// Centralized list of hospital departments
const HOSPITAL_DEPARTMENTS = [
  "Cardiology",
  "Orthopedics",
  "Dermatology",
  "Pediatrics",
  "Gynecology",
  "Neurology",
  "Dentistry",
  "General Medicine",
  "ENT (Ear, Nose, Throat)"
];















// ================= LIVE KPI CARDS =================
let miniChartRegistry = {};

// 6-point gentle upward trend jo asal current value par khatam ho —
// (Firestore mein din-ba-din history nahi hai, isliye sparkline ka shape
//  approximate hai lekin last point hamesha real count hota hai)
function trendTowards(endValue) {
  const safeEnd = Math.max(Number(endValue) || 0, 1);
  const start = Math.round(safeEnd * 0.4);
  const points = [];
  for (let i = 0; i < 6; i++) {
    points.push(Math.round(start + ((safeEnd - start) * i) / 5));
  }
  return points;
}

function renderMiniChart(canvasId, dataPoints, color) {
  const canvasEl = document.getElementById(canvasId);
  if (!canvasEl || typeof Chart === 'undefined') return;

  if (miniChartRegistry[canvasId]) {
    miniChartRegistry[canvasId].destroy();
  }

  miniChartRegistry[canvasId] = new Chart(canvasEl, {
    type: 'line',
    data: {
      labels: dataPoints.map((_, i) => i),
      datasets: [{
        data: dataPoints,
        borderColor: color,
        backgroundColor: color + '22',
        borderWidth: 2,
        fill: true,
        tension: 0.4,
        pointRadius: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      scales: { x: { display: false }, y: { display: false } }
    }
  });
}

async function loadLiveDashboardStats() {
    try {
        const usersSnapshot = await getDocs(collection(db, "users"));
        let totalDoctors = 0;

        usersSnapshot.forEach((docSnap) => {
            const data = docSnap.data();
            const role = (data.role || "").toUpperCase();
            if (role === "DOCTOR") totalDoctors++;
        });

        // Patients "users" collection mein nahi, balke apni alag "patients"
        // collection mein hain, isliye unhe alag se count karte hain.
        let totalPatients = 0;
        try {
            const patientsSnapshot = await getDocs(collection(db, "patients"));
            totalPatients = patientsSnapshot.size;
        } catch (err) {
            console.error("Patients count load karne mein error aaya:", err);
        }

        const docCountElem = document.getElementById("kpiDoctorsCount");
        const patCountElem = document.getElementById("kpiPatientsCount");

        if (docCountElem) docCountElem.innerText = totalDoctors;
        if (patCountElem) patCountElem.innerText = totalPatients;

        renderMiniChart('doctorsMiniChart', trendTowards(totalDoctors), '#0d6efd');
        renderMiniChart('patientsMiniChart', trendTowards(totalPatients), '#ef4444');

    } catch (err) {
        console.error("Stats load karne mein error aaya:", err);
    }
}

window.addEventListener('DOMContentLoaded', () => {
    loadLiveDashboardStats();
    loadAppointmentsFromFirestore();
    // NOTE: "loadInvoicesFromFirestore()" yahan call ho raha tha lekin file
    // mein kahin define nahi tha — is se ReferenceError aa kar is poore
    // callback ko yahin par rok deta tha, jisse neeche wali 2 lines
    // (initStaticAnalyticsCharts, loadTopDoctorsWidget) kabhi chalti hi nahi
    // thi. Invoices asal mein "initInvoicesRealtime()" se load hoti hain,
    // jo neeche apne alag DOMContentLoaded listener mein already call ho
    // raha hai — is liye yahan se hata diya gaya.
    initStaticAnalyticsCharts();
    loadTopDoctorsWidget();
});

// ================= DOCTORS DIRECTORY WIDGET (Dashboard) =================
function formatOverviewDrName(raw) {
  const clean = (raw || "Unknown").replace(/^dr\.?\s*/i, "").trim();
  return `Dr. ${clean || "Unknown"}`;
}

function getAdminDoctorState(data = {}) {
  const approval = String(data.approvalStatus || "").toLowerCase().trim();
  const status = String(data.status || "").toLowerCase().trim();
  if (approval === "rejected" || status === "rejected") return "rejected";
  if (approval === "pending" || status === "pending") return "pending";
  if (data.isApproved === false && approval !== "approved" && status !== "approved" && status !== "active") {
    return "pending";
  }
  return "approved";
}

window.quickApproveDoctorFromOverview = async function (doctorId) {
  try {
    const [uSnap, dSnap] = await Promise.all([
      getDoc(doc(db, "users", doctorId)).catch(() => null),
      getDoc(doc(db, "doctors", doctorId)).catch(() => null)
    ]);
    const baseData = { ...(dSnap?.exists() ? dSnap.data() : {}), ...(uSnap?.exists() ? uSnap.data() : {}) };
    const cleanDept = (baseData.department || baseData.specialization || baseData.specialty || "General Medicine").trim();
    const resolvedPhoto = (baseData.photoURL || baseData.avatar || baseData.profileImage || "").trim();
    const approvalPayload = {
      approvalStatus: "approved",
      isApproved: true,
      status: "active",
      isActive: true,
      department: cleanDept,
      specialization: cleanDept,
      specialty: cleanDept,
      ...(resolvedPhoto ? { photoURL: resolvedPhoto, avatar: resolvedPhoto, profileImage: resolvedPhoto } : {})
    };
    const ops = [
      setDoc(doc(db, "doctors", doctorId), {
        uid: doctorId,
        role: "DOCTOR",
        fullName: baseData.fullName || "Doctor",
        email: (baseData.email || "").toLowerCase(),
        licenseId: baseData.licenseId || null,
        createdAt: baseData.createdAt || new Date().toISOString(),
        ...approvalPayload
      }, { merge: true })
    ];
    if (uSnap?.exists()) {
      ops.push(updateDoc(doc(db, "users", doctorId), approvalPayload));
    } else {
      ops.push(setDoc(doc(db, "users", doctorId), { uid: doctorId, role: "DOCTOR", ...baseData, ...approvalPayload }, { merge: true }));
    }
    await Promise.all(ops);

    await addDoc(collection(db, "notifications"), {
      title: "Account Approved",
      message: "Your Doctor portal account has been approved by Admin. You can now sign in and manage patients.",
      type: "system",
      targetRole: "DOCTOR",
      doctorId,
      read: false,
      createdAt: new Date().toISOString()
    });
    await loadTopDoctorsWidget();
    await loadLiveDashboardStats();
  } catch (err) {
    console.error("Quick approve error:", err);
  }
};

async function backfillDoctorsFromUsers(usersDocs, docsMap) {
  const ops = [];
  usersDocs.forEach((u) => {
    if ((u.role || "").toLowerCase().trim() !== "doctor") return;
    const key = (u.uid || u.id || "").trim();
    if (!key) return;
    const existing = docsMap.get(key);
    const resolvedPhoto = (u.photoURL || u.avatar || u.profileImage || existing?.photoURL || existing?.avatar || existing?.profileImage || "").trim();
    const cleanDept = (u.department || existing?.department || u.specialization || existing?.specialization || u.specialty || existing?.specialty || "General Medicine").trim();
    const state = getAdminDoctorState(existing ? { ...existing, ...u } : u);
    const isApproved = state === "approved";
    const needsSync =
      !existing ||
      !existing.uid ||
      !existing.department ||
      !existing.specialization ||
      (resolvedPhoto && !existing.photoURL);
    if (needsSync) {
      ops.push(
        setDoc(doc(db, "doctors", key), {
          uid: key,
          fullName: u.fullName || existing?.fullName || "Doctor",
          email: (u.email || existing?.email || "").toLowerCase(),
          department: cleanDept,
          specialization: cleanDept,
          specialty: cleanDept,
          licenseId: u.licenseId ?? existing?.licenseId ?? null,
          ...(resolvedPhoto ? { photoURL: resolvedPhoto, avatar: resolvedPhoto, profileImage: resolvedPhoto } : {}),
          role: "DOCTOR",
          approvalStatus: isApproved ? "approved" : state,
          isApproved,
          status: isApproved ? "active" : state,
          isActive: isApproved,
          createdAt: u.createdAt || existing?.createdAt || new Date().toISOString()
        }, { merge: true }).catch(() => {})
      );
    }
  });
  if (ops.length > 0) await Promise.all(ops);
}

async function loadTopDoctorsWidget() {
  const container = document.getElementById('topDoctorsContainer');
  if (!container) return;

  function avatarUrl(name) {
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || "Doctor")}&background=e0e7ff&color=4338ca&size=128`;
  }

  function starsHtml(rating) {
    const full = Math.round(rating);
    let html = '';
    for (let i = 1; i <= 5; i++) {
      html += `<i class="fa-${i <= full ? 'solid' : 'regular'} fa-star"></i>`;
    }
    return html;
  }

  try {
    const [usersSnap, docsSnap] = await Promise.all([
      getDocs(collection(db, "users")),
      getDocs(collection(db, "doctors")).catch(() => ({ docs: [] }))
    ]);
    const usersDocs = usersSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const doctorsDocsMap = new Map();
    docsSnap.docs.forEach((d) => {
      const data = { id: d.id, ...d.data() };
      doctorsDocsMap.set((data.uid || d.id).trim(), data);
    });
    backfillDoctorsFromUsers(usersDocs, doctorsDocsMap).catch(() => {});

    const mergedMap = new Map();
    usersDocs.forEach((data) => {
      if ((data.role || "").toLowerCase().trim() === "doctor") {
        const key = (data.uid || data.id).trim();
        mergedMap.set(key, { ...data, id: key });
      }
    });
    docsSnap.docs.forEach((d) => {
      const data = { id: d.id, ...d.data() };
      const key = (data.uid || d.id).trim();
      const existing = mergedMap.get(key);
      const resolvedPhoto = (data.photoURL || data.avatar || data.profileImage || existing?.photoURL || existing?.avatar || existing?.profileImage || "").trim();
      mergedMap.set(key, {
        ...(existing || {}),
        ...data,
        ...(existing ? { approvalStatus: existing.approvalStatus || data.approvalStatus, isApproved: existing.isApproved ?? data.isApproved, status: existing.status || data.status } : {}),
        id: key,
        ...(resolvedPhoto ? { photoURL: resolvedPhoto, avatar: resolvedPhoto, profileImage: resolvedPhoto } : {})
      });
    });

    const allDoctors = Array.from(mergedMap.values())
      .sort((a, b) => {
        const aPend = getAdminDoctorState(a) === "pending" ? 0 : 1;
        const bPend = getAdminDoctorState(b) === "pending" ? 0 : 1;
        return aPend - bPend;
      });

    if (allDoctors.length === 0) {
      container.innerHTML = `<div class="col-12 text-center text-muted py-3">No doctors registered yet.</div>`;
      return;
    }

    const doctors = allDoctors.slice(0, 4);

    container.innerHTML = doctors.map((data) => {
      const name = formatOverviewDrName(data.fullName);
      const specialization = (data.department || data.specialization || data.specialty || "General Medicine").trim();
      const rating = data.rating || 4.5;
      const image = data.photoURL || data.avatar || data.profileImage || avatarUrl(data.fullName);
      const isPending = getAdminDoctorState(data) === "pending";

      return `
        <div class="col-xl-3 col-md-6">
          <div class="doctor-mini-card flex-column align-items-stretch">
            <div class="d-flex align-items-center gap-3">
              <img src="${image}" class="doctor-avatar" alt="${name}">
              <div class="min-w-0">
                <p class="doctor-name text-truncate mb-1">${name}</p>
                <span class="doctor-spec-badge" style="background:#e0f2fe; color:#0284c7;">${specialization}</span>
                <div class="doctor-stars mt-1">
                  ${starsHtml(rating)}
                  <span class="text-muted" style="font-size:11px;">(${rating})</span>
                </div>
              </div>
            </div>
            ${isPending ? `
              <div class="d-flex align-items-center justify-content-between gap-2 mt-2 pt-2 border-top">
                <span class="badge bg-warning-subtle text-warning rounded-pill" style="font-size:10.5px;">Pending Approval</span>
                <button type="button" class="btn btn-success btn-sm rounded-pill px-3 py-1 fw-semibold" style="font-size:11px;" onclick="window.quickApproveDoctorFromOverview('${data.id}')">
                  <i class="fa-solid fa-check me-1"></i>Approve
                </button>
              </div>
            ` : ""}
          </div>
        </div>
      `;
    }).join('');

  } catch (err) {
    console.error("Top doctors widget load karne mein error aaya:", err);
  }
}

// ================= RECENT APPOINTMENTS WIDGET =================
function loadAppointmentsFromFirestore() {
  const tableBody = document.getElementById('recentAppointmentsTableBody');
  if (!tableBody) return;

  function avatarUrl(name) {
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || "User")}&background=e0e7ff&color=4338ca&size=64`;
  }

  let doctorNameLookup = {};
  onSnapshot(collection(db, "users"), (userSnap) => {
    const nextMap = {};
    userSnap.forEach((u) => {
      const d = u.data();
      if ((d.role || "").toUpperCase() === "DOCTOR") {
        nextMap[u.id] = formatOverviewDrName(d.fullName);
      }
    });
    doctorNameLookup = nextMap;
  });

  onSnapshot(collection(db, "appointments"), (snapshot) => {
    tableBody.innerHTML = "";

    const appointmentsCountElem = document.getElementById('kpiAppointmentsCount');
    if (appointmentsCountElem) appointmentsCountElem.innerText = snapshot.size;
    renderMiniChart('appointmentsMiniChart', trendTowards(snapshot.size), '#0dcaf0');

    if (snapshot.empty) {
      tableBody.innerHTML = `<tr><td colspan="5" class="text-center text-muted py-4">No appointments found.</td></tr>`;
      return;
    }

    const docs = snapshot.docs.slice().sort((a, b) => {
      const da = a.data().createdAt?.toMillis ? a.data().createdAt.toMillis() : (new Date(a.data().createdAt || 0).getTime() || 0);
      const db_ = b.data().createdAt?.toMillis ? b.data().createdAt.toMillis() : (new Date(b.data().createdAt || 0).getTime() || 0);
      return db_ - da;
    });

    docs.slice(0, 8).forEach((docSnap) => {
      const appt = docSnap.data();
      let badgeClass = "status-checked-in";
      const st = (appt.status || "Pending").toLowerCase();
      if (st === "pending" || st === "scheduled") badgeClass = "status-checked-in";
      else if (st === "confirmed") badgeClass = "status-in-consultation";
      else if (st === "completed") badgeClass = "status-completed";
      else if (st === "cancelled") badgeClass = "status-cancelled";

      const resolvedDocName =
        (appt.doctorName && !/^[A-Za-z0-9]{20,}$/.test(appt.doctorName) ? appt.doctorName : null) ||
        doctorNameLookup[appt.doctorId] ||
        doctorNameLookup[appt.doctor] ||
        (appt.doctor && !/^[A-Za-z0-9]{20,}$/.test(appt.doctor) ? appt.doctor : null) ||
        "Assigned Doctor";

      const dateTimeDisplay = appt.date
        ? `${appt.date}<br><span class="text-muted" style="font-size:11.5px;">${appt.time || appt.timeSlot || ''}</span>`
        : 'N/A';

      const row = document.createElement('tr');
      row.innerHTML = `
        <td>
          <div class="mv-person">
            <img src="${avatarUrl(appt.patientName)}" alt="">
            <div>
              <span class="name">${appt.patientName || 'N/A'}</span>
              <span class="sub">ID #${docSnap.id.slice(0, 6)}</span>
            </div>
          </div>
        </td>
        <td>
          <div class="mv-person">
            <img src="${avatarUrl(resolvedDocName)}" alt="">
            <div>
              <span class="name">${resolvedDocName}</span>
              <span class="sub">${appt.reason ? appt.reason.slice(0, 24) : 'Consultation'}</span>
            </div>
          </div>
        </td>
        <td><span class="dept-tag">${appt.department || 'General'}</span></td>
        <td>${dateTimeDisplay}</td>
        <td><span class="status-pill ${badgeClass}">${appt.status || 'Pending'}</span></td>
      `;
      tableBody.appendChild(row);
    });
  });
}

// ================= NAVIGATION & THEME TOGGLE =================

// ---- Hospital Visits + Operation Success charts ----
// NOTE: Firestore mein abhi per-day "in-patient/out-patient" ya "operation
// success" ka koi collection nahi hai, isliye ye demo/placeholder data se
// bane hain — jab wo data available ho to yahan real query laga dena.
function initStaticAnalyticsCharts() {
  const visitsEl = document.getElementById('hospitalVisitsChart');
  if (visitsEl && typeof Chart !== 'undefined') {
    new Chart(visitsEl, {
      type: 'bar',
      data: {
        labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        datasets: [
          { label: 'In-Patient', data: [18, 22, 19, 25, 20, 14, 12], backgroundColor: '#0d6efd', borderRadius: 6 },
          { label: 'Out-Patient', data: [32, 28, 35, 30, 38, 24, 20], backgroundColor: '#00b4d8', borderRadius: 6 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false } },
          y: { beginAtZero: true, grid: { color: '#f1f5f9' } }
        }
      }
    });
  }

  const successEl = document.getElementById('operationSuccessChart');
  if (successEl && typeof Chart !== 'undefined') {
    new Chart(successEl, {
      type: 'doughnut',
      data: {
        labels: ['Success', 'Other'],
        datasets: [{ data: [94, 6], backgroundColor: ['#16a34a', '#e2e8f0'], borderWidth: 0 }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '75%',
        plugins: { legend: { display: false }, tooltip: { enabled: false } }
      }
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const allNavLinks = document.querySelectorAll('.nav-link');
  const dropdownToggles = document.querySelectorAll('.dropdown-toggle');

  allNavLinks.forEach(link => {
    link.addEventListener('click', function () {
      allNavLinks.forEach(l => l.classList.remove('active'));
      this.classList.add('active');
    });
  });

  dropdownToggles.forEach(toggle => {
    toggle.addEventListener('click', function (e) {
      e.preventDefault();
      const parentDropdown = this.closest('.nav-item.dropdown');
      parentDropdown.classList.toggle('show-dropdown');
    });
  });
});

const themeToggle = document.getElementById('theme-toggle');
const savedTheme = localStorage.getItem('theme');
if (savedTheme === 'dark') {
  document.body.classList.add('dark-theme');
  if (themeToggle) themeToggle.checked = true;
}

if (themeToggle) {
  themeToggle.addEventListener('change', () => {
    if (themeToggle.checked) {
      document.body.classList.add('dark-theme');
      localStorage.setItem('theme', 'dark');
    } else {
      document.body.classList.remove('dark-theme');
      localStorage.setItem('theme', 'light');
    }
  });
}

// ================= NOTIFICATIONS (Firebase Firestore, Real-time) =================
(function () {
  const dropdownContainer = document.getElementById('notifContainer');
  const fullPageContainer = document.getElementById('notifications-container');
  const notifContainers = [dropdownContainer, fullPageContainer].filter(Boolean);
  const notifDot = document.querySelector('.notification-dot');
  const markAllBtn = document.getElementById('mark-all-read') || document.getElementById('notifMarkAll');
  const clearAllBtn = document.getElementById('clear-all');

  if (!notifContainers.length) return;

  // Inject "Mark all read" button into dropdown header if absent
  const notifHeader = document.querySelector('.notif-dropdown-menu .notif-header');
  if (notifHeader && !notifHeader.querySelector('.notif-mark-all') && !document.getElementById('notifMarkAll')) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'notif-mark-all';
    btn.id = 'notifMarkAll';
    btn.textContent = 'Mark all read';
    notifHeader.appendChild(btn);
  }

  let liveNotifications = [];

  const TYPE_ICON = {
    appointment: { icon: 'fa-calendar-check',       bg: '#e0f2fe', color: '#0284c7' },
    schedule:    { icon: 'fa-calendar-days',        bg: '#e0f2fe', color: '#0284c7' },
    message:     { icon: 'fa-comment-dots',         bg: '#ede9fe', color: '#7c3aed' },
    report:      { icon: 'fa-file-medical',         bg: '#dcfce7', color: '#16a34a' },
    alert:       { icon: 'fa-triangle-exclamation', bg: '#fee2e2', color: '#dc2626' },
    system:      { icon: 'fa-gear',                 bg: '#f1f5f9', color: '#475569' },
    default:     { icon: 'fa-bell',                 bg: '#e0f2fe', color: '#0284c7' }
  };

  function toMillis(value) {
    if (!value) return 0;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (value.seconds) return value.seconds * 1000;
    const t = new Date(value).getTime();
    return isNaN(t) ? 0 : t;
  }

  function timeAgo(value) {
    const ms = toMillis(value);
    if (!ms) return 'Just now';
    const seconds = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (seconds < 60) return 'Just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return new Date(ms).toLocaleDateString();
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function compactAvatarOrIcon(notif) {
    if (notif.avatar) {
      return `<img src="${notif.avatar}" alt="" class="notif-item-icon" style="object-fit: cover;">`;
    }
    const cfg = TYPE_ICON[notif.type] || TYPE_ICON.default;
    return `
      <div class="notif-item-icon" style="background:${cfg.bg}; color:${cfg.color};">
        <i class="fa-solid ${cfg.icon}"></i>
      </div>`;
  }

  function fullAvatarOrIcon(notif) {
    if (notif.avatar) {
      return `<img src="${notif.avatar}" alt="" class="rounded-circle me-3 flex-shrink-0" width="40" height="40" style="object-fit: cover;">`;
    }
    const cfg = TYPE_ICON[notif.type] || TYPE_ICON.default;
    return `
      <div class="me-3 d-flex align-items-center justify-content-center rounded-circle flex-shrink-0"
           style="width:40px; height:40px; background:${cfg.bg}; color:${cfg.color}; font-size:15px;">
        <i class="fa-solid ${cfg.icon}"></i>
      </div>`;
  }

  function renderNotifications() {
    if (liveNotifications.length === 0) {
      if (dropdownContainer) dropdownContainer.innerHTML = `<div class="text-center text-muted py-4 small">No notifications yet.</div>`;
      if (fullPageContainer) fullPageContainer.innerHTML = `<p class="text-center text-muted py-4 mb-0">No notifications yet.</p>`;
      updateBadge();
      return;
    }

    if (dropdownContainer) {
      dropdownContainer.innerHTML = liveNotifications.slice(0, 10).map(notif => `
        <div class="notif-dropdown-item ${notif.read ? '' : 'unread'}" data-id="${notif.id}">
          ${compactAvatarOrIcon(notif)}
          <div class="notif-item-content">
            <div class="notif-item-title">${escapeHtml(notif.title || 'Notification')}</div>
            ${notif.message ? `<div class="notif-item-msg">${escapeHtml(notif.message)}</div>` : ''}
            <div class="notif-item-time"><i class="fa-regular fa-clock me-1"></i>${timeAgo(notif.createdAt)}</div>
          </div>
          ${!notif.read ? '<span class="notif-unread-dot" title="Unread"></span>' : ''}
        </div>
      `).join('');
    }

    if (fullPageContainer) {
      fullPageContainer.innerHTML = liveNotifications.map(notif => `
        <div class="d-flex align-items-center justify-content-between p-3 border-bottom notif-row ${notif.read ? 'mb-2' : 'bg-light rounded-3 mb-2 border-0'}" data-id="${notif.id}" style="cursor:pointer;">
          <div class="d-flex align-items-center min-w-0">
            ${fullAvatarOrIcon(notif)}
            <div class="min-w-0">
              <div class="fw-semibold text-dark" style="font-size:14px;">${escapeHtml(notif.title || 'Notification')}</div>
              ${notif.message ? `<div class="text-muted" style="font-size:13px;">${escapeHtml(notif.message)}</div>` : ''}
              <small class="text-muted" style="font-size:11.5px;"><i class="fa-regular fa-clock me-1"></i>${timeAgo(notif.createdAt)}</small>
            </div>
          </div>
          <div class="d-flex align-items-center gap-2 flex-shrink-0 ms-2">
            ${!notif.read ? '<span class="badge bg-primary-subtle text-primary rounded-pill" style="font-size:11px;">Unread</span>' : '<span class="text-muted small">Read</span>'}
          </div>
        </div>
      `).join('');
    }

    updateBadge();
  }

  function updateBadge() {
    if (!notifDot) return;
    const unreadCount = liveNotifications.filter(n => !n.read).length;

    if (unreadCount === 0) {
      notifDot.style.display = 'none';
      notifDot.classList.add('hidden');
      notifDot.classList.remove('has-count');
      notifDot.textContent = '';
    } else {
      notifDot.style.display = 'flex';
      notifDot.classList.remove('hidden');
      notifDot.classList.add('has-count');
      notifDot.textContent = unreadCount > 9 ? '9+' : String(unreadCount);
    }
  }

  async function markAsRead(id) {
    if (!id) return;
    try {
      await updateDoc(doc(db, "notifications", id), { read: true });
    } catch (err) {
      console.error("Notification read update error:", err);
    }
  }

  async function markAllAsRead(e) {
    if (e) e.preventDefault();
    const unread = liveNotifications.filter(n => !n.read);
    if (!unread.length) return;
    try {
      for (let i = 0; i < unread.length; i += 400) {
        const batch = writeBatch(db);
        unread.slice(i, i + 400).forEach(n => batch.update(doc(db, "notifications", n.id), { read: true }));
        await batch.commit();
      }
    } catch (err) {
      console.error("Mark all read error:", err);
    }
  }

  async function clearAllNotifications(e) {
    if (e) e.preventDefault();
    if (!liveNotifications.length) return;
    try {
      for (let i = 0; i < liveNotifications.length; i += 400) {
        const batch = writeBatch(db);
        liveNotifications.slice(i, i + 400).forEach(n => batch.delete(doc(db, "notifications", n.id)));
        await batch.commit();
      }
    } catch (err) {
      console.error("Clear notifications error:", err);
    }
  }

  notifContainers.forEach(container => {
    container.addEventListener('click', (e) => {
      const row = e.target.closest('[data-id]');
      if (!row) return;
      markAsRead(row.getAttribute('data-id'));
    });
  });

  if (markAllBtn) markAllBtn.addEventListener('click', markAllAsRead);
  const headerMarkAll = document.getElementById('notifMarkAll');
  if (headerMarkAll && headerMarkAll !== markAllBtn) {
    headerMarkAll.addEventListener('click', markAllAsRead);
  }
  if (clearAllBtn) clearAllBtn.addEventListener('click', clearAllNotifications);

  try {
    onSnapshot(collection(db, "notifications"), (snapshot) => {
      liveNotifications = snapshot.docs
        .map(docSnap => ({ id: docSnap.id, ...docSnap.data() }))
        .filter(n => !n.targetRole || n.targetRole === "ADMIN")
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt))
        .slice(0, 50);
      renderNotifications();
    }, (err) => {
      console.error("Notifications listener error:", err);
      const errHtml = `<p class="text-center text-muted py-4 mb-0 small">Unable to load notifications.</p>`;
      notifContainers.forEach(container => { container.innerHTML = errHtml; });
    });
  } catch (err) {
    console.error("Notifications setup error:", err);
  }
})();

// ================= SIDEBAR & RESPONSIVENESS =================
const sidebarEl = document.querySelector('.sidebar');
const sidebarToggleBtn = document.getElementById('sidebarToggleBtn');
const sidebarBackdrop = document.getElementById('sidebarBackdrop');

function openSidebar() {
  sidebarEl?.classList.add('sidebar-open');
  sidebarBackdrop?.classList.add('show');
}

function closeSidebar() {
  sidebarEl?.classList.remove('sidebar-open');
  sidebarBackdrop?.classList.remove('show');
}

sidebarToggleBtn?.addEventListener('click', () => {
  if (sidebarEl?.classList.contains('sidebar-open')) {
    closeSidebar();
  } else {
    openSidebar();
  }
});

sidebarBackdrop?.addEventListener('click', closeSidebar);

const sidebarCollapseBtn = document.getElementById('sidebarCollapseBtn');
if (sidebarEl && localStorage.getItem('sidebarCollapsed') === 'true') {
  sidebarEl.classList.add('collapsed');
}

sidebarCollapseBtn?.addEventListener('click', () => {
  sidebarEl?.classList.toggle('collapsed');
  localStorage.setItem('sidebarCollapsed', sidebarEl?.classList.contains('collapsed'));
});

// Dynamic Greeting
const greetingElement = document.getElementById('greetingText');
if (greetingElement) {
    const hours = new Date().getHours();
    let timeGreeting = "Good morning";
    if (hours >= 12 && hours < 17) {
        timeGreeting = "Good afternoon";
    } else if (hours >= 17) {
        timeGreeting = "Good evening";
    }
    greetingElement.textContent = `${timeGreeting}, Mahnoor`;
}


// ================= INVOICES (Real-time Firestore Integration) =================
const PKR_RATE = 280;
let invoicesData = []; // Hardcoded array hata kar empty array kar diya

function initInvoicesRealtime() {
  const tbody = document.getElementById('invoicesTableBody');
  const countEl = document.getElementById('totalInvoicesCount');
  const noResultsEl = document.getElementById('noInvoicesFound');
  const statusFilter = document.getElementById('statusFilter');
  const searchInput = document.getElementById('invoiceSearchInput');
  const chartEl = document.getElementById('revenueExpensesChart');

  // Pehle yahan sirf "invoicesTableBody" (Invoices page) check hota tha,
  // is liye Overview/index page (admin.html) par — jahan invoices table
  // nahi, sirf Revenue & Expenses CHART hai — yeh poora function turant
  // return ho jata tha aur onSnapshot listener kabhi lagta hi nahi tha,
  // is liye chart hamesha khaali rehta tha.
  // Ab agar table YA chart, dono mein se koi bhi is page par maujood ho,
  // to listener lag jayega.
  if (!tbody && !chartEl && !document.getElementById('kpiRevenueAmount')) return; // Is page par na table hai na revenue KPI/chart

  // Real-time listener for invoices collection
  onSnapshot(collection(db, "invoices"), (snapshot) => {
    invoicesData = [];
    snapshot.forEach((docSnap) => {
      invoicesData.push({ id: docSnap.id, ...docSnap.data() });
    });

    filterAndRenderInvoices();
  }, (err) => {
    console.error("Invoices load karne mein error aaya:", err);
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="text-center text-muted py-4">Invoices load nahi ho sakin.</td></tr>`;
  });

  // Filter & Search Event Listeners
  if (statusFilter) statusFilter.addEventListener('change', filterAndRenderInvoices);
  if (searchInput) searchInput.addEventListener('input', filterAndRenderInvoices);
}

function filterAndRenderInvoices() {
  const statusVal = document.getElementById('statusFilter')?.value || '';
  const searchVal = document.getElementById('invoiceSearchInput')?.value.toLowerCase().trim() || '';

  const filtered = invoicesData.filter(inv => {
    const matchesStatus = statusVal === '' || inv.status === statusVal;
    const matchesSearch = (inv.txnId && inv.txnId.toLowerCase().includes(searchVal)) ||
                          (inv.patient && inv.patient.toLowerCase().includes(searchVal)) ||
                          (inv.mrn && inv.mrn.toLowerCase().includes(searchVal));
    return matchesStatus && matchesSearch;
  });

  renderInvoices(filtered);
  renderSummaryCounters(invoicesData); // Summary hamesha total data par calculate hogi
  renderRevenueExpensesChart(invoicesData);
}

// ================= REVENUE & EXPENSES CHART (Overview page) =================
// NOTE: Firestore ke "invoices" collection mein sirf REVENUE ka data hai
// (amount, status, created) — "expenses" (kharche) ka koi collection ya
// field abhi tak app mein maujood nahi. Is liye:
//   - Revenue line asal Firestore invoices se, month-wise, dynamically banti hai.
//   - Expenses line filhaal 0 par flat hai (real data available nahi).
// Jab kabhi ek "expenses" collection (jaise date + amount ke sath) bana lein,
// to neeche "expensesByMonth" ki jagah wahan se asal values bhar dein.
let revenueExpensesChartInstance = null;

function renderRevenueExpensesChart(data) {
  const canvasEl = document.getElementById('revenueExpensesChart');
  if (!canvasEl || typeof Chart === 'undefined') return;

  // Pichle 6 mahinon ke labels banayein (sabse purana pehle)
  const monthLabels = [];
  const monthKeys = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    monthKeys.push(`${d.getFullYear()}-${d.getMonth()}`);
    monthLabels.push(d.toLocaleString('en-US', { month: 'short' }));
  }

  // Har mahine ka revenue total nikalein (invoice ki "created" date se)
  const revenueByMonth = new Array(monthKeys.length).fill(0);
  data.forEach(inv => {
    const rawDate = inv.createdAt || inv.created;
    if (!rawDate) return;
    const parsed = new Date(rawDate);
    if (isNaN(parsed.getTime())) return;
    const key = `${parsed.getFullYear()}-${parsed.getMonth()}`;
    const idx = monthKeys.indexOf(key);
    if (idx !== -1) {
      revenueByMonth[idx] += Number(inv.amount) || 0;
    }
  });

  // Expenses ka abhi koi real data source nahi hai — flat 0 rakha gaya hai
  const expensesByMonth = new Array(monthKeys.length).fill(0);

  if (revenueExpensesChartInstance) {
    revenueExpensesChartInstance.destroy();
  }

  revenueExpensesChartInstance = new Chart(canvasEl, {
    type: 'line',
    data: {
      labels: monthLabels,
      datasets: [
        {
          label: 'Revenue',
          data: revenueByMonth,
          borderColor: '#16a34a',
          backgroundColor: '#16a34a22',
          borderWidth: 2,
          fill: true,
          tension: 0.35,
          pointRadius: 3
        },
        {
          label: 'Expenses',
          data: expensesByMonth,
          borderColor: '#ef4444',
          backgroundColor: '#ef444422',
          borderWidth: 2,
          fill: true,
          tension: 0.35,
          pointRadius: 3
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false } },
        y: { beginAtZero: true, grid: { color: '#f1f5f9' } }
      }
    }
  });
}

function renderInvoices(data) {
  const tbody = document.getElementById('invoicesTableBody');
  const countEl = document.getElementById('totalInvoicesCount');
  const noResultsEl = document.getElementById('noInvoicesFound');

  if (countEl) countEl.textContent = data.length;
  if (!tbody) return;

  if (data.length === 0) {
    tbody.innerHTML = ``;
    if (noResultsEl) noResultsEl.classList.remove('d-none');
    return;
  }

  if (noResultsEl) noResultsEl.classList.add('d-none');

  tbody.innerHTML = data.map(inv => `
    <tr>
      <td class="ps-4"><span class="fw-semibold text-primary">${inv.txnId || 'N/A'}</span></td>
      <td>
        <div class="d-flex align-items-center gap-2">
          <div>
            <div class="fw-semibold text-dark" style="font-size: 13px;">${inv.patient || 'Unknown'}</div>
            <div class="text-muted" style="font-size: 11.5px;">${inv.mrn || '#MRN-0000'}</div>
          </div>
        </div>
      </td>
      <td><span class="service-chip">${inv.service || 'General'}</span></td>
      <td class="text-muted fs-7">${inv.created || 'N/A'}</td>
      <td class="text-muted fs-7">${inv.due || 'N/A'}</td>
      <td><span class="fw-bold text-dark">$${inv.amount || 0}</span> <span class="text-muted" style="font-size:11.5px;">(₨${((inv.amount || 0) * PKR_RATE).toLocaleString()})</span></td>
      <td><span class="status-pill">${inv.status || 'Pending'}</span></td>
      <td class="text-end pe-4">
        <button type="button" class="btn btn-sm btn-light" onclick="alert('Receipt: ${inv.txnId}')"><i class="fa-solid fa-print"></i></button>
      </td>
    </tr>
  `).join('');
}

function renderSummaryCounters(data) {
  const total = data.reduce((sum, i) => sum + (Number(i.amount) || 0), 0);
  const paid = data.filter(i => (i.status || '').toLowerCase().trim() === 'paid');
  const paidTotal = paid.reduce((sum, i) => sum + (Number(i.amount) || 0), 0);
  const unpaid = data.filter(i => {
    const st = (i.status || '').toLowerCase().trim();
    return st === 'unpaid' || st === 'partial' || st === 'pending' || (st && st !== 'paid' && st !== 'cancelled');
  });
  const unpaidTotal = unpaid.reduce((sum, i) => sum + (Number(i.amount) || 0), 0);

  const totalElem = document.getElementById('statTotalEarnings');
  if (totalElem) {
    totalElem.textContent = `$${total.toLocaleString()}`;
    const subElem = document.getElementById('statTotalEarningsSub');
    if (subElem) subElem.textContent = `PKR ${(total * PKR_RATE).toLocaleString()}`;
    const paidAmtEl = document.getElementById('statPaidAmount');
    if (paidAmtEl) paidAmtEl.textContent = `$${paidTotal.toLocaleString()}`;
    const paidCntEl = document.getElementById('statPaidCount');
    if (paidCntEl) paidCntEl.textContent = `${paid.length} invoices settled`;
    const outAmtEl = document.getElementById('statOutstandingAmount');
    if (outAmtEl) outAmtEl.textContent = `$${unpaidTotal.toLocaleString()}`;
    const outCntEl = document.getElementById('statOutstandingCount');
    if (outCntEl) outCntEl.textContent = `${unpaid.length} invoices pending`;
  }

  const kpiRevAmt = document.getElementById('kpiRevenueAmount');
  if (kpiRevAmt) {
    kpiRevAmt.textContent = `$${total.toLocaleString()}`;
    const kpiRevBadge = document.getElementById('kpiRevenueBadge');
    const kpiRevSub = document.getElementById('kpiRevenueSubtext');
    if (kpiRevBadge) {
      if (total > 0) {
        const paidPct = Math.round((paidTotal / total) * 100);
        kpiRevBadge.textContent = `${paidPct}% Paid`;
      } else {
        kpiRevBadge.textContent = `${data.length} Invoices`;
      }
    }
    if (kpiRevSub) {
      kpiRevSub.textContent = `Paid $${paidTotal.toLocaleString()} · Unpaid $${unpaidTotal.toLocaleString()}`;
    }
  }

  // Build mini sparkline from last 6 months' invoice totals when available
  const now = new Date();
  const monthKeys = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    monthKeys.push(`${d.getFullYear()}-${d.getMonth()}`);
  }
  const monthlyTotals = new Array(6).fill(0);
  data.forEach((inv) => {
    const rawDate = inv.createdAt || inv.created;
    if (!rawDate) return;
    const parsed = new Date(rawDate);
    if (isNaN(parsed.getTime())) return;
    const idx = monthKeys.indexOf(`${parsed.getFullYear()}-${parsed.getMonth()}`);
    if (idx !== -1) monthlyTotals[idx] += Number(inv.amount) || 0;
  });
  const nonZeroMonths = monthlyTotals.filter((v) => v > 0).length;
  const miniSeries = total === 0
    ? [0, 0, 0, 0, 0, 0]
    : nonZeroMonths >= 2
      ? monthlyTotals
      : trendTowards(total);

  renderMiniChart('revenueMiniChart', miniSeries, '#16a34a');
}

// DomContentLoaded mein load function call update kar dein
document.addEventListener('DOMContentLoaded', () => {
  initInvoicesRealtime();
});





















// Profile Photo Change Trigger & Persistence
const changePhotoBtn = document.getElementById('changePhotoBtn');
const profilePhotoInput = document.getElementById('profilePhotoInput');

// Page load hote hi agar localStorage mein koi photo save hai toh sabhi jagah apply kar dein
document.addEventListener('DOMContentLoaded', () => {
  const savedPic = localStorage.getItem('adminProfilePic');
  if (savedPic) {
    const allAvatars = document.querySelectorAll('.avatar-img, .profile-toggle img, .d-flex img.rounded-circle');
    allAvatars.forEach(img => {
      img.src = savedPic;
    });
  }
});

if (changePhotoBtn && profilePhotoInput) {
  changePhotoBtn.addEventListener('click', () => {
    profilePhotoInput.click();
  });

  profilePhotoInput.addEventListener('change', (event) => {
    const file = event.target.files[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = function(e) {
        const base64Image = e.target.result;
        
        // 1. LocalStorage mein save kar dein taake refresh par bhi yaad rahe
        localStorage.setItem('adminProfilePic', base64Image);

        // 2. Profile page wali preview image update karein
        const profileImg = document.querySelector('.d-flex img.rounded-circle');
        if (profileImg) {
          profileImg.src = base64Image;
        }

        // 3. Header wali image bhi sath hi update kar dein
        const headerImgs = document.querySelectorAll('.avatar-img, .profile-toggle img');
        headerImgs.forEach(img => {
          img.src = base64Image;
        });
      };
      reader.readAsDataURL(file);
    }
  });
}



// ================= ROBUST GLOBAL SEARCH FILTER =================
document.addEventListener('DOMContentLoaded', () => {
  // Aap apne search input ka selector yahan adjust kar sakte hain agar zaroorat paray
  const searchInput = document.querySelector('.header-search input') || document.querySelector('input[type="search"]') || document.querySelector('.search-input');
  
  if (!searchInput) {
    console.warn("Search input element nahi mila! Class check karein.");
    return;
  }

  searchInput.addEventListener('input', (e) => {
    const term = e.target.value.toLowerCase().trim();
    console.log("Searching for:", term); // Yeh console mein check karne ke liye hai

    // 1. Filter all tables (appointments, patients, billing, etc.)
    const tableRows = document.querySelectorAll('table tbody tr');
    tableRows.forEach(row => {
      // Pehli row (headers ya initial row) ko skip karein agar zaroori ho
      if (row.id.includes('Initial') || row.id.includes('Empty')) return;
      
      const text = row.textContent.toLowerCase();
      if (text.includes(term) || term === '') {
        row.style.display = '';
      } else {
        row.style.display = 'none';
      }
    });

    // 2. Filter all cards (Doctors cards, KPI cards, etc.)
    const cards = document.querySelectorAll('.doctor-card, .card, .stat-card, #topDoctorsContainer > div');
    cards.forEach(card => {
      const text = card.textContent.toLowerCase();
      if (text.includes(term) || term === '') {
        card.style.display = '';
      } else {
        card.style.display = 'none';
      }
    });
  });
});





// ================= AUTOMATIC BOOK APPOINTMENT MODAL TRIGGER =================
document.addEventListener('click', (e) => {
  // Check if the clicked element (or its parent) is the appointment button
  const appointmentBtn = e.target.closest('.button-icon');
  
  if (appointmentBtn) {
    e.preventDefault();
    const modalElement = document.getElementById('bookAppointmentModal');
    if (modalElement) {
      // Bootstrap 5 modal instance create ya get kar ke show karna
      const modal = bootstrap.Modal.getOrCreateInstance(modalElement);
      modal.show();
    }
  }
});