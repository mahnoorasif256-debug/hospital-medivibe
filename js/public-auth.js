import {
  auth,
  db,
  onAuthStateChanged,
  signOut,
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  addDoc,
  query,
  where
} from "../admin-dashbaord/firebase.config.js";

// Detect relative prefix so this script works from root HTML pages AND subfolders (/html/, /conpage/, etc.)
function getBasePrefix() {
  const path = window.location.pathname;
  const subdirs = ["/conpage/", "/faqs/", "/features/", "/html/", "/errorpage/"];
  return subdirs.some((d) => path.includes(d)) ? "../" : "./";
}

const BASE = getBasePrefix();
let currentUser = null;
let currentUserProfile = null;
let cachedDoctors = [];
let cachedDepartments = [];
let doctorLoadPermissionDenied = false;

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
  if (s === "general" || s === "general practice" || s === "general medicine" || s === "general physician" || s === "opd") {
    return "general medicine";
  }
  if (s === "dental" || s === "dental care" || s === "dentistry") return "dentistry";
  return s;
}

function getDoctorDeptCandidates(d = {}) {
  return [d.department, d.specialization, d.specialty, d._altDept]
    .map((v) => String(v || "").trim())
    .filter(Boolean);
}

function getPrimaryDoctorDept(d = {}) {
  return (d.department || d.specialization || d.specialty || "General Medicine").trim();
}

function doctorMatchesDept(d, deptRaw) {
  const dept = normalizeDeptToken(deptRaw);
  if (!dept) return true;
  const candidates = getDoctorDeptCandidates(d);
  if (candidates.length === 0) return false;
  return candidates.some((c) => {
    const spec = normalizeDeptToken(c);
    return spec && (spec === dept || spec.includes(dept) || dept.includes(spec));
  });
}

function isDocExplicitlyApproved(d = {}) {
  const approval = String(d.approvalStatus || "").toLowerCase().trim();
  const status = String(d.status || "").toLowerCase().trim();
  return approval === "approved" || d.isApproved === true || status === "approved" || status === "active";
}

function isDocExplicitlyRejected(d = {}) {
  const approval = String(d.approvalStatus || "").toLowerCase().trim();
  const status = String(d.status || "").toLowerCase().trim();
  return approval === "rejected" || status === "rejected";
}

