import { db } from "../firebase.config.js";
import {
  collection, getDocs, addDoc, doc, updateDoc, deleteDoc, query, where, orderBy, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

// Global cache for fetched doctors
let allFetchedDoctors = [];

// Pagination variables
let currentPage = 1;
const rowsPerPage = 5;
let allFetchedAppointments = [];
let currentFilteredAppointments = [];

function formatCleanDr(raw) {
  const clean = (raw || "").replace(/^dr\.?\s*/i, "").trim();
  return clean ? `Dr. ${clean}` : "Dr. Assigned";
}

function isAdminBookableDoctor(u = {}) {
  const approval = String(u.approvalStatus || "").toLowerCase().trim();
  const status = String(u.status || "").toLowerCase().trim();
  if (approval === "rejected" || status === "rejected") return false;
  if (approval === "pending" || status === "pending") return false;
  if (u.isApproved === false && approval !== "approved" && status !== "approved" && status !== "active") {
    return false;
  }
  if (status === "inactive") return false;
  if (u.isActive === false && approval !== "approved" && u.isApproved !== true && status !== "active" && status !== "approved") {
    return false;
  }
  return true;
}

function mergeAdminDoctors(existing, incoming, key) {
  if (!existing) return { ...incoming, id: key };
  const mergedDept = (
    incoming.department ||
    existing.department ||
    incoming.specialization ||
    existing.specialization ||
    incoming.specialty ||
    existing.specialty ||
    ""
  ).trim();
  const merged = {
    ...existing,
    ...incoming,
    id: key,
    ...(mergedDept ? { department: mergedDept, specialization: mergedDept, specialty: mergedDept } : {})
  };
  const isAppr = (x = {}) => {
    const a = String(x.approvalStatus || "").toLowerCase().trim();
    const s = String(x.status || "").toLowerCase().trim();
    return a === "approved" || x.isApproved === true || s === "approved" || s === "active";
  };
  const isRej = (x = {}) => {
    const a = String(x.approvalStatus || "").toLowerCase().trim();
    const s = String(x.status || "").toLowerCase().trim();
    return a === "rejected" || s === "rejected";
  };
  if (isRej(existing) || isRej(incoming)) {
    merged.approvalStatus = "rejected";
    merged.isApproved = false;
    merged.status = "rejected";
    merged.isActive = false;
  } else if (isAppr(existing) || isAppr(incoming)) {
    merged.approvalStatus = "approved";
    merged.isApproved = true;
    merged.status = "active";
    merged.isActive = true;
  }
  return merged;
}

function matchesDocDepartment(d, selectedDeptRaw) {
  const dept = (selectedDeptRaw || "").toLowerCase().trim();
  if (!dept) return true;
  const candidates = [d.department, d.specialization, d.specialty]
    .map((v) => String(v || "").toLowerCase().trim())
    .filter(Boolean);
  if (candidates.length === 0) return false;
  return candidates.some((spec) => spec === dept || spec.includes(dept) || dept.includes(spec));
}

function populateFilterDoctorDropdown() {
  const docEl = document.getElementById('filterDoctor');
  const deptEl = document.getElementById('filterDepartment');
  if (!docEl) return;

  const selectedDept = (deptEl?.value || "").toLowerCase().trim();
  const prevVal = docEl.value;
  const filteredDocs = selectedDept
    ? allFetchedDoctors.filter((d) => matchesDocDepartment(d, selectedDept))
    : allFetchedDoctors;

  let docHtml = selectedDept && filteredDocs.length === 0
    ? `<option value="">No doctors available</option>`
    : `<option value="">All Doctors</option>`;
  filteredDocs.forEach(d => {
    const docVal = d.id || d.fullName;
    const label = formatCleanDr(d.fullName || d.name || "Specialist");
    const specText = (d.department || d.specialization || d.specialty || "").trim();
    const specTag = specText ? ` (${specText})` : "";
    docHtml += `<option value="${docVal}">${label}${specTag}</option>`;
  });
  docEl.innerHTML = docHtml;
  if (prevVal && Array.from(docEl.options).some(o => o.value === prevVal)) {
    docEl.value = prevVal;
  }
}

function resolveAdminDoctorName(apt) {
  if (apt.doctorName) return formatCleanDr(apt.doctorName);
  const byId = allFetchedDoctors.find(d => d.id === apt.doctorId || d.id === apt.doctor);
  if (byId) return formatCleanDr(byId.fullName || byId.name);
  const raw = (apt.doctor || "").trim();
  if (raw && !/^[A-Za-z0-9]{18,28}$/.test(raw)) return formatCleanDr(raw);
  return "Dr. Assigned";
}

// 0. Load Doctors from Firestore & Keep Default Options Visible (Real-time)
function loadDoctorsForDropdowns() {
  const defaultDepartments = ["cardiology", "neurology", "pediatrics", "orthopedics", "dermatology", "dentistry", "general medicine", "gynecology", "ent (ear, nose, throat)"];
  updateDepartmentDropdowns(defaultDepartments);

  let latestUsersDocs = [];
  let latestDoctorsDocs = [];
  let latestDeptNames = [];

  function syncCombinedDoctorsAndDepts() {
    const mergedMap = new Map();
    latestUsersDocs.forEach((data) => {
      if ((data.role || "").toLowerCase().trim() === "doctor") {
        const key = data.uid || data.id;
        mergedMap.set(key, mergeAdminDoctors(mergedMap.get(key), data, key));
      }
    });
    latestDoctorsDocs.forEach((data) => {
      if ((data.role || "doctor").toLowerCase().trim() !== "doctor") return;
      const key = data.uid || data.id;
      mergedMap.set(key, mergeAdminDoctors(mergedMap.get(key), data, key));
    });

    allFetchedDoctors = Array.from(mergedMap.values()).filter(isAdminBookableDoctor);

    const departmentsSet = new Set(defaultDepartments);
    latestDeptNames.forEach((n) => {
      if (n) departmentsSet.add(n.toLowerCase().trim());
    });
    allFetchedDoctors.forEach(docData => {
      const rawSpec = (docData.department || docData.specialization || docData.specialty || "").trim();
      if (rawSpec) {
        departmentsSet.add(rawSpec.toLowerCase());
      }
    });

    const filterDeptPrev = document.getElementById('filterDepartment')?.value || "";
    const bookDeptPrev = document.getElementById('bookDepartment')?.value || "";
    updateDepartmentDropdowns(Array.from(departmentsSet));
    if (filterDeptPrev && document.getElementById('filterDepartment')) {
      document.getElementById('filterDepartment').value = filterDeptPrev;
    }
    if (bookDeptPrev && document.getElementById('bookDepartment')) {
      document.getElementById('bookDepartment').value = bookDeptPrev;
    }

    populateFilterDoctorDropdown();

    if (bookDepartmentSelect && bookDepartmentSelect.value) {
      refreshBookDoctorOptions();
    }

    if (allFetchedAppointments.length > 0) {
      renderAppointmentsTable();
    }
  }

  onSnapshot(collection(db, "departments"), (snap) => {
    latestDeptNames = snap.docs.map((d) => (d.data().name || d.data().title || d.data().departmentName || "").trim()).filter(Boolean);
    syncCombinedDoctorsAndDepts();
  }, () => {});

  onSnapshot(collection(db, "doctors"), (snap) => {
    latestDoctorsDocs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    syncCombinedDoctorsAndDepts();
  }, () => {});

  onSnapshot(collection(db, "users"), (snap) => {
    latestUsersDocs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    syncCombinedDoctorsAndDepts();
  }, (err) => {
    console.error("Error listening to doctors collection:", err);
  });
}

// Helper function to populate dropdowns easily
function updateDepartmentDropdowns(departments) {
  const filterDeptEl = document.getElementById('filterDepartment');
  const bookDeptEl = document.getElementById('bookDepartment');

  let filterDeptHtml = `<option value="">All Departments</option>`;
  let bookDeptHtml = `<option selected disabled value="">Select Department</option>`;

  departments.forEach(dept => {
    const formattedDept = dept.split(' ').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
    filterDeptHtml += `<option value="${dept}">${formattedDept}</option>`;
    bookDeptHtml += `<option value="${dept}">${formattedDept}</option>`;
  });

  if (filterDeptEl) filterDeptEl.innerHTML = filterDeptHtml;
  if (bookDeptEl) bookDeptEl.innerHTML = bookDeptHtml;
}

// 1. Load Appointments from Firestore & Render
async function loadAppointments() {
  const tableBody = document.getElementById('appointmentsTableBody');
  if (!tableBody) return;

  tableBody.innerHTML = `
    <tr>
      <td colspan="8" class="text-center text-muted py-4">
        <span class="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true"></span>
        Loading appointments...
      </td>
    </tr>`;

  try {
    const snap = await getDocs(collection(db, "appointments"));

    allFetchedAppointments = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    currentFilteredAppointments = [...allFetchedAppointments];

    currentPage = 1;
    renderAppointmentsTable();
    setupFilters();

  } catch (err) {
    console.error("Error loading appointments:", err);
    tableBody.innerHTML = `
      <tr>
        <td colspan="8" class="text-center text-danger py-4">
          <i class="fa-solid fa-triangle-exclamation me-2"></i>
          Couldn't load appointments. Please refresh the page.
        </td>
      </tr>`;
  }
}

// 2. Render Table Function with Pagination
function renderAppointmentsTable() {
  const tableBody = document.getElementById('appointmentsTableBody');
  const noAppointmentsFound = document.getElementById('noAppointmentsFound');
  const paginationContainer = document.getElementById('paginationContainer');

  if (!tableBody) return;

  if (currentFilteredAppointments.length === 0) {
    tableBody.innerHTML = '';
    if (noAppointmentsFound) noAppointmentsFound.classList.remove('d-none');
    if (paginationContainer) paginationContainer.classList.add('d-none');
    return;
  }

  if (noAppointmentsFound) noAppointmentsFound.classList.add('d-none');
  if (paginationContainer) paginationContainer.classList.remove('d-none');

  const totalItems = currentFilteredAppointments.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / rowsPerPage));
  if (currentPage > totalPages) currentPage = totalPages;

  const startIndex = (currentPage - 1) * rowsPerPage;
  const endIndex = startIndex + rowsPerPage;
  const paginatedData = currentFilteredAppointments.slice(startIndex, endIndex);

  let html = '';
  paginatedData.forEach(apt => {
    let statusBg = "bg-warning-subtle text-warning";
    if (apt.status === "Completed") statusBg = "bg-success-subtle text-success";
    if (apt.status === "Cancelled") statusBg = "bg-danger-subtle text-danger";

    const doctorLabel = resolveAdminDoctorName(apt);
    const avatarUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(apt.patientName || "Patient")}&background=e0e7ff&color=4338ca&size=64`;
    const slotText = apt.timeSlot || apt.time || "Slot N/A";
    const feeVal = Number(apt.fee || 0).toLocaleString();

    html += `
      <tr>
        <td class="ps-4 text-nowrap"><span class="fw-semibold text-primary">#${apt.appointmentId || apt.id.slice(0, 6)}</span></td>
        <td class="text-nowrap">
          <div class="d-flex align-items-center gap-2">
            <img src="${avatarUrl}" alt="Patient" class="rounded-circle flex-shrink-0" style="width:34px;height:34px;object-fit:cover;">
            <span class="fw-bold text-dark fs-7">${apt.patientName || "Patient"}</span>
          </div>
        </td>
        <td class="text-dark fw-medium fs-7 text-nowrap">${doctorLabel}</td>
        <td class="text-nowrap"><span class="badge bg-primary-subtle text-primary text-capitalize px-2 py-1">${apt.department || "General"}</span></td>
        <td class="text-nowrap">
          <div class="fw-medium text-dark" style="font-size:13px;">${apt.date || "N/A"}</div>
          <small class="text-muted" style="font-size:11.5px;">${slotText}</small>
        </td>
        <td class="text-muted fw-semibold fs-7 text-nowrap">Rs. ${feeVal}</td>
        <td class="text-center text-nowrap">
          <div class="dropdown status-dropdown d-inline-block">
            <span class="badge rounded-pill ${statusBg} px-3 py-2 status-badge" role="button" data-bs-toggle="dropdown" aria-expanded="false">
              ${apt.status || "Scheduled"} <i class="fa-solid fa-chevron-down ms-1 fs-9"></i>
            </span>
            <ul class="dropdown-menu dropdown-menu-end shadow-sm border-0">
              <li><a class="dropdown-item status-option" href="#" data-id="${apt.id}" data-status="Scheduled">Scheduled</a></li>
              <li><a class="dropdown-item status-option" href="#" data-id="${apt.id}" data-status="Completed">Completed</a></li>
              <li><a class="dropdown-item status-option" href="#" data-id="${apt.id}" data-status="Cancelled">Cancelled</a></li>
            </ul>
          </div>
        </td>
        <td class="text-center pe-4 text-nowrap">
          <button type="button" class="btn btn-sm btn-outline-danger delete-appointment-btn" data-id="${apt.id}" title="Delete appointment">
            <i class="fa-solid fa-trash"></i>
          </button>
        </td>
      </tr>
    `;
  });

  tableBody.innerHTML = html;
  renderPaginationUI(totalItems, startIndex, endIndex, totalPages);
  attachStatusChangeEvent();
  attachDeleteEvent();
}

function renderPaginationUI(totalItems, startIndex, endIndex, totalPages) {
  const paginationInfo = document.getElementById('paginationInfo');
  const paginationList = document.getElementById('paginationList');

  if (paginationInfo) {
    const displayedEnd = endIndex > totalItems ? totalItems : endIndex;
    const displayedStart = totalItems === 0 ? 0 : startIndex + 1;
    paginationInfo.textContent = `Showing ${displayedStart} to ${displayedEnd} of ${totalItems} entries`;
  }

  if (paginationList) {
    let paginationHtml = `
      <li class="page-item ${currentPage <= 1 ? 'disabled' : ''}">
        <a class="page-link" href="#" data-page="${currentPage - 1}">Previous</a>
      </li>
    `;

    for (let i = 1; i <= totalPages; i++) {
      paginationHtml += `
        <li class="page-item ${currentPage === i ? 'active' : ''}">
          <a class="page-link" href="#" data-page="${i}">${i}</a>
        </li>
      `;
    }

    paginationHtml += `
      <li class="page-item ${currentPage >= totalPages ? 'disabled' : ''}">
        <a class="page-link" href="#" data-page="${currentPage + 1}">Next</a>
      </li>
    `;

    paginationList.innerHTML = paginationHtml;

    paginationList.querySelectorAll('.page-link').forEach(link => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        const target = e.target.closest('.page-link');
        const selectedPage = parseInt(target?.getAttribute('data-page') || '', 10);
        if (!isNaN(selectedPage) && selectedPage >= 1 && selectedPage <= totalPages && selectedPage !== currentPage) {
          currentPage = selectedPage;
          renderAppointmentsTable();
        }
      });
    });
  }
}

function formatDoctorName(slug) {
  if (!slug) return "Dr. Assigned";
  if (!slug.includes('-')) return formatCleanDr(slug);
  return formatCleanDr(slug.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' '));
}

// 3. Filter Functionality & Dynamic Doctor Filter based on Department
function setupFilters() {
  const dateEl = document.getElementById('filterDate');
  const deptEl = document.getElementById('filterDepartment');
  const docEl = document.getElementById('filterDoctor');
  const clearEl = document.getElementById('clearFiltersBtn');

  function applyFilters() {
    const dateVal = dateEl?.value || '';
    const deptVal = (deptEl?.value || '').toLowerCase().trim();
    const docVal = docEl?.value || '';

    currentFilteredAppointments = allFetchedAppointments.filter(apt => {
      const matchDate = dateVal ? apt.date === dateVal : true;
      const aptDept = (apt.department || '').toLowerCase();
      const matchDept = deptVal ? (aptDept === deptVal || aptDept.includes(deptVal) || deptVal.includes(aptDept)) : true;
      let matchDoc = true;
      if (docVal) {
        const selectedDocObj = allFetchedDoctors.find(d => d.id === docVal || d.fullName === docVal);
        const docFullName = (selectedDocObj?.fullName || docVal).toLowerCase().replace(/^dr\.?\s*/i, '').trim();
        const resolvedName = resolveAdminDoctorName(apt).toLowerCase().replace(/^dr\.?\s*/i, '').trim();
        matchDoc =
          apt.doctor === docVal ||
          apt.doctorId === docVal ||
          (docFullName && resolvedName.includes(docFullName));
      }
      return matchDate && matchDept && matchDoc;
    });

    currentPage = 1;
    renderAppointmentsTable();
  }

  if (deptEl && docEl && !deptEl.dataset.boundFilter) {
    deptEl.dataset.boundFilter = "true";
    deptEl.addEventListener('change', () => {
      populateFilterDoctorDropdown();
      applyFilters();
    });
  }

  if (dateEl && !dateEl.dataset.boundFilter) {
    dateEl.dataset.boundFilter = "true";
    dateEl.addEventListener('input', applyFilters);
  }
  if (docEl && !docEl.dataset.boundFilter) {
    docEl.dataset.boundFilter = "true";
    docEl.addEventListener('change', applyFilters);
  }

  if (clearEl && !clearEl.dataset.boundFilter) {
    clearEl.dataset.boundFilter = "true";
    clearEl.addEventListener('click', () => {
      if (dateEl) dateEl.value = '';
      if (deptEl) deptEl.value = '';
      populateFilterDoctorDropdown();
      if (docEl) docEl.value = '';
      currentFilteredAppointments = [...allFetchedAppointments];
      currentPage = 1;
      renderAppointmentsTable();
    });
  }
}

// 4. Update Status in Firestore
function attachStatusChangeEvent() {
  document.querySelectorAll('.status-option').forEach(item => {
    item.addEventListener('click', async (e) => {
      e.preventDefault();
      const docId = e.target.getAttribute('data-id');
      const newStatus = e.target.getAttribute('data-status');
      if (!docId) return;

      const apt = allFetchedAppointments.find(a => a.id === docId) || {};
      const drLabel = resolveAdminDoctorName(apt);

      try {
        const docRef = doc(db, "appointments", docId);
        await updateDoc(docRef, { status: newStatus });

        const nowIso = new Date().toISOString();
        await Promise.all([
          addDoc(collection(db, "notifications"), {
            title: `Appointment ${newStatus}`,
            message: `${apt.patientName || "Patient"}'s appointment with ${drLabel} (${apt.date || ""}) is now ${newStatus}.`,
            type: "appointment",
            targetRole: "DOCTOR",
            doctorId: apt.doctorId || "",
            doctorName: drLabel,
            read: false,
            createdAt: nowIso
          }),
          addDoc(collection(db, "notifications"), {
            title: `Appointment ${newStatus}`,
            message: `Your appointment with ${drLabel} on ${apt.date || "scheduled date"} has been updated to ${newStatus}.`,
            type: "appointment",
            targetRole: "PATIENT",
            patientId: apt.patientId || "",
            patientEmail: apt.patientEmail || "",
            patientName: apt.patientName || "",
            read: false,
            createdAt: nowIso
          })
        ]).catch(() => {});

        loadAppointments();
      } catch (err) {
        console.error("Error updating status:", err);
        alert("Status update nahi ho saka.");
      }
    });
  });
}

