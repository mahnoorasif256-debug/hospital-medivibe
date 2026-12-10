// ============================================================
//  UNIFIED DOCTORS & SCHEDULE MODULE — Medivibe Hospital
//  Handles: Directory, Profile, Add Doctor, Update, Delete, Schedule Matrix
// ============================================================

import { auth, db } from "../firebase.config.js";
import {
  collection, getDocs, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, onSnapshot, query, where, orderBy
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const FULL_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const DAY_NAME_TO_KEY = {
  Monday: "Mon", Tuesday: "Tue", Wednesday: "Wed", Thursday: "Thu",
  Friday: "Fri", Saturday: "Sat", Sunday: "Sun"
};
const DAY_KEY_TO_NAME = {
  Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday",
  Fri: "Friday", Sat: "Saturday", Sun: "Sunday"
};
const SHIFT_LABELS = { morning: "Morning", evening: "Evening", night: "Night", off: "Off" };
const SHIFT_DEFAULT_TIMES = {
  morning: "09:00 AM - 01:00 PM",
  evening: "04:00 PM - 08:00 PM",
  night: "09:00 PM - 06:00 AM"
};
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

let doctorsCache = [];

function normalizeDeptToken(raw) {
  const s = (raw || "").toLowerCase().trim();
  if (!s) return "";
  if (s === "general" || s === "general practice" || s === "general medicine" || s === "opd") return "general medicine";
  if (s === "dental" || s === "dental care" || s === "dentistry") return "dentistry";
  return s;
}

function matchesDepartment(specRaw, deptRaw) {
  const dept = normalizeDeptToken(deptRaw);
  if (!dept) return true;
  const spec = normalizeDeptToken(specRaw || "General Medicine");
  if (!spec) return false;
  return spec === dept || spec.includes(dept) || dept.includes(spec);
}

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

function formatTime24To12(val) {
  if (!val || !val.includes(":")) return val || "";
  const [hStr, mStr] = val.split(":");
  let h = Number(hStr);
  const suffix = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${String(h).padStart(2, "0")}:${mStr} ${suffix}`;
}

function avatarUrl(name) {
  return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || "Doctor")}&background=e0e7ff&color=4338ca&size=128`;
}

function shiftBadge(shiftKey, tooltipText = "") {
  const key = shiftKey || "off";
  const label = SHIFT_LABELS[key] || "Off";
  const titleAttr = tooltipText ? ` title="${tooltipText.replace(/"/g, "&quot;")}"` : "";
  return `<span class="shift-badge shift-${key}"${titleAttr}>${label}</span>`;
}


function formatDrName(raw) {
  const clean = (raw || "Unknown").replace(/^dr\.?\s*/i, "").trim();
  return `Dr. ${clean || "Unknown"}`;
}

function getDoctorApprovalState(data = {}) {
  const approval = String(data.approvalStatus || "").toLowerCase().trim();
  const status = String(data.status || "").toLowerCase().trim();
  if (approval === "rejected" || status === "rejected") return "rejected";
  if (approval === "pending" || status === "pending") return "pending";
  if (data.isApproved === false && approval !== "approved" && status !== "approved" && status !== "active") {
    return "pending";
  }
  return "approved";
}

function renderDoctorsGrid(list) {
  const container = document.getElementById('doctorsGridContainer');
  if (!container) return;

  container.innerHTML = '';

  if (list.length === 0) {
    container.innerHTML = `<div class="col-12 text-center py-5"><p class="text-muted">No doctors found matching your criteria.</p></div>`;
    return;
  }

  list.forEach(docData => {
    const name = formatDrName(docData.fullName);
    const spec = (docData.department || docData.specialization || docData.specialty || "General Medicine").trim();
    const email = docData.email || "";
    const licenseId = docData.licenseId || "—";
    const approvalState = getDoctorApprovalState(docData);
    const isPending = approvalState === "pending";
    const isRejected = approvalState === "rejected";
    const avatar = docData.photoURL || docData.avatar || docData.profileImage || avatarUrl(docData.fullName);

    const statusBadge = isPending
      ? `<span class="badge bg-warning-subtle text-warning rounded-pill px-2 py-1 mb-2" style="font-size:11px;">Pending Approval</span>`
      : isRejected
      ? `<span class="badge bg-danger-subtle text-danger rounded-pill px-2 py-1 mb-2" style="font-size:11px;">Rejected</span>`
      : `<span class="badge bg-success-subtle text-success rounded-pill px-2 py-1 mb-2" style="font-size:11px;">Approved</span>`;

    const pendingMenuItems = isPending || isRejected
      ? `<li><a class="dropdown-item py-2 px-3 text-success fw-semibold" href="#" onclick="approveDoctorAccount('${docData.id}'); return false;" style="font-size: 13px;"><i class="fa-solid fa-circle-check me-2"></i> Approve Doctor</a></li>`
      : "";

    const actionButtonsHtml = isPending
      ? `<div class="d-flex gap-2 mt-2">
           <button type="button" class="btn btn-sm btn-success flex-fill rounded-pill fw-semibold" onclick="approveDoctorAccount('${docData.id}')" style="font-size:12px;"><i class="fa-solid fa-check me-1"></i>Approve</button>
           <button type="button" class="btn btn-sm btn-outline-danger rounded-pill" onclick="rejectDoctorAccount('${docData.id}')" style="font-size:12px;">Reject</button>
         </div>`
      : `<a href="doctor-profile.html?id=${docData.id}" class="btn btn-sm btn-outline-primary w-100 rounded-pill mt-2" style="font-size:12px;">View Profile</a>`;

    container.innerHTML += `
      <div class="col-xl-3 col-sm-6" id="doctor-card-${docData.id}">
        <div class="card border-0 shadow-sm rounded-4 p-4 h-100 bg-white position-relative">
          <div class="d-flex justify-content-between align-items-center mb-1">
            ${statusBadge}
            <div class="dropdown">
              <button class="btn btn-light btn-sm rounded-circle border-0 text-muted" type="button" data-bs-toggle="dropdown"><i class="fa-solid fa-ellipsis-vertical"></i></button>
              <ul class="dropdown-menu dropdown-menu-end border-0 shadow-sm rounded-3">
                ${pendingMenuItems}
                <li><a class="dropdown-item py-2 px-3 text-primary" href="#" onclick="openEditDoctorModal('${docData.id}'); return false;" style="font-size: 13px;"><i class="fa-solid fa-pen-to-square me-2"></i> Edit Doctor</a></li>
                <li><a class="dropdown-item py-2 px-3 text-danger" href="#" onclick="deleteDoctorRecord('${docData.id}'); return false;" style="font-size: 13px;"><i class="fa-solid fa-trash me-2"></i> Delete Doctor</a></li>
              </ul>
            </div>
          </div>
          <div class="text-center mb-3">
            <img src="${avatar}" alt="" class="rounded-circle shadow-sm mb-3" width="80" height="80" style="object-fit:cover;">
            <h5 class="fw-bold mb-1 text-dark" style="font-size: 16px;">
              <a href="doctor-profile.html?id=${docData.id}" class="text-decoration-none text-dark">${name}</a>
            </h5>
            <span class="text-muted d-block mb-1" style="font-size: 13px;">${spec}</span>
            ${licenseId !== "—" ? `<span class="text-muted d-block" style="font-size:11px;">License: <strong class="text-primary">${licenseId}</strong></span>` : ""}
          </div>
          <div class="rounded-3 p-2 text-center mt-auto bg-light">
            <span class="text-muted d-block mb-1" style="font-size:11px;">${email}</span>
            ${actionButtonsHtml}
          </div>
        </div>
      </div>
    `;
  });
}

async function populateAdminDepartmentDropdowns() {
  const filterEl = document.getElementById('departmentFilter');
  const specEl = document.getElementById('doctorSpecialization');
  if (!filterEl && !specEl) return;

  const deptSet = new Set(STANDARD_DEPARTMENTS);
  try {
    const deptSnap = await getDocs(collection(db, "departments"));
    deptSnap.forEach((d) => {
      const name = (d.data().name || "").trim();
      if (name) deptSet.add(name);
    });
  } catch (err) {
    console.warn("Could not load departments collection:", err);
  }

  doctorsCache.forEach((d) => {
    const rawSpec = (d.department || d.specialization || "").trim();
    if (!rawSpec) return;
    const norm = normalizeDeptToken(rawSpec);
    const alreadyExists = Array.from(deptSet).some((x) => normalizeDeptToken(x) === norm);
    if (!alreadyExists) {
      const formatted = rawSpec.split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
      deptSet.add(formatted);
    }
  });

  const sortedDepts = Array.from(deptSet);

  if (filterEl) {
    const prev = filterEl.value;
    filterEl.innerHTML = `<option value="">Filter by Department</option>` +
      sortedDepts.map((name) => `<option value="${name}">${name}</option>`).join("");
    if (prev && Array.from(filterEl.options).some((o) => o.value === prev)) {
      filterEl.value = prev;
    }
  }

  if (specEl) {
    const prevSpec = specEl.value;
    specEl.innerHTML = `<option value="" selected disabled>Select specialization</option>` +
      sortedDepts.map((name) => `<option value="${name}">${name}</option>`).join("");
    if (prevSpec) {
      const matched = sortedDepts.find((name) => normalizeDeptToken(name) === normalizeDeptToken(prevSpec));
      if (matched) specEl.value = matched;
    }
  }
}

function applyDirectoryFilters() {
  const term = (document.getElementById('doctorSearchInput')?.value || "").toLowerCase().trim();
  const dept = (document.getElementById('departmentFilter')?.value || "").trim();

  const filtered = doctorsCache.filter(d => {
    const candidates = [d.department, d.specialization, d.specialty].map((v) => String(v || "").trim()).filter(Boolean);
    const spec = candidates[0] || "General Medicine";
    const matchesTerm = !term || `${d.fullName || ""} ${candidates.join(" ")} ${d.email || ""}`.toLowerCase().includes(term);
    const matchesDept = !dept || (candidates.length > 0 && candidates.some((c) => matchesDepartment(c, dept)));
    return matchesTerm && matchesDept;
  });
  renderDoctorsGrid(filtered);
}

async function backfillDoctorsCollection(usersDocs, doctorsDocsMap) {
  const ops = [];
  usersDocs.forEach((u) => {
    if ((u.role || "").toLowerCase().trim() !== "doctor") return;
    const key = (u.uid || u.id || "").trim();
    if (!key) return;
    const existing = doctorsDocsMap.get(key);
    const resolvedPhoto = (u.photoURL || u.avatar || u.profileImage || existing?.photoURL || existing?.avatar || existing?.profileImage || "").trim();
    const cleanDept = (u.department || existing?.department || u.specialization || existing?.specialization || u.specialty || existing?.specialty || "General Medicine").trim();
    const state = getDoctorApprovalState(existing ? { ...existing, ...u } : u);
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

// ================= 1. DOCTORS DIRECTORY (doctors.html) =================
async function loadDoctorsDirectory() {
  const container = document.getElementById('doctorsGridContainer');
  if (!container) return;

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
    backfillDoctorsCollection(usersDocs, doctorsDocsMap).catch(() => {});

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
        ...data,
        ...(existing || {}),
        id: key,
        ...(resolvedPhoto ? { photoURL: resolvedPhoto, avatar: resolvedPhoto, profileImage: resolvedPhoto } : {})
      });
    });

    doctorsCache = Array.from(mergedMap.values())
      .sort((a, b) => {
        const aPend = getDoctorApprovalState(a) === "pending" ? 0 : 1;
        const bPend = getDoctorApprovalState(b) === "pending" ? 0 : 1;
        return aPend - bPend;
      });

    await populateAdminDepartmentDropdowns();

    const totalCountEl = document.getElementById('totalDoctorsCount');
    if (totalCountEl) {
      totalCountEl.innerText = doctorsCache.filter(d => getDoctorApprovalState(d) === "approved").length;
    }

    const searchInput = document.getElementById('doctorSearchInput');
    const deptFilter = document.getElementById('departmentFilter');
    if (searchInput && !searchInput.dataset.dirBound) {
      searchInput.dataset.dirBound = "true";
      searchInput.addEventListener('input', applyDirectoryFilters);
    }
    if (deptFilter && !deptFilter.dataset.dirBound) {
      deptFilter.dataset.dirBound = "true";
      deptFilter.addEventListener('change', applyDirectoryFilters);
    }

    applyDirectoryFilters();
  } catch (err) {
    console.error("Error loading doctors directory:", err);
  }
}