function isBookableDoctor(d = {}) {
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

function getResolvedPhoto(d = {}) {
  return (d.photoURL || d.avatar || d.profileImage || "").trim();
}

function mergeDoctorRecords(existing, incoming, key) {
  if (!existing) {
    const p = getResolvedPhoto(incoming);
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
  const resolvedPhoto = getResolvedPhoto(incoming) || getResolvedPhoto(existing);
  const merged = {
    ...existing,
    ...incoming,
    id: key,
    ...(mergedDept ? { department: mergedDept, specialization: mergedDept, specialty: mergedDept } : {}),
    ...(altDept && normalizeDeptToken(altDept) !== normalizeDeptToken(mergedDept) ? { _altDept: altDept } : {}),
    ...(resolvedPhoto ? { photoURL: resolvedPhoto, avatar: resolvedPhoto, profileImage: resolvedPhoto } : {})
  };
  if (isDocExplicitlyRejected(existing) || isDocExplicitlyRejected(incoming)) {
    merged.approvalStatus = "rejected";
    merged.isApproved = false;
    merged.status = "rejected";
    merged.isActive = false;
  } else if (isDocExplicitlyApproved(existing) || isDocExplicitlyApproved(incoming)) {
    merged.approvalStatus = "approved";
    merged.isApproved = true;
    merged.status = "active";
    merged.isActive = true;
  }
  return merged;
}

function formatDrName(raw) {
  const clean = (raw || "").replace(/^dr\.?\s*/i, "").trim();
  return clean ? `Dr. ${clean}` : "Dr. Specialist";
}

function avatarUrl(name, bg = "e0e7ff", color = "4338ca") {
  return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || "Doctor")}&background=${bg}&color=${color}&size=256`;
}

function escapeHtml(str) {
  return String(str || "").replace(/[&<>"']/g, (m) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[m]));
}

// ================= 1. HEADER AUTH STATE SYNC =================
function renderLoggedOutHeader(container) {
  container.innerHTML = `
    <a href="${BASE}authi.html?tab=signup">
      <button class="custom-gradient-btn text-center fw-medium" type="button">
        <span>Sign Up</span>
        <span class="btn-arrow-circle">
          <i class="fa-solid fa-chevron-right"></i>
        </span>
      </button>
    </a>
    <a href="${BASE}authi.html?tab=login">
      <button class="text-center btn-signin fw-medium ms-4" type="button">
        <span>Log In</span>
        <span class="btn-arrow-circle">
          <i class="fa-solid fa-chevron-right"></i>
        </span>
      </button>
    </a>
  `;
}

function renderLoggedInHeader(container, role) {
  const normalizedRole = (role || "PATIENT").toUpperCase();
  let portalUrl = `${BASE}patient-dashboard/patient-dashboard.html`;

  if (normalizedRole === "DOCTOR") {
    portalUrl = `${BASE}doctor-dashboard/doctor-dashboard.html`;
  } else if (normalizedRole === "ADMIN") {
    portalUrl = `${BASE}admin-dashbaord/admin.html`;
  }

  container.innerHTML = `
    <a href="${portalUrl}" class="text-decoration-none">
      <button class="custom-gradient-btn text-center fw-medium" type="button" style="min-width: 165px; padding: 0 20px;">
        <span>Dashboard</span>
        <span class="btn-arrow-circle">
          <i class="fa-solid fa-arrow-up-right-from-square"></i>
        </span>
      </button>
    </a>
    <button id="publicLogoutBtn" class="text-center btn-signin fw-medium ms-3 public-logout-btn" type="button" style="border-color: #ef4444; color: #ef4444;">
      <span>Logout</span>
      <span class="btn-arrow-circle" style="background: #ef4444; color: #fff;">
        <i class="fa-solid fa-right-from-bracket"></i>
      </span>
    </button>
  `;

  const logoutBtn = container.querySelector("#publicLogoutBtn");
  if (logoutBtn) {
    logoutBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      logoutBtn.disabled = true;
      try {
        await signOut(auth);
        currentUser = null;
        currentUserProfile = null;
        updateAllHeaders(null, null);
      } catch (err) {
        console.error("Sign out failed:", err);
        logoutBtn.disabled = false;
      }
    });
  }
}

function updateAllHeaders(user, profile) {
  const containers = document.querySelectorAll(".header-cta-buttons");
  containers.forEach((container) => {
    if (user) {
      renderLoggedInHeader(container, profile?.role || "PATIENT");
    } else {
      renderLoggedOutHeader(container);
    }
  });
}

const FULL_WEEK_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WEEKDAY_FROM_GETDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEK_DAY_ABBR = {
  Monday: "Mon",
  Tuesday: "Tue",
  Wednesday: "Wed",
  Thursday: "Thu",
  Friday: "Fri",
  Saturday: "Sat",
  Sunday: "Sun"
};
const SHIFT_DEFAULT_TIMES = {
  morning: "09:00 AM - 01:00 PM",
  evening: "04:00 PM - 08:00 PM",
  night: "09:00 PM - 06:00 AM"
};

function getDoctorDetailScheduleTime(slot) {
  if (!slot) return "";
  if (typeof slot === "string") return slot.trim();
  if (slot.time) return String(slot.time).trim();
  if (slot.startTime && slot.endTime) return `${slot.startTime} - ${slot.endTime}`.trim();
  return "";
}

function getDayMapValueCaseInsensitive(obj, fullDay, abbr) {
  if (!obj || typeof obj !== "object") return undefined;
  if (obj[fullDay] !== undefined) return obj[fullDay];
  if (obj[abbr] !== undefined) return obj[abbr];
  const lowerFull = fullDay.toLowerCase();
  const lowerAbbr = abbr.toLowerCase();
  for (const key of Object.keys(obj)) {
    const lk = key.toLowerCase().trim();
    if (lk === lowerFull || lk === lowerAbbr) return obj[key];
  }
  return undefined;
}

function resolveDoctorWeeklySchedule(doctor = {}, dsDocs = [], sDocs = []) {
  const mergedDocDays = {};
  const appendDaysObj = (daysObj) => {
    if (!daysObj || typeof daysObj !== "object") return;
    Object.entries(daysObj).forEach(([k, v]) => {
      if (Array.isArray(v) && (!Array.isArray(mergedDocDays[k]) || mergedDocDays[k].length === 0)) {
        mergedDocDays[k] = v;
      }
    });
  };

  dsDocs.forEach((data) => appendDaysObj(data?.days));
  appendDaysObj(doctor?.weeklySlots);

  const mergedSumData = {};
  const appendSumObj = (sumObj) => {
    if (!sumObj || typeof sumObj !== "object") return;
    Object.entries(sumObj).forEach(([k, v]) => {
      if (v !== undefined && v !== null && (!mergedSumData[k] || String(mergedSumData[k]).toLowerCase() === "off")) {
        mergedSumData[k] = v;
      }
    });
  };

  sDocs.forEach((data) => appendSumObj(data));
  appendSumObj(doctor?.weeklySchedule);

  const resolvedDays = {};
  const availableSlotLabels = [];
  const activeDays = [];
  let hasAnyConfiguredSchedule = false;

  FULL_WEEK_DAYS.forEach((fullDay) => {
    const abbr = WEEK_DAY_ABBR[fullDay];
    const rawSlots = getDayMapValueCaseInsensitive(mergedDocDays, fullDay, abbr);
    const slots = Array.isArray(rawSlots) ? rawSlots : null;
    const rawShift = getDayMapValueCaseInsensitive(mergedSumData, fullDay, abbr);
    const shiftVal = String(rawShift || "").trim();
    const shiftKey = shiftVal.toLowerCase();

    if (slots !== null && slots.length > 0) {
      hasAnyConfiguredSchedule = true;
      const activeSlots = slots
        .filter((s) => s && s.active !== false && getDoctorDetailScheduleTime(s))
        .map((s) => ({
          time: getDoctorDetailScheduleTime(s),
          type: s.type || "In Clinic"
        }));

      if (activeSlots.length > 0) {
        resolvedDays[fullDay] = activeSlots.map((s) => `${s.time} (${s.type})`);
        activeDays.push({ day: fullDay, abbr, times: activeSlots.map((s) => s.time) });
        activeSlots.forEach((s) => {
          if (s.time && !availableSlotLabels.includes(s.time)) availableSlotLabels.push(s.time);
        });
      } else {
        resolvedDays[fullDay] = "OFF";
      }
    } else if (shiftKey && shiftKey !== "off") {
      hasAnyConfiguredSchedule = true;
      const resolvedShiftTime = SHIFT_DEFAULT_TIMES[shiftKey] || shiftVal;
      resolvedDays[fullDay] = [resolvedShiftTime];
      activeDays.push({ day: fullDay, abbr, times: [resolvedShiftTime] });
      if (!availableSlotLabels.includes(resolvedShiftTime)) {
        availableSlotLabels.push(resolvedShiftTime);
      }
    } else {
      if (slots !== null || shiftKey === "off") hasAnyConfiguredSchedule = true;
      resolvedDays[fullDay] = "OFF";
    }
  });

  return {
    resolvedDays,
    availableSlotLabels,
    activeDays,
    hasAnyConfiguredSchedule,
    mergedDocDays,
    mergedSumData
  };
}

function formatDayAbbrRange(activeDays = []) {
  if (!activeDays.length) return "";
  if (activeDays.length === 7) return "Mon–Sun";
  const indices = activeDays.map((a) => FULL_WEEK_DAYS.indexOf(a.day)).filter((i) => i >= 0);
  const isContiguous =
    indices.length >= 3 &&
    indices.every((idx, pos) => pos === 0 || idx === indices[pos - 1] + 1);
  if (isContiguous) {
    return `${WEEK_DAY_ABBR[FULL_WEEK_DAYS[indices[0]]]}–${WEEK_DAY_ABBR[FULL_WEEK_DAYS[indices[indices.length - 1]]]}`;
  }
  if (activeDays.length <= 3) return activeDays.map((a) => a.abbr).join(", ");
  return `${activeDays.slice(0, 2).map((a) => a.abbr).join(", ")} +${activeDays.length - 2}d`;
}

function getDoctorScheduleSummaryLabel(doctor = {}) {
  const info = doctor._resolvedSchedule || resolveDoctorWeeklySchedule(doctor);
  if (info.activeDays.length > 0) {
    const daysPart = formatDayAbbrRange(info.activeDays);
    const firstTime = info.availableSlotLabels[0] || "";
    const extraSuffix = info.availableSlotLabels.length > 1 ? ` (+${info.availableSlotLabels.length - 1})` : "";
    return firstTime ? `${daysPart} • ${firstTime}${extraSuffix}` : `${daysPart} • Active`;
  }
  if (doctor.workingHours && String(doctor.workingHours).trim()) {
    return String(doctor.workingHours).trim();
  }
  return info.hasAnyConfiguredSchedule ? "Currently Off All Days" : "Schedule not set yet";
}

// ================= 2. LOAD REAL DEPARTMENTS & DOCTORS FOR PUBLIC PAGES =================
async function loadPublicDoctors() {
  const doctorMap = new Map();
  doctorLoadPermissionDenied = false;

  let usersError = null;
  let doctorsError = null;

  const [usersSnap, docsSnap, dsSnap, schedSnap] = await Promise.all([
    getDocs(collection(db, "users")).catch((err) => {
      usersError = err;
      return { docs: [] };
    }),
    getDocs(collection(db, "doctors")).catch((err) => {
      doctorsError = err;
      return { docs: [] };
    }),
    getDocs(collection(db, "doctorSchedules")).catch(() => ({ docs: [] })),
    getDocs(collection(db, "schedules")).catch(() => ({ docs: [] }))
  ]);

  const dsByDoctor = new Map();
  const sByDoctor = new Map();
  const pushDocMap = (map, key, val) => {
    const clean = String(key || "").trim();
    if (!clean) return;
    if (!map.has(clean)) map.set(clean, []);
    map.get(clean).push(val);
  };

  dsSnap.docs.forEach((docItem) => {
    const data = docItem.data() || {};
    pushDocMap(dsByDoctor, docItem.id, data);
    if (data.doctorId && data.doctorId !== docItem.id) {
      pushDocMap(dsByDoctor, data.doctorId, data);
    }
  });

  schedSnap.docs.forEach((docItem) => {
    const data = docItem.data() || {};
    pushDocMap(sByDoctor, docItem.id, data);
    if (data.doctorId && data.doctorId !== docItem.id) {
      pushDocMap(sByDoctor, data.doctorId, data);
    }
  });

  const existingDoctorsKeys = new Set();
  const usersDoctorsList = [];

  usersSnap.docs.forEach((docItem) => {
    const data = { id: docItem.id, ...docItem.data() };
    if ((data.role || "").toLowerCase().trim() === "doctor") {
      const key = (data.uid || data.id || "").trim() || docItem.id;
      usersDoctorsList.push({ key, data });
      doctorMap.set(key, mergeDoctorRecords(doctorMap.get(key), data, key));
    }
  });

  docsSnap.docs.forEach((docItem) => {
    const data = { id: docItem.id, ...docItem.data() };
    const roleVal = (data.role || "doctor").toLowerCase().trim();
    if (roleVal !== "doctor") return;
    const key = (data.uid || data.id || "").trim() || docItem.id;
    existingDoctorsKeys.add(key);
    doctorMap.set(key, mergeDoctorRecords(doctorMap.get(key), data, key));
  });

  // Auto-backfill missing users->doctors records when signed in as Admin or as that Doctor
  const signedRole = (currentUserProfile?.role || "").toUpperCase().trim();
  if (currentUser && (signedRole === "ADMIN" || signedRole === "DOCTOR")) {
    usersDoctorsList.forEach(({ key, data }) => {
      if (signedRole === "DOCTOR" && key !== currentUser.uid) return;
      if (!existingDoctorsKeys.has(key)) {
        const cleanDept = getPrimaryDoctorDept(data);
        const photo = getResolvedPhoto(data);
        const bookable = isBookableDoctor(data);
        setDoc(doc(db, "doctors", key), {
          uid: key,
          fullName: data.fullName || "Doctor",
          email: (data.email || "").toLowerCase(),
          department: cleanDept,
          specialization: cleanDept,
          specialty: cleanDept,
          licenseId: data.licenseId || null,
          ...(photo ? { photoURL: photo, avatar: photo, profileImage: photo } : {}),
          role: "DOCTOR",
          approvalStatus: bookable ? "approved" : (data.approvalStatus || "pending"),
          isApproved: bookable,
          status: bookable ? "active" : (data.status || "pending"),
          isActive: bookable,
          createdAt: data.createdAt || new Date().toISOString()
        }, { merge: true }).catch(() => {});
      }
    });
  }

  if (doctorMap.size === 0 && (usersError?.code === "permission-denied" || doctorsError?.code === "permission-denied")) {
    doctorLoadPermissionDenied = true;
    console.warn("Firestore denied read access for doctors/users on this session.", {
      usersError: usersError?.message,
      doctorsError: doctorsError?.message
    });
  }

  cachedDoctors = Array.from(doctorMap.values())
    .filter(isBookableDoctor)
    .map((d) => {
      const candidateKeys = Array.from(
        new Set([d.id, d.uid].map((v) => String(v || "").trim()).filter(Boolean))
      );
      const dsDocs = candidateKeys.flatMap((k) => dsByDoctor.get(k) || []);
      const sDocs = candidateKeys.flatMap((k) => sByDoctor.get(k) || []);
      const resolved = resolveDoctorWeeklySchedule(d, dsDocs, sDocs);

      // Opportunistically backfill public schedule mirror onto doctors/{id} if Admin or matching Doctor is viewing
      if (
        currentUser &&
        (signedRole === "ADMIN" || (signedRole === "DOCTOR" && candidateKeys.includes(currentUser.uid))) &&
        (dsDocs.length > 0 || sDocs.length > 0) &&
        !d.weeklySlots &&
        !d.weeklySchedule
      ) {
        const weeklyShiftSummary = {};
        FULL_WEEK_DAYS.forEach((dayName) => {
          const abbr = WEEK_DAY_ABBR[dayName];
          const val = resolved.resolvedDays[dayName];
          if (Array.isArray(val) && val.length > 0) {
            const first = val[0].toLowerCase();
            if (first.includes("evening") || first.includes("04:00 pm") || first.includes("05:00 pm")) {
              weeklyShiftSummary[abbr] = "evening";
            } else if (first.includes("night") || first.includes("09:00 pm")) {
              weeklyShiftSummary[abbr] = "night";
            } else {
              weeklyShiftSummary[abbr] = "morning";
            }
          } else {
            weeklyShiftSummary[abbr] = "off";
          }
        });
        setDoc(
          doc(db, "doctors", d.id),
          {
            ...(Object.keys(resolved.mergedDocDays).length > 0 ? { weeklySlots: resolved.mergedDocDays } : {}),
            weeklySchedule: weeklyShiftSummary,
            scheduleUpdatedAt: new Date().toISOString()
          },
          { merge: true }
        ).catch(() => {});
      }

      return { ...d, _resolvedSchedule: resolved };
    });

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
    console.warn("Could not load departments for public form:", err);
  }

  cachedDoctors.forEach((d) => {
    const rawSpec = (d.department || d.specialization || d.specialty || "").trim();
    if (!rawSpec) return;
    const norm = normalizeDeptToken(rawSpec);
    if (!Array.from(deptSet).some((x) => normalizeDeptToken(x) === norm)) {
      const formatted = rawSpec.split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
      deptSet.add(formatted);
    }
  });

  cachedDepartments = Array.from(deptSet);
}

function populateDepartmentSelect(deptSelect, placeholder = "Choose a department") {
  if (!deptSelect) return;
  const prev = deptSelect.value;
  deptSelect.innerHTML =
    `<option value="" disabled selected>${placeholder}</option>` +
    cachedDepartments.map((name) => `<option value="${name}">${name}</option>`).join("");
  if (prev) {
    const match = cachedDepartments.find((d) => normalizeDeptToken(d) === normalizeDeptToken(prev));
    if (match) deptSelect.value = match;
  }
}

function populateDoctorSelect(doctorSelect, deptValue) {
  if (!doctorSelect) return [];
  if (!deptValue) {
    doctorSelect.innerHTML = `<option value="" disabled selected>Select a department first</option>`;
    return [];
  }

  const matching = cachedDoctors.filter((d) => doctorMatchesDept(d, deptValue));
  if (matching.length === 0) {
    if (doctorLoadPermissionDenied && !currentUser) {
      doctorSelect.innerHTML = `<option value="" disabled selected>Log in to load doctors</option>`;
    } else {
      doctorSelect.innerHTML = `<option value="" disabled selected>No doctors available</option>`;
    }
    return [];
  }

  doctorSelect.innerHTML =
    `<option value="" disabled selected>Select Doctor</option>` +
    matching
      .map((d) => {
        const drName = formatDrName(d.fullName);
        const specLabel = getPrimaryDoctorDept(d);
        return `<option value="${d.id}" data-name="${drName}">${drName} (${specLabel})</option>`;
      })
      .join("");
  return matching;
}

// Helper to show clean inline feedback inside either booking form
function showFormFeedback(form, message, type = "success") {
  let box = form.querySelector(".medivibe-booking-feedback");
  if (!box) {
    box = document.createElement("div");
    box.className = "medivibe-booking-feedback mt-3";
    form.appendChild(box);
  }
  const alertClass = type === "success" ? "alert-success" : type === "warning" ? "alert-warning" : "alert-danger";
  box.innerHTML = `<div class="alert ${alertClass} rounded-3 py-2 px-3 mb-0 small fw-medium">${message}</div>`;
}

function redirectToLoginForBooking(sourcePage, draftPayload) {
  try {
    sessionStorage.setItem(
      "medivibe_pending_appt",
      JSON.stringify({ source: sourcePage, ...draftPayload })
    );
  } catch (_) {}
  window.location.href = `${BASE}authi.html?tab=login&role=PATIENT&redirect=${encodeURIComponent(sourcePage)}`;
}

// ================= 3. WIRE INDEX.HTML HERO & APPOINTMENT FORM =================
function initIndexBookingFlow() {
  // Hero buttons
  const heroWrap = document.querySelector(".cta-buttons-wrap");
  if (heroWrap) {
    const btns = heroWrap.querySelectorAll("button");
    if (btns[0]) {
      btns[0].type = "button";
      btns[0].addEventListener("click", () => {
        const apptSec = document.querySelector(".appointment-section");
        if (apptSec) {
          apptSec.scrollIntoView({ behavior: "smooth" });
        } else {
          window.location.href = `${BASE}appointment.html`;
        }
      });
    }
    if (btns[1]) {
      btns[1].type = "button";
      btns[1].addEventListener("click", () => {
        window.location.href = `${BASE}services.html`;
      });
    }
  }

  const indexForm = document.querySelector(".appointment-form-container form");
  if (!indexForm) return;

  const deptSelect = indexForm.querySelector("#department");
  const doctorSelect = indexForm.querySelector("#doctor");
  const dateInput = indexForm.querySelector("#date");

  if (dateInput) {
    const today = new Date().toISOString().split("T")[0];
    dateInput.min = today;
  }

  if (deptSelect) {
    populateDepartmentSelect(deptSelect, "Choose a department");
    populateDoctorSelect(doctorSelect, deptSelect.value);
    if (doctorLoadPermissionDenied && !currentUser) {
      showFormFeedback(
        indexForm,
        `Please <a href="${BASE}authi.html?tab=login&role=PATIENT&redirect=index.html" class="fw-bold text-decoration-underline">log in</a> to view live doctors, or enable public read access for the <code>doctors</code> collection in Firestore Rules.`,
        "warning"
      );
    }
    if (!deptSelect.dataset.boundDeptChange) {
      deptSelect.dataset.boundDeptChange = "true";
      deptSelect.addEventListener("change", () => {
        populateDoctorSelect(doctorSelect, deptSelect.value);
      });
    }
  } else {
    populateDoctorSelect(doctorSelect, "");
  }

  if (indexForm.dataset.boundSubmit === "true") return;
  indexForm.dataset.boundSubmit = "true";

  // Restore pending booking draft after login redirect
  try {
    const raw = sessionStorage.getItem("medivibe_pending_appt");
    if (raw) {
      const draft = JSON.parse(raw);
      if (draft.source === "index.html" || draft.source === "index") {
        if (deptSelect && draft.department) {
          const matchOpt = Array.from(deptSelect.options).find((o) => o.value && normalizeDeptToken(o.value) === normalizeDeptToken(draft.department));
          if (matchOpt) {
            deptSelect.value = matchOpt.value;
            populateDoctorSelect(doctorSelect, matchOpt.value);
          }
        }
        if (doctorSelect && draft.doctor) {
          const hasDoc = Array.from(doctorSelect.options).some((o) => o.value === draft.doctor);
          if (hasDoc) doctorSelect.value = draft.doctor;
        }
        if (dateInput && draft.date) dateInput.value = draft.date;
        if (currentUser) {
          showFormFeedback(indexForm, "You are signed in! Click <strong>Confirm Appointment</strong> to complete your booking.", "success");
          indexForm.scrollIntoView({ behavior: "smooth", block: "center" });
          sessionStorage.removeItem("medivibe_pending_appt");
        }
      }
    }
  } catch (_) {}

  indexForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const department = deptSelect?.value || "";
    const doctorVal = doctorSelect?.value || "";
    const selectedOpt = doctorSelect?.options[doctorSelect.selectedIndex];
    const doctorName =
      selectedOpt?.getAttribute("data-name") ||
      (doctorVal ? selectedOpt?.textContent?.split("(")[0]?.trim() : "");
    const date = dateInput?.value || "";

    if (!department || !date) {
      showFormFeedback(indexForm, "Please select a department and preferred date.", "warning");
      return;
    }

    const matchingDocs = cachedDoctors.filter((d) => doctorMatchesDept(d, department));
    if (matchingDocs.length === 0) {
      showFormFeedback(indexForm, "No doctors are currently available for this department. Please choose another department.", "warning");
      return;
    }
    if (!doctorVal || !matchingDocs.some((d) => d.id === doctorVal)) {
      showFormFeedback(indexForm, "Please select an available doctor for this department.", "warning");
      return;
    }

    if (!currentUser) {
      redirectToLoginForBooking("index.html", { department, doctor: doctorVal, date });
      return;
    }

    const submitBtn = indexForm.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const patientName =
        currentUserProfile?.fullName || currentUser.displayName || currentUser.email.split("@")[0];
      const formattedDept = department.charAt(0).toUpperCase() + department.slice(1);
      const apptCode = `APT-${Math.floor(1000 + Math.random() * 9000)}`;

      const matchedDocId = cachedDoctors.some((d) => d.id === doctorVal) ? doctorVal : "";
      await addDoc(collection(db, "appointments"), {
        appointmentId: apptCode,
        patientId: currentUser.uid,
        patientName,
        patientEmail: currentUser.email,
        department: formattedDept,
        doctor: doctorVal || doctorName,
        doctorId: matchedDocId,
        doctorName,
        date,
        time: "10:00 AM",
        timeSlot: "10:00 AM",
        mode: "In-Person Visit",
        fee: 1500,
        reason: `${formattedDept} Consultation`,
        status: "Pending",
        createdAt: new Date().toISOString()
      });

      const nowIso = new Date().toISOString();
      await Promise.all([
        addDoc(collection(db, "notifications"), {
          title: "New Appointment Booked",
          message: `${patientName} booked ${formattedDept} (${doctorName}) on ${date}.`,
          type: "appointment",
          targetRole: "ADMIN",
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: "New Patient Appointment",
          message: `${patientName} requested an appointment for ${date} (${formattedDept}).`,
          type: "appointment",
          targetRole: "DOCTOR",
          doctorId: matchedDocId || "",
          doctorName,
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: `Appointment #${apptCode} Submitted`,
          message: `Your ${formattedDept} appointment request for ${date} has been received.`,
          type: "appointment",
          targetRole: "PATIENT",
          patientId: currentUser.uid,
          patientEmail: currentUser.email,
          patientName,
          read: false,
          createdAt: nowIso
        })
      ]);

      sessionStorage.removeItem("medivibe_pending_appt");
      indexForm.reset();
      populateDepartmentSelect(deptSelect, "Choose a department");
      populateDoctorSelect(doctorSelect, "");
      showFormFeedback(
        indexForm,
        `Appointment <strong>#${apptCode}</strong> booked successfully! <a href="${BASE}patient-dashboard/appointments.html" class="fw-bold text-decoration-underline ms-1">View in Patient Portal</a>`,
        "success"
      );
    } catch (err) {
      console.error("Booking error:", err);
      showFormFeedback(indexForm, "Could not save appointment: " + err.message, "danger");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

// ================= 4. WIRE APPOINTMENT.HTML BOOKING FORM =================
function initAppointmentPageBookingFlow() {
  const apptForm = document.querySelector("form.appointment-form");
  if (!apptForm) return;

  const nameInput = apptForm.querySelector("#apptPageName");
  const emailInput = apptForm.querySelector("#apptPageEmail");
  const phoneInput = apptForm.querySelector("#apptPagePhone");
  const deptSelect = apptForm.querySelector("#apptPageDept");
  const doctorSelect = apptForm.querySelector("#apptPageDoctor");
  const dateInput = apptForm.querySelector("#apptPageDate");
  const timeSelect = apptForm.querySelector("#apptPageTime");
  const notesInput = apptForm.querySelector("#apptPageNotes");

  if (dateInput) {
    dateInput.min = new Date().toISOString().split("T")[0];
  }

  if (deptSelect) {
    populateDepartmentSelect(deptSelect, "Select Department");
    populateDoctorSelect(doctorSelect, deptSelect.value);
    if (doctorLoadPermissionDenied && !currentUser) {
      showFormFeedback(
        apptForm,
        `Please <a href="${BASE}authi.html?tab=login&role=PATIENT&redirect=appointment.html" class="fw-bold text-decoration-underline">log in</a> to view live doctors, or allow public read on <code>doctors</code> in Firestore Rules.`,
        "warning"
      );
    }
    if (!deptSelect.dataset.boundDeptChange) {
      deptSelect.dataset.boundDeptChange = "true";
      deptSelect.addEventListener("change", () => {
        populateDoctorSelect(doctorSelect, deptSelect.value);
      });
    }
  } else {
    populateDoctorSelect(doctorSelect, "");
  }

  if (apptForm.dataset.boundSubmit === "true") return;
  apptForm.dataset.boundSubmit = "true";

  // Prefill user name/email if logged in
  if (currentUser) {
    if (nameInput && !nameInput.value) {
      nameInput.value = currentUserProfile?.fullName || currentUser.displayName || "";
    }
    if (emailInput && !emailInput.value) {
      emailInput.value = currentUser.email || "";
    }
  }

  // Restore pending draft if redirected back from authi.html
  try {
    const raw = sessionStorage.getItem("medivibe_pending_appt");
    if (raw) {
      const draft = JSON.parse(raw);
      if (draft.source === "appointment.html" || draft.source === "appointment") {
        if (nameInput && draft.name) nameInput.value = draft.name;
        if (emailInput && draft.email) emailInput.value = draft.email;
        if (phoneInput && draft.phone) phoneInput.value = draft.phone;
        if (deptSelect && draft.department) {
          const matchOpt = Array.from(deptSelect.options).find((o) => o.value && normalizeDeptToken(o.value) === normalizeDeptToken(draft.department));
          if (matchOpt) {
            deptSelect.value = matchOpt.value;
            populateDoctorSelect(doctorSelect, matchOpt.value);
          }
        }
        if (doctorSelect && draft.doctor) {
          const hasDoc = Array.from(doctorSelect.options).some((o) => o.value === draft.doctor);
          if (hasDoc) doctorSelect.value = draft.doctor;
        }
        if (dateInput && draft.date) dateInput.value = draft.date;
        if (timeSelect && draft.timeSlot) timeSelect.value = draft.timeSlot;
        if (notesInput && draft.notes) notesInput.value = draft.notes;
        if (currentUser) {
          showFormFeedback(apptForm, "Signed in successfully! Click <strong>Book Appointment</strong> to submit your request.", "success");
          sessionStorage.removeItem("medivibe_pending_appt");
        }
      }
    }
  } catch (_) {}

  // Use capture phase so our handler runs cleanly before any legacy script
  apptForm.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();

      const payload = {
        name: nameInput?.value?.trim() || "",
        email: emailInput?.value?.trim() || "",
        phone: phoneInput?.value?.trim() || "",
        department: deptSelect?.value || "",
        doctor: doctorSelect?.value || "",
        date: dateInput?.value || "",
        timeSlot: timeSelect?.value || "",
        notes: notesInput?.value?.trim() || ""
      };

      if (!payload.name || !payload.email || !payload.department || !payload.date || !payload.timeSlot) {
        showFormFeedback(apptForm, "Please fill in all required appointment fields.", "warning");
        return;
      }

      const matchingDocs = cachedDoctors.filter((d) => doctorMatchesDept(d, payload.department));
      if (matchingDocs.length === 0) {
        showFormFeedback(apptForm, "No doctors are currently available for this department. Please choose another department.", "warning");
        return;
      }

      const matchedDoc = matchingDocs.find((d) => d.id === payload.doctor);
      if (!matchedDoc) {
        showFormFeedback(apptForm, "Please select an available doctor for this department.", "warning");
        return;
      }

      if (!currentUser) {
        redirectToLoginForBooking("appointment.html", payload);
        return;
      }

      const btn = apptForm.querySelector('button[type="submit"]');
      const origHtml = btn ? btn.innerHTML : "";
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>Booking...`;
      }

      try {
        const apptCode = `APT-${Math.floor(1000 + Math.random() * 9000)}`;
        const resolvedDocName = formatDrName(matchedDoc.fullName);
        await addDoc(collection(db, "appointments"), {
          appointmentId: apptCode,
          patientId: currentUser.uid,
          patientName: payload.name,
          patientEmail: payload.email,
          phone: payload.phone,
          department: payload.department,
          doctor: matchedDoc.id,
          doctorId: matchedDoc.id,
          doctorName: resolvedDocName,
          date: payload.date,
          time: payload.timeSlot,
          timeSlot: payload.timeSlot,
          mode: "In-Person Visit",
          fee: 1500,
          reason: payload.notes || `${payload.department} Consultation`,
          status: "Pending",
          createdAt: new Date().toISOString()
        });

        const nowIso = new Date().toISOString();
        await Promise.all([
          addDoc(collection(db, "notifications"), {
            title: "Appointment Request Submitted",
            message: `${payload.name} booked ${payload.department} (${resolvedDocName}) for ${payload.date} (${payload.timeSlot}).`,
            type: "appointment",
            targetRole: "ADMIN",
            read: false,
            createdAt: nowIso
          }),
          addDoc(collection(db, "notifications"), {
            title: "New Appointment Request",
            message: `${payload.name} booked ${payload.department} on ${payload.date} at ${payload.timeSlot}.`,
            type: "appointment",
            targetRole: "DOCTOR",
            doctorId: matchedDoc.id,
            doctorName: resolvedDocName,
            read: false,
            createdAt: nowIso
          }),
          addDoc(collection(db, "notifications"), {
            title: `Appointment #${apptCode} Submitted`,
            message: `Your ${payload.department} visit on ${payload.date} (${payload.timeSlot}) is pending confirmation.`,
            type: "appointment",
            targetRole: "PATIENT",
            patientId: currentUser.uid,
            patientEmail: payload.email || currentUser.email,
            patientName: payload.name,
            read: false,
            createdAt: nowIso
          })
        ]);

        sessionStorage.removeItem("medivibe_pending_appt");
        apptForm.reset();
        populateDepartmentSelect(deptSelect, "Select Department");
        populateDoctorSelect(doctorSelect, "");
        showFormFeedback(
          apptForm,
          `Appointment <strong>#${apptCode}</strong> confirmed! <a href="${BASE}patient-dashboard/appointments.html" class="fw-bold text-decoration-underline ms-1">Open Patient Portal</a>`,
          "success"
        );
      } catch (err) {
        console.error("Appointment booking error:", err);
        showFormFeedback(apptForm, "Failed to book appointment: " + err.message, "danger");
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = origHtml;
        }
      }
    },
    true
  );
}