// 4b. Delete Appointment from Firestore
function attachDeleteEvent() {
  document.querySelectorAll('.delete-appointment-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const button = e.target.closest('.delete-appointment-btn');
      const docId = button.getAttribute('data-id');
      if (!docId) return;

      const confirmDelete = confirm("Kya aap waqai is appointment ko delete karna chahte hain? Yeh action wapas nahi ho sakta.");
      if (!confirmDelete) return;

      const apt = allFetchedAppointments.find(a => a.id === docId) || {};
      const drLabel = resolveAdminDoctorName(apt);

      try {
        button.disabled = true;
        button.innerHTML = `<span class="spinner-border spinner-border-sm"></span>`;

        await deleteDoc(doc(db, "appointments", docId));

        const nowIso = new Date().toISOString();
        await Promise.all([
          addDoc(collection(db, "notifications"), {
            title: "Appointment Removed",
            message: `Appointment for ${apt.patientName || "Patient"} on ${apt.date || "N/A"} was removed by Admin.`,
            type: "alert",
            targetRole: "DOCTOR",
            doctorId: apt.doctorId || "",
            doctorName: drLabel,
            read: false,
            createdAt: nowIso
          }),
          addDoc(collection(db, "notifications"), {
            title: "Appointment Cancelled",
            message: `Your appointment with ${drLabel} on ${apt.date || "N/A"} was cancelled by Admin.`,
            type: "alert",
            targetRole: "PATIENT",
            patientId: apt.patientId || "",
            patientEmail: apt.patientEmail || "",
            patientName: apt.patientName || "",
            read: false,
            createdAt: nowIso
          })
        ]).catch(() => {});

        allFetchedAppointments = allFetchedAppointments.filter(a => a.id !== docId);
        currentFilteredAppointments = currentFilteredAppointments.filter(a => a.id !== docId);
        renderAppointmentsTable();

      } catch (err) {
        console.error("Error deleting appointment:", err);
        alert("Appointment delete nahi ho saka: " + err.message);
        button.disabled = false;
        button.innerHTML = `<i class="fa-solid fa-trash"></i>`;
      }
    });
  });
}