// ================= 2. DOCTOR PROFILE PAGE (doctor-profile.html) =================
function buildMirrorPayloadFromSchedule(docDays, summaryMap) {
  const normalizedDays = {};
  const normalizedSummary = {};
  FULL_DAYS.forEach((fullName) => {
    const abbr = DAY_NAME_TO_KEY[fullName];
    const slots = docDays && Array.isArray(docDays[fullName]) ? docDays[fullName] : null;
    if (slots !== null && slots.length > 0) {
      normalizedDays[fullName] = slots;
      normalizedSummary[abbr] = inferShiftFromSlots(slots);
    } else {
      const shiftVal = (summaryMap && summaryMap[abbr]) ? String(summaryMap[abbr]).toLowerCase() : "off";
      normalizedSummary[abbr] = shiftVal || "off";
      if (shiftVal && shiftVal !== "off") {
        normalizedDays[fullName] = [{
          id: `s_sync_${abbr}`,
          time: SHIFT_DEFAULT_TIMES[shiftVal] || shiftVal,
          type: "In Clinic",
          active: true
        }];
      } else {
        normalizedDays[fullName] = [];
      }
    }
  });
  return { normalizedDays, normalizedSummary };
}

async function mirrorDoctorScheduleToPublicDoc(doctorId, docDays, summaryMap) {
  if (!doctorId) return;
  const { normalizedDays, normalizedSummary } = buildMirrorPayloadFromSchedule(docDays, summaryMap);
  try {
    await setDoc(doc(db, "doctors", doctorId), {
      weeklySlots: normalizedDays,
      weeklySchedule: normalizedSummary,
      scheduleUpdatedAt: new Date().toISOString()
    }, { merge: true });
  } catch (_) {}
}