// ================= 5. DYNAMIC PUBLIC DOCTORS DIRECTORY (html/doctors.html) =================
function initPublicDoctorsDirectoryPage() {
  const grid = document.getElementById("publicDoctorsGrid");
  if (!grid) return;

  if (cachedDoctors.length === 0) {
    grid.innerHTML = `
      <div class="col-12 text-center py-5">
        <div class="p-4 bg-light rounded-4 d-inline-block">
          <i class="fa-solid fa-user-doctor fs-2 text-primary mb-2"></i>
          <h5 class="fw-bold mb-1">No Approved Doctors Yet</h5>
          <p class="text-muted small mb-0">Doctors will appear here automatically once approved by Admin.</p>
        </div>
      </div>`;
    return;
  }

  grid.innerHTML = cachedDoctors
    .map((d) => {
      const drName = formatDrName(d.fullName);
      const specLabel = getPrimaryDoctorDept(d);
      const fallbackImg = avatarUrl(d.fullName);
      const img = getResolvedPhoto(d) || fallbackImg;
      const detailUrl = `./doctor1.html?id=${encodeURIComponent(d.id)}`;
      const expLabel = d.experience ? `${d.experience}+ Years Exp` : "Verified Specialist";
      const schedLabel = getDoctorScheduleSummaryLabel(d);
      const hasActiveSched = (d._resolvedSchedule?.activeDays?.length || 0) > 0;

      return `
        <div class="col-lg-3 col-md-6">
          <div class="doctor-card">
            <div class="doctor-card-inner">
              <div class="doctor-card-front position-relative">
                <img src="${escapeHtml(img)}" alt="${escapeHtml(drName)}" class="doctor-full-img" onerror="this.onerror=null;this.src='${escapeHtml(fallbackImg)}';">
                <div class="position-absolute bottom-0 start-0 end-0 p-3 text-white text-start" style="background: linear-gradient(to top, rgba(12,26,48,0.92), rgba(12,26,48,0.55) 65%, transparent);">
                  <h6 class="fw-bold mb-0">${escapeHtml(drName)}</h6>
                  <small class="text-info fw-medium d-block">${escapeHtml(specLabel)}</small>
                  <div class="small mt-1 text-truncate" style="font-size: 11.5px; color: ${hasActiveSched ? "#e2e8f0" : "#cbd5e1"};">
                    <i class="fa-regular fa-clock text-info me-1"></i>${escapeHtml(schedLabel)}
                  </div>
                </div>
              </div>
              <div class="doctor-card-back d-flex flex-column align-items-center justify-content-center text-center p-3">
                <div class="accent-shape"></div>
                <a href="${detailUrl}">
                  <div class="avatar-box mb-2" style="width:112px;height:112px;margin-top:4px;">
                    <img src="${escapeHtml(img)}" alt="${escapeHtml(drName)}" style="object-fit: cover; object-position: top;" onerror="this.onerror=null;this.src='${escapeHtml(fallbackImg)}';">
                  </div>
                </a>
                <h5 class="fw-bold text-white mb-1">${escapeHtml(drName)}</h5>
                <p class="text-light small mb-1">${escapeHtml(specLabel)}</p>
                <p class="text-light small opacity-75 mb-1">${escapeHtml(expLabel)}</p>
                <p class="small fw-medium mb-3 px-2" style="color:#7dd3fc; font-size:12px;">
                  <i class="fa-regular fa-calendar-check me-1"></i>${escapeHtml(schedLabel)}
                </p>
                <a href="${detailUrl}" class="btn btn-light btn-sm rounded-pill px-3 fw-semibold text-primary shadow-sm">
                  View Profile &amp; Book <i class="fa-solid fa-arrow-right ms-1"></i>
                </a>
              </div>
            </div>
          </div>
        </div>`;
    })
    .join("");
}