// 5. Book New Appointment Dynamic Handlers
const bookDepartmentSelect = document.getElementById('bookDepartment');
const bookDoctorSelect = document.getElementById('bookDoctor');
const bookAppointmentModalEl = document.getElementById('bookAppointmentModal');
const bookAppointmentForm = document.getElementById('bookAppointmentForm');

function refreshBookDoctorOptions() {
  if (!bookDepartmentSelect || !bookDoctorSelect) return;
  const selectedDept = (bookDepartmentSelect.value || "").toLowerCase().trim();
  if (!selectedDept) {
    bookDoctorSelect.innerHTML = `<option selected disabled value="">Select Department First</option>`;
    return;
  }

  const matchedDoctors = allFetchedDoctors.filter(d => matchesDocDepartment(d, selectedDept));
  if (matchedDoctors.length === 0) {
    bookDoctorSelect.innerHTML = `<option selected disabled value="">No doctors available</option>`;
    return;
  }

  const previouslySelected = bookDoctorSelect.value;
  bookDoctorSelect.innerHTML =
    `<option selected disabled value="">Select Doctor</option>` +
    matchedDoctors.map(d => {
      const drName = formatCleanDr(d.fullName || d.name);
      const specText = (d.department || d.specialization || d.specialty || "").trim();
      const spec = specText ? ` — ${specText}` : "";
      return `<option value="${d.id || d.fullName}" data-name="${drName}">${drName}${spec}</option>`;
    }).join('');

  if (previouslySelected && matchedDoctors.some(d => (d.id || d.fullName) === previouslySelected)) {
    bookDoctorSelect.value = previouslySelected;
  }
}