function renderProfileWeeklyShifts(resolved, tooltips) {
  const tbody = document.getElementById('profileWeeklyShifts');
  if (!tbody) return;
  tbody.innerHTML = `
    <tr>
      ${DAYS.map((dayKey) => {
        const shiftKey = resolved[dayKey] || "off";
        const tip = tooltips[dayKey] || (shiftKey !== "off" ? (SHIFT_DEFAULT_TIMES[shiftKey] || "") : "");
        const compactTime = tip ? tip.replace(/\s*\([^)]*\)/g, "").split(",")[0].trim() : "";
        return `
          <td class="text-center">
            ${shiftBadge(shiftKey, tip)}
            ${compactTime ? `<span class="profile-shift-time">${compactTime}</span>` : ""}
          </td>`;
      }).join("")}
    </tr>
  `;
}

let profileSchedListenerBoundId = null;

async function loadSingleDoctorProfile() {
  const profilePage = document.getElementById('doctorProfilePage');
  if (!profilePage) return;

  const params = new URLSearchParams(window.location.search);
  let doctorId = (params.get('id') || "").trim();
  const nameEl = document.getElementById('profileName');

  try {
    if (!doctorId) {
      const [uDocsSnap, dDocsSnap] = await Promise.all([
        getDocs(collection(db, "users")).catch(() => ({ docs: [] })),
        getDocs(collection(db, "doctors")).catch(() => ({ docs: [] }))
      ]);
      const firstUserDoc = uDocsSnap.docs.find((d) => (d.data().role || "").toLowerCase().trim() === "doctor");
      const firstDocCol = dDocsSnap.docs[0];
      doctorId = firstUserDoc?.id || firstDocCol?.id || "";
    }

    if (!doctorId) {
      if (nameEl) nameEl.textContent = "Doctor not found in database.";
      return;
    }

    const [userSnap, docColSnap] = await Promise.all([
      getDoc(doc(db, "users", doctorId)).catch(() => null),
      getDoc(doc(db, "doctors", doctorId)).catch(() => null)
    ]);

    if (!userSnap?.exists() && !docColSnap?.exists()) {
      if (nameEl) nameEl.textContent = "Doctor not found in database.";
      return;
    }

    const data = {
      ...(docColSnap?.exists() ? docColSnap.data() : {}),
      ...(userSnap?.exists() ? userSnap.data() : {})
    };
    const resolvedPhoto = (
      userSnap?.data()?.photoURL || userSnap?.data()?.avatar || userSnap?.data()?.profileImage ||
      docColSnap?.data()?.photoURL || docColSnap?.data()?.avatar || docColSnap?.data()?.profileImage || ""
    ).trim();

    doctorId = (data.uid || doctorId).trim();
    profilePage.dataset.doctorId = doctorId;

    const deptLabel = (data.department || data.specialization || data.specialty || "General Medicine").trim();
    const specLabel = (data.specialization || data.specialty || deptLabel).trim();
    const approvalState = getDoctorApprovalState(data);
    const consultFee = data.fee ?? data.consultationFee ?? "1500";
    const followupFee = data.followupFee ?? data.followUpFee ?? "—";

    if (nameEl) nameEl.textContent = formatDrName(data.fullName || "N/A");
    if (document.getElementById('profileSpecialty')) document.getElementById('profileSpecialty').textContent = specLabel;
    if (document.getElementById('profileDepartment')) {
      document.getElementById('profileDepartment').innerHTML = `<i class="fa-solid fa-hospital me-1"></i> ${deptLabel}`;
    }

    const statusBadgeEl = document.getElementById('profileStatus');
    if (statusBadgeEl) {
      if (approvalState === "pending") {
        statusBadgeEl.className = "badge status-pill-inactive px-3 py-2 rounded-pill";
        statusBadgeEl.innerHTML = `<i class="fa-solid fa-hourglass-half me-1"></i> Pending Approval`;
      } else if (approvalState === "rejected") {
        statusBadgeEl.className = "badge status-pill-inactive px-3 py-2 rounded-pill";
        statusBadgeEl.innerHTML = `<i class="fa-solid fa-ban me-1"></i> Rejected`;
      } else {
        statusBadgeEl.className = "badge status-pill-active px-3 py-2 rounded-pill";
        statusBadgeEl.innerHTML = `<i class="fa-solid fa-circle-check me-1"></i> Active`;
      }
    }

    const availPill = document.getElementById('profileAvailability');
    if (availPill) {
      const availText = (data.availabilityStatus || "Online").trim();
      const isOff = availText.toLowerCase() === "unavailable" || data.isActive === false;
      availPill.className = `status-pill ${isOff ? "status-offline" : "status-online"}`;
      availPill.title = `Availability: ${availText}`;
    }

    if (document.getElementById('profileEmail')) document.getElementById('profileEmail').textContent = data.email || "N/A";
    if (document.getElementById('profilePhone')) document.getElementById('profilePhone').textContent = data.phone || "—";
    if (document.getElementById('profileRoom')) document.getElementById('profileRoom').textContent = data.room || "—";
    if (document.getElementById('profileRoomStat')) document.getElementById('profileRoomStat').textContent = data.room || "—";
    if (document.getElementById('profileExperience')) document.getElementById('profileExperience').textContent = data.experience ?? "0";
    if (document.getElementById('profileFee')) document.getElementById('profileFee').textContent = consultFee;
    if (document.getElementById('profileFollowupFee')) document.getElementById('profileFollowupFee').textContent = followupFee;
    if (document.getElementById('profileRatingValue')) document.getElementById('profileRatingValue').textContent = data.rating || "4.9";
    if (document.getElementById('profileReviewCount')) document.getElementById('profileReviewCount').textContent = data.reviewCount ?? data.reviewsCount ?? "0";
    if (document.getElementById('profileLicence')) document.getElementById('profileLicence').textContent = data.licenseId || "—";
    if (document.getElementById('profileJoined')) document.getElementById('profileJoined').textContent = data.createdAt ? new Date(data.createdAt).toLocaleDateString() : "2026";

    const qualListEl = document.getElementById('profileQualifications');
    if (qualListEl) {
      qualListEl.innerHTML = `
        <li class="d-flex justify-content-between border-bottom py-2 gap-2">
          <span class="text-muted">Department</span>
          <span class="fw-semibold text-end">${deptLabel}</span>
        </li>
        <li class="d-flex justify-content-between border-bottom py-2 gap-2">
          <span class="text-muted">Qualifications</span>
          <span class="fw-semibold text-end">${data.qualifications || "MBBS / Specialist"}</span>
        </li>
        <li class="d-flex justify-content-between py-2 gap-2">
          <span class="text-muted">Licence No.</span>
          <span class="fw-semibold text-end" id="profileLicence">${data.licenseId || "—"}</span>
        </li>
      `;
    }

    const avatarImg = document.getElementById('profileAvatar');
    if (avatarImg) {
      avatarImg.onerror = () => {
        avatarImg.onerror = null;
        avatarImg.src = avatarUrl(data.fullName);
      };
      avatarImg.src = resolvedPhoto || avatarUrl(data.fullName);
    }

    const doctorObj = { id: doctorId, uid: doctorId, ...data };
    const refreshProfileSchedule = async () => {
      const { resolved, tooltips, docDays, scheduleSummary } = await fetchUnifiedDoctorSchedule(doctorObj);
      renderProfileWeeklyShifts(resolved, tooltips);
      mirrorDoctorScheduleToPublicDoc(doctorId, docDays, scheduleSummary).catch(() => {});
    };

    await refreshProfileSchedule();

    if (profileSchedListenerBoundId !== doctorId) {
      profileSchedListenerBoundId = doctorId;
      onSnapshot(doc(db, "doctorSchedules", doctorId), () => refreshProfileSchedule());
      onSnapshot(doc(db, "schedules", doctorId), () => refreshProfileSchedule());
    }
  } catch (err) {
    console.error("Error loading profile:", err);
    if (nameEl) nameEl.textContent = "Error loading profile data.";
  }
}