// ================= 6. DYNAMIC DOCTOR DETAILS PAGE (html/doctor1.html) =================
async function initPublicDoctorDetailPage() {
  const pageEl = document.getElementById("publicDoctorDetailPage");
  if (!pageEl) return;

  const params = new URLSearchParams(window.location.search);
  const requestedId = (params.get("id") || "").trim();

  let doctor = requestedId
    ? cachedDoctors.find((d) => d.id === requestedId || d.uid === requestedId) || null
    : cachedDoctors[0] || null;

  // Always hydrate and merge from both `users` and `doctors` so bio, qualifications, room, fee, and photo are complete
  const lookupIds = Array.from(
    new Set([requestedId, doctor?.id, doctor?.uid].map((v) => String(v || "").trim()).filter(Boolean))
  );

  if (lookupIds.length > 0) {
    try {
      const snaps = await Promise.all(
        lookupIds.flatMap((idVal) => [
          getDoc(doc(db, "users", idVal)).catch(() => null),
          getDoc(doc(db, "doctors", idVal)).catch(() => null)
        ])
      );
      let merged = doctor ? { ...doctor } : null;
      snaps.forEach((snap) => {
        if (snap && snap.exists()) {
          const data = snap.data();
          const roleVal = String(data.role || "doctor").toLowerCase().trim();
          if (roleVal === "doctor") {
            const key = (data.uid || snap.id || requestedId || doctor?.id || "").trim();
            merged = mergeDoctorRecords(merged, { id: snap.id, ...data }, key);
          }
        }
      });
      if (merged && isBookableDoctor(merged)) {
        doctor = merged;
      } else if (!doctor && merged && isBookableDoctor(merged)) {
        doctor = merged;
      }
    } catch (_) {}
  }

  const breadNameEl = document.getElementById("docDetailBreadcrumbName");
  const imgEl = document.getElementById("docDetailImage");
  const badgeEl = document.getElementById("docDetailSpecialtyBadge");
  const nameEl = document.getElementById("docDetailName");
  const expEl = document.getElementById("docDetailExpLine");
  const stat1ValEl = document.getElementById("docDetailStat1Val");
  const stat1LabelEl = document.getElementById("docDetailStat1Label");
  const stat2ValEl = document.getElementById("docDetailStat2Val");
  const stat3ValEl = document.getElementById("docDetailStat3Val");
  const stat3LabelEl = document.getElementById("docDetailStat3Label");
  const metaStripEl = document.getElementById("docDetailMetaStrip");
  const schedListEl = document.getElementById("docDetailScheduleList");
  const bioEl = document.getElementById("docDetailBio");
  const qualWrapEl = document.getElementById("docDetailQualRow");
  const bookSubEl = document.getElementById("docDetailBookSub");
  const bookForm = document.getElementById("docDetailBookForm");
  const nameInput = document.getElementById("docDetailPatientName");
  const emailInput = document.getElementById("docDetailPatientEmail");
  const phoneInput = document.getElementById("docDetailPatientPhone");
  const dateInput = document.getElementById("docDetailDate");
  const timeSelect = document.getElementById("docDetailTimeSlot");
  const schedHintEl = document.getElementById("docDetailScheduleHint");
  const modeSelect = document.getElementById("docDetailConsultType");
  const reasonInput = document.getElementById("docDetailReason");
  const emergencyPhoneEl = document.getElementById("docDetailCallLink");

  if (!doctor) {
    if (breadNameEl) breadNameEl.textContent = doctorLoadPermissionDenied && !currentUser ? "Sign In Required" : "Doctor Not Found";
    if (badgeEl) badgeEl.innerHTML = `<i class="fa-solid fa-stethoscope"></i> ${doctorLoadPermissionDenied && !currentUser ? "Access Restricted" : "Unavailable"}`;
    if (nameEl) nameEl.textContent = doctorLoadPermissionDenied && !currentUser ? "Log In to View Doctor Profile" : "Doctor Profile Not Available";
    if (expEl) {
      expEl.innerHTML = doctorLoadPermissionDenied && !currentUser
        ? `Please <a href="${BASE}authi.html?tab=login&role=PATIENT&redirect=${encodeURIComponent(`html/doctor1.html${requestedId ? `?id=${requestedId}` : ""}`)}" class="fw-bold text-primary text-decoration-underline">log in</a> to view live doctor profiles and availability.`
        : "No approved doctor profile matched this request.";
    }
    if (metaStripEl) metaStripEl.innerHTML = "";
    if (schedListEl) schedListEl.innerHTML = `<li class="py-2 text-muted small">No schedule available.</li>`;
    if (bioEl) bioEl.textContent = "Please return to the Doctors Directory to choose an approved specialist.";
    if (qualWrapEl) qualWrapEl.innerHTML = "";
    if (bookForm) {
      const btn = bookForm.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
    }
    return;
  }

  const drName = formatDrName(doctor.fullName);
  const specLabel = getPrimaryDoctorDept(doctor);
  const specializationLabel = (doctor.specialization || doctor.specialty || specLabel).trim();
  const imgSrc = getResolvedPhoto(doctor) || avatarUrl(doctor.fullName);
  const targetDocId = (doctor.uid || doctor.id || requestedId).trim();
  const consultFee = Number(doctor.fee || doctor.consultationFee) || 1500;

  document.title = `${drName} — ${specLabel} | Medivibe`;
  if (breadNameEl) breadNameEl.textContent = drName;
  if (imgEl) {
    imgEl.onerror = () => {
      imgEl.onerror = null;
      imgEl.src = avatarUrl(doctor.fullName);
    };
    imgEl.src = imgSrc;
    imgEl.alt = drName;
  }
  if (badgeEl) badgeEl.innerHTML = `<i class="fa-solid fa-stethoscope"></i> ${escapeHtml(specLabel)}`;
  if (nameEl) nameEl.textContent = drName;
  if (expEl) {
    const expText = doctor.experience
      ? `${doctor.experience}+ Years Experience · ${specializationLabel}`
      : `Verified ${specializationLabel} Specialist`;
    expEl.innerHTML = `<i class="fa-solid fa-award me-1 text-primary"></i> ${escapeHtml(expText)}`;
  }
  if (stat1ValEl) stat1ValEl.textContent = `Rs. ${consultFee.toLocaleString()}`;
  if (stat1LabelEl) stat1LabelEl.textContent = "Consultation Fee";
  if (stat2ValEl) stat2ValEl.innerHTML = `<i class="fa-solid fa-star text-warning me-1"></i>${escapeHtml(doctor.rating || "4.9")}`;
  if (stat3ValEl) stat3ValEl.textContent = specLabel;
  if (stat3LabelEl) stat3LabelEl.textContent = "Department";

  if (metaStripEl) {
    const metaParts = [];
    if (doctor.room) metaParts.push(`<span><i class="fa-solid fa-door-open text-primary"></i> Room: ${escapeHtml(doctor.room)}</span>`);
    if (doctor.workingHours) metaParts.push(`<span><i class="fa-regular fa-clock text-primary"></i> ${escapeHtml(doctor.workingHours)}</span>`);
    if (doctor.clinicAddress) metaParts.push(`<span><i class="fa-solid fa-location-dot text-primary"></i> ${escapeHtml(doctor.clinicAddress)}</span>`);
    if (doctor.licenseId) metaParts.push(`<span><i class="fa-solid fa-id-card text-primary"></i> License: ${escapeHtml(doctor.licenseId)}</span>`);
    if (metaParts.length === 0) {
      metaParts.push(`<span><i class="fa-solid fa-hospital text-primary"></i> MediVibe Hospital OPD &amp; Telehealth</span>`);
      metaParts.push(`<span><i class="fa-solid fa-shield-halved text-success"></i> Admin Verified Specialist</span>`);
    }
    metaStripEl.innerHTML = metaParts.join("");
  }

  if (bookSubEl) bookSubEl.textContent = `Direct consultation with ${drName} (${specLabel})`;
  if (bioEl) {
    bioEl.textContent =
      (doctor.bio || "").trim() ||
      `${drName} is a verified ${specializationLabel} specialist in the ${specLabel} department at MediVibe Hospital, dedicated to compassionate care, accurate diagnosis, and personalized patient treatment plans.`;
  }
  if (emergencyPhoneEl && doctor.phone) {
    emergencyPhoneEl.href = `tel:${doctor.phone}`;
  }

  if (qualWrapEl) {
    const items = [
      { label: "Department", value: specLabel },
      { label: "Specialization", value: specializationLabel },
      { label: "Qualifications", value: doctor.qualifications || "Board-Certified Medical Specialist" },
      { label: "Experience", value: doctor.experience ? `${doctor.experience}+ Years of Clinical Practice` : "Hospital OPD & Telehealth Consultations" },
      { label: "Clinic / OPD Room", value: [doctor.room, doctor.clinicAddress].filter(Boolean).join(" — ") || "MediVibe Main Health Center" },
      { label: "Working Hours", value: doctor.workingHours || "Weekly Scheduled OPD Slots" },
      { label: "Consultation Fee", value: `Rs. ${consultFee.toLocaleString()}` },
      { label: doctor.licenseId ? "License ID" : "Contact", value: doctor.licenseId || doctor.phone || "24/7 Emergency Support" }
    ];
    const half = Math.ceil(items.length / 2);
    const renderList = (arr) =>
      arr
        .map(
          (item) =>
            `<li class="mb-2 d-flex align-items-start gap-2"><i class="fa-solid fa-circle-check text-success mt-1 flex-shrink-0"></i><span><strong class="text-dark">${escapeHtml(item.label)}:</strong> ${escapeHtml(item.value)}</span></li>`
        )
        .join("");
    qualWrapEl.innerHTML = `
      <div class="col-md-6"><ul class="list-unstyled text-muted small m-0">${renderList(items.slice(0, half))}</ul></div>
      <div class="col-md-6"><ul class="list-unstyled text-muted small m-0">${renderList(items.slice(half))}</ul></div>`;
  }

  // Load real schedule from doctorSchedules, schedules, and publicly mirrored weeklySlots/weeklySchedule on doctors/{id}
  let resolvedDays = {};
  let availableSlotLabels = [];
  let hasAnyConfiguredSchedule = false;

  try {
    const candidateIds = Array.from(
      new Set([targetDocId, doctor.id, doctor.uid, requestedId].map((v) => String(v || "").trim()).filter(Boolean))
    );

    const directReads = await Promise.all(
      candidateIds.flatMap((cid) => [
        getDoc(doc(db, "doctorSchedules", cid)).then((s) => ({ kind: "ds", snap: s })).catch(() => null),
        getDoc(doc(db, "schedules", cid)).then((s) => ({ kind: "s", snap: s })).catch(() => null)
      ])
    );

    const dsDocs = [];
    const sDocs = [];
    directReads.forEach((res) => {
      if (res?.snap?.exists()) {
        if (res.kind === "ds") dsDocs.push(res.snap.data());
        else sDocs.push(res.snap.data());
      }
    });

    if (dsDocs.length === 0 || sDocs.length === 0) {
      const queryReads = await Promise.all(
        candidateIds.flatMap((cid) => [
          dsDocs.length === 0
            ? getDocs(query(collection(db, "doctorSchedules"), where("doctorId", "==", cid))).then((qSnap) => ({ kind: "ds", qSnap })).catch(() => null)
            : Promise.resolve(null),
          sDocs.length === 0
            ? getDocs(query(collection(db, "schedules"), where("doctorId", "==", cid))).then((qSnap) => ({ kind: "s", qSnap })).catch(() => null)
            : Promise.resolve(null)
        ])
      );
      queryReads.forEach((res) => {
        if (!res?.qSnap?.empty) {
          res.qSnap.forEach((d) => {
            if (res.kind === "ds") dsDocs.push(d.data());
            else sDocs.push(d.data());
          });
        }
      });
    }

    const resolved = resolveDoctorWeeklySchedule(doctor, dsDocs, sDocs);
    resolvedDays = resolved.resolvedDays;
    availableSlotLabels = resolved.availableSlotLabels;
    hasAnyConfiguredSchedule = resolved.hasAnyConfiguredSchedule;
  } catch (err) {
    console.warn("Could not load doctor schedule:", err);
    const fallbackResolved = doctor._resolvedSchedule || resolveDoctorWeeklySchedule(doctor);
    resolvedDays = fallbackResolved.resolvedDays;
    availableSlotLabels = fallbackResolved.availableSlotLabels;
    hasAnyConfiguredSchedule = fallbackResolved.hasAnyConfiguredSchedule;
  }

  if (schedListEl) {
    schedListEl.innerHTML = FULL_WEEK_DAYS.map((day) => {
      const val = resolvedDays[day];
      const isOff = !val || val === "OFF" || (Array.isArray(val) && val.length === 0);
      return `
        <li class="doc-sched-row">
          <span class="doc-sched-day">${day}</span>
          <div class="doc-sched-slots">
            ${isOff
              ? `<span class="doc-sched-chip doc-sched-off">Off</span>`
              : val.map((item) => `<span class="doc-sched-chip">${escapeHtml(item)}</span>`).join("")
            }
          </div>
        </li>`;
    }).join("");
  }

  const FALLBACK_SLOTS = ["09:00 AM - 10:00 AM", "11:00 AM - 12:00 PM", "02:00 PM - 03:00 PM", "04:00 PM - 05:00 PM"];
  const defaultSlotChoices = availableSlotLabels.length > 0 ? availableSlotLabels : FALLBACK_SLOTS;

  function renderSlotChoicesForDate(dateStr) {
    if (!timeSelect) return;
    const prevVal = timeSelect.value;
    let choices = defaultSlotChoices;

    if (schedHintEl) {
      schedHintEl.classList.add("d-none");
      schedHintEl.classList.remove("text-warning", "text-primary");
      schedHintEl.textContent = "";
    }

    if (dateStr && hasAnyConfiguredSchedule) {
      const parsed = new Date(`${dateStr}T12:00:00`);
      if (!Number.isNaN(parsed.getTime())) {
        const dayName = WEEKDAY_FROM_GETDAY[parsed.getDay()];
        const dayVal = resolvedDays[dayName];
        if (Array.isArray(dayVal) && dayVal.length > 0) {
          const dayTimes = dayVal.map((entry) => entry.replace(/\s*\([^)]*\)\s*$/, "").trim()).filter(Boolean);
          if (dayTimes.length > 0) {
            choices = dayTimes;
            if (schedHintEl) {
              schedHintEl.textContent = `Showing ${dayName} slots for ${drName}.`;
              schedHintEl.classList.remove("d-none");
              schedHintEl.classList.add("text-primary");
            }
          }
        } else if (schedHintEl) {
          schedHintEl.textContent = `${drName} is marked Off on ${dayName}. Showing general hospital slots — pick an active day from Weekly Availability for faster confirmation.`;
          schedHintEl.classList.remove("d-none");
          schedHintEl.classList.add("text-warning");
        }
      }
    }

    timeSelect.innerHTML =
      `<option value="" selected disabled>Choose time</option>` +
      choices.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");

    if (prevVal && choices.includes(prevVal)) {
      timeSelect.value = prevVal;
    }
  }

  renderSlotChoicesForDate(dateInput?.value || "");

  if (dateInput && !dateInput.dataset.boundSlotSync) {
    dateInput.dataset.boundSlotSync = "true";
    dateInput.addEventListener("change", () => {
      renderSlotChoicesForDate(dateInput.value);
    });
  }

  if (!bookForm) return;
  const submitBtnEl = bookForm.querySelector('button[type="submit"]');
  if (submitBtnEl) submitBtnEl.disabled = false;

  if (dateInput) dateInput.min = new Date().toISOString().split("T")[0];
  if (currentUser) {
    if (nameInput && !nameInput.value) {
      nameInput.value = currentUserProfile?.fullName || currentUser.displayName || "";
    }
    if (emailInput && !emailInput.value) {
      emailInput.value = currentUser.email || "";
    }
  }

  const currentSource = `html/doctor1.html?id=${encodeURIComponent(doctor.id)}`;
  try {
    const raw = sessionStorage.getItem("medivibe_pending_appt");
    if (raw) {
      const draft = JSON.parse(raw);
      if (draft.source === currentSource || (draft.source || "").startsWith("html/doctor1.html")) {
        if (nameInput && draft.name) nameInput.value = draft.name;
        if (emailInput && draft.email) emailInput.value = draft.email;
        if (phoneInput && draft.phone) phoneInput.value = draft.phone;
        if (dateInput && draft.date) {
          dateInput.value = draft.date;
          renderSlotChoicesForDate(draft.date);
        }
        if (timeSelect && draft.timeSlot) {
          if (!Array.from(timeSelect.options).some((o) => o.value === draft.timeSlot)) {
            const opt = document.createElement("option");
            opt.value = draft.timeSlot;
            opt.textContent = draft.timeSlot;
            timeSelect.appendChild(opt);
          }
          timeSelect.value = draft.timeSlot;
        }
        if (modeSelect && draft.modeValue) modeSelect.value = draft.modeValue;
        if (reasonInput && draft.reason) reasonInput.value = draft.reason;
        if (currentUser) {
          showFormFeedback(bookForm, "Signed in successfully! Click <strong>Confirm Appointment</strong> to complete your booking.", "success");
          sessionStorage.removeItem("medivibe_pending_appt");
        }
      }
    }
  } catch (_) {}

  bookForm._activeDoctorCtx = {
    doctorId: targetDocId,
    doctorRecordId: doctor.id,
    drName,
    specLabel,
    consultFee,
    currentSource
  };

  if (bookForm.dataset.boundSubmit === "true") return;
  bookForm.dataset.boundSubmit = "true";

  bookForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const ctx = bookForm._activeDoctorCtx;
    if (!ctx) return;

    const patientName = nameInput?.value?.trim() || "";
    const patientEmail = emailInput?.value?.trim() || currentUser?.email || "";
    const phone = phoneInput?.value?.trim() || "";
    const date = dateInput?.value || "";
    const timeSlot = timeSelect?.value || "";
    const modeValue = modeSelect?.value || "in-person";
    const modeLabel = modeValue === "online" ? "Online Video Consultation" : "In-Person Visit";
    const reason = reasonInput?.value?.trim() || `${ctx.specLabel} Consultation`;

    if (!patientName || !patientEmail || !phone || !date || !timeSlot) {
      showFormFeedback(bookForm, "Please fill in your full name, email, phone number, preferred date, and time slot.", "warning");
      return;
    }

    if (!currentUser) {
      redirectToLoginForBooking(ctx.currentSource, {
        name: patientName,
        email: patientEmail,
        phone,
        date,
        timeSlot,
        modeValue,
        reason
      });
      return;
    }

    const submitBtn = bookForm.querySelector('button[type="submit"]');
    const origHtml = submitBtn ? submitBtn.innerHTML : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span><span>Submitting...</span>`;
    }

    try {
      const apptCode = `APT-${Math.floor(1000 + Math.random() * 9000)}`;
      const nowIso = new Date().toISOString();

      await addDoc(collection(db, "appointments"), {
        appointmentId: apptCode,
        patientId: currentUser.uid,
        patientName,
        patientEmail: patientEmail.toLowerCase(),
        phone,
        department: ctx.specLabel,
        doctor: ctx.doctorId,
        doctorId: ctx.doctorId,
        doctorName: ctx.drName,
        date,
        time: timeSlot,
        timeSlot,
        mode: modeLabel,
        fee: ctx.consultFee,
        reason,
        status: "Pending",
        createdAt: nowIso
      });

      await Promise.all([
        addDoc(collection(db, "notifications"), {
          title: "New Appointment Booked",
          message: `${patientName} booked #${apptCode} with ${ctx.drName} (${ctx.specLabel}) on ${date} (${timeSlot}).`,
          type: "appointment",
          targetRole: "ADMIN",
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: "New Patient Appointment",
          message: `${patientName} requested an appointment for ${date} at ${timeSlot}.`,
          type: "appointment",
          targetRole: "DOCTOR",
          doctorId: ctx.doctorId,
          doctorName: ctx.drName,
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: `Appointment #${apptCode} Submitted`,
          message: `Your appointment with ${ctx.drName} on ${date} (${timeSlot}) has been submitted.`,
          type: "appointment",
          targetRole: "PATIENT",
          patientId: currentUser.uid,
          patientEmail: patientEmail.toLowerCase(),
          patientName,
          read: false,
          createdAt: nowIso
        })
      ]);

      sessionStorage.removeItem("medivibe_pending_appt");
      bookForm.reset();
      if (nameInput && currentUser) nameInput.value = currentUserProfile?.fullName || currentUser.displayName || patientName;
      if (emailInput && currentUser) emailInput.value = currentUser.email || patientEmail;
      renderSlotChoicesForDate("");
      showFormFeedback(
        bookForm,
        `Appointment <strong>#${apptCode}</strong> submitted! <a href="../patient-dashboard/appointments.html" class="fw-bold text-decoration-underline ms-1">View in Patient Portal</a>`,
        "success"
      );
    } catch (err) {
      console.error("Doctor detail booking error:", err);
      showFormFeedback(bookForm, "Could not book appointment: " + err.message, "danger");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = origHtml;
      }
    }
  });
}