if (bookDepartmentSelect && bookDoctorSelect) {
  bookDepartmentSelect.addEventListener('change', refreshBookDoctorOptions);
}

if (bookAppointmentModalEl && bookAppointmentForm) {
  bookAppointmentModalEl.addEventListener('show.bs.modal', () => {
    if (allFetchedDoctors.length > 0 && (!bookDoctorSelect.value || bookDoctorSelect.options.length <= 1)) {
      refreshBookDoctorOptions();
    }
  });
  bookAppointmentModalEl.addEventListener('hidden.bs.modal', () => {
    bookAppointmentForm.reset();
    if (bookDoctorSelect) {
      bookDoctorSelect.innerHTML = `<option selected disabled value="">Select Department First</option>`;
    }
  });
}

const confirmBookingBtn = document.getElementById('confirmBookingBtn');
if (confirmBookingBtn) {
  confirmBookingBtn.addEventListener('click', async () => {
    const form = bookAppointmentForm;
    const patientNameInput = document.getElementById('bookPatientName');
    const departmentSelect = bookDepartmentSelect;
    const doctorSelect = bookDoctorSelect;
    const dateInput = document.getElementById('bookDate');
    const timeSlotSelect = document.getElementById('bookTimeSlot');
    const feeInput = document.getElementById('bookFee');

    if (!patientNameInput?.value || !departmentSelect?.value || !doctorSelect?.value || !dateInput?.value || !timeSlotSelect?.value || !feeInput?.value) {
      alert("Barah-e-karam tamam zaroori fields pur karein!");
      return;
    }

    const cleanPatientName = patientNameInput.value.replace(/\s*\(#?MRN[^)]*\)\s*$/, '').trim();
    const selectedDocOpt = doctorSelect.options[doctorSelect.selectedIndex];
    const doctorName = selectedDocOpt?.getAttribute('data-name') || formatCleanDr(selectedDocOpt?.textContent || doctorSelect.value);
    const doctorId = allFetchedDoctors.some(d => d.id === doctorSelect.value) ? doctorSelect.value : "";

    confirmBookingBtn.disabled = true;
    const originalBtnHtml = confirmBookingBtn.innerHTML;
    confirmBookingBtn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span> Booking...`;

    try {
      const randomId = Math.floor(1000 + Math.random() * 9000);
      const apptCode = `APT-${randomId}`;
      const slotLabel = timeSlotSelect.options[timeSlotSelect.selectedIndex].text;
      const nowIso = new Date().toISOString();

      await addDoc(collection(db, "appointments"), {
        appointmentId: apptCode,
        patientName: cleanPatientName,
        department: departmentSelect.value,
        doctor: doctorSelect.value,
        doctorId,
        doctorName,
        date: dateInput.value,
        timeSlot: slotLabel,
        fee: Number(feeInput.value),
        status: "Scheduled",
        createdAt: nowIso
      });

      await Promise.all([
        addDoc(collection(db, "notifications"), {
          title: `Appointment #${apptCode} Scheduled`,
          message: `Booked ${cleanPatientName} with ${doctorName} on ${dateInput.value} (${slotLabel}).`,
          type: "appointment",
          targetRole: "ADMIN",
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: `New Scheduled Appointment`,
          message: `${cleanPatientName} was scheduled with you on ${dateInput.value} (${slotLabel}).`,
          type: "appointment",
          targetRole: "DOCTOR",
          doctorId,
          doctorName,
          read: false,
          createdAt: nowIso
        }),
        addDoc(collection(db, "notifications"), {
          title: `Appointment #${apptCode} Confirmed`,
          message: `Your appointment with ${doctorName} on ${dateInput.value} (${slotLabel}) is scheduled.`,
          type: "appointment",
          targetRole: "PATIENT",
          patientName: cleanPatientName,
          read: false,
          createdAt: nowIso
        })
      ]).catch(() => {});

      alert("Appointment successfully booked!");
      form.reset();
      doctorSelect.innerHTML = `<option selected disabled value="">Select Department First</option>`;

      const modalInstance = bootstrap.Modal.getInstance(bookAppointmentModalEl);
      if (modalInstance) modalInstance.hide();

      loadAppointments();

    } catch (err) {
      console.error("Error booking appointment:", err);
      alert("Error: " + err.message);
    } finally {
      confirmBookingBtn.disabled = false;
      confirmBookingBtn.innerHTML = originalBtnHtml;
    }
  });
}

// Fetch patients for datalist suggestion
async function loadPatientsForDatalist() {
  const datalist = document.getElementById('patientSuggestions');
  if (!datalist) return;

  try {
    const querySnapshot = await getDocs(collection(db, "patients"));
    let optionsHtml = '';

    querySnapshot.forEach((docSnap) => {
      const patient = docSnap.data();
      const name = patient.fullName || patient.name || "Patient";
      const mrn = patient.mrn || `MRN-${Math.floor(10000 + Math.random() * 90000)}`;
      optionsHtml += `<option value="${name} (#${mrn})">`;
    });

    datalist.innerHTML = optionsHtml;
  } catch (err) {
    console.error("Error loading patient suggestions:", err);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  loadDoctorsForDropdowns();
  loadAppointments();
  loadPatientsForDatalist();
});