// ================= 2b. EDIT DOCTOR PROFILE MODAL =================
function setupEditDoctorProfileModal() {
  const editModal = document.getElementById('editDoctorModal');
  const profilePage = document.getElementById('doctorProfilePage');
  if (!editModal || !profilePage) return; // is page pe edit modal nahi hai

  const nameInput  = document.getElementById('editProfileName');
  const emailInput = document.getElementById('editProfileEmail');
  const phoneInput = document.getElementById('editProfilePhone');
  const roomInput  = document.getElementById('editProfileRoom');
  const feeInput   = document.getElementById('editProfileFee');
  const saveBtn    = document.getElementById('saveDoctorProfileBtn');
  const form       = document.getElementById('editDoctorProfileForm');

  // Modal khulte hi current doctor ka data form mein bhar dena
  editModal.addEventListener('show.bs.modal', async () => {
    const doctorId = profilePage.dataset.doctorId;
    if (!doctorId) return;

    try {
      const docSnap = await getDoc(doc(db, "users", doctorId));
      if (!docSnap.exists()) return;
      const data = docSnap.data();

      nameInput.value  = data.fullName || "";
      emailInput.value = data.email || "";
      phoneInput.value = data.phone || "";
      roomInput.value  = data.room || "";
      feeInput.value   = data.fee || "";
    } catch (err) {
      console.error("Error pre-filling edit form:", err);
    }
  });

  // Save Changes button
  saveBtn.addEventListener('click', async () => {
    const doctorId = profilePage.dataset.doctorId;
    if (!doctorId) {
      alert("Doctor ID not found — cannot save.");
      return;
    }
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    const originalText = saveBtn.textContent;
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";

    try {
      const profileUpdate = {
        fullName: nameInput.value.trim(),
        email: emailInput.value.trim().toLowerCase(),
        phone: phoneInput.value.trim(),
        room: roomInput.value.trim(),
        fee: feeInput.value.trim()
      };
      await Promise.all([
        updateDoc(doc(db, "users", doctorId), profileUpdate),
        setDoc(doc(db, "doctors", doctorId), profileUpdate, { merge: true }).catch(() => {})
      ]);

      bootstrap.Modal.getInstance(editModal)?.hide();
      await loadSingleDoctorProfile(); // page ka data turant refresh ho jaye, reload ki zaroorat nahi

    } catch (err) {
      console.error("Error saving doctor profile:", err);
      alert("Could not save changes: " + err.message);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = originalText;
    }
  });
}