// ================= 7. DYNAMIC SERVICES TEAM GRID (services.html) =================
function initServicesDoctorsGrid() {
  const grid = document.getElementById("servicesDoctorsGrid");
  if (!grid) return;

  if (cachedDoctors.length === 0) {
    grid.innerHTML = `<div class="text-center text-muted py-4 w-100" style="grid-column: 1 / -1;">No approved doctors available yet.</div>`;
    return;
  }

  grid.innerHTML = cachedDoctors
    .slice(0, 8)
    .map((d) => {
      const drName = formatDrName(d.fullName);
      const specLabel = getPrimaryDoctorDept(d);
      const fallbackImg = avatarUrl(d.fullName);
      const img = getResolvedPhoto(d) || fallbackImg;
      const schedLabel = getDoctorScheduleSummaryLabel(d);
      const bioMsg = d.bio
        ? `"${d.bio.slice(0, 110)}${d.bio.length > 110 ? "..." : ""}"`
        : `"Providing compassionate, patient-first ${specLabel} care with modern clinical excellence."`;

      return `
        <a href="./html/doctor1.html?id=${encodeURIComponent(d.id)}" class="team-card text-decoration-none" style="color: inherit;">
          <div class="team-img"><img src="${escapeHtml(img)}" alt="${escapeHtml(drName)}" style="object-fit: cover; object-position: top;" onerror="this.onerror=null;this.src='${escapeHtml(fallbackImg)}';"></div>
          <div class="team-info">
            <h3>${escapeHtml(drName)}</h3>
            <p class="designation">${escapeHtml(specLabel)}</p>
            <p class="small text-primary fw-medium mb-2"><i class="fa-regular fa-clock me-1"></i>${escapeHtml(schedLabel)}</p>
            <p class="message">${escapeHtml(bioMsg)}</p>
          </div>
        </a>`;
    })
    .join("");
}