// ================= 3. ADD / UPDATE DOCTOR FUNCTIONS =================
function setupAddDoctorForm() {
  const addDoctorForm = document.getElementById('addDoctorForm');
  if (!addDoctorForm) return;

  if (addDoctorForm.dataset.bound) return;
  addDoctorForm.dataset.bound = "true";

  addDoctorForm.addEventListener('submit', async (e) => {
    e.preventDefault();

    const docId = addDoctorForm.dataset.editId; // Check if editing
    const fullName = document.getElementById('doctorFullName')?.value.trim();
    const email = document.getElementById('doctorEmail')?.value.trim();
    const phone = document.getElementById('doctorPhone')?.value.trim();
    const specialization = document.getElementById('doctorSpecialization')?.value;
    const room = document.getElementById('doctorRoom')?.value.trim();
    const experience = document.getElementById('doctorExperience')?.value.trim();

  if (!fullName || !email || !specialization) {
      alert("Please fill in the required fields (Name, Email, Specialization).");
      return;
    }

    // --- YAHAN PHONE VALIDATION ADD KAREIN ---
    if (phone) {
      const phoneRegex = /^[0-9+\-\s()]{10,15}$/;
      if (!phoneRegex.test(phone)) {
        alert("Enter a valid phone number (e.g., 03001234567). Alphabets ya 'www' allow nahi hain.");
        return;
      }
    }

    try {
      const cleanSpec = (specialization || "General Medicine").trim();
      const nowIso = new Date().toISOString();
      if (docId) {
        // Update existing doctor record in users + doctors
        const updatePayload = {
          fullName,
          email: email.toLowerCase(),
          phone,
          department: cleanSpec,
          specialization: cleanSpec,
          specialty: cleanSpec,
          room,
          experience: Number(experience) || 0,
          updatedAt: nowIso
        };
        await Promise.all([
          updateDoc(doc(db, "users", docId), updatePayload).catch(() => {}),
          setDoc(doc(db, "doctors", docId), { uid: docId, role: "DOCTOR", ...updatePayload }, { merge: true }).catch(() => {})
        ]);
        alert("Doctor details updated successfully!");
        delete addDoctorForm.dataset.editId;
      } else {
        // Add new doctor record
        const newPayload = {
          role: "DOCTOR",
          fullName,
          email: email.toLowerCase(),
          phone,
          department: cleanSpec,
          specialization: cleanSpec,
          specialty: cleanSpec,
          room,
          experience: Number(experience) || 0,
          approvalStatus: "approved",
          isApproved: true,
          status: "active",
          isActive: true,
          createdAt: nowIso
        };
        const createdRef = await addDoc(collection(db, "users"), newPayload);
        await setDoc(doc(db, "users", createdRef.id), { uid: createdRef.id }, { merge: true }).catch(() => {});
        await setDoc(doc(db, "doctors", createdRef.id), {
          uid: createdRef.id,
          licenseId: null,
          photoURL: "",
          avatar: "",
          profileImage: "",
          ...newPayload
        }, { merge: true }).catch(() => {});
        alert("Doctor successfully added and saved to database!");
      }

      addDoctorForm.reset();

      const modalEl = document.getElementById('addDoctorModal');
      if (modalEl) {
        const modalInstance = bootstrap.Modal.getInstance(modalEl);
        if (modalInstance) modalInstance.hide();
      }

      loadDoctorsDirectory();

    } catch (err) {
      console.error("Error saving doctor:", err);
      alert("Error saving doctor: " + err.message);
    }
  });
}

// Global functions for Edit & Delete operations
window.openEditDoctorModal = async function(doctorId) {
  const doctor = doctorsCache.find(d => d.id === doctorId);
  if (!doctor) return;

  document.getElementById('doctorFullName').value = doctor.fullName || '';
  document.getElementById('doctorEmail').value = doctor.email || '';
  document.getElementById('doctorPhone').value = doctor.phone || '';
  const specSelect = document.getElementById('doctorSpecialization');
  if (specSelect) {
    const targetSpec = doctor.department || doctor.specialization || '';
    const matchOpt = Array.from(specSelect.options).find((o) => o.value && normalizeDeptToken(o.value) === normalizeDeptToken(targetSpec));
    specSelect.value = matchOpt ? matchOpt.value : targetSpec;
  }
  document.getElementById('doctorRoom').value = doctor.room || '';
  document.getElementById('doctorExperience').value = doctor.experience || '';

  const addDoctorForm = document.getElementById('addDoctorForm');
  if (addDoctorForm) {
    addDoctorForm.dataset.editId = doctorId;
  }

  const modalEl = document.getElementById('addDoctorModal');
  if (modalEl) {
    const modalInstance = new bootstrap.Modal(modalEl);
    modalInstance.show();
  }
};

window.approveDoctorAccount = async function(doctorId) {
  try {
    const [uSnap, dSnap] = await Promise.all([
      getDoc(doc(db, "users", doctorId)).catch(() => null),
      getDoc(doc(db, "doctors", doctorId)).catch(() => null)
    ]);
    const cached = doctorsCache.find((x) => x.id === doctorId) || {};
    const merged = {
      ...cached,
      ...(dSnap?.exists() ? dSnap.data() : {}),
      ...(uSnap?.exists() ? uSnap.data() : {})
    };
    const exactDept = (merged.department || merged.specialization || merged.specialty || "General Medicine").trim();
    const resolvedPhoto = (merged.photoURL || merged.avatar || merged.profileImage || "").trim();
    const approvedPayload = {
      approvalStatus: "approved",
      isApproved: true,
      status: "active",
      isActive: true,
      department: exactDept,
      specialization: exactDept,
      specialty: exactDept,
      ...(resolvedPhoto ? { photoURL: resolvedPhoto, avatar: resolvedPhoto, profileImage: resolvedPhoto } : {})
    };

    const ops = [
      setDoc(doc(db, "doctors", doctorId), {
        uid: doctorId,
        role: "DOCTOR",
        fullName: merged.fullName || "Doctor",
        email: (merged.email || "").toLowerCase(),
        licenseId: merged.licenseId || null,
        createdAt: merged.createdAt || new Date().toISOString(),
        ...approvedPayload
      }, { merge: true })
    ];
    if (uSnap?.exists()) {
      ops.push(updateDoc(doc(db, "users", doctorId), approvedPayload));
    } else {
      ops.push(setDoc(doc(db, "users", doctorId), { uid: doctorId, role: "DOCTOR", ...merged, ...approvedPayload }, { merge: true }));
    }
    await Promise.all(ops);

    await addDoc(collection(db, "notifications"), {
      title: "Doctor Account Approved",
      message: "Your Medivibe Doctor account has been approved by Admin. You can now sign in to your portal.",
      type: "system",
      targetRole: "DOCTOR",
      doctorId,
      read: false,
      createdAt: new Date().toISOString()
    });
    loadDoctorsDirectory();
  } catch (err) {
    console.error("Error approving doctor:", err);
  }
};

window.rejectDoctorAccount = async function(doctorId) {
  try {
    const rejectPayload = {
      approvalStatus: "rejected",
      isApproved: false,
      status: "rejected",
      isActive: false
    };
    await Promise.all([
      updateDoc(doc(db, "users", doctorId), rejectPayload).catch(() => {}),
      setDoc(doc(db, "doctors", doctorId), rejectPayload, { merge: true }).catch(() => {})
    ]);
    await addDoc(collection(db, "notifications"), {
      title: "Registration Status Updated",
      message: "Your Doctor portal registration status was set to Rejected by Admin.",
      type: "alert",
      targetRole: "DOCTOR",
      doctorId,
      read: false,
      createdAt: new Date().toISOString()
    });
    loadDoctorsDirectory();
  } catch (err) {
    console.error("Error rejecting doctor:", err);
  }
};

window.deleteDoctorRecord = async function(doctorId) {
  if (!confirm("Are you sure you want to delete this doctor record?")) return;

  try {
    await Promise.all([
      deleteDoc(doc(db, "users", doctorId)),
      deleteDoc(doc(db, "doctors", doctorId)).catch(() => {})
    ]);
    loadDoctorsDirectory();
  } catch (err) {
    console.error("Error deleting doctor:", err);
  }
};


// ================= 4. SCHEDULE MATRIX & ADD SLOT (UNIFIED doctorSchedules + schedules) =================
async function fetchUnifiedDoctorSchedule(doctor) {
  const targetId = doctor.uid || doctor.id;
  let scheduleSummary = doctor.weeklySchedule ? { ...doctor.weeklySchedule } : {};
  let docDays = doctor.weeklySlots ? { ...doctor.weeklySlots } : null;

  try {
    const [sumSnap, docSchedSnap] = await Promise.all([
      getDoc(doc(db, "schedules", targetId)).catch(() => null),
      getDoc(doc(db, "doctorSchedules", targetId)).catch(() => null)
    ]);
    if (sumSnap?.exists()) scheduleSummary = sumSnap.data();
    else if (doctor.id && doctor.id !== targetId) {
      const altSum = await getDoc(doc(db, "schedules", doctor.id)).catch(() => null);
      if (altSum?.exists()) scheduleSummary = altSum.data();
    }

    if (docSchedSnap?.exists() && docSchedSnap.data().days) {
      docDays = docSchedSnap.data().days;
    } else if (doctor.id && doctor.id !== targetId) {
      const altDoc = await getDoc(doc(db, "doctorSchedules", doctor.id)).catch(() => null);
      if (altDoc?.exists() && altDoc.data().days) docDays = altDoc.data().days;
    }
  } catch (err) {
    console.error(`Error fetching schedule for doctor ${doctor.id}:`, err);
  }

  const resolved = {};
  const tooltips = {};
  DAYS.forEach((dayKey) => {
    const fullName = DAY_KEY_TO_NAME[dayKey];
    const slots = docDays && Array.isArray(docDays[fullName]) ? docDays[fullName] : null;
    if (slots !== null) {
      const activeSlots = slots.filter((s) => s && s.active !== false);
      if (activeSlots.length > 0) {
        resolved[dayKey] = inferShiftFromSlots(activeSlots);
        tooltips[dayKey] = activeSlots.map((s) => `${s.time} (${s.type || "In Clinic"})`).join(", ");
      } else {
        resolved[dayKey] = scheduleSummary[dayKey] && scheduleSummary[dayKey] !== "off" && slots.length === 0
          ? scheduleSummary[dayKey]
          : "off";
        if (resolved[dayKey] !== "off") {
          tooltips[dayKey] = SHIFT_DEFAULT_TIMES[resolved[dayKey]] || "";
        }
      }
    } else {
      resolved[dayKey] = scheduleSummary[dayKey] || "off";
      if (resolved[dayKey] !== "off") {
        tooltips[dayKey] = SHIFT_DEFAULT_TIMES[resolved[dayKey]] || "";
      }
    }
  });

  return { resolved, tooltips, docDays, scheduleSummary };
}

let scheduleRealtimeBound = false;

async function loadDoctorSchedules() {
  const tableBody = document.getElementById('scheduleTableBody');
  if (!tableBody) return;

  if (!scheduleRealtimeBound) {
    scheduleRealtimeBound = true;
    onSnapshot(collection(db, "doctorSchedules"), () => loadDoctorSchedules());
    onSnapshot(collection(db, "schedules"), () => loadDoctorSchedules());
  }

  try {
    const doctorsSnap = await getDocs(collection(db, "users"));
    doctorsCache = doctorsSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(d => (d.role || "").toUpperCase() === "DOCTOR");

    if (doctorsCache.length === 0) {
      tableBody.innerHTML = `<tr><td colspan="9" class="text-center text-muted py-4">No doctors found.</td></tr>`;
      populateScheduleDoctorDropdown();
      return;
    }

    const rows = await Promise.all(doctorsCache.map(async (doctor) => {
      const { resolved: scheduleData, tooltips, docDays, scheduleSummary } = await fetchUnifiedDoctorSchedule(doctor);
      const targetDocId = (doctor.uid || doctor.id).trim();
      if (docDays || Object.keys(scheduleSummary || {}).length > 0) {
        mirrorDoctorScheduleToPublicDoc(targetDocId, docDays, scheduleSummary).catch(() => {});
      }

      const name = formatDrName(doctor.fullName);
      const specialization = doctor.department || doctor.specialization || "General Medicine";
      const image = doctor.photoURL || doctor.avatar || doctor.profileImage || avatarUrl(doctor.fullName);

      const dayCells = DAYS.map(dayKey => `<td class="text-center">${shiftBadge(scheduleData[dayKey], tooltips[dayKey] || "")}</td>`).join('');
      const isOnDuty = DAYS.some(dayKey => scheduleData[dayKey] && scheduleData[dayKey] !== "off");

      return `
        <tr>
          <td>
            <div class="mv-person d-flex align-items-center gap-2">
              <img src="${image}" alt="${name}" class="rounded-circle doctor-avatar doctor-avatar-sm">
              <div>
                <div class="name fw-semibold" style="font-size: 13.5px;">${name}</div>
                <div class="sub text-muted" style="font-size: 12px;">${specialization}</div>
              </div>
            </div>
          </td>
          ${dayCells}
          <td class="text-center">
            <div class="form-check form-switch d-flex justify-content-center m-0">
              <input class="form-check-input doctor-duty-toggle" type="checkbox" role="switch" data-doctor-id="${doctor.uid || doctor.id}" ${isOnDuty ? 'checked' : ''} style="cursor:pointer;">
            </div>
          </td>
        </tr>
      `;
    }));

    tableBody.innerHTML = rows.join('');
    populateScheduleDoctorDropdown();

  } catch (err) {
    console.error("Error loading schedules:", err);
  }
}