// ================= 8. DYNAMIC CONTACT PAGE (conpage/ano.html) =================
function initContactPageForm() {
  const form = document.querySelector("form.vip-contact-form");
  if (!form) return;

  const deptSelect = form.querySelector("#department");
  const nameInput = form.querySelector("#fullname");
  const emailInput = form.querySelector("#email");
  const phoneInput = form.querySelector("#phone");
  const messageInput = form.querySelector("#message");

  if (deptSelect) {
    const prev = deptSelect.value;
    deptSelect.innerHTML =
      `<option value="" disabled selected hidden></option>` +
      cachedDepartments.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("") +
      `<option value="General Inquiry">General Inquiry</option>`;
    if (prev && Array.from(deptSelect.options).some((o) => o.value === prev)) {
      deptSelect.value = prev;
    }
  }

  if (currentUser) {
    if (nameInput && !nameInput.value) nameInput.value = currentUserProfile?.fullName || currentUser.displayName || "";
    if (emailInput && !emailInput.value) emailInput.value = currentUser.email || "";
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const fullName = nameInput?.value?.trim() || "";
    const email = emailInput?.value?.trim() || "";
    const phone = phoneInput?.value?.trim() || "";
    const department = deptSelect?.value?.trim() || "";
    const message = messageInput?.value?.trim() || "";

    if (!fullName || !email || !department || !message) {
      showFormFeedback(form, "Please fill in your name, email, department, and message.", "warning");
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    const btnInner = submitBtn?.querySelector(".inner");
    const origHtml = btnInner ? btnInner.innerHTML : "";
    if (submitBtn) submitBtn.disabled = true;
    if (btnInner) btnInner.textContent = "Sending Message...";

    try {
      const nowIso = new Date().toISOString();
      await addDoc(collection(db, "contactMessages"), {
        fullName,
        email: email.toLowerCase(),
        phone,
        department,
        message,
        userId: currentUser?.uid || null,
        status: "unread",
        createdAt: nowIso
      });

      await addDoc(collection(db, "notifications"), {
        title: `Contact Message (${department})`,
        message: `${fullName}: ${message.slice(0, 120)}`,
        type: "message",
        targetRole: "ADMIN",
        read: false,
        createdAt: nowIso
      }).catch(() => {});

      form.reset();
      showFormFeedback(form, "Thank you! Your message has been sent and saved for our team.", "success");
    } catch (err) {
      console.error("Contact form submission error:", err);
      showFormFeedback(form, "Could not send message: " + err.message, "danger");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
      if (btnInner && origHtml) btnInner.innerHTML = origHtml;
    }
  });
}