function populateScheduleDoctorDropdown() {
  const select = document.getElementById('scheduleDoctor');
  if (!select) return;

  if (doctorsCache.length === 0) {
    select.innerHTML = `<option value="" selected disabled>No doctors registered yet</option>`;
    return;
  }
  const placeholder = `<option value="" selected disabled>Select doctor</option>`;
  const options = doctorsCache.map(d =>
    `<option value="${d.uid || d.id}">${formatDrName(d.fullName)}</option>`
  ).join('');

  select.innerHTML = placeholder + options;
}

function setupAddScheduleForm() {
  const form = document.getElementById('addScheduleForm');
  if (!form) return;

  if (form.dataset.bound) return;
  form.dataset.bound = "true";

  form.addEventListener('submit', async (event) => {
    event.preventDefault();

    const doctorId = document.getElementById('scheduleDoctor').value;
    const dayName = document.getElementById('scheduleDay').value;
    const shiftType = document.getElementById('scheduleShift').value;
    const startRaw = document.getElementById('scheduleStartTime')?.value || "";
    const endRaw = document.getElementById('scheduleEndTime')?.value || "";

    if (!doctorId || !dayName || !shiftType) {
      alert("Please select Doctor, Day and Shift.");
      return;
    }

    const dayKey = DAY_NAME_TO_KEY[dayName];
    if (!dayKey) return;

    try {
      const doctor = doctorsCache.find((d) => (d.uid || d.id) === doctorId) || {};
      const doctorName = formatDrName(doctor.fullName || "Doctor");

      // Load existing doctorSchedules doc to keep both collections in sync
      const docSchedRef = doc(db, "doctorSchedules", doctorId);
      const docSchedSnap = await getDoc(docSchedRef);
      const existingDays = (docSchedSnap.exists() && docSchedSnap.data().days) ? { ...docSchedSnap.data().days } : {};
      FULL_DAYS.forEach((d) => { if (!Array.isArray(existingDays[d])) existingDays[d] = []; });

      if (shiftType === "off") {
        existingDays[dayName] = existingDays[dayName].map((s) => ({ ...s, active: false }));
      } else {
        const formattedTime = (startRaw && endRaw)
          ? `${formatTime24To12(startRaw)} - ${formatTime24To12(endRaw)}`
          : (SHIFT_DEFAULT_TIMES[shiftType] || "09:00 AM - 01:00 PM");

        if (existingDays[dayName].length === 0) {
          existingDays[dayName].push({
            id: `s_${Date.now()}`,
            time: formattedTime,
            type: "In Clinic",
            active: true
          });
        } else if (startRaw && endRaw) {
          existingDays[dayName].push({
            id: `s_${Date.now()}`,
            time: formattedTime,
            type: "In Clinic",
            active: true
          });
        } else {
          // Ensure existing day slots reflect the selected shift cleanly
          existingDays[dayName] = existingDays[dayName].map((s, idx) =>
            idx === 0 ? { ...s, time: formattedTime, active: true } : { ...s, active: true }
          );
        }
      }

      const computedSummary = { doctorId };
      DAYS.forEach((k) => {
        const dName = DAY_KEY_TO_NAME[k];
        computedSummary[k] = inferShiftFromSlots(existingDays[dName]);
      });
      computedSummary[dayKey] = shiftType;

      await Promise.all([
        setDoc(doc(db, "schedules", doctorId), computedSummary, { merge: true }),
        setDoc(docSchedRef, {
          doctorId,
          doctorName,
          days: existingDays,
          updatedAt: new Date().toISOString()
        }, { merge: true }),
        mirrorDoctorScheduleToPublicDoc(doctorId, existingDays, computedSummary)
      ]);

      alert("Schedule slot saved successfully!");
      form.reset();

      const modalEl = document.getElementById('addScheduleModal');
      if (modalEl) bootstrap.Modal.getInstance(modalEl)?.hide();

      loadDoctorSchedules();
    } catch (err) {
      console.error("Error saving schedule:", err);
      alert("Could not save schedule: " + err.message);
    }
  });
}



// ================= 5. IN-APP MESSAGING (Send Message modal) =================
function avatarInitial(name) {
  return (name || "A").trim().charAt(0).toUpperCase();
}

function formatMessageTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function loadMessageHistory(doctorId) {
  const container = document.getElementById('messageHistoryContainer');
  if (!container) return;

  container.innerHTML = `<p class="text-muted text-center py-3 mb-0" style="font-size: 13px;">Loading messages…</p>`;

  try {
    const q = query(collection(db, "messages"), where("doctorId", "==", doctorId), orderBy("createdAt", "asc"));
    const snap = await getDocs(q);

    if (snap.empty) {
      container.innerHTML = `<p class="text-muted text-center py-3 mb-0" style="font-size: 13px;">No messages yet — say hello!</p>`;
      return;
    }

    container.innerHTML = snap.docs.map(docSnap => {
      const m = docSnap.data();
      const isFromAdmin = m.senderRole === "ADMIN";
      return `
        <div class="d-flex ${isFromAdmin ? 'justify-content-end' : 'justify-content-start'} mb-2">
          <div style="max-width: 78%;">
            <div class="rounded-4 px-3 py-2" style="font-size: 13px; background:${isFromAdmin ? '#4f46e5' : '#f1f5f9'}; color:${isFromAdmin ? '#fff' : '#1e293b'};">
              ${m.text}
            </div>
            <div class="text-muted mt-1" style="font-size: 10.5px; text-align:${isFromAdmin ? 'right' : 'left'};">
              ${m.senderName || (isFromAdmin ? 'Admin' : 'Doctor')} · ${formatMessageTime(m.createdAt)}
            </div>
          </div>
        </div>
      `;
    }).join('');

    container.scrollTop = container.scrollHeight;

  } catch (err) {
    console.error("Error loading message history:", err);
    container.innerHTML = `<p class="text-danger text-center py-3 mb-0" style="font-size: 13px;">Could not load messages.</p>`;
  }
}