// ================= 9. BOOTSTRAP AUTH & PUBLIC PAGES =================
let lastLoadedAuthUid = "__init__";

async function hydrateAllPublicViews() {
  await loadPublicDoctors();
  initIndexBookingFlow();
  initAppointmentPageBookingFlow();
  initPublicDoctorsDirectoryPage();
  await initPublicDoctorDetailPage();
  initServicesDoctorsGrid();
  initContactPageForm();
}

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  if (user) {
    try {
      const snap = await getDoc(doc(db, "users", user.uid));
      currentUserProfile = snap.exists() ? snap.data() : { role: "PATIENT", fullName: user.displayName || user.email };
    } catch (err) {
      console.warn("Profile lookup error:", err);
      currentUserProfile = { role: "PATIENT" };
    }
  } else {
    currentUserProfile = null;
  }

  updateAllHeaders(currentUser, currentUserProfile);

  const authUid = user ? user.uid : null;
  if (lastLoadedAuthUid !== authUid || cachedDoctors.length === 0) {
    lastLoadedAuthUid = authUid;
    await hydrateAllPublicViews();
  }

  if (currentUser) {
    const apptForm = document.querySelector("form.appointment-form");
    if (apptForm) {
      const inputs = apptForm.querySelectorAll("input");
      if (inputs[0] && !inputs[0].value) inputs[0].value = currentUserProfile?.fullName || currentUser.displayName || "";
      if (inputs[1] && !inputs[1].value) inputs[1].value = currentUser.email || "";
    }
    const docBookName = document.getElementById("docDetailPatientName");
    if (docBookName && !docBookName.value) {
      docBookName.value = currentUserProfile?.fullName || currentUser.displayName || "";
    }
    const docBookEmail = document.getElementById("docDetailPatientEmail");
    if (docBookEmail && !docBookEmail.value) {
      docBookEmail.value = currentUser.email || "";
    }
  }
});

window.addEventListener("pageshow", async () => {
  if (typeof auth.authStateReady === "function") {
    await auth.authStateReady();
  }
  const user = auth.currentUser;
  currentUser = user;
  if (user && !currentUserProfile) {
    try {
      const snap = await getDoc(doc(db, "users", user.uid));
      currentUserProfile = snap.exists() ? snap.data() : { role: "PATIENT", fullName: user.displayName || user.email };
    } catch (_) {
      currentUserProfile = { role: "PATIENT" };
    }
  } else if (!user) {
    currentUserProfile = null;
  }
  updateAllHeaders(currentUser, currentUserProfile);

  const authUid = user ? user.uid : null;
  if (lastLoadedAuthUid !== authUid || cachedDoctors.length === 0) {
    lastLoadedAuthUid = authUid;
    await hydrateAllPublicViews();
  }
});