function setupMessageButton() {
  const messageBtn = document.getElementById('messageDoctorBtn');
  const modalEl = document.getElementById('sendMessageModal');
  const sendBtn = document.getElementById('sendMessageBtn');
  const textEl = document.getElementById('messageText');
  const nameLabel = document.getElementById('sendMessageDoctorName');
  if (!messageBtn || !modalEl || !sendBtn || !textEl) return; // is page pe messaging modal nahi hai

  messageBtn.onclick = () => {
    const profilePage = document.getElementById('doctorProfilePage');
    const doctorId = profilePage?.dataset.doctorId;

    if (!doctorId) {
      alert("Doctor profile abhi load nahi hui — thodi der intezaar kar ke dobara try karein.");
      return;
    }

    if (nameLabel) {
      const nameEl = document.getElementById('profileName');
      nameLabel.textContent = nameEl ? nameEl.textContent.trim() : "Doctor";
    }

    modalEl.dataset.doctorId = doctorId;
    loadMessageHistory(doctorId);

    new bootstrap.Modal(modalEl).show();
  };

  if (sendBtn.dataset.bound) return;
  sendBtn.dataset.bound = "true";

  sendBtn.addEventListener('click', async () => {
    const doctorId = modalEl.dataset.doctorId;
    const text = textEl.value.trim();

    if (!doctorId) {
      alert("Doctor ID not found.");
      return;
    }
    if (!text) {
      alert("Message likhna zaroori hai.");
      return;
    }

    const originalText = sendBtn.innerHTML;
    sendBtn.disabled = true;
    sendBtn.innerHTML = "Sending...";

    try {
      await addDoc(collection(db, "messages"), {
        doctorId,
        text,
        senderRole: "ADMIN",
        senderName: auth.currentUser?.displayName || auth.currentUser?.email || "Admin",
        senderId: auth.currentUser?.uid || null,
        read: false,
        createdAt: new Date().toISOString()
      });

      await addDoc(collection(db, "notifications"), {
        title: "New Message from Admin",
        message: text,
        type: "message",
        targetRole: "DOCTOR",
        doctorId,
        read: false,
        createdAt: new Date().toISOString()
      });

      textEl.value = "";
      await loadMessageHistory(doctorId);

    } catch (err) {
      console.error("Error sending message:", err);
      alert("Message send nahi ho saka: " + err.message);
    } finally {
      sendBtn.disabled = false;
      sendBtn.innerHTML = originalText;
    }
  });
}

// ================= GLOBAL EVENT LISTENER =================
window.addEventListener('DOMContentLoaded', () => {
  loadDoctorsDirectory();
  loadSingleDoctorProfile();
  setupEditDoctorProfileModal();
  setupAddDoctorForm();
  loadDoctorSchedules();
  setupAddScheduleForm();
  setupMessageButton();
});


// Event delegation for doctor duty toggle switches (synced across schedules & doctorSchedules)
document.addEventListener('change', async (e) => {
  if (e.target && e.target.classList.contains('doctor-duty-toggle')) {
    const doctorId = e.target.dataset.doctorId;
    const isActive = e.target.checked;

    try {
      const scheduleRef = doc(db, "schedules", doctorId);
      const docSchedRef = doc(db, "doctorSchedules", doctorId);
      const docSchedSnap = await getDoc(docSchedRef);
      const existingDays = (docSchedSnap.exists() && docSchedSnap.data().days) ? { ...docSchedSnap.data().days } : {};
      FULL_DAYS.forEach((d) => { if (!Array.isArray(existingDays[d])) existingDays[d] = []; });

      if (!isActive) {
        FULL_DAYS.forEach((d) => {
          existingDays[d] = existingDays[d].map((s) => ({ ...s, active: false }));
        });
        const offSummary = {
          doctorId,
          Mon: "off", Tue: "off", Wed: "off", Thu: "off", Fri: "off", Sat: "off", Sun: "off"
        };
        await Promise.all([
          setDoc(scheduleRef, offSummary, { merge: true }),
          setDoc(docSchedRef, {
            doctorId,
            days: existingDays,
            updatedAt: new Date().toISOString()
          }, { merge: true }),
          mirrorDoctorScheduleToPublicDoc(doctorId, existingDays, offSummary)
        ]);
      } else {
        const hasAnySlots = FULL_DAYS.some((d) => existingDays[d].length > 0);
        if (hasAnySlots) {
          FULL_DAYS.forEach((d) => {
            if (existingDays[d].length > 0) {
              existingDays[d] = existingDays[d].map((s) => ({ ...s, active: true }));
            }
          });
        } else {
          ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].forEach((d, idx) => {
            existingDays[d].push({ id: `s_${Date.now()}_${idx}`, time: SHIFT_DEFAULT_TIMES.morning, type: "In Clinic", active: true });
          });
        }
        const summary = { doctorId };
        DAYS.forEach((k) => {
          summary[k] = inferShiftFromSlots(existingDays[DAY_KEY_TO_NAME[k]]);
        });
        await Promise.all([
          setDoc(scheduleRef, summary, { merge: true }),
          setDoc(docSchedRef, {
            doctorId,
            days: existingDays,
            updatedAt: new Date().toISOString()
          }, { merge: true }),
          mirrorDoctorScheduleToPublicDoc(doctorId, existingDays, summary)
        ]);
      }

      if (typeof loadDoctorSchedules === 'function') {
        loadDoctorSchedules();
      }
    } catch (err) {
      console.error("Error updating schedule status:", err);
      alert("Failed to update status: " + err.message);
      e.target.checked = !isActive;
    }
  }
});















